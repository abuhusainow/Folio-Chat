import {
  Component,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent as ReactDragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from 'react';
import ReactMarkdown from 'react-markdown';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  BookOpen,
  Check,
  Copy,
  Download,
  ExternalLink,
  FileText,
  GitBranch,
  GripVertical,
  MessageSquare,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  Plus,
  Sparkles,
  StickyNote,
  Trash2,
  User,
  X,
} from 'lucide-react';
import type {
  ChatNode,
  ChatNoteHighlight,
  Conversation,
  ConversationNotes,
  NoteDocumentBlock,
} from '../types/chat';
import {
  getDefaultEmojiForColor,
  getNoteHighlightCssVars,
  getQuickFiveColors,
  normalizeHexColor,
  type BranchColorPrefs,
} from '../utils/branchColors';
import {
  buildNodeTextBranchHighlights,
  type BranchHighlightVisibility,
  type TextBranchHighlight,
} from '../utils/branchHighlights';
import { normalizeMathDelimiters } from '../utils/mathNormalize';
import {
  compileNotesDocumentToMarkdown,
  createEmptyNotes,
  deleteNoteHighlight,
  deleteThoughtBlock,
  insertThoughtBlockAt,
  moveNoteBlock,
  removeHighlightBlockFromDoc,
  reorderNoteBlock,
  restoreHighlightToDoc,
  updateNoteHighlight,
  updateThoughtBlock,
} from '../utils/notesOps';
import {
  deriveBranchLabel,
  findBranchRootForNode,
  getLinearBranchThread,
  isBranchEntryNode,
} from '../utils/treeOps';
import {
  FOLIO_MARKDOWN_COMPONENTS,
  FOLIO_REHYPE_PLUGINS,
  FOLIO_REMARK_PLUGINS,
  folioUrlTransform,
} from './MarkdownRenderers';
import { NotesEmojiPicker } from './NotesEmojiPicker';
import { StreamingText } from './StreamingText';

export interface NotesViewProps {
  conversation: Conversation;
  colorPrefs: BranchColorPrefs;
  isDarkMode: boolean;
  onChangeNotes: (nextNotes: ConversationNotes) => void;
  onSelectHighlightColor?: (hex: string) => void;
  onOpenInFullChat: (nodeId: string, highlightId?: string) => void;
  /** Optional highlight ID to scroll to & pulse when navigating from chat into Notes */
  focusHighlightId?: string | null;
  onClearFocusHighlight?: () => void;
  highlightVisibility?: BranchHighlightVisibility;
  onBranchHighlightClick?: (
    nodeId: string,
    highlights: TextBranchHighlight[],
    anchorRect: DOMRect
  ) => void;
}

const SPLIT_MIN_WIDTH = 300;
const SPLIT_MAX_WIDTH = 680;
const SPLIT_DEFAULT_WIDTH = 420;
const SPLIT_VIEWPORT_BREAKPOINT = 960;

// ---------------------------------------------------------------------------
// Local Markdown Error Guard & Helpers
// ---------------------------------------------------------------------------

interface NoteMarkdownGuardProps {
  fallbackText: string;
  children: ReactNode;
}

interface NoteMarkdownGuardState {
  failedForText: string | null;
}

class NoteMarkdownGuard extends Component<NoteMarkdownGuardProps, NoteMarkdownGuardState> {
  state: NoteMarkdownGuardState = { failedForText: null };

  static getDerivedStateFromError(): NoteMarkdownGuardState {
    return { failedForText: '__error__' };
  }

  static getDerivedStateFromProps(
    props: NoteMarkdownGuardProps,
    state: NoteMarkdownGuardState
  ): NoteMarkdownGuardState | null {
    if (
      state.failedForText !== null &&
      state.failedForText !== '__error__' &&
      state.failedForText !== props.fallbackText
    ) {
      return { failedForText: null };
    }
    return null;
  }

  componentDidCatch() {
    this.setState({ failedForText: this.props.fallbackText });
  }

  render() {
    if (this.state.failedForText !== null) {
      return <p className="whitespace-pre-wrap break-words">{this.props.fallbackText}</p>;
    }
    return this.props.children;
  }
}

const NOTE_REHYPE_PLUGINS = FOLIO_REHYPE_PLUGINS as unknown as Parameters<
  typeof ReactMarkdown
>[0]['rehypePlugins'];

function NoteMarkdownRenderer({
  content,
  className = '',
}: {
  content: string;
  className?: string;
}) {
  const normalized = useMemo(() => normalizeMathDelimiters(content), [content]);
  return (
    <div className={`chat-markdown ${className}`}>
      <NoteMarkdownGuard fallbackText={content}>
        <ReactMarkdown
          remarkPlugins={FOLIO_REMARK_PLUGINS}
          rehypePlugins={NOTE_REHYPE_PLUGINS}
          urlTransform={folioUrlTransform}
          components={FOLIO_MARKDOWN_COMPONENTS}
        >
          {normalized}
        </ReactMarkdown>
      </NoteMarkdownGuard>
    </div>
  );
}

function AutoResizeTextarea({
  value,
  onChange,
  onBlur,
  onKeyDown,
  placeholder,
  className = '',
  autoFocus = false,
  rows = 1,
  ariaLabel,
}: {
  value: string;
  onChange: (value: string) => void;
  onBlur?: () => void;
  onKeyDown?: (e: ReactKeyboardEvent<HTMLTextAreaElement>) => void;
  placeholder?: string;
  className?: string;
  autoFocus?: boolean;
  rows?: number;
  ariaLabel?: string;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);

  const syncHeight = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.max(el.scrollHeight, 24)}px`;
  }, []);

  useEffect(() => {
    syncHeight();
  }, [value, syncHeight]);

  useEffect(() => {
    if (autoFocus && ref.current) {
      const el = ref.current;
      el.focus();
      const len = el.value.length;
      el.setSelectionRange(len, len);
      syncHeight();
    }
  }, [autoFocus, syncHeight]);

  return (
    <textarea
      ref={ref}
      value={value}
      rows={rows}
      aria-label={ariaLabel}
      placeholder={placeholder}
      onChange={(e) => onChange(e.target.value)}
      onBlur={onBlur}
      onKeyDown={onKeyDown}
      className={`w-full resize-none overflow-hidden bg-transparent focus:outline-none ${className}`}
    />
  );
}

// ---------------------------------------------------------------------------
// Branch Label Resolution Helpers
// ---------------------------------------------------------------------------

function resolveBranchLabelForRoot(conv: Conversation, rootNode: ChatNode): string {
  if (rootNode.parentId === null) {
    return rootNode.branchLabel?.trim() || 'Hauptchat';
  }
  return (
    rootNode.branchLabel?.trim() ||
    (rootNode.sourceQuote ? deriveBranchLabel(rootNode.sourceQuote, 30) : '') ||
    deriveBranchLabel(rootNode.content, 30)
  );
}

function resolveBranchLabelForHighlight(conv: Conversation, hl: ChatNoteHighlight): string {
  const explicit = hl.sourceBranchLabel?.trim();
  if (explicit) return explicit;
  const branchRootId = findBranchRootForNode(conv, hl.nodeId);
  if (branchRootId && conv.nodes[branchRootId]) {
    return resolveBranchLabelForRoot(conv, conv.nodes[branchRootId]);
  }
  return 'Hauptchat';
}

function sanitizeFilename(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1F]+/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  return cleaned.slice(0, 64) || 'folio-notizen';
}

function findSplitHighlightMarks(container: HTMLElement, highlightId: string): HTMLElement[] {
  const seen = new Set<HTMLElement>();
  const matches: HTMLElement[] = [];

  for (const el of container.querySelectorAll<HTMLElement>('[data-folio-branch-mark="true"]')) {
    const directId = el.getAttribute('data-note-highlight-id');
    const allIds = el.getAttribute('data-branch-highlight-ids');
    const isMatch =
      directId === highlightId ||
      (typeof allIds === 'string' && allIds.split(',').includes(highlightId));
    if (isMatch && !seen.has(el)) {
      seen.add(el);
      matches.push(el);
    }
  }

  return matches;
}

// ---------------------------------------------------------------------------
// Main Component
// ---------------------------------------------------------------------------

export function NotesView({
  conversation,
  colorPrefs,
  isDarkMode,
  onChangeNotes,
  onSelectHighlightColor,
  onOpenInFullChat,
  focusHighlightId,
  onClearFocusHighlight,
  highlightVisibility,
  onBranchHighlightClick,
}: NotesViewProps) {
  const notes = useMemo<ConversationNotes>(
    () => conversation.notes ?? createEmptyNotes(conversation.title),
    [conversation.notes, conversation.title]
  );

  // Left sidebar state
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [selectedColors, setSelectedColors] = useState<Set<string>>(() => new Set());
  const [selectedBranchFilter, setSelectedBranchFilter] = useState<string>('__all__');

  // Document editing & interaction state
  const [editingThoughtId, setEditingThoughtId] = useState<string | null>(null);
  const [editingNoteHighlightId, setEditingNoteHighlightId] = useState<string | null>(null);
  const [emojiPickerHighlightId, setEmojiPickerHighlightId] = useState<string | null>(null);
  const [pulsingBlockId, setPulsingBlockId] = useState<string | null>(null);
  const [copiedFeedback, setCopiedFeedback] = useState(false);

  // Drag & Drop state
  const [draggedIndex, setDraggedIndex] = useState<number | null>(null);
  const [dropSlotIndex, setDropSlotIndex] = useState<number | null>(null);

  // Smart auto-append pill state
  const [showNewHighlightPill, setShowNewHighlightPill] = useState(false);
  const [latestHighlightBlockId, setLatestHighlightBlockId] = useState<string | null>(null);
  const prevHighlightCountRef = useRef<number>(notes.highlights.length);
  const docScrollRef = useRef<HTMLDivElement>(null);
  const blockElementRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const pulseTimerRef = useRef<number | null>(null);
  const copiedTimerRef = useRef<number | null>(null);
  const onClearFocusHighlightRef = useRef(onClearFocusHighlight);

  useEffect(() => {
    onClearFocusHighlightRef.current = onClearFocusHighlight;
  }, [onClearFocusHighlight]);

  // Right resizable Split-Chat pane state
  const [splitOpen, setSplitOpen] = useState(false);
  const [splitWidth, setSplitWidth] = useState(SPLIT_DEFAULT_WIDTH);
  const [isResizingSplit, setIsResizingSplit] = useState(false);
  const [selectedSplitBranchRootId, setSelectedSplitBranchRootId] = useState<string | null>(null);
  const [splitJumpRequest, setSplitJumpRequest] = useState<{
    nodeId: string;
    highlightId?: string;
    triggeredAt: number;
  } | null>(null);
  const [pulsingSplitNodeId, setPulsingSplitNodeId] = useState<string | null>(null);
  const splitMessageRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const splitPulseTimerRef = useRef<number | null>(null);

  // Cleanup timers
  useEffect(() => {
    return () => {
      if (pulseTimerRef.current !== null) window.clearTimeout(pulseTimerRef.current);
      if (splitPulseTimerRef.current !== null) window.clearTimeout(splitPulseTimerRef.current);
      if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
    };
  }, []);

  // Reset per-conversation transient state when switching conversations
  useEffect(() => {
    prevHighlightCountRef.current = notes.highlights.length;
    setShowNewHighlightPill(false);
    setLatestHighlightBlockId(null);
    setEditingThoughtId(null);
    setEditingNoteHighlightId(null);
    setEmojiPickerHighlightId(null);
    setPulsingBlockId(null);
    setPulsingSplitNodeId(null);
    setDraggedIndex(null);
    setDropSlotIndex(null);
    setSelectedColors(new Set());
    setSelectedBranchFilter('__all__');
    setSelectedSplitBranchRootId(conversation.rootIds[0] ?? null);
    setSplitJumpRequest(null);
  }, [conversation.id]);

  // Derived maps
  const highlightsById = useMemo(() => {
    const map = new Map<string, ChatNoteHighlight>();
    for (const hl of notes.highlights) {
      map.set(hl.id, hl);
    }
    return map;
  }, [notes.highlights]);

  const calloutBlockIdByHighlightId = useMemo(() => {
    const map = new Map<string, string>();
    for (const block of notes.blocks) {
      if (block.type === 'callout') {
        map.set(block.highlightId, block.id);
      }
    }
    return map;
  }, [notes.blocks]);

  // Quick colors + any colors already used in highlights
  const quickFiveColors = useMemo(() => getQuickFiveColors(colorPrefs), [colorPrefs]);

  const filterColorPalette = useMemo(() => {
    const seen = new Set<string>();
    const list: string[] = [];
    for (const hex of quickFiveColors) {
      const norm = normalizeHexColor(hex);
      if (!seen.has(norm)) {
        seen.add(norm);
        list.push(norm);
      }
    }
    for (const hl of notes.highlights) {
      const norm = normalizeHexColor(hl.color);
      if (!seen.has(norm)) {
        seen.add(norm);
        list.push(norm);
      }
    }
    return list;
  }, [quickFiveColors, notes.highlights]);

  // Branch filter options from highlights
  const highlightBranchLabels = useMemo(() => {
    const labels = new Set<string>();
    for (const hl of notes.highlights) {
      labels.add(resolveBranchLabelForHighlight(conversation, hl));
    }
    return Array.from(labels).sort((a, b) => a.localeCompare(b, 'de'));
  }, [notes.highlights, conversation]);

  const effectiveSelectedColors = useMemo(() => {
    if (selectedColors.size === 0) return selectedColors;
    const valid = new Set(filterColorPalette);
    const next = new Set<string>();
    for (const color of selectedColors) {
      if (valid.has(color)) next.add(color);
    }
    return next;
  }, [selectedColors, filterColorPalette]);

  const effectiveBranchFilter =
    selectedBranchFilter === '__all__' || highlightBranchLabels.includes(selectedBranchFilter)
      ? selectedBranchFilter
      : '__all__';

  // Filtered highlights for Zitate-Stream
  const filteredHighlights = useMemo(() => {
    return notes.highlights.filter((hl) => {
      if (
        effectiveSelectedColors.size > 0 &&
        !effectiveSelectedColors.has(normalizeHexColor(hl.color))
      ) {
        return false;
      }
      if (effectiveBranchFilter !== '__all__') {
        const label = resolveBranchLabelForHighlight(conversation, hl);
        if (label !== effectiveBranchFilter) return false;
      }
      return true;
    });
  }, [notes.highlights, effectiveSelectedColors, effectiveBranchFilter, conversation]);

  // All branch entry points in conversation for Split-Chat dropdown
  const branchEntries = useMemo(() => {
    const entries: Array<{ id: string; label: string; createdAt: number }> = [];
    for (const node of Object.values(conversation.nodes)) {
      if (isBranchEntryNode(conversation, node.id)) {
        entries.push({
          id: node.id,
          label: resolveBranchLabelForRoot(conversation, node),
          createdAt: node.createdAt,
        });
      }
    }
    entries.sort((a, b) => {
      const aIsRoot = conversation.nodes[a.id]?.parentId === null ? 0 : 1;
      const bIsRoot = conversation.nodes[b.id]?.parentId === null ? 0 : 1;
      if (aIsRoot !== bIsRoot) return aIsRoot - bIsRoot;
      return a.createdAt - b.createdAt;
    });
    return entries;
  }, [conversation]);

  const effectiveSplitBranchRootId = useMemo(() => {
    if (selectedSplitBranchRootId && conversation.nodes[selectedSplitBranchRootId]) {
      return selectedSplitBranchRootId;
    }
    return branchEntries[0]?.id ?? conversation.rootIds[0] ?? null;
  }, [selectedSplitBranchRootId, conversation, branchEntries]);

  const splitThread = useMemo(() => {
    if (!effectiveSplitBranchRootId) return [];
    return getLinearBranchThread(conversation, effectiveSplitBranchRootId);
  }, [conversation, effectiveSplitBranchRootId]);

  // Scroll & pulse a block inside the document
  const scrollToAndPulseBlock = useCallback((blockId: string) => {
    const el = blockElementRefs.current.get(blockId);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
    setPulsingBlockId(blockId);
    if (pulseTimerRef.current !== null) {
      window.clearTimeout(pulseTimerRef.current);
    }
    pulseTimerRef.current = window.setTimeout(() => {
      setPulsingBlockId((prev) => (prev === blockId ? null : prev));
    }, 1600);
  }, []);

  // Scroll & pulse a specific callout block when jumping from chat into Notes
  useEffect(() => {
    if (!focusHighlightId) return;
    const blockId = calloutBlockIdByHighlightId.get(focusHighlightId);
    if (blockId) {
      const raf = window.requestAnimationFrame(() => {
        scrollToAndPulseBlock(blockId);
        onClearFocusHighlightRef.current?.();
      });
      return () => window.cancelAnimationFrame(raf);
    }
    onClearFocusHighlightRef.current?.();
  }, [focusHighlightId, calloutBlockIdByHighlightId, scrollToAndPulseBlock]);

  // Smart Auto-Append UX: detect new highlights appended while user is scrolled up
  useEffect(() => {
    const prevCount = prevHighlightCountRef.current;
    const currCount = notes.highlights.length;
    prevHighlightCountRef.current = currCount;

    if (currCount > prevCount) {
      const newest = notes.highlights[currCount - 1];
      const newestBlockId = newest ? calloutBlockIdByHighlightId.get(newest.id) ?? null : null;
      setLatestHighlightBlockId(newestBlockId);

      const scroller = docScrollRef.current;
      if (scroller) {
        const distanceFromBottom =
          scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
        if (distanceFromBottom > 140) {
          setShowNewHighlightPill(true);
        }
      }
    }
  }, [notes.highlights, calloutBlockIdByHighlightId]);

  const handleDocScroll = useCallback(() => {
    if (!showNewHighlightPill) return;
    const scroller = docScrollRef.current;
    if (!scroller) return;
    const distanceFromBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
    if (distanceFromBottom <= 80) {
      setShowNewHighlightPill(false);
    }
  }, [showNewHighlightPill]);

  // Scroll & pulse exact highlighted text passage (or fallback message) inside Split-Chat pane
  useEffect(() => {
    if (!splitOpen || !splitJumpRequest) return;
    const { nodeId, highlightId } = splitJumpRequest;
    let pulsedMarkEls: HTMLElement[] = [];

    const raf = window.requestAnimationFrame(() => {
      const messageEl = splitMessageRefs.current.get(nodeId);
      if (!messageEl) return;

      if (splitPulseTimerRef.current !== null) {
        window.clearTimeout(splitPulseTimerRef.current);
        splitPulseTimerRef.current = null;
      }

      const markEls = highlightId ? findSplitHighlightMarks(messageEl, highlightId) : [];
      if (markEls.length > 0) {
        setPulsingSplitNodeId(null);
        markEls[0].scrollIntoView({ behavior: 'smooth', block: 'center' });
        for (const el of markEls) {
          el.classList.remove('folio-highlight-pulse');
          void el.offsetWidth;
          el.classList.add('folio-highlight-pulse');
        }
        pulsedMarkEls = markEls;
        splitPulseTimerRef.current = window.setTimeout(() => {
          for (const el of markEls) {
            el.classList.remove('folio-highlight-pulse');
          }
          pulsedMarkEls = [];
          splitPulseTimerRef.current = null;
        }, 1600);
        return;
      }

      messageEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
      setPulsingSplitNodeId(nodeId);
      splitPulseTimerRef.current = window.setTimeout(() => {
        setPulsingSplitNodeId((prev) => (prev === nodeId ? null : prev));
        splitPulseTimerRef.current = null;
      }, 1800);
    });

    return () => {
      window.cancelAnimationFrame(raf);
      if (splitPulseTimerRef.current !== null) {
        window.clearTimeout(splitPulseTimerRef.current);
        splitPulseTimerRef.current = null;
      }
      for (const el of pulsedMarkEls) {
        el.classList.remove('folio-highlight-pulse');
      }
    };
  }, [splitOpen, splitJumpRequest, effectiveSplitBranchRootId]);

  // Split-Chat resize drag handler
  useEffect(() => {
    if (!isResizingSplit) return;
    const handleMouseMove = (e: MouseEvent) => {
      const viewportMax = Math.max(SPLIT_MIN_WIDTH, window.innerWidth - 360);
      const maxAllowed = Math.min(SPLIT_MAX_WIDTH, viewportMax);
      const nextWidth = Math.max(SPLIT_MIN_WIDTH, Math.min(maxAllowed, window.innerWidth - e.clientX));
      setSplitWidth(nextWidth);
    };
    const handleMouseUp = () => {
      setIsResizingSplit(false);
    };
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);
    window.addEventListener('blur', handleMouseUp);
    return () => {
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
      window.removeEventListener('blur', handleMouseUp);
    };
  }, [isResizingSplit]);

  // ---------------------------------------------------------------------------
  // Actions
  // ---------------------------------------------------------------------------

  const handleToggleColorFilter = (hex: string) => {
    const norm = normalizeHexColor(hex);
    setSelectedColors((prev) => {
      const next = new Set(prev);
      if (next.has(norm)) {
        next.delete(norm);
      } else {
        next.add(norm);
      }
      return next;
    });
  };

  const triggerCopiedFeedback = () => {
    setCopiedFeedback(true);
    if (copiedTimerRef.current !== null) {
      window.clearTimeout(copiedTimerRef.current);
    }
    copiedTimerRef.current = window.setTimeout(() => {
      setCopiedFeedback(false);
      copiedTimerRef.current = null;
    }, 1800);
  };

  const handleCopyMarkdown = async () => {
    const md = compileNotesDocumentToMarkdown(notes, conversation.title);
    try {
      await navigator.clipboard.writeText(md);
      triggerCopiedFeedback();
    } catch {
      // Fallback textarea copy
      const ta = document.createElement('textarea');
      ta.value = md;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try {
        const ok = document.execCommand('copy');
        if (ok) {
          triggerCopiedFeedback();
        }
      } finally {
        document.body.removeChild(ta);
      }
    }
  };

  const handleExportMarkdown = () => {
    const md = compileNotesDocumentToMarkdown(notes, conversation.title);
    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${sanitizeFilename(notes.docTitle.trim() || conversation.title)}.md`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleInsertThoughtAt = (index: number) => {
    const result = insertThoughtBlockAt(notes, index, '');
    onChangeNotes(result.notes);
    setEditingThoughtId(result.blockId);
  };

  const handleUpdateThought = (blockId: string, content: string) => {
    onChangeNotes(updateThoughtBlock(notes, blockId, content));
  };

  const handleDeleteBlock = (block: NoteDocumentBlock) => {
    if (block.type === 'thought') {
      if (editingThoughtId === block.id) setEditingThoughtId(null);
      onChangeNotes(deleteThoughtBlock(notes, block.id));
    } else {
      if (editingNoteHighlightId === block.highlightId) setEditingNoteHighlightId(null);
      if (emojiPickerHighlightId === block.highlightId) setEmojiPickerHighlightId(null);
      onChangeNotes(removeHighlightBlockFromDoc(notes, block.id));
    }
  };

  const handleMoveBlock = (index: number, direction: 'up' | 'down') => {
    onChangeNotes(moveNoteBlock(notes, index, direction));
  };

  const handleRestoreHighlight = (highlightId: string) => {
    const nextNotes = restoreHighlightToDoc(notes, highlightId);
    onChangeNotes(nextNotes);
    const restoredBlock = nextNotes.blocks.find(
      (b) => b.type === 'callout' && b.highlightId === highlightId
    );
    if (restoredBlock) {
      window.requestAnimationFrame(() => {
        scrollToAndPulseBlock(restoredBlock.id);
      });
    }
  };

  const handleBackLinkClick = (hl: ChatNoteHighlight) => {
    if (hl.orphaned) return;
    if (window.innerWidth < SPLIT_VIEWPORT_BREAKPOINT) {
      onOpenInFullChat(hl.nodeId, hl.id);
      return;
    }
    const branchRootId = findBranchRootForNode(conversation, hl.nodeId);
    if (branchRootId) {
      setSelectedSplitBranchRootId(branchRootId);
    }
    setSplitJumpRequest({
      nodeId: hl.nodeId,
      highlightId: hl.id,
      triggeredAt: Date.now(),
    });
    setSplitOpen(true);
  };

  // Drag & Drop handlers
  const handleDragStart = (index: number, e: ReactDragEvent<HTMLElement>) => {
    setDraggedIndex(index);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', String(index));
  };

  const handleDragEnd = () => {
    setDraggedIndex(null);
    setDropSlotIndex(null);
  };

  const handleSlotDragOver = (slotIndex: number, e: ReactDragEvent<HTMLDivElement>) => {
    if (draggedIndex === null) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    if (dropSlotIndex !== slotIndex) {
      setDropSlotIndex(slotIndex);
    }
  };

  const handleSlotDrop = (slotIndex: number, e: ReactDragEvent<HTMLDivElement>) => {
    e.preventDefault();
    if (draggedIndex === null) return;
    const fromIndex = draggedIndex;
    const toIndex = fromIndex < slotIndex ? slotIndex - 1 : slotIndex;
    setDraggedIndex(null);
    setDropSlotIndex(null);
    if (fromIndex !== toIndex && toIndex >= 0 && toIndex < notes.blocks.length) {
      onChangeNotes(reorderNoteBlock(notes, fromIndex, toIndex));
    }
  };

  const handleBlockDragOver = (blockIndex: number, e: ReactDragEvent<HTMLDivElement>) => {
    if (draggedIndex === null) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    const rect = e.currentTarget.getBoundingClientRect();
    const isUpperHalf = e.clientY < rect.top + rect.height / 2;
    const targetSlot = isUpperHalf ? blockIndex : blockIndex + 1;
    if (dropSlotIndex !== targetSlot) {
      setDropSlotIndex(targetSlot);
    }
  };

  const handleBlockDrop = (blockIndex: number, e: ReactDragEvent<HTMLDivElement>) => {
    e.preventDefault();
    if (draggedIndex === null) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const isUpperHalf = e.clientY < rect.top + rect.height / 2;
    const targetSlot = isUpperHalf ? blockIndex : blockIndex + 1;
    const fromIndex = draggedIndex;
    const toIndex = fromIndex < targetSlot ? targetSlot - 1 : targetSlot;
    setDraggedIndex(null);
    setDropSlotIndex(null);
    if (fromIndex !== toIndex && toIndex >= 0 && toIndex < notes.blocks.length) {
      onChangeNotes(reorderNoteBlock(notes, fromIndex, toIndex));
    }
  };

  const isMarkdownInteractiveTarget = (e: ReactMouseEvent<HTMLElement>): boolean => {
    const target = e.target as HTMLElement | null;
    if (!target) return false;
    return Boolean(target.closest('a, button, input, summary'));
  };

  const highlightCountLabel =
    notes.highlights.length === 1
      ? '1 Markierung'
      : `${notes.highlights.length} Markierungen`;

  return (
    <div className="flex h-full w-full min-h-0 overflow-hidden bg-slate-50/70 dark:bg-[#0d111a] text-slate-900 dark:text-slate-100">
      {/* =================================================================== */}
      {/* A) Left Collapsible Sidebar — Zitate-Stream                         */}
      {/* =================================================================== */}
      {sidebarOpen ? (
        <aside className="flex w-72 lg:w-80 shrink-0 flex-col border-r border-slate-200/85 dark:border-slate-800/90 bg-white/90 dark:bg-[#111723]">
          {/* Sidebar header */}
          <div className="flex items-center justify-between gap-2 border-b border-slate-200/80 dark:border-slate-800/80 px-3.5 py-2.5">
            <div className="flex items-center gap-2 min-w-0">
              <BookOpen
                className="h-4 w-4 text-blue-600 dark:text-blue-400 shrink-0"
                aria-hidden="true"
              />
              <span className="truncate text-xs font-semibold tracking-tight text-slate-800 dark:text-slate-100">
                Zitate-Stream
              </span>
              <span className="rounded-full bg-slate-100 dark:bg-slate-800 px-2 py-0.5 text-[11px] font-medium tabular-nums text-slate-600 dark:text-slate-300">
                {filteredHighlights.length} / {notes.highlights.length}
              </span>
            </div>
            <button
              type="button"
              onClick={() => setSidebarOpen(false)}
              title="Zitate-Stream einklappen"
              aria-label="Zitate-Stream einklappen"
              className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600 dark:hover:bg-slate-800 dark:hover:text-slate-200 transition-colors cursor-pointer"
            >
              <PanelLeftClose className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>

          {/* Filter controls */}
          <div className="space-y-2.5 border-b border-slate-200/75 dark:border-slate-800/75 px-3.5 py-2.5">
            {/* Color filter pills */}
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setSelectedColors(new Set())}
                className={`rounded-full px-2 py-0.5 text-[11px] font-medium transition-colors cursor-pointer ${
                  effectiveSelectedColors.size === 0
                    ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700'
                }`}
              >
                Alle
              </button>
              {filterColorPalette.map((hex) => {
                const isActive = effectiveSelectedColors.has(hex);
                return (
                  <button
                    key={hex}
                    type="button"
                    onClick={() => handleToggleColorFilter(hex)}
                    title={`Farbe ${hex} filtern`}
                    aria-label={`Farbe ${hex} filtern`}
                    aria-pressed={isActive}
                    className={`h-5 w-5 rounded-full border transition-transform cursor-pointer ${
                      isActive
                        ? 'scale-110 ring-2 ring-blue-500 ring-offset-1 ring-offset-white dark:ring-offset-[#111723] border-slate-400 dark:border-slate-300'
                        : 'border-slate-300/90 dark:border-slate-600 hover:scale-105'
                    }`}
                    style={{ backgroundColor: hex }}
                  />
                );
              })}
            </div>

            {/* Branch filter dropdown */}
            {highlightBranchLabels.length > 0 && (
              <div className="flex items-center gap-1.5">
                <GitBranch
                  className="h-3.5 w-3.5 shrink-0 text-slate-400"
                  aria-hidden="true"
                />
                <select
                  value={effectiveBranchFilter}
                  onChange={(e) => setSelectedBranchFilter(e.target.value)}
                  aria-label="Nach Branch filtern"
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700/90 bg-slate-50 dark:bg-slate-900/70 px-2 py-1 text-xs text-slate-700 dark:text-slate-200 focus:border-blue-500 focus:outline-none cursor-pointer"
                >
                  <option value="__all__">Alle Branches</option>
                  {highlightBranchLabels.map((label) => (
                    <option key={label} value={label}>
                      {label}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>

          {/* Quote cards list */}
          <div className="flex-1 overflow-y-auto p-2.5 space-y-2">
            {notes.highlights.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-200 dark:border-slate-800 px-3.5 py-6 text-center">
                <StickyNote
                  className="mx-auto mb-2 h-5 w-5 text-slate-300 dark:text-slate-600"
                  aria-hidden="true"
                />
                <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                  Noch keine Markierungen
                </p>
                <p className="mt-1 text-[11px] leading-relaxed text-slate-400 dark:text-slate-500">
                  Markiere Text in einer Chat-Antwort und klicke auf „Markieren“, um Zitate hier zu
                  sammeln.
                </p>
              </div>
            ) : filteredHighlights.length === 0 ? (
              <div className="py-6 text-center text-xs text-slate-400 dark:text-slate-500">
                Keine Zitate für diesen Filter.
              </div>
            ) : (
              filteredHighlights.map((hl) => {
                const vars = getNoteHighlightCssVars(hl.color, isDarkMode);
                const calloutBlockId = calloutBlockIdByHighlightId.get(hl.id);
                const isInDoc = Boolean(calloutBlockId);
                const branchLabel = resolveBranchLabelForHighlight(conversation, hl);
                const customTitle = hl.title?.trim() ?? '';
                const hasTitle = customTitle.length > 0;
                const hasNote = hl.note.trim().length > 0;

                return (
                  <div
                    key={hl.id}
                    role={isInDoc ? 'button' : undefined}
                    tabIndex={isInDoc ? 0 : undefined}
                    onClick={() => {
                      if (calloutBlockId) {
                        scrollToAndPulseBlock(calloutBlockId);
                      }
                    }}
                    onKeyDown={(e) => {
                      if (e.target !== e.currentTarget) return;
                      if (calloutBlockId && (e.key === 'Enter' || e.key === ' ')) {
                        e.preventDefault();
                        scrollToAndPulseBlock(calloutBlockId);
                      }
                    }}
                    style={
                      {
                        ...vars,
                        borderLeftColor: 'var(--note-hl-accent)',
                        backgroundImage:
                          'linear-gradient(90deg, var(--note-hl-bg) 0%, transparent 78%)',
                      } as CSSProperties
                    }
                    className={`group relative rounded-xl border border-slate-200/85 dark:border-slate-800 border-l-[3.5px] bg-white dark:bg-[#161d2b] p-2.5 transition-all ${
                      isInDoc
                        ? 'cursor-pointer hover:border-slate-300 dark:hover:border-slate-700 hover:shadow-sm'
                        : 'opacity-85'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span
                          className="inline-flex h-5 w-5 items-center justify-center rounded-md border text-xs leading-none shrink-0"
                          style={{
                            backgroundColor: isDarkMode
                              ? 'var(--note-hl-bg-hover)'
                              : 'var(--note-hl-solid)',
                            borderColor: 'var(--note-hl-border)',
                          }}
                          aria-hidden="true"
                        >
                          {hl.emoji || getDefaultEmojiForColor(hl.color)}
                        </span>
                        <span
                          className={`truncate text-[11px] ${
                            hasTitle
                              ? 'font-semibold text-slate-800 dark:text-slate-100'
                              : 'font-medium text-slate-500 dark:text-slate-400'
                          }`}
                        >
                          {hasTitle ? customTitle : branchLabel}
                        </span>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        {hasNote && (
                          <span
                            title="Enthält eigene Notiz"
                            className="inline-flex items-center gap-0.5 rounded bg-slate-100/90 dark:bg-slate-800 px-1.5 py-0.5 text-[10px] font-medium text-slate-500 dark:text-slate-400"
                          >
                            <StickyNote className="h-2.5 w-2.5" aria-hidden="true" />
                          </span>
                        )}
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            if (editingNoteHighlightId === hl.id) setEditingNoteHighlightId(null);
                            if (emojiPickerHighlightId === hl.id) setEmojiPickerHighlightId(null);
                            onChangeNotes(deleteNoteHighlight(notes, hl.id));
                          }}
                          title="Markierung dauerhaft löschen"
                          aria-label="Markierung dauerhaft löschen"
                          className="rounded p-0.5 text-slate-400 opacity-0 group-hover:opacity-100 focus:opacity-100 hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950/40 dark:hover:text-red-400 transition-all cursor-pointer"
                        >
                          <Trash2 className="h-3 w-3" aria-hidden="true" />
                        </button>
                        <span
                          aria-hidden="true"
                          className="h-2 w-2 rounded-full border shrink-0"
                          style={{
                            backgroundColor: 'var(--note-hl-solid)',
                            borderColor: 'var(--note-hl-accent)',
                          }}
                        />
                      </div>
                    </div>

                    <p className="mt-1.5 line-clamp-2 text-xs leading-relaxed text-slate-700 dark:text-slate-200">
                      {hl.quote}
                    </p>

                    {(!isInDoc || hl.orphaned) && (
                      <div className="mt-2 flex flex-wrap items-center justify-between gap-1.5">
                        {!isInDoc && (
                          <span className="inline-flex items-center rounded-full bg-slate-100 dark:bg-slate-800 px-2 py-0.5 text-[10px] font-medium text-slate-500 dark:text-slate-400">
                            Nicht im Dokument
                          </span>
                        )}
                        {hl.orphaned && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 dark:bg-amber-950/50 px-2 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-300">
                            <AlertTriangle className="h-2.5 w-2.5" aria-hidden="true" />
                            Quelle gelöscht
                          </span>
                        )}
                        {!isInDoc && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleRestoreHighlight(hl.id);
                            }}
                            className="inline-flex items-center gap-1 rounded-lg bg-blue-50 dark:bg-blue-500/15 px-2 py-0.5 text-[11px] font-medium text-blue-700 dark:text-blue-300 hover:bg-blue-100 dark:hover:bg-blue-500/25 transition-colors cursor-pointer"
                          >
                            <Plus className="h-3 w-3" aria-hidden="true" />
                            Einfügen
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </aside>
      ) : (
        <div className="flex w-10 shrink-0 flex-col items-center border-r border-slate-200/85 dark:border-slate-800/90 bg-white/80 dark:bg-[#111723] py-2.5">
          <button
            type="button"
            onClick={() => setSidebarOpen(true)}
            title="Zitate-Stream öffnen"
            aria-label="Zitate-Stream öffnen"
            className="flex h-7 w-7 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-800 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100 transition-colors cursor-pointer"
          >
            <PanelLeftOpen className="h-4 w-4" aria-hidden="true" />
          </button>
          <span
            title={`${notes.highlights.length} Markierungen`}
            className="mt-2 rounded-full bg-slate-100 dark:bg-slate-800 px-1.5 py-0.5 text-[10px] font-semibold tabular-nums text-slate-500 dark:text-slate-400"
          >
            {notes.highlights.length}
          </span>
        </div>
      )}

      {/* =================================================================== */}
      {/* B) Main Area — Infinite Continuous Block Document                   */}
      {/* =================================================================== */}
      <main className="relative flex min-w-0 flex-1 flex-col">
        {/* Document Meta Bar */}
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200/80 dark:border-slate-800/85 bg-white/80 dark:bg-[#111723]/90 backdrop-blur-sm px-4 sm:px-6 py-2.5">
          <div className="flex items-center gap-2.5 text-xs text-slate-500 dark:text-slate-400">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-slate-100 dark:bg-slate-800/90 px-2.5 py-0.5 font-medium text-slate-700 dark:text-slate-200">
              <FileText className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" aria-hidden="true" />
              Endlos-Dokument
            </span>
            <span className="tabular-nums">{highlightCountLabel}</span>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={handleCopyMarkdown}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200/90 dark:border-slate-700/90 bg-white dark:bg-slate-900/70 px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors cursor-pointer"
            >
              {copiedFeedback ? (
                <>
                  <Check className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                  <span className="text-emerald-700 dark:text-emerald-300">Kopiert ✓</span>
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
                  <span>Markdown kopieren</span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={handleExportMarkdown}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200/90 dark:border-slate-700/90 bg-white dark:bg-slate-900/70 px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors cursor-pointer"
            >
              <Download className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
              <span>Als .md exportieren</span>
            </button>

            <button
              type="button"
              onClick={() => setSplitOpen((prev) => !prev)}
              title={splitOpen ? 'Split-Chat schließen' : 'Split-Chat einblenden'}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                splitOpen
                  ? 'border-blue-300 dark:border-blue-500/50 bg-blue-50 dark:bg-blue-500/15 text-blue-700 dark:text-blue-300'
                  : 'border-slate-200/90 dark:border-slate-700/90 bg-white dark:bg-slate-900/70 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
              }`}
            >
              {splitOpen ? (
                <PanelRightClose className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <PanelRightOpen className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span className="hidden sm:inline">Split-Chat</span>
            </button>
          </div>
        </header>

        {/* Scrollable Document Canvas */}
        <div
          ref={docScrollRef}
          onScroll={handleDocScroll}
          className="flex-1 overflow-y-auto px-4 sm:px-8 lg:px-12 py-8"
        >
          <div className="mx-auto w-full max-w-3xl pb-24">
            {/* Editable Document Title */}
            <div className="mb-6">
              <AutoResizeTextarea
                value={notes.docTitle}
                onChange={(nextTitle) =>
                  onChangeNotes({ ...notes, docTitle: nextTitle.replace(/[\r\n]+/g, ' ') })
                }
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === 'Escape') {
                    e.preventDefault();
                    e.stopPropagation();
                    e.currentTarget.blur();
                  }
                }}
                placeholder="Titel des Notiz-Dokuments…"
                ariaLabel="Dokumenttitel"
                className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-slate-50 placeholder:text-slate-300 dark:placeholder:text-slate-600 leading-tight"
              />
            </div>

            {/* Leading inserter / dropzone (slot 0) */}
            <BlockInserterSlot
              slotIndex={0}
              isDragging={draggedIndex !== null}
              isActiveDrop={dropSlotIndex === 0}
              onInsert={() => handleInsertThoughtAt(0)}
              onDragOver={(e) => handleSlotDragOver(0, e)}
              onDrop={(e) => handleSlotDrop(0, e)}
            />

            {/* Blocks list */}
            {notes.blocks.map((block, index) => {
              const isDraggingThis = draggedIndex === index;
              const isPulsing = pulsingBlockId === block.id;

              return (
                <div key={block.id}>
                  <div
                    ref={(el) => {
                      if (el) {
                        blockElementRefs.current.set(block.id, el);
                      } else {
                        blockElementRefs.current.delete(block.id);
                      }
                    }}
                    onDragOver={(e) => handleBlockDragOver(index, e)}
                    onDrop={(e) => handleBlockDrop(index, e)}
                    className={`group/block relative flex items-start gap-1.5 rounded-xl transition-all duration-200 ${
                      isDraggingThis ? 'opacity-45 scale-[0.99]' : ''
                    } ${
                      isPulsing
                        ? 'ring-2 ring-blue-500/80 ring-offset-2 ring-offset-slate-50 dark:ring-offset-[#0d111a]'
                        : ''
                    }`}
                  >
                    {/* Left Drag Handle */}
                    <div
                      draggable
                      onDragStart={(e) => handleDragStart(index, e)}
                      onDragEnd={handleDragEnd}
                      title="Zum Verschieben ziehen"
                      aria-label="Block verschieben"
                      className="mt-2.5 flex h-6 w-5 shrink-0 cursor-grab active:cursor-grabbing items-center justify-center rounded text-slate-300 dark:text-slate-600 opacity-0 group-hover/block:opacity-100 focus:opacity-100 hover:bg-slate-200/70 hover:text-slate-500 dark:hover:bg-slate-800 dark:hover:text-slate-300 transition-opacity"
                    >
                      <GripVertical className="h-3.5 w-3.5" aria-hidden="true" />
                    </div>

                    {/* Block Body */}
                    <div className="min-w-0 flex-1">
                      {block.type === 'thought' ? (
                        <ThoughtBlockCard
                          block={block}
                          isEditing={editingThoughtId === block.id}
                          onStartEdit={() => setEditingThoughtId(block.id)}
                          onFinishEdit={() =>
                            setEditingThoughtId((prev) => (prev === block.id ? null : prev))
                          }
                          onChangeContent={(val) => handleUpdateThought(block.id, val)}
                          isInteractiveClick={isMarkdownInteractiveTarget}
                        />
                      ) : (
                        <CalloutBlockCard
                          blockId={block.id}
                          highlight={highlightsById.get(block.highlightId)}
                          conversation={conversation}
                          quickColors={quickFiveColors}
                          isDarkMode={isDarkMode}
                          isEditingNote={editingNoteHighlightId === block.highlightId}
                          isEmojiPickerOpen={emojiPickerHighlightId === block.highlightId}
                          onToggleEmojiPicker={() =>
                            setEmojiPickerHighlightId((prev) =>
                              prev === block.highlightId ? null : block.highlightId
                            )
                          }
                          onCloseEmojiPicker={() => setEmojiPickerHighlightId(null)}
                          onSelectEmoji={(emoji) =>
                            onChangeNotes(updateNoteHighlight(notes, block.highlightId, { emoji }))
                          }
                          onSelectColor={(hex) => {
                            onChangeNotes(
                              updateNoteHighlight(notes, block.highlightId, { color: hex })
                            );
                            onSelectHighlightColor?.(hex);
                          }}
                          onStartEditNote={() => setEditingNoteHighlightId(block.highlightId)}
                          onFinishEditNote={() =>
                            setEditingNoteHighlightId((prev) =>
                              prev === block.highlightId ? null : prev
                            )
                          }
                          onChangeTitle={(title) =>
                            onChangeNotes(updateNoteHighlight(notes, block.highlightId, { title }))
                          }
                          onChangeNote={(note) =>
                            onChangeNotes(updateNoteHighlight(notes, block.highlightId, { note }))
                          }
                          onBackLinkClick={handleBackLinkClick}
                          isInteractiveClick={isMarkdownInteractiveTarget}
                        />
                      )}
                    </div>

                    {/* Right Block Action Controls (↑ ↓ ×) */}
                    <div className="mt-2 flex shrink-0 items-center gap-0.5 opacity-0 group-hover/block:opacity-100 focus-within:opacity-100 transition-opacity">
                      <button
                        type="button"
                        disabled={index === 0}
                        onClick={() => handleMoveBlock(index, 'up')}
                        title="Nach oben verschieben"
                        aria-label="Block nach oben verschieben"
                        className="flex h-6 w-6 items-center justify-center rounded-md text-slate-400 hover:bg-slate-200/75 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200 disabled:opacity-30 disabled:pointer-events-none cursor-pointer"
                      >
                        <ArrowUp className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        disabled={index === notes.blocks.length - 1}
                        onClick={() => handleMoveBlock(index, 'down')}
                        title="Nach unten verschieben"
                        aria-label="Block nach unten verschieben"
                        className="flex h-6 w-6 items-center justify-center rounded-md text-slate-400 hover:bg-slate-200/75 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200 disabled:opacity-30 disabled:pointer-events-none cursor-pointer"
                      >
                        <ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteBlock(block)}
                        title={
                          block.type === 'callout'
                            ? 'Aus Dokument entfernen, bleibt im Zitate-Stream'
                            : 'Gedanken-Block löschen'
                        }
                        aria-label={
                          block.type === 'callout'
                            ? 'Aus Dokument entfernen'
                            : 'Gedanken-Block löschen'
                        }
                        className="flex h-6 w-6 items-center justify-center rounded-md text-slate-400 hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950/40 dark:hover:text-red-400 cursor-pointer"
                      >
                        <X className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  </div>

                  {/* Inserter / dropzone after this block */}
                  <BlockInserterSlot
                    slotIndex={index + 1}
                    isDragging={draggedIndex !== null}
                    isActiveDrop={dropSlotIndex === index + 1}
                    onInsert={() => handleInsertThoughtAt(index + 1)}
                    onDragOver={(e) => handleSlotDragOver(index + 1, e)}
                    onDrop={(e) => handleSlotDrop(index + 1, e)}
                  />
                </div>
              );
            })}

            {/* Bottom free click area to append a new Thought block */}
            <button
              type="button"
              onClick={() => handleInsertThoughtAt(notes.blocks.length)}
              className="mt-3 flex w-full items-center gap-2 rounded-xl border border-dashed border-transparent px-7 py-5 text-left text-sm text-slate-400 dark:text-slate-500 hover:border-slate-300/80 dark:hover:border-slate-700/80 hover:bg-white/60 dark:hover:bg-slate-900/40 hover:text-slate-600 dark:hover:text-slate-300 transition-all cursor-text"
            >
              <Plus className="h-4 w-4 shrink-0 opacity-70" aria-hidden="true" />
              <span>Hier klicken, um unten einen eigenen Gedanken hinzuzufügen…</span>
            </button>
          </div>
        </div>

        {/* Smart Auto-Append Floating Pill */}
        {showNewHighlightPill && (
          <div className="pointer-events-none absolute bottom-5 inset-x-0 flex justify-center z-20">
            <button
              type="button"
              onClick={() => {
                setShowNewHighlightPill(false);
                if (latestHighlightBlockId) {
                  scrollToAndPulseBlock(latestHighlightBlockId);
                } else if (docScrollRef.current) {
                  docScrollRef.current.scrollTo({
                    top: docScrollRef.current.scrollHeight,
                    behavior: 'smooth',
                  });
                }
              }}
              className="pointer-events-auto inline-flex items-center gap-1.5 rounded-full bg-blue-600 hover:bg-blue-700 text-white px-4 py-2 text-xs font-medium shadow-lg shadow-blue-600/25 transition-all cursor-pointer"
            >
              <span>Neue Markierung unten hinzugefügt</span>
              <span aria-hidden="true">↓</span>
            </button>
          </div>
        )}
      </main>

      {/* =================================================================== */}
      {/* C) Right Resizable Split-Chat Pane                                  */}
      {/* =================================================================== */}
      {splitOpen && (
        <aside
          style={{ width: `${splitWidth}px`, maxWidth: 'calc(100vw - 320px)' }}
          className="relative flex shrink-0 flex-col border-l border-slate-200/90 dark:border-slate-800 bg-white dark:bg-[#111723]"
        >
          {/* Left draggable resizer grip */}
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="Split-Chat Breite anpassen"
            title="Ziehen zum Anpassen · Doppelklick für Standardbreite (420px)"
            onMouseDown={(e) => {
              e.preventDefault();
              setIsResizingSplit(true);
            }}
            onDoubleClick={() => setSplitWidth(SPLIT_DEFAULT_WIDTH)}
            className={`absolute inset-y-0 -left-1 z-30 w-2 cursor-col-resize transition-colors ${
              isResizingSplit
                ? 'bg-blue-500/50'
                : 'hover:bg-blue-500/30'
            }`}
          />

          {/* Split-Chat Header */}
          <div className="flex items-center justify-between gap-2 border-b border-slate-200/80 dark:border-slate-800/85 px-3 py-2.5">
            <div className="flex min-w-0 flex-1 items-center gap-1.5">
              <MessageSquare
                className="h-3.5 w-3.5 shrink-0 text-blue-600 dark:text-blue-400"
                aria-hidden="true"
              />
              <select
                value={effectiveSplitBranchRootId ?? ''}
                onChange={(e) => {
                  setSelectedSplitBranchRootId(e.target.value || null);
                  setSplitJumpRequest(null);
                }}
                aria-label="Branch im Split-Chat auswählen"
                className="min-w-0 flex-1 truncate rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900/70 px-2 py-1 text-xs font-medium text-slate-700 dark:text-slate-200 focus:border-blue-500 focus:outline-none cursor-pointer"
              >
                {branchEntries.map((entry) => (
                  <option key={entry.id} value={entry.id}>
                    {entry.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={() => {
                  const targetId =
                    splitJumpRequest?.nodeId ??
                    splitThread[splitThread.length - 1]?.id ??
                    effectiveSplitBranchRootId;
                  if (targetId) {
                    onOpenInFullChat(targetId, splitJumpRequest?.highlightId);
                  }
                }}
                title="Im Vollbild-Chat öffnen"
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200/90 dark:border-slate-700 px-2 py-1 text-[11px] font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
              >
                <span>Vollbild</span>
                <ExternalLink className="h-3 w-3" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => setSplitOpen(false)}
                title="Split-Chat schließen"
                aria-label="Split-Chat schließen"
                className="flex h-7 w-7 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200 transition-colors cursor-pointer"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          </div>

          {/* Split-Chat Messages */}
          <div className="flex-1 overflow-y-auto px-3.5 py-4 space-y-4">
            {splitThread.length === 0 ? (
              <div className="py-12 text-center text-xs text-slate-400 dark:text-slate-500">
                Keine Nachrichten in diesem Branch vorhanden.
              </div>
            ) : (
              splitThread.map((node) => {
                const isTarget = pulsingSplitNodeId === node.id;
                const isModel = node.role === 'model';
                let nodeHighlights: TextBranchHighlight[] | undefined;
                if (isModel) {
                  const baseHighlights =
                    highlightVisibility?.enabled !== false
                      ? buildNodeTextBranchHighlights(conversation, node.id, {
                          visibility: highlightVisibility,
                          noteHighlights: notes.highlights,
                        })
                      : [];
                  const targetedHlId =
                    splitJumpRequest?.nodeId === node.id ? splitJumpRequest.highlightId : undefined;
                  if (
                    targetedHlId &&
                    !baseHighlights.some(
                      (h) =>
                        h.kind === 'note' &&
                        (h.noteHighlightId === targetedHlId || h.id === targetedHlId)
                    )
                  ) {
                    const targetHl = highlightsById.get(targetedHlId);
                    const quote = targetHl?.quote?.trim();
                    if (targetHl && quote) {
                      baseHighlights.push({
                        id: targetHl.id,
                        kind: 'note',
                        quote,
                        label: targetHl.note?.trim() || deriveBranchLabel(quote, 34),
                        noteHighlightId: targetHl.id,
                        noteComment: targetHl.note,
                        noteEmoji: targetHl.emoji,
                        color: targetHl.color,
                        anchor: targetHl.anchor,
                      });
                    }
                  }
                  nodeHighlights = baseHighlights.length > 0 ? baseHighlights : undefined;
                }

                return (
                  <div
                    key={node.id}
                    ref={(el) => {
                      if (el) {
                        splitMessageRefs.current.set(node.id, el);
                      } else {
                        splitMessageRefs.current.delete(node.id);
                      }
                    }}
                    className={`rounded-xl border p-3 transition-all duration-300 ${
                      isModel
                        ? 'border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-[#161d2b]'
                        : 'border-blue-200/70 dark:border-blue-900/50 bg-blue-50/60 dark:bg-blue-950/25'
                    } ${
                      isTarget
                        ? 'ring-2 ring-blue-500 shadow-md shadow-blue-500/15'
                        : ''
                    }`}
                  >
                    <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-medium text-slate-500 dark:text-slate-400">
                      {isModel ? (
                        <>
                          <Sparkles
                            className="h-3 w-3 text-blue-600 dark:text-blue-400"
                            aria-hidden="true"
                          />
                          <span>Gemini</span>
                        </>
                      ) : (
                        <>
                          <User className="h-3 w-3 text-slate-400" aria-hidden="true" />
                          <span>Du</span>
                        </>
                      )}
                    </div>

                    {isModel ? (
                      <div
                        data-branchable-node-id={node.id}
                        className="text-sm text-slate-800 dark:text-slate-100"
                      >
                        <StreamingText
                          text={node.content}
                          isStreaming={false}
                          geminiChatId={node.geminiChatId ?? conversation.rootGeminiChatId ?? null}
                          branchHighlights={nodeHighlights}
                          viewMode="notes"
                          onBranchHighlightClick={
                            onBranchHighlightClick
                              ? (highlights, rect) =>
                                  onBranchHighlightClick(node.id, highlights, rect)
                              : undefined
                          }
                        />
                      </div>
                    ) : (
                      <div className="whitespace-pre-wrap break-words text-sm leading-relaxed text-slate-800 dark:text-slate-100">
                        {node.content}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </aside>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Sub-Components
// ---------------------------------------------------------------------------

function BlockInserterSlot({
  slotIndex,
  isDragging,
  isActiveDrop,
  onInsert,
  onDragOver,
  onDrop,
}: {
  slotIndex: number;
  isDragging: boolean;
  isActiveDrop: boolean;
  onInsert: () => void;
  onDragOver: (e: ReactDragEvent<HTMLDivElement>) => void;
  onDrop: (e: ReactDragEvent<HTMLDivElement>) => void;
}) {
  return (
    <div
      data-drop-slot={slotIndex}
      onDragOver={onDragOver}
      onDrop={onDrop}
      className={`group/inserter relative flex items-center justify-center transition-all ${
        isDragging ? 'h-5 my-0.5' : 'h-4 my-0.5'
      }`}
    >
      {/* Visual dropzone line during drag & drop */}
      {isActiveDrop ? (
        <div className="h-0.5 w-full rounded-full bg-blue-500 shadow-[0_0_8px_rgba(59,130,246,0.6)]" />
      ) : (
        <>
          <div className="h-px w-full bg-transparent group-hover/inserter:bg-slate-200 dark:group-hover/inserter:bg-slate-700/80 transition-colors" />
          <button
            type="button"
            onClick={onInsert}
            aria-label="Neuen Block hier einfügen"
            title="Neuen Block einfügen"
            className="absolute inline-flex h-5 w-5 items-center justify-center rounded-full border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#181f2c] text-slate-500 dark:text-slate-300 shadow-sm opacity-0 group-hover/inserter:opacity-100 focus:opacity-100 hover:border-blue-300 hover:text-blue-600 dark:hover:border-blue-500/60 dark:hover:text-blue-300 transition-all cursor-pointer"
          >
            <Plus className="h-3 w-3" aria-hidden="true" />
          </button>
        </>
      )}
    </div>
  );
}

function ThoughtBlockCard({
  block,
  isEditing,
  onStartEdit,
  onFinishEdit,
  onChangeContent,
  isInteractiveClick,
}: {
  block: Extract<NoteDocumentBlock, { type: 'thought' }>;
  isEditing: boolean;
  onStartEdit: () => void;
  onFinishEdit: () => void;
  onChangeContent: (content: string) => void;
  isInteractiveClick: (e: ReactMouseEvent<HTMLElement>) => boolean;
}) {
  const isEmpty = block.content.trim().length === 0;

  if (isEditing) {
    return (
      <div className="rounded-xl border border-blue-400/70 dark:border-blue-500/60 bg-white dark:bg-[#141b28] px-4 py-3 shadow-sm">
        <AutoResizeTextarea
          value={block.content}
          onChange={onChangeContent}
          onBlur={onFinishEdit}
          onKeyDown={(e) => {
            if (e.key === 'Escape' || ((e.metaKey || e.ctrlKey) && e.key === 'Enter')) {
              e.preventDefault();
              e.stopPropagation();
              onFinishEdit();
            }
          }}
          autoFocus
          rows={2}
          ariaLabel="Gedanken-Block bearbeiten"
          className="text-sm leading-relaxed text-slate-800 dark:text-slate-100"
        />
        <div className="mt-1.5 flex items-center justify-between text-[10px] text-slate-400 dark:text-slate-500">
          <span>Markdown &amp; LaTeX unterstützt</span>
          <span>Esc oder ⌘/Ctrl+Enter zum Fertigstellen</span>
        </div>
      </div>
    );
  }

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={(e) => {
        if (isInteractiveClick(e)) return;
        onStartEdit();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onStartEdit();
        }
      }}
      className="min-h-[40px] rounded-xl border border-transparent hover:border-slate-200/85 dark:hover:border-slate-800 bg-transparent hover:bg-white/75 dark:hover:bg-[#141b28]/70 px-4 py-2.5 transition-colors cursor-text"
    >
      {isEmpty ? (
        <span className="sr-only">Gedanken-Block bearbeiten</span>
      ) : (
        <NoteMarkdownRenderer
          content={block.content}
          className="text-sm text-slate-800 dark:text-slate-100"
        />
      )}
    </div>
  );
}

function CalloutBlockCard({
  blockId,
  highlight,
  conversation,
  quickColors,
  isDarkMode,
  isEditingNote,
  isEmojiPickerOpen,
  onToggleEmojiPicker,
  onCloseEmojiPicker,
  onSelectEmoji,
  onSelectColor,
  onStartEditNote,
  onFinishEditNote,
  onChangeTitle,
  onChangeNote,
  onBackLinkClick,
  isInteractiveClick,
}: {
  blockId: string;
  highlight: ChatNoteHighlight | undefined;
  conversation: Conversation;
  quickColors: string[];
  isDarkMode: boolean;
  isEditingNote: boolean;
  isEmojiPickerOpen: boolean;
  onToggleEmojiPicker: () => void;
  onCloseEmojiPicker: () => void;
  onSelectEmoji: (emoji: string) => void;
  onSelectColor: (hex: string) => void;
  onStartEditNote: () => void;
  onFinishEditNote: () => void;
  onChangeTitle: (title: string) => void;
  onChangeNote: (note: string) => void;
  onBackLinkClick: (hl: ChatNoteHighlight) => void;
  isInteractiveClick: (e: ReactMouseEvent<HTMLElement>) => boolean;
}) {
  const emojiBtnRef = useRef<HTMLButtonElement | null>(null);

  if (!highlight) {
    return (
      <div
        data-block-id={blockId}
        className="rounded-xl border border-dashed border-slate-300 dark:border-slate-700 px-4 py-3 text-xs text-slate-400 dark:text-slate-500"
      >
        Markierung nicht mehr vorhanden.
      </div>
    );
  }

  const vars = getNoteHighlightCssVars(highlight.color, isDarkMode);
  const currentEmoji = highlight.emoji || getDefaultEmojiForColor(highlight.color);
  const defaultEmoji = getDefaultEmojiForColor(highlight.color);
  const branchLabel = resolveBranchLabelForHighlight(conversation, highlight);
  const normalizedHlColor = normalizeHexColor(highlight.color);
  const titleValue = highlight.title ?? '';
  const hasTitle = titleValue.trim().length > 0;
  const hasNote = highlight.note.trim().length > 0;

  return (
    <div
      data-block-id={blockId}
      style={
        {
          ...vars,
          backgroundColor: 'var(--note-hl-bg)',
          borderColor: 'var(--note-hl-border)',
          borderLeftColor: 'var(--note-hl-accent)',
        } as CSSProperties
      }
      className="group/callout relative rounded-xl border border-l-[3.5px] px-4 py-3.5 shadow-xs transition-colors"
    >
      {/* Top row: Emoji + Title & Quick Colors + Quote + Note + Bottom-Right Back-Link */}
      <div className="flex items-start gap-3">
        {/* 1-Click Emoji Button + Popover */}
        <div className="relative shrink-0">
          <button
            ref={emojiBtnRef}
            type="button"
            onClick={onToggleEmojiPicker}
            title="Emoji ändern"
            aria-label="Emoji ändern"
            aria-expanded={isEmojiPickerOpen}
            className="flex h-8 w-8 items-center justify-center rounded-lg bg-white/75 dark:bg-slate-900/60 text-lg hover:bg-white dark:hover:bg-slate-900 shadow-xs transition-colors cursor-pointer"
          >
            {currentEmoji}
          </button>

          {isEmojiPickerOpen && (
            <NotesEmojiPicker
              currentEmoji={currentEmoji}
              defaultEmoji={defaultEmoji}
              onSelect={onSelectEmoji}
              onClose={onCloseEmojiPicker}
              anchorRef={emojiBtnRef}
              className="absolute"
            />
          )}
        </div>

        {/* Quote body & meta rows */}
        <div className="min-w-0 flex-1">
          {/* Minimal header row: Optional Note Title + Hover-revealed Quick Color Dots */}
          <div
            className={`flex items-center justify-between gap-2 ${
              hasTitle ? 'mb-1.5' : 'mb-1 min-h-[20px]'
            }`}
          >
            <input
              type="text"
              value={titleValue}
              onChange={(e) => onChangeTitle(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === 'Escape') {
                  e.preventDefault();
                  e.stopPropagation();
                  e.currentTarget.blur();
                }
              }}
              placeholder="✎ Titel…"
              aria-label="Titel der Notiz"
              className={`min-w-0 flex-1 bg-transparent text-xs sm:text-sm tracking-tight focus:outline-none transition-opacity ${
                hasTitle
                  ? 'font-semibold text-slate-900 dark:text-slate-100 opacity-100'
                  : 'font-normal text-slate-700 dark:text-slate-200 placeholder:text-slate-500/80 dark:placeholder:text-slate-400/80 opacity-0 group-hover/callout:opacity-65 focus:opacity-100 focus:font-semibold'
              }`}
            />

            {/* Quick color dots (recede at rest, full opacity on hover/focus) */}
            <div className="flex items-center gap-1 shrink-0 opacity-25 group-hover/callout:opacity-100 focus-within:opacity-100 transition-opacity">
              {quickColors.map((hex) => {
                const norm = normalizeHexColor(hex);
                const isSelected = norm === normalizedHlColor;
                return (
                  <button
                    key={norm}
                    type="button"
                    onClick={() => onSelectColor(norm)}
                    title={`Farbe ${norm}`}
                    aria-label={`Farbe auf ${norm} ändern`}
                    aria-pressed={isSelected}
                    className={`h-4 w-4 rounded-full border transition-transform cursor-pointer ${
                      isSelected
                        ? 'scale-110 ring-2 ring-slate-700/70 dark:ring-white/80 border-white dark:border-slate-900'
                        : 'border-slate-400/50 dark:border-slate-500/60 hover:scale-110'
                    }`}
                    style={{ backgroundColor: norm }}
                  />
                );
              })}
            </div>
          </div>

          {/* Immutable Chat Quote */}
          <blockquote className="whitespace-pre-wrap break-words text-sm leading-relaxed text-slate-900 dark:text-slate-100 font-normal">
            {highlight.quote}
          </blockquote>

          {/* Connected Note below fine divider */}
          <div className="mt-3 border-t border-slate-900/10 dark:border-white/10 pt-2.5">
            {isEditingNote ? (
              <div className="rounded-lg bg-white/85 dark:bg-slate-900/75 px-3 py-2 ring-1 ring-blue-500/50">
                <AutoResizeTextarea
                  value={highlight.note}
                  onChange={onChangeNote}
                  onBlur={onFinishEditNote}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape' || ((e.metaKey || e.ctrlKey) && e.key === 'Enter')) {
                      e.preventDefault();
                      e.stopPropagation();
                      onFinishEditNote();
                    }
                  }}
                  autoFocus
                  rows={2}
                  ariaLabel="Eigene Notiz zu diesem Zitat bearbeiten"
                  placeholder="Eigene Notiz zu diesem Zitat hinzufügen…"
                  className="text-xs sm:text-sm leading-relaxed text-slate-800 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500"
                />
                <div className="mt-1 text-[10px] text-slate-400 dark:text-slate-500">
                  Markdown unterstützt · Esc oder ⌘/Ctrl+Enter zum Speichern
                </div>
              </div>
            ) : (
              <div
                role="button"
                tabIndex={0}
                onClick={(e) => {
                  if (isInteractiveClick(e)) return;
                  onStartEditNote();
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onStartEditNote();
                  }
                }}
                className="rounded-lg px-2 py-1 -mx-2 hover:bg-white/50 dark:hover:bg-slate-900/40 transition-colors cursor-text"
              >
                {hasNote ? (
                  <NoteMarkdownRenderer
                    content={highlight.note}
                    className="text-xs sm:text-sm text-slate-800 dark:text-slate-200"
                  />
                ) : (
                  <p className="text-xs italic text-slate-500/80 dark:text-slate-400/80">
                    Eigene Notiz zu diesem Zitat hinzufügen…
                  </p>
                )}
              </div>
            )}

            {/* Footer row: optional orphaned warning + bottom-right Back-Link chip */}
            <div
              className={`mt-2 flex flex-wrap items-center gap-2 ${
                highlight.orphaned ? 'justify-between' : 'justify-end'
              }`}
            >
              {highlight.orphaned && (
                <span className="inline-flex items-center gap-1 rounded-full bg-amber-100/90 dark:bg-amber-950/70 px-2 py-0.5 text-[10px] font-semibold text-amber-800 dark:text-amber-300">
                  <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                  Quelle gelöscht
                </span>
              )}

              <button
                type="button"
                disabled={Boolean(highlight.orphaned)}
                onClick={() => onBackLinkClick(highlight)}
                title={
                  highlight.orphaned
                    ? 'Ursprüngliche Nachricht wurde gelöscht'
                    : `Ursprungs-Nachricht in „${branchLabel}“ öffnen`
                }
                className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium transition-colors ${
                  highlight.orphaned
                    ? 'bg-slate-200/60 dark:bg-slate-800/60 text-slate-400 dark:text-slate-500 cursor-not-allowed'
                    : 'bg-slate-900/[0.06] hover:bg-slate-900/[0.12] dark:bg-white/[0.08] dark:hover:bg-white/[0.14] text-slate-700 dark:text-slate-200 cursor-pointer'
                }`}
              >
                <span aria-hidden="true">🌿</span>
                <span className="max-w-[180px] truncate">{branchLabel}</span>
                <ArrowUpRight className="h-3 w-3 shrink-0 opacity-75" aria-hidden="true" />
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

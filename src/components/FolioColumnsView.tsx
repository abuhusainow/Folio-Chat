import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import {
  AlertCircle,
  ArrowDown,
  Ban,
  BookmarkPlus,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Columns2,
  Copy,
  ExternalLink,
  FileText,
  GitBranch,
  GitBranchPlus,
  GitMerge,
  Link2,
  Mail,
  Maximize2,
  Minimize2,
  MoreHorizontal,
  Pencil,
  Quote,
  RotateCcw,
  Rows2,
  Send,
  ShieldCheck,
  Sparkles,
  Square,
  ThumbsDown,
  ThumbsUp,
  Trash2,
  User,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import {
  getNodeModelBadgeLabel,
  type ActiveViewportMarker,
  type ChatAttachment,
  type ChatNode,
  type ContextMode,
  type Conversation,
  type DraftBranchState,
  type IntelligencePresetId,
  type QueuedBranchItem,
} from '../types/chat';
import type {
  GeminiResponseAction,
  GeminiToolOption,
  GeminiUiState,
  RegenerateMode,
} from '../extension/types';
import {
  deriveBranchLabel,
  findBranchRootForNode,
  getLinearBranchThread,
  getOutgoingBranchChildren,
  getSiblingInfo,
  splitPathIntoBranchColumns,
} from '../utils/treeOps';
import { findBranchGeminiChatId } from '../utils/geminiSync';
import {
  darkenHex,
  hexToRgba,
  resolveNodeBranchColor,
  type BranchColorPrefs,
} from '../utils/branchColors';
import { buildSmartBranchContext, estimateTokens } from '../utils/contextBuilder';
import {
  consumeFreshJump,
  getOpenColumns,
  getScrollPosition,
  saveOpenColumns,
  saveScrollPosition,
} from '../utils/scrollMemory';
import {
  buildNodeTextBranchHighlights,
  type BranchHighlightVisibility,
  type TextBranchHighlight,
} from '../utils/branchHighlights';
import {
  BranchHighlightPopover,
  type ActiveHighlightPopoverState,
} from './BranchHighlightPopover';
import { StreamingText } from './StreamingText';
import { GeminiComposer } from './GeminiComposer';
import {
  formatShortcut,
  getDefaultShortcuts,
  isWindowsPlatform,
  matchesShortcut,
  type ShortcutMap,
} from '../utils/shortcuts';

interface FolioColumnsViewProps {
  conversation: Conversation;
  queuedBranches?: QueuedBranchItem[];
  highlightVisibility?: BranchHighlightVisibility;
  colorPrefs?: BranchColorPrefs;
  draftBranch: DraftBranchState | null;
  inlineQuote?: { nodeId: string; text: string } | null;
  jumpTarget?: {
    nodeId: string;
    triggeredAt: number;
    forceNewWindow?: boolean;
    highlightId?: string;
  } | null;
  closeTarget?: {
    nodeId: string;
    triggeredAt: number;
  } | null;
  onViewportMarkersChange?: (markers: ActiveViewportMarker[]) => void;
  isStreaming: boolean;
  streamingNodeId: string | null;
  streamingText: string;
  streamingPhase: 'thinking' | 'streaming';
  isDictating?: boolean;
  dictationUpdate?: { text: string; seq: number } | null;
  onToggleDictation?: () => void;
  contextMode: ContextMode;
  onToggleContextMode: () => void;
  onSendMessage: (
    content: string,
    options?: {
      parentId?: string | null;
      branchLabel?: string;
      sourceQuote?: string;
      inlineQuote?: string;
      isBranchStart?: boolean;
      includeSummary?: boolean;
      preferNativeFollowUpChip?: boolean;
      attachments?: ChatAttachment[];
    }
  ) => void;
  onStopStreaming: () => void;
  onRetryNode: (errorModelNodeId: string, mode?: RegenerateMode) => void;
  onFeedbackNode?: (modelNodeId: string, feedback: 'good' | 'bad') => void;
  speakingNodeId?: string | null;
  onToggleTtsNode?: (modelNodeId: string) => void;
  onResponseActionNode?: (modelNodeId: string, action: GeminiResponseAction) => void;
  onOpenGeminiChat?: (chatId: string) => void;
  geminiTools?: GeminiToolOption[];
  hasGeminiToolsDrawer?: boolean;
  onToggleGeminiTool?: (toolLabel: string) => void;
  onRequestGeminiTools?: () => void;
  isExtensionMode?: boolean;
  geminiUiState?: GeminiUiState | null;
  onSelectGeminiModel?: (modelLabel: string) => void;
  onSelectGeminiThinkingLevel?: (thinkingLevelLabel: string) => void;
  onRequestGeminiUiState?: () => void;
  onChangePreset?: (presetId: IntelligencePresetId) => void;
  onEditAndResendNode?: (userNodeId: string, newContent: string) => void;
  onSelectBranchNode: (nodeId: string, jumpToLeaf?: boolean) => void;
  onOpenBranchFromHighlight?: (
    branchNodeId: string,
    targetMode?: 'chat' | 'split' | 'columns'
  ) => void;
  onFocusQueuedBranch?: (queuedItemId: string) => void;
  onUpdateNoteHighlight?: (highlightId: string, patch: { color?: string; note?: string }) => void;
  onDeleteNoteHighlight?: (highlightId: string) => void;
  onOpenNoteInNotes?: (highlightId: string) => void;
  onQueueBranchNode?: (nodeId: string) => void;
  onOpenDraftBranch: (draft: DraftBranchState) => void;
  onCloseDraftBranch: () => void;
  onClearInlineQuote?: () => void;
  onRenameBranch?: (nodeId: string, label: string) => void;
  onToggleAbandoned: (nodeId: string) => void;
  onDeleteSubtree: (nodeId: string) => void;
  shortcuts?: ShortcutMap;
  isWindows?: boolean;
}

type ColumnLayoutPreset = 'default' | 1 | 2 | 3 | 4;
type NonFocusLayoutPreset = 'default' | 2 | 3 | 4;
type SplitOrientation = 'vertical' | 'horizontal';

const COLUMNS_PRESET_KEY = 'folio_columns_layout_preset_v1';
const COLUMNS_ORIENTATION_KEY = 'folio_columns_split_orientation_v1';

interface OpenWindowModel {
  rootId: string;
  title: string;
  isRootWindow: boolean;
  originNodeId: string | null;
  sourceQuote?: string;
  nodes: ChatNode[];
  geminiChatId: string | null;
}

export function FolioColumnsView({
  conversation,
  queuedBranches,
  highlightVisibility,
  colorPrefs,
  draftBranch,
  inlineQuote,
  jumpTarget,
  closeTarget,
  onViewportMarkersChange,
  isStreaming,
  streamingNodeId,
  streamingText,
  streamingPhase,
  isDictating = false,
  dictationUpdate,
  onToggleDictation,
  contextMode,
  onToggleContextMode,
  onSendMessage,
  onStopStreaming,
  onRetryNode,
  onFeedbackNode,
  speakingNodeId = null,
  onToggleTtsNode,
  onResponseActionNode,
  onOpenGeminiChat,
  geminiTools,
  hasGeminiToolsDrawer = false,
  onToggleGeminiTool,
  onRequestGeminiTools,
  isExtensionMode = false,
  geminiUiState = null,
  onSelectGeminiModel,
  onSelectGeminiThinkingLevel,
  onRequestGeminiUiState,
  onChangePreset,
  onEditAndResendNode,
  onSelectBranchNode,
  onOpenBranchFromHighlight,
  onFocusQueuedBranch,
  onUpdateNoteHighlight,
  onDeleteNoteHighlight,
  onOpenNoteInNotes,
  onQueueBranchNode,
  onOpenDraftBranch,
  onCloseDraftBranch,
  onClearInlineQuote,
  onRenameBranch,
  onToggleAbandoned,
  onDeleteSubtree,
  shortcuts,
  isWindows,
}: FolioColumnsViewProps) {
  const detectedWindows = useMemo(() => isWindows ?? isWindowsPlatform(), [isWindows]);
  const activeShortcuts = useMemo(
    () => shortcuts ?? getDefaultShortcuts(detectedWindows),
    [shortcuts, detectedWindows]
  );
  const prevColumnLabel = useMemo(
    () => formatShortcut(activeShortcuts.prevColumn, detectedWindows),
    [activeShortcuts.prevColumn, detectedWindows]
  );
  const nextColumnLabel = useMemo(
    () => formatShortcut(activeShortcuts.nextColumn, detectedWindows),
    [activeShortcuts.nextColumn, detectedWindows]
  );
  const [columnInputs, setColumnInputs] = useState<Record<string, string>>({});
  const [columnAttachments, setColumnAttachments] = useState<Record<string, ChatAttachment[]>>({});
  const [dictatingWindowRootId, setDictatingWindowRootId] = useState<string | null>(null);
  const dictationPrefixRef = useRef<string>('');
  const lastDictationSeqRef = useRef<number>(0);

  const handleColumnToggleDictation = useCallback(
    (windowRootId: string) => {
      if (!onToggleDictation) return;
      if (!isDictating) {
        setDictatingWindowRootId(windowRootId);
        dictationPrefixRef.current = columnInputs[windowRootId] ?? '';
      }
      onToggleDictation();
    },
    [columnInputs, isDictating, onToggleDictation]
  );

  useEffect(() => {
    if (!isDictating) {
      setDictatingWindowRootId(null);
    }
  }, [isDictating]);

  useEffect(() => {
    if (!dictationUpdate || dictationUpdate.seq === lastDictationSeqRef.current) return;
    lastDictationSeqRef.current = dictationUpdate.seq;
    const targetRootId = dictatingWindowRootId;
    if (!targetRootId) return;
    const prefix = dictationPrefixRef.current.trimEnd();
    const combined = prefix ? `${prefix} ${dictationUpdate.text}` : dictationUpdate.text;
    setColumnInputs((prev) => ({ ...prev, [targetRootId]: combined }));
  }, [dictationUpdate, dictatingWindowRootId]);
  const [draftPrompt, setDraftPrompt] = useState('');
  const [draftLabel, setDraftLabel] = useState('');
  const [draftIncludeSummary, setDraftIncludeSummary] = useState(true);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [openRetryMenuNodeId, setOpenRetryMenuNodeId] = useState<string | null>(null);
  const [openMoreMenuNodeId, setOpenMoreMenuNodeId] = useState<string | null>(null);
  const [editingUserNodeId, setEditingUserNodeId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState('');
  const [renamingWindowRootId, setRenamingWindowRootId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [highlightPopover, setHighlightPopover] = useState<
    (ActiveHighlightPopoverState & { parentWindowRootId: string }) | null
  >(null);
  const [layoutPreset, setLayoutPreset] = useState<ColumnLayoutPreset>(() => {
    try {
      const saved = window.localStorage.getItem(COLUMNS_PRESET_KEY);
      if (saved === '1') return 1;
      if (saved === '2') return 2;
      if (saved === '3') return 3;
      if (saved === '4') return 4;
    } catch {
      // Ignore storage errors
    }
    return 'default';
  });
  const lastNonFocusPresetRef = useRef<NonFocusLayoutPreset>(
    layoutPreset === 1 ? 'default' : layoutPreset
  );
  const [focusBarExpanded, setFocusBarExpanded] = useState(false);
  const [splitOrientation, setSplitOrientation] = useState<SplitOrientation>(() => {
    try {
      const saved = window.localStorage.getItem(COLUMNS_ORIENTATION_KEY);
      if (saved === 'horizontal') return 'horizontal';
    } catch {
      // Ignore storage errors
    }
    return 'vertical';
  });
  const [customWidths, setCustomWidths] = useState<Record<string, number>>({});
  const [customHeights, setCustomHeights] = useState<Record<string, number>>({});
  const [resizingWindowId, setResizingWindowId] = useState<string | null>(null);

  const isFocusMode = layoutPreset === 1;
  const isHorizontal = splitOrientation === 'horizontal';
  const layoutPresetRef = useRef<ColumnLayoutPreset>(layoutPreset);
  layoutPresetRef.current = layoutPreset;
  const splitOrientationRef = useRef<SplitOrientation>(splitOrientation);
  splitOrientationRef.current = splitOrientation;

  const persistLayoutPreset = useCallback((nextPreset: ColumnLayoutPreset) => {
    try {
      window.localStorage.setItem(COLUMNS_PRESET_KEY, String(nextPreset));
    } catch {
      // Ignore storage errors
    }
  }, []);

  const handleSelectLayoutPreset = useCallback(
    (nextPreset: ColumnLayoutPreset) => {
      if (nextPreset === 1) {
        if (layoutPresetRef.current !== 1) {
          lastNonFocusPresetRef.current = layoutPresetRef.current;
        }
      } else {
        lastNonFocusPresetRef.current = nextPreset;
      }
      setLayoutPreset(nextPreset);
      setFocusBarExpanded(false);
      setCustomWidths({});
      setCustomHeights({});
      persistLayoutPreset(nextPreset);
    },
    [persistLayoutPreset]
  );

  const handleEnterFocusMode = useCallback(
    (rootId?: string) => {
      if (rootId) {
        setFocusedWindowRootId(rootId);
      }
      if (layoutPresetRef.current !== 1) {
        lastNonFocusPresetRef.current = layoutPresetRef.current;
      }
      setLayoutPreset(1);
      setFocusBarExpanded(false);
      persistLayoutPreset(1);
    },
    [persistLayoutPreset]
  );

  const handleExitFocusMode = useCallback(() => {
    const restorePreset = lastNonFocusPresetRef.current ?? 'default';
    setLayoutPreset(restorePreset);
    setFocusBarExpanded(false);
    persistLayoutPreset(restorePreset);
  }, [persistLayoutPreset]);

  const handleSelectSplitOrientation = useCallback((nextOrientation: SplitOrientation) => {
    setSplitOrientation(nextOrientation);
    try {
      window.localStorage.setItem(COLUMNS_ORIENTATION_KEY, nextOrientation);
    } catch {
      // Ignore storage errors
    }
  }, []);

  // Explicit list of parallel open window root IDs — strictly independent from Split/Flow!
  // Starts with only the primary root chat (or restores the user's own saved Spalten columns).
  const [openWindowRootIds, setOpenWindowRootIds] = useState<string[]>(() => {
    const saved = getOpenColumns(conversation.id)?.filter((id) => Boolean(conversation.nodes[id]));
    if (saved && saved.length > 0) return saved;
    return conversation.rootIds[0] ? [conversation.rootIds[0]] : [];
  });
  const [focusedWindowRootId, setFocusedWindowRootId] = useState<string | null>(() => {
    const saved = getOpenColumns(conversation.id)?.filter((id) => Boolean(conversation.nodes[id]));
    if (saved && saved.length > 0) return saved[saved.length - 1];
    return conversation.rootIds[0] ?? null;
  });

  const prevConvIdRef = useRef<string>(conversation.id);
  const conversationRef = useRef<Conversation>(conversation);
  conversationRef.current = conversation;
  const openWindowRootIdsRef = useRef<string[]>(openWindowRootIds);
  openWindowRootIdsRef.current = openWindowRootIds;
  const resizeCleanupRef = useRef<(() => void) | null>(null);
  const smoothScrollTimersRef = useRef<Record<string, number>>({});
  const windowRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const columnScrollRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const pinnedColumnsRef = useRef<Record<string, boolean>>({});
  const programmaticColScrollRef = useRef<Record<string, boolean>>({});
  const prevStreamingNodeIdRef = useRef<string | null>(null);
  const [detachedColumns, setDetachedColumns] = useState<Record<string, boolean>>({});
  const textareaRefs = useRef<Record<string, HTMLTextAreaElement | null>>({});
  const draftPaneRef = useRef<HTMLElement | null>(null);
  const draftTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);

  // Clean up any active column resize listeners & smooth-scroll timers on unmount
  useEffect(() => {
    return () => {
      resizeCleanupRef.current?.();
      for (const timerId of Object.values(smoothScrollTimersRef.current)) {
        window.clearTimeout(timerId);
      }
      smoothScrollTimersRef.current = {};
    };
  }, []);

  // Dismiss retry / more action dropdown menus on outside click or Escape
  useEffect(() => {
    if (!openRetryMenuNodeId && !openMoreMenuNodeId) return;
    const handleMouseDown = (e: MouseEvent) => {
      const target = e.target instanceof Element ? e.target : null;
      if (target && target.closest('[data-column-action-menu="true"]')) return;
      setOpenRetryMenuNodeId(null);
      setOpenMoreMenuNodeId(null);
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpenRetryMenuNodeId(null);
        setOpenMoreMenuNodeId(null);
      }
    };
    document.addEventListener('mousedown', handleMouseDown, true);
    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      document.removeEventListener('mousedown', handleMouseDown, true);
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [openRetryMenuNodeId, openMoreMenuNodeId]);

  // Re-engage auto-follow once when a brand-new stream starts in a column
  useEffect(() => {
    if (isStreaming && streamingNodeId && streamingNodeId !== prevStreamingNodeIdRef.current) {
      prevStreamingNodeIdRef.current = streamingNodeId;
      const targetRoot = findBranchRootForNode(conversation, streamingNodeId);
      if (targetRoot) {
        pinnedColumnsRef.current[targetRoot] = true;
        setDetachedColumns((prev) => (prev[targetRoot] ? { ...prev, [targetRoot]: false } : prev));
      }
    } else if (!isStreaming) {
      prevStreamingNodeIdRef.current = null;
    }
  }, [isStreaming, streamingNodeId, conversation]);

  // Follow the bottom of the actively streaming column ONLY if the user hasn't scrolled up!
  useEffect(() => {
    if (!isStreaming || !streamingNodeId) return;
    const targetRoot = findBranchRootForNode(conversation, streamingNodeId);
    if (!targetRoot || pinnedColumnsRef.current[targetRoot] === false) return;
    const colEl = columnScrollRefs.current[targetRoot];
    if (!colEl) return;
    programmaticColScrollRef.current[targetRoot] = true;
    colEl.scrollTop = colEl.scrollHeight;
  }, [isStreaming, streamingNodeId, streamingText.length, conversation]);

  // Persist open windows per conversation
  useEffect(() => {
    if (openWindowRootIds.length > 0) {
      saveOpenColumns(conversation.id, openWindowRootIds);
    }
  }, [conversation.id, openWindowRootIds]);

  // Synchronously restore exact track scroll position AND each column's vertical scrollTop
  // BEFORE first paint whenever Spalten mounts, switches conversations, or changes orientation — zero motion!
  useLayoutEffect(() => {
    const track = scrollContainerRef.current;
    if (track && !isFocusMode) {
      if (isHorizontal) {
        const savedTop = getScrollPosition(`columns-y:${conversation.id}`);
        if (savedTop !== undefined) {
          track.scrollTop = savedTop;
        }
      } else {
        const savedLeft = getScrollPosition(`columns-x:${conversation.id}`);
        if (savedLeft !== undefined) {
          track.scrollLeft = savedLeft;
        }
      }
    }
    for (const rootId of openWindowRootIds) {
      const colScroller = columnScrollRefs.current[rootId];
      if (!colScroller) continue;
      const savedTop = getScrollPosition(`column-y:${conversation.id}:${rootId}`);
      if (savedTop !== undefined) {
        colScroller.scrollTop = savedTop;
      }
    }
  }, [conversation.id, openWindowRootIds, isFocusMode, isHorizontal]);

  const inlineQuoteWindowRootId = useMemo(
    () => (inlineQuote ? findBranchRootForNode(conversation, inlineQuote.nodeId) : null),
    [conversation, inlineQuote]
  );

  // When user clicks a tile in the floating 2D-Fenster (FRESH event only — never replayed on remount!),
  // scroll directly to that message inside its already-open column window (never opening a duplicate
  // window for an in-branch continuation), unless `forceNewWindow` was explicitly chosen via double-click menu.
  useEffect(() => {
    if (!consumeFreshJump('spalten', jumpTarget?.triggeredAt) || !jumpTarget) return;
    const conv = conversationRef.current;
    const currentOpenIds = openWindowRootIdsRef.current;
    const targetNode = conv.nodes[jumpTarget.nodeId];
    if (!targetNode) return;

    let targetBranchRoot: string | null = null;

    if (jumpTarget.forceNewWindow) {
      // Explicitly open as its own column window (starting at the paired user prompt if a model tile was chosen)
      targetBranchRoot =
        targetNode.role === 'model' &&
        targetNode.parentId &&
        conv.nodes[targetNode.parentId]?.role === 'user'
          ? targetNode.parentId
          : targetNode.id;
    } else {
      // Prefer any ALREADY-OPEN column window that contains this node!
      const containingOpenRoot = currentOpenIds.find((rootId) =>
        getLinearBranchThread(conv, rootId).some((n) => n.id === jumpTarget.nodeId)
      );
      targetBranchRoot =
        containingOpenRoot ?? findBranchRootForNode(conv, jumpTarget.nodeId);
    }

    if (!targetBranchRoot || !conv.nodes[targetBranchRoot]) return;

    const wasAlreadyOpen = currentOpenIds.includes(targetBranchRoot);
    setOpenWindowRootIds((prev) => {
      if (prev.includes(targetBranchRoot!)) return prev;
      const rootNode = conv.nodes[targetBranchRoot!];
      const parentRoot = rootNode?.parentId
        ? findBranchRootForNode(conv, rootNode.parentId)
        : null;
      const pIdx = parentRoot ? prev.indexOf(parentRoot) : -1;
      if (pIdx !== -1) {
        return [...prev.slice(0, pIdx + 1), targetBranchRoot!, ...prev.slice(pIdx + 1)];
      }
      return [...prev, targetBranchRoot!];
    });
    setFocusedWindowRootId(targetBranchRoot);

    let pulseTimeout: number | undefined;
    let pulsedEls: HTMLElement[] = [];
    let frame1 = 0;
    let frame2 = 0;

    const runScrollAndPulse = () => {
      const track = scrollContainerRef.current;
      const winEl = windowRefs.current[targetBranchRoot!];
      if (track && winEl && layoutPresetRef.current !== 1) {
        const trackRect = track.getBoundingClientRect();
        const winRect = winEl.getBoundingClientRect();
        if (splitOrientationRef.current === 'horizontal') {
          const nextTop = Math.max(
            0,
            track.scrollTop + (winRect.top - trackRect.top) - (trackRect.height - winRect.height) / 2
          );
          track.scrollTop = nextTop;
          saveScrollPosition(`columns-y:${conv.id}`, nextTop);
        } else {
          const nextLeft = Math.max(
            0,
            track.scrollLeft + (winRect.left - trackRect.left) - (trackRect.width - winRect.width) / 2
          );
          track.scrollLeft = nextLeft;
          saveScrollPosition(`columns-x:${conv.id}`, nextLeft);
        }
      }

      const colScroller = columnScrollRefs.current[targetBranchRoot!];
      if (jumpTarget.highlightId && colScroller) {
        const markEls = Array.from(
          colScroller.querySelectorAll<HTMLElement>(
            `[data-note-highlight-id="${CSS.escape(jumpTarget.highlightId)}"]`
          )
        );
        const fallbackEl = colScroller.querySelector<HTMLElement>(
          `[data-column-node-id="${CSS.escape(jumpTarget.nodeId)}"]`
        );
        const scrollTarget = markEls[0] ?? fallbackEl;
        const pulseTargets = markEls.length > 0 ? markEls : fallbackEl ? [fallbackEl] : [];

        if (scrollTarget) {
          scrollTarget.scrollIntoView({ behavior: 'smooth', block: 'center' });
          for (const el of pulseTargets) {
            el.classList.remove('folio-highlight-pulse');
            void el.offsetWidth;
            el.classList.add('folio-highlight-pulse');
          }
          pulsedEls = pulseTargets;
          pulseTimeout = window.setTimeout(() => {
            for (const el of pulseTargets) {
              el.classList.remove('folio-highlight-pulse');
            }
            pulsedEls = [];
          }, 1600);
        }
      } else {
        const msgEl = colScroller?.querySelector<HTMLElement>(
          `[data-column-node-id="${CSS.escape(jumpTarget.nodeId)}"]`
        );
        if (colScroller && msgEl) {
          const colRect = colScroller.getBoundingClientRect();
          const msgRect = msgEl.getBoundingClientRect();
          const nextTop = Math.max(0, colScroller.scrollTop + (msgRect.top - colRect.top) - 16);
          colScroller.scrollTop = nextTop;
          saveScrollPosition(`column-y:${conv.id}:${targetBranchRoot!}`, nextTop);
        }
      }
    };

    if (wasAlreadyOpen) {
      frame1 = window.requestAnimationFrame(runScrollAndPulse);
    } else {
      frame1 = window.requestAnimationFrame(() => {
        frame2 = window.requestAnimationFrame(runScrollAndPulse);
      });
    }

    return () => {
      if (frame1) window.cancelAnimationFrame(frame1);
      if (frame2) window.cancelAnimationFrame(frame2);
      if (pulseTimeout !== undefined) window.clearTimeout(pulseTimeout);
      for (const el of pulsedEls) {
        el.classList.remove('folio-highlight-pulse');
      }
    };
  }, [jumpTarget]);

  // When user clicks "Zitieren" in Spalten, focus that exact window and its composer
  useEffect(() => {
    if (!inlineQuote || !inlineQuoteWindowRootId) return;
    setFocusedWindowRootId(inlineQuoteWindowRootId);
    window.requestAnimationFrame(() => {
      windowRefs.current[inlineQuoteWindowRootId]?.scrollIntoView({
        behavior: 'smooth',
        inline: 'center',
        block: 'nearest',
      });
      textareaRefs.current[inlineQuoteWindowRootId]?.focus();
    });
  }, [inlineQuote, inlineQuoteWindowRootId]);

  const scrollToWindow = useCallback(
    (rootId: string) => {
      if (layoutPresetRef.current === 1) return;
      window.requestAnimationFrame(() => {
        const track = scrollContainerRef.current;
        const el = windowRefs.current[rootId];
        if (track && el) {
          const trackRect = track.getBoundingClientRect();
          const elRect = el.getBoundingClientRect();
          if (splitOrientationRef.current === 'horizontal') {
            const nextTop = Math.max(
              0,
              track.scrollTop + (elRect.top - trackRect.top) - (trackRect.height - elRect.height) / 2
            );
            track.scrollTo({ top: nextTop, behavior: 'auto' });
            saveScrollPosition(`columns-y:${conversation.id}`, nextTop);
          } else {
            const nextLeft = Math.max(
              0,
              track.scrollLeft + (elRect.left - trackRect.left) - (trackRect.width - elRect.width) / 2
            );
            track.scrollTo({ left: nextLeft, behavior: 'auto' });
            saveScrollPosition(`columns-x:${conversation.id}`, nextLeft);
          }
        }
      });
    },
    [conversation.id]
  );

  // Restore saved open windows and clear transient UI state when switching to a different conversation
  useEffect(() => {
    if (prevConvIdRef.current !== conversation.id) {
      prevConvIdRef.current = conversation.id;
      prevNodeCountRef.current = Object.keys(conversation.nodes).length;
      setOpenRetryMenuNodeId(null);
      setOpenMoreMenuNodeId(null);
      setEditingUserNodeId(null);
      setEditDraft('');
      setRenamingWindowRootId(null);
      setRenameDraft('');
      setHighlightPopover(null);
      const saved = getOpenColumns(conversation.id)?.filter((id) => Boolean(conversation.nodes[id]));
      if (saved && saved.length > 0) {
        setOpenWindowRootIds(saved);
        setFocusedWindowRootId(saved[saved.length - 1] ?? null);
        return;
      }
      const next = conversation.rootIds[0] ? [conversation.rootIds[0]] : [];
      setOpenWindowRootIds(next);
      setFocusedWindowRootId(next[0] ?? null);
    }
  }, [conversation]);

  const prevNodeCountRef = useRef<number>(Object.keys(conversation.nodes).length);

  // Keep openWindowRootIds strictly independent from Split/Flow selections:
  // - Prune deleted windows & ensure at least the primary root exists if empty
  // - Auto-open a column ONLY when a brand-new branch is created WHILE inside Spalten
  //   (NEVER auto-open branches that were merely clicked in Split/Flow!)
  useEffect(() => {
    const currentNodeCount = Object.keys(conversation.nodes).length;
    const nodeWasAddedInSpalten = currentNodeCount > prevNodeCountRef.current;
    prevNodeCountRef.current = currentNodeCount;

    const activeRoot = findBranchRootForNode(conversation, conversation.activeNodeId);
    const primaryRoot = conversation.rootIds[0] ?? null;

    setOpenWindowRootIds((prev) => {
      // Remove any windows whose root node was deleted
      let next = prev.filter((id) => Boolean(conversation.nodes[id]));

      // Ensure primary root window is present if conversation has messages
      if (next.length === 0 && primaryRoot && conversation.nodes[primaryRoot]) {
        next = [primaryRoot];
      }

      // Only insert a brand-new branch column if it was just created while in Spalten
      if (
        nodeWasAddedInSpalten &&
        activeRoot &&
        conversation.nodes[activeRoot] &&
        !next.includes(activeRoot)
      ) {
        const activeRootNode = conversation.nodes[activeRoot];
        const parentWindowRoot = activeRootNode.parentId
          ? findBranchRootForNode(conversation, activeRootNode.parentId)
          : null;
        const parentIdx = parentWindowRoot ? next.indexOf(parentWindowRoot) : -1;
        if (parentIdx !== -1) {
          next = [...next.slice(0, parentIdx + 1), activeRoot, ...next.slice(parentIdx + 1)];
        } else {
          next = [...next, activeRoot];
        }
      }

      if (next.length === prev.length && next.every((id, i) => id === prev[i])) {
        return prev;
      }
      return next;
    });

    if (nodeWasAddedInSpalten && activeRoot && conversation.nodes[activeRoot]) {
      setFocusedWindowRootId(activeRoot);
    }
  }, [conversation]);

  // Build window models for all currently open parallel windows
  const openWindows: OpenWindowModel[] = useMemo(() => {
    const models: OpenWindowModel[] = [];
    for (const rootId of openWindowRootIds) {
      const rootNode = conversation.nodes[rootId];
      if (!rootNode) continue;
      const nodes = getLinearBranchThread(conversation, rootId);
      if (nodes.length === 0) continue;

      const isRootWindow = rootNode.parentId === null;
      const siblingInfo = getSiblingInfo(conversation, rootNode.id);
      const title = isRootWindow
        ? rootNode.branchLabel?.trim() || 'Hauptchat'
        : rootNode.branchLabel?.trim() ||
          (rootNode.sourceQuote ? deriveBranchLabel(rootNode.sourceQuote, 28) : undefined) ||
          (siblingInfo.total > 1
            ? `Branch ${siblingInfo.index + 1}`
            : deriveBranchLabel(rootNode.content, 28));

      const lastNode = nodes[nodes.length - 1];
      const geminiChatId = findBranchGeminiChatId(conversation, lastNode.id);

      models.push({
        rootId,
        title,
        isRootWindow,
        originNodeId: rootNode.parentId,
        sourceQuote: rootNode.sourceQuote,
        nodes,
        geminiChatId,
      });
    }
    return models;
  }, [conversation, openWindowRootIds]);

  const openWindowIdsSet = useMemo(
    () => new Set(openWindows.map((w) => w.rootId)),
    [openWindows]
  );

  const focusedIdx = useMemo(() => {
    const idx = openWindows.findIndex((w) => w.rootId === focusedWindowRootId);
    return idx >= 0 ? idx : Math.max(0, openWindows.length - 1);
  }, [openWindows, focusedWindowRootId]);

  // Live multi-window position tracker: reports the currently visible message in EVERY open column
  // so the floating 2D-Baum can display simultaneous markers (01, 02, 03…) for all open branches.
  const markersRafRef = useRef<number>(0);
  const lastMarkersSigRef = useRef<string>('');
  const emitViewportMarkers = useCallback(() => {
    markersRafRef.current = 0;
    if (!onViewportMarkersChange) return;

    const SECONDARY_COLORS = ['#10B981', '#8B5CF6', '#F59E0B', '#EC4899', '#06B6D4'];
    let secondaryIdx = 0;
    const markers: ActiveViewportMarker[] = [];

    openWindows.forEach((win, idx) => {
      const isFocused = idx === focusedIdx;
      const scroller = columnScrollRefs.current[win.rootId];
      let visibleNodeId: string | null = null;

      if (scroller) {
        const els = scroller.querySelectorAll<HTMLElement>('[data-column-node-id]');
        const cRect = scroller.getBoundingClientRect();
        const anchorY = cRect.top + cRect.height * 0.35;
        let bestDist = Infinity;
        for (const el of els) {
          const id = el.dataset.columnNodeId;
          if (!id) continue;
          const r = el.getBoundingClientRect();
          if (r.height === 0) continue;
          if (r.top <= anchorY && r.bottom >= anchorY) {
            visibleNodeId = id;
            break;
          }
          const dist = Math.min(Math.abs(r.top - anchorY), Math.abs(r.bottom - anchorY));
          if (dist < bestDist) {
            bestDist = dist;
            visibleNodeId = id;
          }
        }
      }

      if (!visibleNodeId && win.nodes.length > 0) {
        visibleNodeId = win.nodes[win.nodes.length - 1].id;
      }
      if (!visibleNodeId) return;

      const color = isFocused
        ? '#2563EB'
        : SECONDARY_COLORS[secondaryIdx++ % SECONDARY_COLORS.length];

      markers.push({
        nodeId: visibleNodeId,
        windowId: win.rootId,
        windowNumber: String(idx + 1).padStart(2, '0'),
        windowLabel: win.title,
        isFocused,
        color,
      });
    });

    const sig = markers
      .map((m) => `${m.windowId}:${m.nodeId}:${m.windowNumber}:${m.isFocused ? 1 : 0}:${m.color}`)
      .join('|');
    if (sig !== lastMarkersSigRef.current) {
      lastMarkersSigRef.current = sig;
      onViewportMarkersChange(markers);
    }
  }, [focusedIdx, onViewportMarkersChange, openWindows]);

  const scheduleEmitViewportMarkers = useCallback(() => {
    if (!onViewportMarkersChange || markersRafRef.current) return;
    markersRafRef.current = window.requestAnimationFrame(emitViewportMarkers);
  }, [emitViewportMarkers, onViewportMarkersChange]);

  useEffect(() => {
    scheduleEmitViewportMarkers();
    return () => {
      if (markersRafRef.current) {
        window.cancelAnimationFrame(markersRafRef.current);
        markersRafRef.current = 0;
      }
    };
  }, [scheduleEmitViewportMarkers, jumpTarget]);

  const handleFocusWindow = useCallback(
    (rootId: string) => {
      setFocusedWindowRootId(rootId);
      scrollToWindow(rootId);
    },
    [scrollToWindow]
  );

  const handleStepWindow = useCallback(
    (delta: -1 | 1) => {
      if (openWindows.length <= 1) return;
      const nextIdx = Math.max(0, Math.min(openWindows.length - 1, focusedIdx + delta));
      const target = openWindows[nextIdx];
      if (target) {
        handleFocusWindow(target.rootId);
      }
    },
    [openWindows, focusedIdx, handleFocusWindow]
  );

  const handleOpenOrFocusBranchWindow = useCallback(
    (branchRootId: string, parentWindowRootId?: string) => {
      if (!conversation.nodes[branchRootId]) return;
      setOpenWindowRootIds((prev) => {
        if (prev.includes(branchRootId)) return prev;
        if (parentWindowRootId) {
          const pIdx = prev.indexOf(parentWindowRootId);
          if (pIdx !== -1) {
            return [...prev.slice(0, pIdx + 1), branchRootId, ...prev.slice(pIdx + 1)];
          }
        }
        return [...prev, branchRootId];
      });
      setFocusedWindowRootId(branchRootId);
      scrollToWindow(branchRootId);
    },
    [conversation.nodes, scrollToWindow]
  );

  const handleColumnBranchHighlightClick = useCallback(
    (
      parentWindowRootId: string,
      highlights: TextBranchHighlight[],
      anchorRect: DOMRect
    ) => {
      if (highlights.length === 0) return;
      if (highlights.length === 1) {
        const single = highlights[0];
        if (single.kind === 'branch' && single.branchNodeId) {
          handleOpenOrFocusBranchWindow(single.branchNodeId, parentWindowRootId);
          return;
        }
        if (single.kind === 'queued' && single.queuedItemId) {
          onFocusQueuedBranch?.(single.queuedItemId);
          return;
        }
        if (single.kind === 'draft') {
          draftPaneRef.current?.scrollIntoView({
            behavior: 'smooth',
            inline: 'center',
            block: 'nearest',
          });
          draftTextareaRef.current?.focus();
          return;
        }
        if (single.kind === 'note') {
          setHighlightPopover({
            highlights,
            top: anchorRect.top,
            left: anchorRect.left + anchorRect.width / 2,
            parentWindowRootId,
          });
          return;
        }
      }

      setHighlightPopover({
        highlights,
        top: anchorRect.top,
        left: anchorRect.left + anchorRect.width / 2,
        parentWindowRootId,
      });
    },
    [handleOpenOrFocusBranchWindow, onFocusQueuedBranch]
  );

  const handleCloseWindow = useCallback(
    (rootId: string) => {
      const current = openWindowRootIdsRef.current;
      const idx = current.indexOf(rootId);
      if (idx === -1) return;
      const next = current.filter((id) => id !== rootId);
      setOpenWindowRootIds(next);
      if (focusedWindowRootId === rootId) {
        const fallback = next[Math.max(0, idx - 1)] ?? next[0] ?? null;
        setFocusedWindowRootId(fallback);
      }
    },
    [focusedWindowRootId]
  );

  // Ctrl+Click on an open tile in the floating 2D-Baum window closes that column in Spalten
  useEffect(() => {
    if (!consumeFreshJump('spalten-close', closeTarget?.triggeredAt) || !closeTarget) return;
    const conv = conversationRef.current;
    const currentOpenIds = openWindowRootIdsRef.current;
    if (!conv.nodes[closeTarget.nodeId]) return;

    const containingOpenRoot = currentOpenIds.find((rootId) =>
      getLinearBranchThread(conv, rootId).some((n) => n.id === closeTarget.nodeId)
    );
    const branchRoot = containingOpenRoot ?? findBranchRootForNode(conv, closeTarget.nodeId);
    if (!branchRoot || !currentOpenIds.includes(branchRoot)) return;

    handleCloseWindow(branchRoot);
  }, [closeTarget, handleCloseWindow]);

  // Keyboard navigation between open parallel windows (configurable: Strg+←/→ on Windows, Alt+←/→ on macOS)
  // and Escape to exit Focus Mode when no input/popover/menu is active.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isEditable =
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        (target instanceof HTMLElement && target.isContentEditable);
      if (isEditable) return;

      if (
        e.key === 'Escape' &&
        isFocusMode &&
        !openRetryMenuNodeId &&
        !openMoreMenuNodeId &&
        !highlightPopover &&
        !renamingWindowRootId &&
        !editingUserNodeId
      ) {
        e.preventDefault();
        handleExitFocusMode();
        return;
      }

      if (matchesShortcut(e, activeShortcuts.prevColumn)) {
        e.preventDefault();
        handleStepWindow(-1);
      } else if (matchesShortcut(e, activeShortcuts.nextColumn)) {
        e.preventDefault();
        handleStepWindow(1);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    activeShortcuts.prevColumn,
    activeShortcuts.nextColumn,
    editingUserNodeId,
    handleExitFocusMode,
    handleStepWindow,
    highlightPopover,
    isFocusMode,
    openMoreMenuNodeId,
    openRetryMenuNodeId,
    renamingWindowRootId,
  ]);

  // Reset Draft Branch Pane inputs whenever a new draft opens (checkbox defaults to ON)
  useEffect(() => {
    if (draftBranch) {
      setDraftLabel(
        draftBranch.suggestedLabel ??
          (draftBranch.sourceQuote ? deriveBranchLabel(draftBranch.sourceQuote, 28) : '')
      );
      setDraftPrompt('');
      setDraftIncludeSummary(true);
      window.requestAnimationFrame(() => {
        draftPaneRef.current?.scrollIntoView({
          behavior: 'smooth',
          inline: 'center',
          block: 'nearest',
        });
        draftTextareaRef.current?.focus();
      });
    }
  }, [draftBranch]);

  const handleCopy = async (node: ChatNode) => {
    try {
      await navigator.clipboard.writeText(node.content);
      setCopiedId(node.id);
      window.setTimeout(() => {
        setCopiedId((prev) => (prev === node.id ? null : prev));
      }, 1500);
    } catch {
      // Ignore clipboard permission errors
    }
  };

  const handleColumnSubmit = (windowRootId: string, parentNodeId: string, e: FormEvent) => {
    e.preventDefault();
    const text = (columnInputs[windowRootId] ?? '').trim();
    const atts = columnAttachments[windowRootId] ?? [];
    if ((!text && atts.length === 0) || isStreaming) return;
    const activeQuote =
      inlineQuote && inlineQuoteWindowRootId === windowRootId ? inlineQuote.text : undefined;
    setFocusedWindowRootId(windowRootId);
    onSendMessage(text, {
      parentId: parentNodeId,
      isBranchStart: false,
      inlineQuote: activeQuote,
      attachments: atts.length > 0 ? atts : undefined,
    });
    setColumnInputs((prev) => ({ ...prev, [windowRootId]: '' }));
    setColumnAttachments((prev) => ({ ...prev, [windowRootId]: [] }));
  };

  const handleDraftSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!draftBranch || isStreaming) return;
    const trimmed = draftPrompt.trim();
    if (!trimmed) return;

    onSendMessage(trimmed, {
      parentId: draftBranch.parentId,
      branchLabel: draftLabel.trim() || undefined,
      sourceQuote: draftBranch.sourceQuote,
      isBranchStart: true,
      includeSummary: draftIncludeSummary,
    });
    setDraftPrompt('');
    setDraftLabel('');
    onCloseDraftBranch();
  };

  if (openWindows.length === 0) {
    return (
      <section
        aria-label="Folio-Spalten-Ansicht"
        className="flex flex-1 flex-col items-center justify-center h-full min-w-0 bg-[#FAFAFB] dark:bg-[#0D1017] px-4 sm:px-6 pb-16 overflow-y-auto"
      >
        <div className="w-full max-w-2xl space-y-6">
          <h2 className="text-center font-display text-2xl sm:text-3xl font-medium tracking-tight text-slate-800 dark:text-slate-100">
            Womit fangen wir an?
          </h2>

          <GeminiComposer
            value={columnInputs['__empty__'] ?? ''}
            onChange={(nextVal) =>
              setColumnInputs((prev) => ({ ...prev, __empty__: nextVal }))
            }
            attachments={columnAttachments['__empty__'] ?? []}
            onAttachmentsChange={(nextAtts) =>
              setColumnAttachments((prev) => ({ ...prev, __empty__: nextAtts }))
            }
            geminiTools={geminiTools}
            hasGeminiToolsDrawer={hasGeminiToolsDrawer}
            onToggleGeminiTool={onToggleGeminiTool}
            onRequestGeminiTools={onRequestGeminiTools}
            onSubmit={(e) => {
              e.preventDefault();
              const text = (columnInputs['__empty__'] ?? '').trim();
              const atts = columnAttachments['__empty__'] ?? [];
              if ((!text && atts.length === 0) || isStreaming) return;
              onSendMessage(text, {
                parentId: null,
                attachments: atts.length > 0 ? atts : undefined,
              });
              setColumnInputs((prev) => ({ ...prev, __empty__: '' }));
              setColumnAttachments((prev) => ({ ...prev, __empty__: [] }));
            }}
            onStopStreaming={onStopStreaming}
            isStreaming={isStreaming}
            isDictating={Boolean(isDictating && dictatingWindowRootId === '__empty__')}
            onToggleDictation={
              onToggleDictation ? () => handleColumnToggleDictation('__empty__') : undefined
            }
            placeholder="Frag Gemini"
            ariaLabel="Nachricht an Gemini"
          />
        </div>
      </section>
    );
  }

  const draftOriginNode = draftBranch ? conversation.nodes[draftBranch.parentId] ?? null : null;
  const draftParentWindowRootId = draftBranch
    ? findBranchRootForNode(conversation, draftBranch.parentId)
    : null;
  const draftInsertAfterIdx = draftParentWindowRootId
    ? openWindows.findIndex((w) => w.rootId === draftParentWindowRootId)
    : openWindows.length - 1;

  const draftTokenEstimate = draftBranch
    ? draftIncludeSummary
      ? buildSmartBranchContext(conversation, draftBranch.parentId, {
          mode: contextMode,
          isStartingNewBranch: true,
          sourceQuote: draftBranch.sourceQuote,
          nextUserMessage: draftPrompt,
        }).estimatedTokens
      : estimateTokens(`${draftBranch.sourceQuote ?? ''} ${draftPrompt}`)
    : 0;

  const renderDraftPane = () => {
    if (!draftBranch) return null;
    const isStackedDraft = !isFocusMode && isHorizontal;
    return (
      <aside
        key="folio-draft-branch-pane"
        ref={draftPaneRef}
        aria-label="Neues Branch-Fenster"
        data-testid="folio-draft-branch-pane"
        className={`flex flex-col shrink-0 bg-white dark:bg-[#11151E] ring-2 ring-inset ring-blue-500/40 ${
          isStackedDraft
            ? 'w-full h-[52vh] min-h-[320px] border-b border-slate-200/90 dark:border-slate-800/90'
            : 'h-full w-[88vw] sm:w-[440px] lg:w-[470px] xl:w-[500px]'
        }`}
      >
        <div className="px-4 py-3 border-b border-slate-200/80 dark:border-slate-800/90 flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <GitBranchPlus
              className="h-4 w-4 text-blue-600 dark:text-blue-400 shrink-0"
              aria-hidden="true"
            />
            <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
              Neue Abzweigung (Neuer Gemini-Chat)
            </h2>
          </div>
          <button
            type="button"
            onClick={onCloseDraftBranch}
            aria-label="Neues Branch-Fenster schließen"
            className="inline-flex h-7 w-7 items-center justify-center rounded-md text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-4 py-5 space-y-4">
          {draftOriginNode && (
            <div className="space-y-1">
              <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                Abzweigung von
              </div>
              <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-300 rounded-lg border border-slate-200/80 dark:border-slate-800 bg-slate-50/80 dark:bg-[#141821] px-3 py-2 line-clamp-3">
                {deriveBranchLabel(draftOriginNode.content, 160)}
              </p>
            </div>
          )}

          {draftBranch.sourceQuote && (
            <div className="space-y-1">
              <div className="text-[11px] font-medium text-blue-700 dark:text-blue-400">
                Markierte Zitierung (wird mitgegeben)
              </div>
              <div className="flex items-start gap-2 rounded-lg border border-blue-200 dark:border-blue-900/70 bg-blue-50/60 dark:bg-blue-950/30 px-3 py-2.5 text-xs text-slate-800 dark:text-slate-200 max-h-36 overflow-y-auto">
                <Quote
                  className="h-3.5 w-3.5 mt-0.5 text-blue-600 dark:text-blue-400 shrink-0"
                  aria-hidden="true"
                />
                <span className="italic leading-relaxed">„{draftBranch.sourceQuote}“</span>
              </div>
            </div>
          )}

          <form onSubmit={handleDraftSubmit} className="space-y-3.5 pt-1">
            <div className="space-y-1">
              <label
                htmlFor="folio-draft-branch-name"
                className="block text-xs font-medium text-slate-700 dark:text-slate-300"
              >
                Branch-Name (optional)
              </label>
              <input
                id="folio-draft-branch-name"
                type="text"
                value={draftLabel}
                onChange={(e) => setDraftLabel(e.target.value)}
                placeholder="z. B. Kostenanalyse, Alternative B..."
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/60 dark:bg-[#161B26] px-3 py-2 text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:border-blue-500 focus:bg-white dark:focus:bg-[#141925] focus:outline-none"
              />
            </div>

            {/* Default-ON Checkbox for Context Summary */}
            <label className="flex items-start gap-2.5 rounded-lg border border-slate-200/90 dark:border-slate-800 bg-slate-50/70 dark:bg-[#151A25] px-3 py-2.5 cursor-pointer select-none hover:border-blue-300 dark:hover:border-blue-700/70 transition-colors">
              <input
                type="checkbox"
                checked={draftIncludeSummary}
                onChange={(e) => setDraftIncludeSummary(e.target.checked)}
                data-testid="draft-include-summary-checkbox"
                className="mt-0.5 h-4 w-4 rounded border-slate-300 dark:border-slate-600 text-blue-600 focus:ring-blue-500 cursor-pointer shrink-0"
              />
              <div className="min-w-0">
                <div className="text-xs font-medium text-slate-800 dark:text-slate-200">
                  Kurzes Kontext-Summary mitgeben
                </div>
                <p className="mt-0.5 text-[11px] leading-snug text-slate-500 dark:text-slate-400">
                  {draftIncludeSummary
                    ? draftBranch.sourceQuote
                      ? 'Neuer Gemini-Chat startet mit kompaktem Summary + markierter Zitierung.'
                      : 'Neuer Gemini-Chat startet mit kompaktem Summary des bisherigen Verlaufs.'
                    : draftBranch.sourceQuote
                      ? 'Sauberer neuer Gemini-Chat ohne Verlauf-Summary (nur Zitierung + deine Frage).'
                      : 'Sauberer neuer Gemini-Chat ohne Verlauf-Summary (nur deine Frage).'}
                </p>
              </div>
            </label>

            <div className="space-y-1">
              <label
                htmlFor="folio-draft-branch-prompt"
                className="block text-xs font-medium text-slate-700 dark:text-slate-300"
              >
                Deine Frage für diesen Branch
              </label>
              <textarea
                ref={draftTextareaRef}
                id="folio-draft-branch-prompt"
                rows={4}
                value={draftPrompt}
                onChange={(e) => setDraftPrompt(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    handleDraftSubmit(e);
                  }
                }}
                placeholder={
                  draftBranch.sourceQuote
                    ? 'Frage oder Vertiefung zur markierten Textstelle...'
                    : 'Welche Richtung möchtest du in diesem neuen Chat verfolgen?'
                }
                className="w-full resize-none rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/60 dark:bg-[#161B26] px-3 py-2.5 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:border-blue-500 focus:bg-white dark:focus:bg-[#141925] focus:outline-none leading-relaxed"
              />
            </div>

            <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
              <span data-testid="context-token-estimate">
                {draftIncludeSummary
                  ? contextMode === 'compact'
                    ? 'Neuer Chat: Kurzes Summary + Bezug'
                    : 'Neuer Chat: Kompletter Verlauf'
                  : 'Sauberer neuer Chat (ohne Summary)'}
                {' · ~'}
                {draftTokenEstimate} Tokens
              </span>
              {draftIncludeSummary && (
                <button
                  type="button"
                  onClick={onToggleContextMode}
                  className="font-medium text-blue-600 dark:text-blue-400 hover:underline underline-offset-2 whitespace-nowrap"
                >
                  {contextMode === 'compact' ? 'Voll' : 'Sparsam'}
                </button>
              )}
            </div>

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={onCloseDraftBranch}
                className="rounded-lg px-3 py-2 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
              >
                Abbrechen
              </button>
              <button
                type="submit"
                disabled={!draftPrompt.trim() || isStreaming}
                className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-40 transition-colors"
              >
                <Send className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Neuen Branch-Chat starten</span>
              </button>
            </div>
          </form>
        </div>
      </aside>
    );
  };

  const visibleWindows = isFocusMode
    ? openWindows[focusedIdx]
      ? [{ win: openWindows[focusedIdx], winIdx: focusedIdx }]
      : []
    : openWindows.map((win, winIdx) => ({ win, winIdx }));

  const focusedWindow = openWindows[focusedIdx] ?? null;
  const focusedWindowColor = focusedWindow
    ? resolveNodeBranchColor(conversation, focusedWindow.rootId)
    : null;

  const prevWindowAriaLabel = isFocusMode
    ? `Zum vorherigen Fenster wechseln (${prevColumnLabel})`
    : isHorizontal
      ? `Zum oberen Fenster wechseln (${prevColumnLabel})`
      : `Zum linken Fenster wechseln (${prevColumnLabel})`;
  const prevWindowTitle = isFocusMode
    ? `Vorheriges Fenster (${prevColumnLabel})`
    : isHorizontal
      ? `Oberes Fenster (${prevColumnLabel})`
      : `Linkes Fenster (${prevColumnLabel})`;
  const nextWindowAriaLabel = isFocusMode
    ? `Zum nächsten Fenster wechseln (${nextColumnLabel})`
    : isHorizontal
      ? `Zum unteren Fenster wechseln (${nextColumnLabel})`
      : `Zum rechten Fenster wechseln (${nextColumnLabel})`;
  const nextWindowTitle = isFocusMode
    ? `Nächstes Fenster (${nextColumnLabel})`
    : isHorizontal
      ? `Unteres Fenster (${nextColumnLabel})`
      : `Rechtes Fenster (${nextColumnLabel})`;

  return (
    <div
      className={`flex flex-1 flex-col h-full min-w-0 overflow-hidden bg-[#F4F6FA] dark:bg-[#0B0E14] ${
        resizingWindowId
          ? isHorizontal
            ? 'select-none cursor-row-resize'
            : 'select-none cursor-col-resize'
          : ''
      }`}
    >
      {/* Multi-Window Navigation Strip + Layout Preset Switcher (Standard | 1 | 2 | 3 | 4) + Split Orientation */}
      <div
        aria-label="Offene parallele Fenster und Fenstergröße"
        className="h-10 shrink-0 border-b border-slate-200/80 dark:border-slate-800/90 bg-white/90 dark:bg-[#10141D]/90 px-3 flex items-center justify-between gap-3"
      >
        <div className="flex items-center gap-2 min-w-0 overflow-x-auto">
          {openWindows.length > 1 && (
            <div className="inline-flex items-center gap-0.5 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#141821] p-0.5 shrink-0">
              <button
                type="button"
                onClick={() => handleStepWindow(-1)}
                disabled={focusedIdx <= 0}
                aria-label={prevWindowAriaLabel}
                title={prevWindowTitle}
                className="inline-flex h-6 w-6 items-center justify-center rounded text-slate-600 dark:text-slate-300 hover:bg-white dark:hover:bg-slate-800 disabled:opacity-30 transition-colors"
              >
                <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => handleStepWindow(1)}
                disabled={focusedIdx >= openWindows.length - 1}
                aria-label={nextWindowAriaLabel}
                title={nextWindowTitle}
                className="inline-flex h-6 w-6 items-center justify-center rounded text-slate-600 dark:text-slate-300 hover:bg-white dark:hover:bg-slate-800 disabled:opacity-30 transition-colors"
              >
                <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          )}

          <div className="flex items-center gap-1.5 min-w-0">
            {openWindows.map((win, idx) => {
              const isFocused = idx === focusedIdx && !draftBranch;
              return (
                <div
                  key={win.rootId}
                  className={`inline-flex items-center gap-1 rounded-md border text-xs transition-colors shrink-0 ${
                    isFocused
                      ? 'border-blue-500/70 bg-blue-50 dark:bg-blue-950/50 text-blue-700 dark:text-blue-200'
                      : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-[#141821] text-slate-600 dark:text-slate-300 hover:border-slate-300 dark:hover:border-slate-700'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => handleFocusWindow(win.rootId)}
                    className="inline-flex items-center gap-1.5 pl-2 pr-1.5 py-1 font-medium whitespace-nowrap"
                  >
                    <span className="font-mono text-[10px] opacity-60 tabular-nums">
                      {String(idx + 1).padStart(2, '0')}
                    </span>
                    {win.geminiChatId && (
                      <span
                        className="h-1.5 w-1.5 rounded-full bg-emerald-500 shrink-0"
                        title={`Eigener Gemini-Chat (${win.geminiChatId})`}
                      />
                    )}
                    <span className="max-w-[140px] truncate">{win.title}</span>
                  </button>
                  {!win.isRootWindow && (
                    <button
                      type="button"
                      onClick={() => handleCloseWindow(win.rootId)}
                      aria-label={`Fenster „${win.title}“ schließen`}
                      title="Fenster schließen"
                      className="inline-flex h-5 w-5 mr-1 items-center justify-center rounded text-slate-400 hover:bg-slate-200/70 hover:text-slate-700 dark:hover:bg-slate-700 dark:hover:text-slate-100 transition-colors"
                    >
                      <X className="h-3 w-3" aria-hidden="true" />
                    </button>
                  )}
                </div>
              );
            })}

            {draftBranch && (
              <span className="inline-flex items-center gap-1 rounded-md border border-dashed border-blue-400 bg-blue-50/70 dark:bg-blue-950/40 px-2 py-1 text-xs font-medium text-blue-700 dark:text-blue-300 whitespace-nowrap shrink-0">
                <GitBranchPlus className="h-3 w-3" aria-hidden="true" />
                <span>Neuer Branch…</span>
              </span>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {/* Column Count / Width Preset Switcher */}
          <div
            role="group"
            aria-label="Anzahl sichtbarer Fenster"
            className="inline-flex items-center gap-0.5 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-100/80 dark:bg-[#141821] p-0.5 text-[11px] shrink-0"
          >
            {(
              [
                {
                  id: 'default',
                  label: 'Standard',
                  title: isHorizontal ? 'Standard-Fensterhöhe' : 'Standard-Fensterbreite',
                },
                { id: 1, label: '1', title: 'Fokus-Modus (1 Fenster vollflächig)' },
                { id: 2, label: '2', title: '2 Fenster im Bild zentrieren' },
                { id: 3, label: '3', title: '3 Fenster im Bild zentrieren' },
                { id: 4, label: '4', title: '4 Fenster im Bild zentrieren' },
              ] as Array<{ id: ColumnLayoutPreset; label: string; title: string }>
            ).map((opt) => {
              const hasCustomSize = isHorizontal
                ? Object.keys(customHeights).length > 0
                : Object.keys(customWidths).length > 0;
              const active =
                opt.id === 1 ? layoutPreset === 1 : layoutPreset === opt.id && !hasCustomSize;
              return (
                <button
                  key={String(opt.id)}
                  type="button"
                  onClick={() => handleSelectLayoutPreset(opt.id)}
                  aria-pressed={active}
                  title={opt.title}
                  data-testid={`columns-preset-${opt.id}`}
                  className={`rounded px-2 py-0.5 font-medium transition-colors whitespace-nowrap cursor-pointer ${
                    active
                      ? 'bg-white dark:bg-[#1E2636] text-blue-700 dark:text-blue-300 shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>

          {/* Direct Split Orientation Switch (Vertikal | Horizontal) */}
          <div
            role="group"
            aria-label="Teilungsrichtung"
            className="inline-flex items-center gap-0.5 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-100/80 dark:bg-[#141821] p-0.5 text-[11px] shrink-0"
          >
            <button
              type="button"
              onClick={() => handleSelectSplitOrientation('vertical')}
              aria-pressed={splitOrientation === 'vertical'}
              title="Vertikal teilen (nebeneinander)"
              data-testid="columns-orientation-vertical"
              className={`inline-flex items-center gap-1 rounded px-2 py-0.5 font-medium transition-colors whitespace-nowrap cursor-pointer ${
                splitOrientation === 'vertical'
                  ? 'bg-white dark:bg-[#1E2636] text-blue-700 dark:text-blue-300 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              <Columns2 className="h-3 w-3 shrink-0" aria-hidden="true" />
              <span>Vertikal</span>
            </button>
            <button
              type="button"
              onClick={() => handleSelectSplitOrientation('horizontal')}
              aria-pressed={splitOrientation === 'horizontal'}
              title="Horizontal teilen (untereinander)"
              data-testid="columns-orientation-horizontal"
              className={`inline-flex items-center gap-1 rounded px-2 py-0.5 font-medium transition-colors whitespace-nowrap cursor-pointer ${
                splitOrientation === 'horizontal'
                  ? 'bg-white dark:bg-[#1E2636] text-blue-700 dark:text-blue-300 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              <Rows2 className="h-3 w-3 shrink-0" aria-hidden="true" />
              <span>Horizontal</span>
            </button>
          </div>
        </div>
      </div>

      {/* Parallel Windows (Vertical columns, Horizontal stack, or Focus Mode) */}
      <section
        ref={scrollContainerRef}
        onScroll={(e) => {
          if (isFocusMode) return;
          if (isHorizontal) {
            saveScrollPosition(`columns-y:${conversation.id}`, e.currentTarget.scrollTop);
          } else {
            saveScrollPosition(`columns-x:${conversation.id}`, e.currentTarget.scrollLeft);
          }
        }}
        aria-label="Folio-Spalten-Ansicht"
        data-testid="folio-columns-view"
        className={`flex flex-1 min-h-0 ${
          isFocusMode
            ? 'flex-row overflow-hidden'
            : isHorizontal
              ? 'flex-col overflow-y-auto overflow-x-hidden'
              : 'flex-row overflow-x-auto overflow-y-hidden'
        }`}
      >
        {visibleWindows.map(({ win, winIdx }) => {
          const lastNode = win.nodes[win.nodes.length - 1];
          const isColumnAbandoned = lastNode?.status === 'abandoned';
          const isFocused = winIdx === focusedIdx;
          const colInput = columnInputs[win.rootId] ?? '';
          const isStreamingInThisWindow =
            isStreaming && win.nodes.some((n) => n.id === streamingNodeId);
          const resolvedColor = resolveNodeBranchColor(conversation, win.rootId);
          const isRenamingThis = renamingWindowRootId === win.rootId;
          const customW = customWidths[win.rootId];
          const customH = customHeights[win.rootId];
          const columnStyle = isFocusMode
            ? undefined
            : isHorizontal
              ? customH
                ? { height: `${customH}px`, minHeight: '180px' }
                : layoutPreset === 2
                  ? { height: '50%', minHeight: '220px' }
                  : layoutPreset === 3
                    ? { height: '33.3333%', minHeight: '200px' }
                    : layoutPreset === 4
                      ? { height: '25%', minHeight: '180px' }
                      : undefined
              : customW
                ? { width: `${customW}px`, minWidth: '240px' }
                : layoutPreset === 2
                  ? { width: '50%', minWidth: '280px' }
                  : layoutPreset === 3
                    ? { width: '33.3333%', minWidth: '260px' }
                    : layoutPreset === 4
                      ? { width: '25%', minWidth: '240px' }
                      : undefined;

          return (
            <div key={win.rootId} className="contents">
              <div
                ref={(el) => {
                  windowRefs.current[win.rootId] = el;
                }}
                onMouseDown={() => setFocusedWindowRootId(win.rootId)}
                data-testid={`folio-column-${winIdx}`}
                style={columnStyle}
                className={`relative flex flex-col bg-[#FAFAFB] dark:bg-[#0D1017] transition-shadow ${
                  isFocusMode
                    ? `flex-1 min-w-0 h-full ${
                        draftBranch ? 'border-r border-slate-200/90 dark:border-slate-800/90' : ''
                      }`
                    : isHorizontal
                      ? `w-full shrink-0 border-b border-slate-200/90 dark:border-slate-800/90 ${
                          columnStyle ? '' : 'h-[52vh] min-h-[300px]'
                        }`
                      : `h-full shrink-0 border-r border-slate-200/90 dark:border-slate-800/90 ${
                          columnStyle ? '' : 'w-[88vw] sm:w-[420px] lg:w-[440px] xl:w-[460px]'
                        }`
                } ${
                  !isFocusMode && isFocused && openWindows.length > 1
                    ? 'ring-2 ring-inset ring-blue-500/35'
                    : ''
                }`}
              >
                {/* Draggable Resize Handle (Right-Edge for Vertical, Bottom-Edge for Horizontal, hidden in Focus Mode) */}
                {!isFocusMode &&
                  (isHorizontal ? (
                    <div
                      role="separator"
                      aria-orientation="horizontal"
                      aria-label={`Höhe von Fenster „${win.title}“ anpassen`}
                      title="Ziehen zum Anpassen · Doppelklick zum Zurücksetzen"
                      onDoubleClick={(e) => {
                        e.stopPropagation();
                        setCustomHeights((prev) => {
                          const next = { ...prev };
                          delete next[win.rootId];
                          return next;
                        });
                      }}
                      onPointerDown={(e) => {
                        if (e.button !== 0) return;
                        e.preventDefault();
                        e.stopPropagation();
                        const colEl = windowRefs.current[win.rootId];
                        if (!colEl) return;
                        resizeCleanupRef.current?.();
                        const pointerId = e.pointerId;
                        const startY = e.clientY;
                        const startHeight = colEl.getBoundingClientRect().height;
                        setResizingWindowId(win.rootId);

                        const onMove = (ev: PointerEvent) => {
                          if (ev.pointerId !== pointerId) return;
                          const nextH = Math.max(
                            180,
                            Math.min(1200, Math.round(startHeight + (ev.clientY - startY)))
                          );
                          setCustomHeights((prev) => ({ ...prev, [win.rootId]: nextH }));
                        };
                        const cleanup = () => {
                          setResizingWindowId(null);
                          window.removeEventListener('pointermove', onMove);
                          window.removeEventListener('pointerup', onUp);
                          window.removeEventListener('pointercancel', onUp);
                          window.removeEventListener('blur', cleanup);
                          if (resizeCleanupRef.current === cleanup) {
                            resizeCleanupRef.current = null;
                          }
                        };
                        const onUp = (ev: PointerEvent) => {
                          if (ev.pointerId !== pointerId) return;
                          cleanup();
                        };
                        resizeCleanupRef.current = cleanup;
                        window.addEventListener('pointermove', onMove);
                        window.addEventListener('pointerup', onUp);
                        window.addEventListener('pointercancel', onUp);
                        window.addEventListener('blur', cleanup);
                      }}
                      className={`absolute left-0 right-0 bottom-0 h-1.5 z-20 cursor-row-resize transition-colors ${
                        resizingWindowId === win.rootId
                          ? 'bg-blue-500/45'
                          : 'hover:bg-blue-500/25'
                      }`}
                    />
                  ) : (
                    <div
                      role="separator"
                      aria-orientation="vertical"
                      aria-label={`Breite von Fenster „${win.title}“ anpassen`}
                      title="Ziehen zum Anpassen · Doppelklick zum Zurücksetzen"
                      onDoubleClick={(e) => {
                        e.stopPropagation();
                        setCustomWidths((prev) => {
                          const next = { ...prev };
                          delete next[win.rootId];
                          return next;
                        });
                      }}
                      onPointerDown={(e) => {
                        if (e.button !== 0) return;
                        e.preventDefault();
                        e.stopPropagation();
                        const colEl = windowRefs.current[win.rootId];
                        if (!colEl) return;
                        resizeCleanupRef.current?.();
                        const pointerId = e.pointerId;
                        const startX = e.clientX;
                        const startWidth = colEl.getBoundingClientRect().width;
                        setResizingWindowId(win.rootId);

                        const onMove = (ev: PointerEvent) => {
                          if (ev.pointerId !== pointerId) return;
                          const nextW = Math.max(
                            240,
                            Math.min(960, Math.round(startWidth + (ev.clientX - startX)))
                          );
                          setCustomWidths((prev) => ({ ...prev, [win.rootId]: nextW }));
                        };
                        const cleanup = () => {
                          setResizingWindowId(null);
                          window.removeEventListener('pointermove', onMove);
                          window.removeEventListener('pointerup', onUp);
                          window.removeEventListener('pointercancel', onUp);
                          window.removeEventListener('blur', cleanup);
                          if (resizeCleanupRef.current === cleanup) {
                            resizeCleanupRef.current = null;
                          }
                        };
                        const onUp = (ev: PointerEvent) => {
                          if (ev.pointerId !== pointerId) return;
                          cleanup();
                        };
                        resizeCleanupRef.current = cleanup;
                        window.addEventListener('pointermove', onMove);
                        window.addEventListener('pointerup', onUp);
                        window.addEventListener('pointercancel', onUp);
                        window.addEventListener('blur', cleanup);
                      }}
                      className={`absolute top-0 right-0 bottom-0 w-1.5 z-20 cursor-col-resize transition-colors ${
                        resizingWindowId === win.rootId
                          ? 'bg-blue-500/45'
                          : 'hover:bg-blue-500/25'
                      }`}
                    />
                  ))}
                {/* Window Header */}
                <div
                  style={
                    resolvedColor
                      ? {
                          backgroundColor: hexToRgba(resolvedColor.color, 0.35),
                          borderBottomColor: darkenHex(resolvedColor.color, 0.78),
                        }
                      : undefined
                  }
                  className="px-4 py-2.5 border-b border-slate-200/80 dark:border-slate-800/90 bg-white dark:bg-[#11151E] shrink-0 space-y-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0 flex-1">
                      <span
                        className={`font-mono text-[11px] font-medium tabular-nums shrink-0 ${
                          isFocused
                            ? 'text-blue-600 dark:text-blue-400'
                            : 'text-slate-400 dark:text-slate-500'
                        }`}
                      >
                        {String(winIdx + 1).padStart(2, '0')}
                      </span>
                      {resolvedColor && (
                        <span
                          className="h-2.5 w-2.5 rounded-full shrink-0 border"
                          style={{
                            backgroundColor: resolvedColor.color,
                            borderColor: darkenHex(resolvedColor.color, 0.65),
                          }}
                          aria-hidden="true"
                        />
                      )}
                      {isRenamingThis && onRenameBranch ? (
                        <form
                          onSubmit={(e) => {
                            e.preventDefault();
                            onRenameBranch(win.rootId, renameDraft.trim());
                            setRenamingWindowRootId(null);
                          }}
                          className="flex items-center gap-1 flex-1 min-w-0"
                        >
                          <input
                            type="text"
                            value={renameDraft}
                            onChange={(e) => setRenameDraft(e.target.value)}
                            autoFocus
                            onKeyDown={(e) => {
                              if (e.key === 'Escape') setRenamingWindowRootId(null);
                            }}
                            placeholder="Zweig-Titel..."
                            className="flex-1 min-w-0 rounded-md border border-blue-500 bg-white dark:bg-slate-900 px-2 py-0.5 text-xs text-slate-900 dark:text-slate-100 focus:outline-none"
                          />
                          <button
                            type="submit"
                            aria-label="Titel speichern"
                            className="inline-flex h-6 w-6 items-center justify-center rounded-md bg-blue-600 text-white hover:bg-blue-700 shrink-0"
                          >
                            <Check className="h-3 w-3" aria-hidden="true" />
                          </button>
                        </form>
                      ) : (
                        <>
                          <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                            {win.title}
                          </h2>
                          {onRenameBranch && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setRenameDraft(conversation.nodes[win.rootId]?.branchLabel ?? '');
                                setRenamingWindowRootId(win.rootId);
                              }}
                              aria-label="Zweig-Titel bearbeiten"
                              title="Titel bearbeiten"
                              className="inline-flex h-6 w-6 items-center justify-center rounded text-slate-400 hover:bg-slate-200/60 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200 shrink-0"
                            >
                              <Pencil className="h-3 w-3" aria-hidden="true" />
                            </button>
                          )}
                        </>
                      )}
                      {win.geminiChatId && (
                        <span
                          title={`Eigener Gemini-Chat: ${win.geminiChatId}`}
                          className="inline-flex items-center gap-1 rounded-full bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200/80 dark:border-emerald-800/70 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700 dark:text-emerald-300 shrink-0"
                        >
                          <Link2 className="h-2.5 w-2.5" aria-hidden="true" />
                          <span>Chat</span>
                        </span>
                      )}
                      {isColumnAbandoned && (
                        <span className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-700 dark:text-amber-400 shrink-0">
                          <Ban className="h-3 w-3" aria-hidden="true" />
                          <span>Abgebrochen</span>
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          if (isFocusMode) {
                            handleExitFocusMode();
                          } else {
                            handleEnterFocusMode(win.rootId);
                          }
                        }}
                        aria-label={
                          isFocusMode
                            ? 'Fokus-Modus beenden'
                            : `Fenster „${win.title}“ im Fokus-Modus öffnen`
                        }
                        title={
                          isFocusMode
                            ? 'Fokus-Modus beenden (Esc)'
                            : 'Fokus-Modus (Fenster maximieren)'
                        }
                        data-testid={`folio-column-focus-toggle-${winIdx}`}
                        className={`inline-flex h-7 w-7 items-center justify-center rounded-md transition-colors cursor-pointer ${
                          isFocusMode
                            ? 'bg-blue-50 text-blue-600 hover:bg-blue-100 dark:bg-blue-950/60 dark:text-blue-400 dark:hover:bg-blue-900/60'
                            : 'text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200'
                        }`}
                      >
                        {isFocusMode ? (
                          <Minimize2 className="h-3.5 w-3.5" aria-hidden="true" />
                        ) : (
                          <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onDeleteSubtree(win.rootId);
                        }}
                        aria-label={
                          win.isRootWindow
                            ? `Hauptchat „${win.title}“ und alle Sub-Branches löschen`
                            : `Branch „${win.title}“ löschen`
                        }
                        title={
                          win.isRootWindow
                            ? 'Gesamten Hauptchat inkl. aller Sub-Branches in Folio & Gemini löschen'
                            : 'Diesen Branch (und zugehörigen Gemini-Chat) löschen'
                        }
                        className="inline-flex h-7 w-7 items-center justify-center rounded-md text-slate-400 hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950/50 dark:hover:text-red-400 transition-colors"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                      {!win.isRootWindow && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleCloseWindow(win.rootId);
                          }}
                          aria-label={`Branch-Spalte "${win.title}" schließen`}
                          title="Fenster schließen (Chat bleibt im Baum gespeichert)"
                          className="inline-flex h-7 w-7 items-center justify-center rounded-md text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200 transition-colors"
                        >
                          <X className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Source Quote Reference if this branch was created from highlighted text */}
                  {win.sourceQuote && (
                    <div className="flex items-start gap-2 rounded-lg border border-blue-200/80 dark:border-blue-900/70 bg-blue-50/50 dark:bg-blue-950/25 px-2.5 py-1.5 text-xs text-slate-700 dark:text-slate-300">
                      <Quote
                        className="h-3.5 w-3.5 mt-0.5 text-blue-600 dark:text-blue-400 shrink-0"
                        aria-hidden="true"
                      />
                      <span className="italic line-clamp-2">„{win.sourceQuote}“</span>
                    </div>
                  )}
                </div>

                {/* Messages inside this Window */}
                <div
                  ref={(el) => {
                    columnScrollRefs.current[win.rootId] = el;
                  }}
                  onScroll={(e) => {
                    const el = e.currentTarget;
                    saveScrollPosition(`column-y:${conversation.id}:${win.rootId}`, el.scrollTop);
                    const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
                    if (programmaticColScrollRef.current[win.rootId]) {
                      if (dist <= 36) {
                        programmaticColScrollRef.current[win.rootId] = false;
                        if (smoothScrollTimersRef.current[win.rootId] !== undefined) {
                          window.clearTimeout(smoothScrollTimersRef.current[win.rootId]);
                          delete smoothScrollTimersRef.current[win.rootId];
                        }
                      }
                      scheduleEmitViewportMarkers();
                      return;
                    }
                    if (dist <= 36) {
                      pinnedColumnsRef.current[win.rootId] = true;
                      setDetachedColumns((prev) =>
                        prev[win.rootId] ? { ...prev, [win.rootId]: false } : prev
                      );
                    } else if (dist > 72) {
                      pinnedColumnsRef.current[win.rootId] = false;
                      setDetachedColumns((prev) =>
                        prev[win.rootId] ? prev : { ...prev, [win.rootId]: true }
                      );
                    }
                    scheduleEmitViewportMarkers();
                  }}
                  onWheel={(e) => {
                    if (e.deltaY < 0) {
                      programmaticColScrollRef.current[win.rootId] = false;
                      if (pinnedColumnsRef.current[win.rootId] !== false) {
                        pinnedColumnsRef.current[win.rootId] = false;
                        setDetachedColumns((prev) =>
                          prev[win.rootId] ? prev : { ...prev, [win.rootId]: true }
                        );
                      }
                    }
                  }}
                  onTouchStart={() => {
                    programmaticColScrollRef.current[win.rootId] = false;
                  }}
                  className="flex-1 overflow-y-auto px-4 py-4 space-y-4"
                >
                  {win.nodes.map((node) => {
                    const isStreamingThis = isStreaming && streamingNodeId === node.id;
                    const isAbandoned = node.status === 'abandoned';
                    const isDraftOrigin = draftBranch?.parentId === node.id;
                    const outgoingBranches = getOutgoingBranchChildren(conversation, node.id);

                    if (node.role === 'user') {
                      const isEditingThis = editingUserNodeId === node.id;
                      return (
                        <div
                          key={node.id}
                          data-column-node-id={node.id}
                          className="flex justify-end"
                        >
                          <div
                            className={`rounded-xl border transition-all ${
                              isEditingThis
                                ? 'w-full border-blue-500 bg-white dark:bg-[#141821] px-3.5 py-3'
                                : 'user-prompt-bubble w-[92%] rounded-tr-sm border-blue-600 dark:border-blue-500 bg-blue-600 dark:bg-blue-600/95 text-white px-3.5 py-2.5 shadow-sm'
                            }`}
                          >
                            <div
                              className={`flex items-center justify-between gap-2 mb-1 text-[11px] ${
                                isEditingThis
                                  ? 'text-slate-500 dark:text-slate-400'
                                  : 'text-blue-100/90'
                              }`}
                            >
                              <span
                                className={`inline-flex items-center gap-1 font-semibold ${
                                  isEditingThis
                                    ? 'text-slate-700 dark:text-slate-300'
                                    : 'text-white'
                                }`}
                              >
                                <User className="h-3 w-3 shrink-0" aria-hidden="true" />
                                <span>Du</span>
                              </span>
                              <div className="flex items-center gap-1.5">
                                {onEditAndResendNode && !isEditingThis && (
                                  <button
                                    type="button"
                                    disabled={isStreaming}
                                    onClick={() => {
                                      setEditingUserNodeId(node.id);
                                      setEditDraft(node.content);
                                    }}
                                    aria-label="Prompt bearbeiten"
                                    title="Prompt in Gemini bearbeiten"
                                    className="inline-flex items-center gap-1 text-[11px] text-blue-100/85 hover:text-white disabled:opacity-40 cursor-pointer"
                                  >
                                    <Pencil className="h-3 w-3" aria-hidden="true" />
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => handleCopy(node)}
                                  aria-label="Nachricht kopieren"
                                  className={`inline-flex items-center gap-1 text-[11px] cursor-pointer ${
                                    isEditingThis
                                      ? 'text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'
                                      : 'text-blue-100/85 hover:text-white'
                                  }`}
                                >
                                  {copiedId === node.id ? (
                                    <Check
                                      className={`h-3 w-3 ${isEditingThis ? 'text-emerald-600' : 'text-emerald-200'}`}
                                      aria-hidden="true"
                                    />
                                  ) : (
                                    <Copy className="h-3 w-3" aria-hidden="true" />
                                  )}
                                </button>
                              </div>
                            </div>
                            {isEditingThis ? (
                              <form
                                onSubmit={(e) => {
                                  e.preventDefault();
                                  const trimmed = editDraft.trim();
                                  if (!trimmed || isStreaming || !onEditAndResendNode) return;
                                  onEditAndResendNode(node.id, trimmed);
                                  setEditingUserNodeId(null);
                                  setEditDraft('');
                                }}
                                className="space-y-2 mt-1.5"
                              >
                                <textarea
                                  rows={3}
                                  value={editDraft}
                                  onChange={(e) => setEditDraft(e.target.value)}
                                  aria-label="Prompt bearbeiten"
                                  className="w-full resize-none rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100 focus:border-blue-500 focus:outline-none"
                                />
                                <div className="flex items-center justify-end gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => setEditingUserNodeId(null)}
                                    className="rounded-md px-2 py-1 text-[11px] font-medium text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                                  >
                                    Abbrechen
                                  </button>
                                  <button
                                    type="submit"
                                    disabled={!editDraft.trim() || isStreaming}
                                    className="inline-flex items-center gap-1 rounded-md bg-blue-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-blue-700 disabled:opacity-40 cursor-pointer"
                                  >
                                    <Send className="h-3 w-3" aria-hidden="true" />
                                    <span>Speichern</span>
                                  </button>
                                </div>
                              </form>
                            ) : (
                              <>
                                {node.attachments && node.attachments.length > 0 && (
                                  <div className="mb-2 flex flex-wrap gap-1.5">
                                    {node.attachments.map((att) =>
                                      att.mimeType.startsWith('image/') && att.dataUrl ? (
                                        <img
                                          key={att.id}
                                          src={att.dataUrl}
                                          alt={att.name}
                                          className="h-18 w-18 rounded-lg object-cover border border-white/25"
                                        />
                                      ) : (
                                        <span
                                          key={att.id}
                                          className="inline-flex items-center gap-1 rounded-md border border-white/20 bg-white/15 px-2 py-0.5 text-[11px] text-white"
                                        >
                                          <FileText className="h-3 w-3 text-blue-100 shrink-0" aria-hidden="true" />
                                          <span className="truncate max-w-[140px]">{att.name}</span>
                                        </span>
                                      )
                                    )}
                                  </div>
                                )}
                                <StreamingText
                                  text={node.content}
                                  isStreaming={false}
                                  geminiChatId={node.geminiChatId ?? win.geminiChatId}
                                  className="text-sm leading-relaxed text-white break-words"
                                />
                              </>
                            )}
                          </div>
                        </div>
                      );
                    }

                    const displayContent = isStreamingThis ? streamingText : node.content;
                    const showThinkingState =
                      isStreamingThis && !displayContent && streamingPhase === 'thinking';

                    return (
                      <div
                        key={node.id}
                        data-column-node-id={node.id}
                        data-branchable-node-id={node.id}
                        className={`rounded-xl border px-3.5 py-3 transition-colors ${
                          isDraftOrigin
                            ? 'border-blue-500 bg-blue-50/40 dark:bg-blue-950/20'
                            : 'border-slate-200/80 dark:border-slate-800/90 bg-white dark:bg-[#121620]'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2 mb-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <Sparkles
                              className="h-3 w-3 text-blue-600 dark:text-blue-400 shrink-0"
                              aria-hidden="true"
                            />
                            <span className="font-medium text-slate-800 dark:text-slate-200 shrink-0">
                              Gemini
                            </span>
                            {(() => {
                              const badgeLabel = getNodeModelBadgeLabel(node);
                              return badgeLabel && !isStreamingThis ? (
                                <>
                                  <span aria-hidden="true">·</span>
                                  <span className="text-[10.5px] truncate max-w-[140px]">
                                    {badgeLabel}
                                  </span>
                                </>
                              ) : null;
                            })()}
                            {isStreamingThis && (
                              <span className="inline-flex items-center gap-1 text-blue-600 dark:text-blue-400 font-medium">
                                <span className="h-1.5 w-1.5 rounded-full bg-blue-600 dark:bg-blue-400 animate-pulse" />
                                <span>
                                  {showThinkingState ? 'denkt nach…' : 'schreibt live…'}
                                </span>
                              </span>
                            )}
                          </div>
                          {outgoingBranches.length > 0 && (
                            <span className="inline-flex items-center gap-1 text-[10px] font-medium text-blue-600 dark:text-blue-400 tabular-nums">
                              <GitBranch className="h-3 w-3" aria-hidden="true" />
                              <span>
                                {outgoingBranches.length}{' '}
                                {outgoingBranches.length === 1 ? 'Abzweigung' : 'Abzweigungen'}
                              </span>
                            </span>
                          )}
                        </div>

                        {node.error ? (
                          <div className="rounded-lg border border-red-200 dark:border-red-900/70 bg-red-50/70 dark:bg-red-950/30 p-3 text-xs text-red-800 dark:text-red-200 space-y-2">
                            <div className="flex items-start gap-2">
                              <AlertCircle className="h-3.5 w-3.5 mt-0.5 shrink-0" aria-hidden="true" />
                              <span>{node.error}</span>
                            </div>
                            <button
                              type="button"
                              onClick={() => onRetryNode(node.id)}
                              disabled={isStreaming}
                              className="inline-flex items-center gap-1 rounded-md bg-white dark:bg-slate-900 border border-red-200 dark:border-red-800 px-2.5 py-1 text-[11px] font-medium text-red-700 dark:text-red-300"
                            >
                              <RotateCcw className="h-3 w-3" aria-hidden="true" />
                              <span>Erneut versuchen</span>
                            </button>
                          </div>
                        ) : showThinkingState ? (
                          <div className="flex items-center gap-2 py-1 text-xs text-slate-500 dark:text-slate-400">
                            <span className="flex gap-1" aria-hidden="true">
                              <span className="h-1.5 w-1.5 rounded-full bg-blue-500/80 animate-bounce [animation-delay:-0.25s]" />
                              <span className="h-1.5 w-1.5 rounded-full bg-blue-500/80 animate-bounce [animation-delay:-0.12s]" />
                              <span className="h-1.5 w-1.5 rounded-full bg-blue-500/80 animate-bounce" />
                            </span>
                            <span>Antwort wird vorbereitet…</span>
                          </div>
                        ) : (
                          <StreamingText
                            text={displayContent}
                            isStreaming={isStreamingThis}
                            phase={streamingPhase}
                            geminiChatId={node.geminiChatId ?? win.geminiChatId}
                            branchHighlights={
                              isStreamingThis
                                ? undefined
                                : buildNodeTextBranchHighlights(conversation, node.id, {
                                    queuedBranches,
                                    draftQuote:
                                      draftBranch?.parentId === node.id
                                        ? draftBranch.sourceQuote
                                        : null,
                                    openBranchIds: openWindowIdsSet,
                                    visibility: highlightVisibility,
                                    noteHighlights: conversation.notes?.highlights,
                                  })
                            }
                            viewMode="columns"
                            onBranchHighlightClick={(highlights, anchorRect) =>
                              handleColumnBranchHighlightClick(win.rootId, highlights, anchorRect)
                            }
                            onSuggestedPrompt={
                              !isStreaming
                                ? (promptText) => {
                                    setFocusedWindowRootId(win.rootId);
                                    onSendMessage(promptText, {
                                      parentId: node.id,
                                      isBranchStart: false,
                                      preferNativeFollowUpChip: true,
                                    });
                                  }
                                : undefined
                            }
                            className="folio-column-markdown text-sm text-slate-800 dark:text-slate-200"
                          />
                        )}

                        {/* Inline Outgoing Branches attached to this message */}
                        {outgoingBranches.length > 0 && (
                          <div className="mt-2.5 pt-2 border-t border-slate-100 dark:border-slate-800/80 flex flex-wrap items-center gap-1.5">
                            {outgoingBranches.map((branchRoot, bIdx) => {
                              const isOpen = openWindowIdsSet.has(branchRoot.id);
                              const label =
                                branchRoot.branchLabel?.trim() ||
                                (branchRoot.sourceQuote
                                  ? deriveBranchLabel(branchRoot.sourceQuote, 22)
                                  : undefined) ||
                                deriveBranchLabel(branchRoot.content, 22) ||
                                `Branch ${bIdx + 1}`;
                              const isMergeBranch = Boolean(
                                branchRoot.mergeParentIds && branchRoot.mergeParentIds.length >= 2
                              );
                              return (
                                <button
                                  key={branchRoot.id}
                                  type="button"
                                  onClick={() =>
                                    handleOpenOrFocusBranchWindow(branchRoot.id, win.rootId)
                                  }
                                  title={
                                    isOpen
                                      ? `Zu offenem Fenster „${label}“ springen`
                                      : `Branch „${label}“ parallel rechts öffnen`
                                  }
                                  className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium transition-colors whitespace-nowrap ${
                                    isOpen
                                      ? 'border-blue-600 bg-blue-600 text-white'
                                      : isMergeBranch
                                        ? 'border-violet-200 dark:border-violet-800/80 bg-violet-50/70 dark:bg-violet-950/35 text-violet-700 dark:text-violet-300 hover:border-violet-400 dark:hover:border-violet-500/70'
                                        : 'border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#161C29] text-slate-700 dark:text-slate-200 hover:border-blue-400 dark:hover:border-blue-500/70'
                                  }`}
                                >
                                  {isMergeBranch ? (
                                    <GitMerge className="h-3 w-3 shrink-0" aria-hidden="true" />
                                  ) : (
                                    <GitBranch className="h-3 w-3 shrink-0" aria-hidden="true" />
                                  )}
                                  <span className="max-w-[160px] truncate">{label}</span>
                                </button>
                              );
                            })}
                          </div>
                        )}

                        {/* Message Actions */}
                        {!isStreamingThis && (
                          <div className="mt-2.5 pt-2 border-t border-slate-100 dark:border-slate-800/80 flex flex-wrap items-center gap-0.5">
                            <button
                              type="button"
                              onClick={() => onOpenDraftBranch({ parentId: node.id })}
                              className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-[11px] font-medium text-blue-700 dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-950/40 transition-colors whitespace-nowrap"
                            >
                              <GitBranchPlus className="h-3 w-3" aria-hidden="true" />
                              <span>Abzweigen</span>
                            </button>

                            {onQueueBranchNode && (
                              <button
                                type="button"
                                onClick={() => onQueueBranchNode(node.id)}
                                title="Ohne Markierung in der Branch-Merkliste vormerken"
                                className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-[11px] font-medium text-violet-700 dark:text-violet-400 hover:bg-violet-50 dark:hover:bg-violet-950/40 transition-colors whitespace-nowrap cursor-pointer"
                              >
                                <BookmarkPlus className="h-3 w-3" aria-hidden="true" />
                                <span>Vormerken</span>
                              </button>
                            )}

                            <div data-column-action-menu="true" className="relative inline-flex items-center">
                              <button
                                type="button"
                                onClick={() => {
                                  setOpenRetryMenuNodeId(null);
                                  onRetryNode(node.id, 'refresh');
                                }}
                                disabled={isStreaming}
                                title="Antwort erneut generieren"
                                className="inline-flex items-center gap-1 rounded-l-md px-1.5 py-1 text-[11px] font-medium text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40 transition-colors whitespace-nowrap cursor-pointer"
                              >
                                <RotateCcw className="h-3 w-3" aria-hidden="true" />
                                <span>Wiederholen</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setOpenMoreMenuNodeId(null);
                                  setOpenRetryMenuNodeId((prev) =>
                                    prev === node.id ? null : node.id
                                  );
                                }}
                                disabled={isStreaming}
                                aria-label="Antwort anpassen"
                                title="Antwort anpassen (Länger / Kürzer / Einfacher…)"
                                className="inline-flex items-center justify-center rounded-r-md px-0.5 py-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200 disabled:opacity-40 transition-colors cursor-pointer"
                              >
                                <ChevronDown className="h-3 w-3" aria-hidden="true" />
                              </button>
                              {openRetryMenuNodeId === node.id && (
                                <div
                                  role="menu"
                                  className="absolute left-0 bottom-full mb-1.5 z-30 min-w-[148px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#181f2c] p-1 shadow-lg text-xs"
                                >
                                  {(
                                    [
                                      { mode: 'refresh', label: 'Wiederholen' },
                                      { mode: 'longer', label: 'Länger' },
                                      { mode: 'shorter', label: 'Kürzer' },
                                      { mode: 'simpler', label: 'Einfacher' },
                                      { mode: 'casual', label: 'Lockerer' },
                                      { mode: 'professional', label: 'Professioneller' },
                                    ] as const
                                  ).map((opt) => (
                                    <button
                                      key={opt.mode}
                                      type="button"
                                      role="menuitem"
                                      onClick={() => {
                                        setOpenRetryMenuNodeId(null);
                                        onRetryNode(node.id, opt.mode);
                                      }}
                                      className="flex w-full items-center rounded-lg px-2.5 py-1.5 text-left font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                                    >
                                      {opt.label}
                                    </button>
                                  ))}
                                </div>
                              )}
                            </div>

                            <button
                              type="button"
                              onClick={() => handleCopy(node)}
                              className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-[11px] font-medium text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap cursor-pointer"
                            >
                              {copiedId === node.id ? (
                                <Check className="h-3 w-3 text-emerald-600" aria-hidden="true" />
                              ) : (
                                <Copy className="h-3 w-3" aria-hidden="true" />
                              )}
                              <span>{copiedId === node.id ? 'Kopiert' : 'Kopieren'}</span>
                            </button>

                            {onToggleTtsNode && (
                              <button
                                type="button"
                                onClick={() => onToggleTtsNode(node.id)}
                                aria-label={speakingNodeId === node.id ? 'Vorlesen stoppen' : 'Vorlesen'}
                                title={speakingNodeId === node.id ? 'Vorlesen stoppen' : 'Vorlesen (Gemini TTS)'}
                                className={`inline-flex h-6 w-6 items-center justify-center rounded-md transition-colors cursor-pointer ${
                                  speakingNodeId === node.id
                                    ? 'bg-blue-50 text-blue-600 dark:bg-blue-950/50 dark:text-blue-400'
                                    : 'text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200'
                                }`}
                              >
                                {speakingNodeId === node.id ? (
                                  <VolumeX className="h-3 w-3" aria-hidden="true" />
                                ) : (
                                  <Volume2 className="h-3 w-3" aria-hidden="true" />
                                )}
                              </button>
                            )}

                            {onFeedbackNode && (
                              <div className="inline-flex items-center gap-0.5">
                                <button
                                  type="button"
                                  onClick={() => onFeedbackNode(node.id, 'good')}
                                  aria-label="Gute Antwort"
                                  aria-pressed={node.feedback === 'good'}
                                  title="Gute Antwort"
                                  className={`inline-flex h-6 w-6 items-center justify-center rounded-md transition-colors cursor-pointer ${
                                    node.feedback === 'good'
                                      ? 'bg-emerald-50 text-emerald-600 dark:bg-emerald-950/50 dark:text-emerald-400'
                                      : 'text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200'
                                  }`}
                                >
                                  <ThumbsUp className="h-3 w-3" aria-hidden="true" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => onFeedbackNode(node.id, 'bad')}
                                  aria-label="Schlechte Antwort"
                                  aria-pressed={node.feedback === 'bad'}
                                  title="Schlechte Antwort"
                                  className={`inline-flex h-6 w-6 items-center justify-center rounded-md transition-colors cursor-pointer ${
                                    node.feedback === 'bad'
                                      ? 'bg-red-50 text-red-600 dark:bg-red-950/50 dark:text-red-400'
                                      : 'text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200'
                                  }`}
                                >
                                  <ThumbsDown className="h-3 w-3" aria-hidden="true" />
                                </button>
                              </div>
                            )}

                            {onResponseActionNode && (
                              <div data-column-action-menu="true" className="relative inline-flex items-center">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setOpenRetryMenuNodeId(null);
                                    setOpenMoreMenuNodeId((prev) =>
                                      prev === node.id ? null : node.id
                                    );
                                  }}
                                  aria-haspopup="menu"
                                  aria-expanded={openMoreMenuNodeId === node.id}
                                  aria-label="Weitere Gemini-Aktionen"
                                  title="Weitere Gemini-Aktionen"
                                  className="inline-flex h-6 w-6 items-center justify-center rounded-md text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200 transition-colors cursor-pointer"
                                >
                                  <MoreHorizontal className="h-3 w-3" aria-hidden="true" />
                                </button>
                                {openMoreMenuNodeId === node.id && (
                                  <div
                                    role="menu"
                                    className="absolute right-0 bottom-full mb-1.5 z-30 min-w-[195px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#181f2c] p-1 shadow-lg text-xs"
                                  >
                                    <button
                                      type="button"
                                      role="menuitem"
                                      onClick={() => {
                                        setOpenMoreMenuNodeId(null);
                                        onResponseActionNode(node.id, 'double_check');
                                      }}
                                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                                    >
                                      <ShieldCheck className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400 shrink-0" aria-hidden="true" />
                                      <span>Antwort überprüfen</span>
                                    </button>
                                    <button
                                      type="button"
                                      role="menuitem"
                                      onClick={() => {
                                        setOpenMoreMenuNodeId(null);
                                        onResponseActionNode(node.id, 'export_docs');
                                      }}
                                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                                    >
                                      <FileText className="h-3.5 w-3.5 text-slate-500 shrink-0" aria-hidden="true" />
                                      <span>In Google Docs exportieren</span>
                                    </button>
                                    <button
                                      type="button"
                                      role="menuitem"
                                      onClick={() => {
                                        setOpenMoreMenuNodeId(null);
                                        onResponseActionNode(node.id, 'draft_gmail');
                                      }}
                                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                                    >
                                      <Mail className="h-3.5 w-3.5 text-slate-500 shrink-0" aria-hidden="true" />
                                      <span>Entwurf in Gmail</span>
                                    </button>
                                  </div>
                                )}
                              </div>
                            )}

                            <button
                              type="button"
                              onClick={() => onToggleAbandoned(node.id)}
                              title={
                                isAbandoned
                                  ? 'Diesen Zweig wieder fortsetzen'
                                  : 'Diesen Zweig als beendet/abgebrochen markieren'
                              }
                              className={`inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-[11px] font-medium transition-colors whitespace-nowrap ${
                                isAbandoned
                                  ? 'text-amber-700 dark:text-amber-400 bg-amber-50 dark:bg-amber-950/30'
                                  : 'text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
                              }`}
                            >
                              <Ban className="h-3 w-3" aria-hidden="true" />
                              <span>{isAbandoned ? 'Fortsetzen' : 'Beenden'}</span>
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>

                {/* Per-Window Composer — ALWAYS active in EVERY open window! */}
                {lastNode && (
                  <div className="relative shrink-0 border-t border-slate-200/80 dark:border-slate-800/90 bg-white dark:bg-[#11151E] p-3 space-y-2">
                    {detachedColumns[win.rootId] && (
                      <button
                        type="button"
                        onClick={() => {
                          const el = columnScrollRefs.current[win.rootId];
                          if (!el) return;
                          pinnedColumnsRef.current[win.rootId] = true;
                          setDetachedColumns((prev) => ({ ...prev, [win.rootId]: false }));
                          programmaticColScrollRef.current[win.rootId] = true;
                          if (smoothScrollTimersRef.current[win.rootId] !== undefined) {
                            window.clearTimeout(smoothScrollTimersRef.current[win.rootId]);
                          }
                          smoothScrollTimersRef.current[win.rootId] = window.setTimeout(() => {
                            programmaticColScrollRef.current[win.rootId] = false;
                            delete smoothScrollTimersRef.current[win.rootId];
                          }, 700);
                          el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
                        }}
                        title="Nach unten zum Ende dieser Spalte scrollen"
                        aria-label="Nach unten scrollen"
                        className={`absolute -top-9 left-1/2 -translate-x-1/2 z-20 inline-flex items-center gap-1 rounded-full border shadow-md backdrop-blur-sm transition-all cursor-pointer ${
                          isStreamingInThisWindow
                            ? 'border-blue-300 dark:border-blue-700/80 bg-white/95 dark:bg-[#161C29]/95 px-2.5 py-1 text-[11px] font-medium text-blue-700 dark:text-blue-300 hover:bg-blue-50'
                            : 'h-7 w-7 justify-center border-slate-200 dark:border-slate-700 bg-white/95 dark:bg-[#161C29]/95 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                        }`}
                      >
                        {isStreamingInThisWindow && (
                          <span className="h-1.5 w-1.5 rounded-full bg-blue-500 animate-pulse shrink-0" aria-hidden="true" />
                        )}
                        <ArrowDown className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        {isStreamingInThisWindow && <span className="whitespace-nowrap">Schreibt unten</span>}
                      </button>
                    )}
                    {inlineQuote && inlineQuoteWindowRootId === win.rootId && (
                      <div className="flex items-start justify-between gap-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/90 dark:bg-[#161C29] px-2.5 py-1.5 text-xs">
                        <div className="flex items-start gap-1.5 min-w-0">
                          <Quote
                            className="h-3.5 w-3.5 mt-0.5 text-blue-600 dark:text-blue-400 shrink-0"
                            aria-hidden="true"
                          />
                          <span className="italic text-slate-600 dark:text-slate-300 line-clamp-2">
                            „{inlineQuote.text}“
                          </span>
                        </div>
                        {onClearInlineQuote && (
                          <button
                            type="button"
                            onClick={onClearInlineQuote}
                            aria-label="Zitat entfernen"
                            className="inline-flex h-5 w-5 items-center justify-center rounded text-slate-400 hover:bg-slate-200/70 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200 shrink-0"
                          >
                            <X className="h-3 w-3" aria-hidden="true" />
                          </button>
                        )}
                      </div>
                    )}
                    <GeminiComposer
                      compact
                      value={colInput}
                      onFocus={() => setFocusedWindowRootId(win.rootId)}
                      onChange={(nextVal) =>
                        setColumnInputs((prev) => ({ ...prev, [win.rootId]: nextVal }))
                      }
                      attachments={columnAttachments[win.rootId] ?? []}
                      onAttachmentsChange={(nextAtts) =>
                        setColumnAttachments((prev) => ({ ...prev, [win.rootId]: nextAtts }))
                      }
                      geminiTools={geminiTools}
                      hasGeminiToolsDrawer={hasGeminiToolsDrawer}
                      onToggleGeminiTool={onToggleGeminiTool}
                      onRequestGeminiTools={onRequestGeminiTools}
                      isExtensionMode={isExtensionMode}
                      geminiUiState={geminiUiState}
                      onSelectGeminiModel={onSelectGeminiModel}
                      onSelectGeminiThinkingLevel={onSelectGeminiThinkingLevel}
                      onRequestGeminiUiState={onRequestGeminiUiState}
                      activePresetId={conversation.presetId}
                      activeModelFallback={conversation.model}
                      onChangePreset={onChangePreset}
                      onTextareaRef={(el) => {
                        textareaRefs.current[win.rootId] = el;
                      }}
                      onSubmit={(e) => handleColumnSubmit(win.rootId, lastNode.id, e)}
                      onStopStreaming={isStreamingInThisWindow ? onStopStreaming : undefined}
                      isStreaming={isStreamingInThisWindow}
                      isDictating={Boolean(isDictating && dictatingWindowRootId === win.rootId)}
                      onToggleDictation={
                        onToggleDictation ? () => handleColumnToggleDictation(win.rootId) : undefined
                      }
                      disabled={isStreaming && !isStreamingInThisWindow}
                      placeholder={`In „${win.title}“ weiterschreiben...`}
                      ariaLabel={`Nachricht in Fenster ${win.title}`}
                      footerLeft={
                        <span className="truncate">
                          {win.geminiChatId
                            ? 'Eigener Gemini-Chat · isolierter Kontext'
                            : 'Eigener Chat-Kontext'}
                        </span>
                      }
                      footerRight={
                        <button
                          type="button"
                          onClick={() => onOpenDraftBranch({ parentId: lastNode.id })}
                          className="inline-flex items-center gap-1 font-medium text-blue-600 dark:text-blue-400 hover:underline underline-offset-2 whitespace-nowrap shrink-0"
                        >
                          <GitBranchPlus className="h-3 w-3" aria-hidden="true" />
                          <span>Neuer Branch</span>
                        </button>
                      }
                    />
                  </div>
                )}
              </div>

              {/* Render Draft Branch Pane right beside its parent window WITHOUT closing windows to the right */}
              {!isFocusMode && draftBranch && winIdx === draftInsertAfterIdx && renderDraftPane()}
            </div>
          );
        })}

        {/* Draft Pane in Focus Mode or fallback if draft parent wasn't matched in openWindows */}
        {draftBranch && (isFocusMode || draftInsertAfterIdx === -1) && renderDraftPane()}
      </section>

      {/* Collapsible Bottom Tab Bar (Option C) — shown ONLY when Focus Mode is active */}
      {isFocusMode && focusedWindow && (
        <div
          aria-label="Fokus-Modus Branch-Leiste"
          data-testid="focus-mode-bottom-bar"
          className="shrink-0 border-t border-slate-200/80 dark:border-slate-800/90 bg-white/95 dark:bg-[#10141D]/95 backdrop-blur-sm"
        >
          {!focusBarExpanded ? (
            <div className="flex items-center justify-center px-3 py-1">
              <button
                type="button"
                onClick={() => setFocusBarExpanded(true)}
                aria-expanded={false}
                aria-label="Branch-Leiste aufklappen"
                title="Branch-Leiste aufklappen"
                data-testid="focus-bar-toggle"
                className="inline-flex items-center gap-2 rounded-full border border-slate-200/90 dark:border-slate-800 bg-slate-50/90 dark:bg-[#141821] px-3 py-0.5 text-xs text-slate-700 dark:text-slate-200 hover:border-blue-400/70 hover:bg-blue-50/50 dark:hover:border-blue-600/70 dark:hover:bg-blue-950/30 transition-colors cursor-pointer max-w-full"
              >
                {focusedWindowColor && (
                  <span
                    className="h-2 w-2 rounded-full shrink-0 border"
                    style={{
                      backgroundColor: focusedWindowColor.color,
                      borderColor: darkenHex(focusedWindowColor.color, 0.65),
                    }}
                    aria-hidden="true"
                  />
                )}
                <span className="font-mono text-[10px] font-medium text-blue-600 dark:text-blue-400 tabular-nums shrink-0">
                  {String(focusedIdx + 1).padStart(2, '0')}
                </span>
                <span className="font-medium truncate max-w-[200px] sm:max-w-[320px]">
                  {focusedWindow.title}
                </span>
                <span className="text-slate-400 dark:text-slate-500 shrink-0" aria-hidden="true">
                  ·
                </span>
                <span className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums whitespace-nowrap shrink-0">
                  {openWindows.length} {openWindows.length === 1 ? 'Branch' : 'Branches'}
                </span>
                <ChevronUp
                  className="h-3.5 w-3.5 text-slate-400 dark:text-slate-500 shrink-0"
                  aria-hidden="true"
                />
              </button>
            </div>
          ) : (
            <div className="flex items-center justify-between gap-2 px-3 py-1.5">
              <div
                role="tablist"
                aria-label="Offene Branches"
                className="flex items-center gap-1.5 min-w-0 overflow-x-auto"
              >
                {openWindows.map((win, idx) => {
                  const isActive = idx === focusedIdx;
                  const winColor = resolveNodeBranchColor(conversation, win.rootId);
                  return (
                    <button
                      key={win.rootId}
                      type="button"
                      role="tab"
                      aria-selected={isActive}
                      onClick={() => {
                        setFocusedWindowRootId(win.rootId);
                        setFocusBarExpanded(false);
                      }}
                      data-testid={`focus-bar-tab-${idx}`}
                      className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        isActive
                          ? 'border-blue-500/70 bg-blue-50 dark:bg-blue-950/50 text-blue-700 dark:text-blue-200'
                          : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-[#141821] text-slate-600 dark:text-slate-300 hover:border-slate-300 dark:hover:border-slate-700 hover:text-slate-900 dark:hover:text-slate-100'
                      }`}
                    >
                      <span className="font-mono text-[10px] opacity-60 tabular-nums">
                        {String(idx + 1).padStart(2, '0')}
                      </span>
                      {winColor && (
                        <span
                          className="h-2 w-2 rounded-full shrink-0 border"
                          style={{
                            backgroundColor: winColor.color,
                            borderColor: darkenHex(winColor.color, 0.65),
                          }}
                          aria-hidden="true"
                        />
                      )}
                      <span className="max-w-[160px] truncate">{win.title}</span>
                    </button>
                  );
                })}
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={handleExitFocusMode}
                  data-testid="focus-exit-button"
                  className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#161C29] px-2.5 py-1 text-xs font-medium text-slate-700 dark:text-slate-200 hover:border-blue-400 hover:bg-blue-50 hover:text-blue-700 dark:hover:border-blue-600 dark:hover:bg-blue-950/40 dark:hover:text-blue-300 transition-colors whitespace-nowrap cursor-pointer"
                >
                  <Minimize2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>Fokus beenden</span>
                </button>
                <button
                  type="button"
                  onClick={() => setFocusBarExpanded(false)}
                  aria-expanded={true}
                  aria-label="Branch-Leiste einklappen"
                  title="Leiste einklappen"
                  data-testid="focus-bar-collapse"
                  className="inline-flex h-7 w-7 items-center justify-center rounded-md text-slate-500 dark:text-slate-400 hover:bg-slate-100 hover:text-slate-800 dark:hover:bg-slate-800 dark:hover:text-slate-100 transition-colors cursor-pointer"
                >
                  <ChevronDown className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      <BranchHighlightPopover
        state={highlightPopover}
        viewMode="columns"
        onClose={() => setHighlightPopover(null)}
        onOpenBranch={(branchNodeId, targetMode) => {
          if (targetMode && targetMode !== 'columns' && onOpenBranchFromHighlight) {
            onOpenBranchFromHighlight(branchNodeId, targetMode);
            return;
          }
          handleOpenOrFocusBranchWindow(
            branchNodeId,
            highlightPopover?.parentWindowRootId
          );
        }}
        onFocusQueuedItem={(queuedItemId) => onFocusQueuedBranch?.(queuedItemId)}
        colorPrefs={colorPrefs}
        onUpdateNoteHighlight={onUpdateNoteHighlight}
        onDeleteNoteHighlight={onDeleteNoteHighlight}
        onOpenNoteInNotes={onOpenNoteInNotes}
      />
    </div>
  );
}

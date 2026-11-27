import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  ArrowDown,
  Ban,
  BookmarkPlus,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  ExternalLink,
  FileText,
  GitBranch,
  GitBranchPlus,
  GitMerge,
  Mail,
  MoreHorizontal,
  Pencil,
  Quote,
  RotateCcw,
  Search,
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
  type ChatAttachment,
  type ChatNode,
  type ContextMode,
  type Conversation,
  type DraftBranchState,
  type IntelligencePresetId,
  type QueuedBranchItem,
  type WorkspaceViewMode,
} from '../types/chat';
import type {
  GeminiResponseAction,
  GeminiToolOption,
  GeminiUiState,
  RegenerateMode,
} from '../extension/types';
import { findBranchGeminiChatId } from '../utils/geminiSync';
import {
  deriveBranchLabel,
  getChildren,
  getOutgoingBranchChildren,
  getPathToNode,
  getSiblingInfo,
  isBranchEntryNode,
} from '../utils/treeOps';
import { buildSmartBranchContext } from '../utils/contextBuilder';
import {
  consumeFreshJump,
  getScrollPosition,
  saveScrollPosition,
} from '../utils/scrollMemory';
import {
  buildNodeTextBranchHighlights,
  type BranchHighlightVisibility,
  type TextBranchHighlight,
} from '../utils/branchHighlights';
import type { BranchColorPrefs } from '../utils/branchColors';
import {
  BranchHighlightPopover,
  type ActiveHighlightPopoverState,
} from './BranchHighlightPopover';
import { StreamingText } from './StreamingText';
import { GeminiComposer } from './GeminiComposer';

interface ChatPanelProps {
  conversation: Conversation;
  viewMode: WorkspaceViewMode;
  queuedBranches?: QueuedBranchItem[];
  highlightVisibility?: BranchHighlightVisibility;
  colorPrefs?: BranchColorPrefs;
  branchParentId: string | null;
  branchQuote?: string;
  inlineQuote?: string;
  searchHighlight?: { nodeId: string; query: string; triggeredAt: number } | null;
  jumpTarget?: { nodeId: string; triggeredAt: number; highlightId?: string } | null;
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
  onVisibleNodeChange?: (nodeId: string | null) => void;
  onStartBranchFrom: (nodeId: string) => void;
  onOpenSideBranchPane: (draft: DraftBranchState) => void;
  onCancelBranchTarget: () => void;
  onClearInlineQuote?: () => void;
  onClearSearchHighlight?: () => void;
  onToggleAbandoned: (nodeId: string) => void;
  onDeleteSubtree: (nodeId: string) => void;
}

export function ChatPanel({
  conversation,
  viewMode,
  queuedBranches,
  highlightVisibility,
  colorPrefs,
  branchParentId,
  branchQuote,
  inlineQuote,
  searchHighlight,
  jumpTarget,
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
  onVisibleNodeChange,
  onStartBranchFrom,
  onOpenSideBranchPane,
  onCancelBranchTarget,
  onClearInlineQuote,
  onClearSearchHighlight,
  onToggleAbandoned,
  onDeleteSubtree,
}: ChatPanelProps) {
  const [input, setInput] = useState('');
  const [attachments, setAttachments] = useState<ChatAttachment[]>([]);
  const [branchLabelInput, setBranchLabelInput] = useState('');
  const [includeBranchSummary, setIncludeBranchSummary] = useState(true);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [openRetryMenuNodeId, setOpenRetryMenuNodeId] = useState<string | null>(null);
  const [openMoreMenuNodeId, setOpenMoreMenuNodeId] = useState<string | null>(null);
  const [editingUserNodeId, setEditingUserNodeId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState('');
  const [editBranchLabel, setEditBranchLabel] = useState('');
  const [highlightPopover, setHighlightPopover] = useState<ActiveHighlightPopoverState | null>(null);

  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const scrollEndRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const dictationPrefixRef = useRef<string>('');
  const wasDictatingRef = useRef<boolean>(false);
  const lastDictationSeqRef = useRef<number>(0);
  const copyTimerRef = useRef<number | null>(null);
  const smoothScrollTimerRef = useRef<number | null>(null);
  const smoothScrollEndHandlerRef = useRef<(() => void) | null>(null);
  const isSmoothScrollingToBottomRef = useRef<boolean>(false);
  const searchHighlightRef = useRef(searchHighlight);
  searchHighlightRef.current = searchHighlight;
  const isStreamingRef = useRef(isStreaming);
  isStreamingRef.current = isStreaming;
  const conversationNodesRef = useRef(conversation.nodes);
  conversationNodesRef.current = conversation.nodes;
  const onVisibleNodeChangeRef = useRef(onVisibleNodeChange);
  onVisibleNodeChangeRef.current = onVisibleNodeChange;

  const cancelSmoothScrollToBottom = useCallback(() => {
    isSmoothScrollingToBottomRef.current = false;
    isProgrammaticScrollRef.current = false;
    if (smoothScrollTimerRef.current !== null) {
      window.clearTimeout(smoothScrollTimerRef.current);
      smoothScrollTimerRef.current = null;
    }
    if (smoothScrollEndHandlerRef.current && scrollContainerRef.current) {
      scrollContainerRef.current.removeEventListener(
        'scrollend',
        smoothScrollEndHandlerRef.current
      );
      smoothScrollEndHandlerRef.current = null;
    }
  }, []);

  // Clean up timers on unmount
  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
      cancelSmoothScrollToBottom();
    };
  }, [cancelSmoothScrollToBottom]);

  // Reset per-conversation transient UI state on conversation switch
  useEffect(() => {
    setAttachments([]);
    setBranchLabelInput('');
    setEditingUserNodeId(null);
    setEditDraft('');
    setEditBranchLabel('');
    setOpenRetryMenuNodeId(null);
    setOpenMoreMenuNodeId(null);
    setHighlightPopover(null);
    lastReportedVisibleNodeRef.current = null;
    cancelSmoothScrollToBottom();
  }, [conversation.id, cancelSmoothScrollToBottom]);

  // Close Retry / More action menus on outside click or Escape
  useEffect(() => {
    if (!openRetryMenuNodeId && !openMoreMenuNodeId) return;
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Element | null;
      if (target?.closest('[data-chat-action-menu]')) return;
      setOpenRetryMenuNodeId(null);
      setOpenMoreMenuNodeId(null);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpenRetryMenuNodeId(null);
        setOpenMoreMenuNodeId(null);
      }
    };
    window.addEventListener('mousedown', onMouseDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [openRetryMenuNodeId, openMoreMenuNodeId]);

  // Capture existing composer text when dictation starts
  useEffect(() => {
    if (isDictating && !wasDictatingRef.current) {
      dictationPrefixRef.current = input;
      textareaRef.current?.focus();
    }
    wasDictatingRef.current = isDictating;
  }, [isDictating, input]);

  // Stream live recognized text from Gemini's dictation into this composer
  useEffect(() => {
    if (!dictationUpdate || dictationUpdate.seq === lastDictationSeqRef.current) return;
    lastDictationSeqRef.current = dictationUpdate.seq;
    const prefix = dictationPrefixRef.current.trimEnd();
    setInput(prefix ? `${prefix} ${dictationUpdate.text}` : dictationUpdate.text);
  }, [dictationUpdate]);

  const activePath = useMemo(
    () => getPathToNode(conversation, conversation.activeNodeId),
    [conversation]
  );
  const activePathNodeIds = useMemo(
    () => new Set(activePath.map((n) => n.id)),
    [activePath]
  );
  const activeLeaf = activePath.length > 0 ? activePath[activePath.length - 1] : null;
  const branchTargetNode = branchParentId ? conversation.nodes[branchParentId] ?? null : null;

  const branchHighlightsByNodeId = useMemo(() => {
    const map = new Map<string, TextBranchHighlight[]>();
    for (const node of activePath) {
      if (node.role !== 'model') continue;
      const highlights = buildNodeTextBranchHighlights(conversation, node.id, {
        queuedBranches,
        draftQuote: branchParentId === node.id ? branchQuote : null,
        openBranchIds: activePathNodeIds,
        visibility: highlightVisibility,
        noteHighlights: conversation.notes?.highlights,
      });
      if (highlights.length > 0) {
        map.set(node.id, highlights);
      }
    }
    return map;
  }, [
    activePath,
    conversation,
    queuedBranches,
    branchParentId,
    branchQuote,
    activePathNodeIds,
    highlightVisibility,
  ]);

  const handleBranchHighlightClick = useCallback(
    (highlights: TextBranchHighlight[], anchorRect: DOMRect) => {
      if (highlights.length === 0) return;
      if (highlights.length === 1) {
        const single = highlights[0];
        if (single.kind === 'branch' && single.branchNodeId) {
          if (onOpenBranchFromHighlight) {
            onOpenBranchFromHighlight(single.branchNodeId);
          } else {
            onSelectBranchNode(single.branchNodeId, true);
          }
          return;
        }
        if (single.kind === 'queued' && single.queuedItemId) {
          onFocusQueuedBranch?.(single.queuedItemId);
          return;
        }
        if (single.kind === 'draft') {
          textareaRef.current?.focus();
          return;
        }
        if (single.kind === 'note') {
          setHighlightPopover({
            highlights,
            top: anchorRect.top,
            left: anchorRect.left + anchorRect.width / 2,
          });
          return;
        }
      }

      setHighlightPopover({
        highlights,
        top: anchorRect.top,
        left: anchorRect.left + anchorRect.width / 2,
      });
    },
    [onOpenBranchFromHighlight, onSelectBranchNode, onFocusQueuedBranch]
  );

  const isCurrentLeafAbandoned =
    !branchTargetNode && activeLeaf?.status === 'abandoned';

  const contextPreview = useMemo(() => {
    const parentId = branchParentId !== null ? branchParentId : conversation.activeNodeId;
    return buildSmartBranchContext(conversation, parentId, {
      mode: contextMode,
      isStartingNewBranch: branchParentId !== null,
      sourceQuote: branchQuote,
      nextUserMessage: input,
    });
  }, [conversation, branchParentId, branchQuote, contextMode, input]);

  // Auto-focus composer when user clicks "Branch erstellen" or "Zitieren"
  useEffect(() => {
    if (branchParentId || inlineQuote) {
      if (branchParentId) setIncludeBranchSummary(true);
      textareaRef.current?.focus();
    }
  }, [branchParentId, inlineQuote]);

  const scrollMemoryKey = `chat:${conversation.id}`;
  const prevActiveNodeIdRef = useRef<string | null>(conversation.activeNodeId);
  const prevStreamingNodeIdRef = useRef<string | null>(null);
  const isPinnedToBottomRef = useRef<boolean>(true);
  const isProgrammaticScrollRef = useRef<boolean>(false);
  const [isDetachedFromBottom, setIsDetachedFromBottom] = useState(false);

  const handleScrollContainerScroll = (el: HTMLDivElement) => {
    saveScrollPosition(scrollMemoryKey, el.scrollTop);
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (isSmoothScrollingToBottomRef.current) {
      if (distFromBottom <= 36) {
        cancelSmoothScrollToBottom();
        isPinnedToBottomRef.current = true;
        setIsDetachedFromBottom(false);
      }
      return;
    }
    if (isProgrammaticScrollRef.current) {
      isProgrammaticScrollRef.current = false;
      return;
    }
    if (distFromBottom <= 36) {
      isPinnedToBottomRef.current = true;
      setIsDetachedFromBottom(false);
    } else if (distFromBottom > 72) {
      isPinnedToBottomRef.current = false;
      setIsDetachedFromBottom(true);
    }
  };

  const scrollToBottomAndReattach = () => {
    const container = scrollContainerRef.current;
    if (!container) return;
    cancelSmoothScrollToBottom();
    isPinnedToBottomRef.current = true;
    setIsDetachedFromBottom(false);
    const distFromBottom = container.scrollHeight - container.scrollTop - container.clientHeight;
    if (distFromBottom <= 1) return;
    isSmoothScrollingToBottomRef.current = true;
    const onScrollEnd = () => {
      cancelSmoothScrollToBottom();
    };
    smoothScrollEndHandlerRef.current = onScrollEnd;
    container.addEventListener('scrollend', onScrollEnd, { once: true });
    smoothScrollTimerRef.current = window.setTimeout(() => {
      cancelSmoothScrollToBottom();
    }, 900);
    container.scrollTo({ top: container.scrollHeight, behavior: 'smooth' });
  };

  // Synchronously restore exact remembered scrollTop BEFORE first paint on mount or conversation switch
  // (zero scroll animation, zero flicker, zero motion sickness!)
  useLayoutEffect(() => {
    prevActiveNodeIdRef.current = conversation.activeNodeId;
    if (searchHighlightRef.current || isStreamingRef.current) return;
    const container = scrollContainerRef.current;
    if (!container) return;
    const savedTop = getScrollPosition(scrollMemoryKey);
    container.scrollTop = savedTop ?? 0;
    const distFromBottom = container.scrollHeight - container.scrollTop - container.clientHeight;
    const detached = distFromBottom > 120;
    isPinnedToBottomRef.current = !detached;
    setIsDetachedFromBottom(detached);
  }, [conversation.id, scrollMemoryKey]);

  // Jump ONLY when the user explicitly clicks a tile in the 2D-Baum (fresh event) or switches branch live
  // — NEVER replays stale jumps on remount, and jumps cleanly without dizzying smooth-scroll sweeps!
  useEffect(() => {
    if (searchHighlight || isStreaming) return;

    const hasCandidateJump = Boolean(jumpTarget?.triggeredAt);
    const activeNodeChanged = conversation.activeNodeId !== prevActiveNodeIdRef.current;

    if (!hasCandidateJump && !activeNodeChanged) return;

    let pulseTimeout: number | undefined;
    let pulsedEls: HTMLElement[] = [];

    const frame = window.requestAnimationFrame(() => {
      const hasFreshJump = consumeFreshJump('chat', jumpTarget?.triggeredAt);
      const liveActiveNodeChanged = conversation.activeNodeId !== prevActiveNodeIdRef.current;
      if (!hasFreshJump && !liveActiveNodeChanged) return;
      prevActiveNodeIdRef.current = conversation.activeNodeId;

      const rawTargetId = (hasFreshJump && jumpTarget?.nodeId) || conversation.activeNodeId;
      if (!rawTargetId) return;

      const container = scrollContainerRef.current;
      if (!container) return;

      const targetHighlightId = hasFreshJump ? jumpTarget?.highlightId : undefined;
      if (targetHighlightId) {
        const markEls = Array.from(
          container.querySelectorAll<HTMLElement>(
            `[data-note-highlight-id="${CSS.escape(targetHighlightId)}"]`
          )
        );
        const fallbackEl = container.querySelector<HTMLElement>(
          `[data-chat-node-id="${CSS.escape(rawTargetId)}"]`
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
          onVisibleNodeChangeRef.current?.(rawTargetId);
        }
        return;
      }

      // If targeting a Gemini reply, align the top of its paired User prompt so you read from the start
      const nodes = conversationNodesRef.current;
      const targetNode = nodes[rawTargetId];
      const scrollTargetId =
        targetNode?.role === 'model' &&
        targetNode.parentId &&
        nodes[targetNode.parentId]?.role === 'user'
          ? targetNode.parentId
          : rawTargetId;

      const targetEl = container.querySelector<HTMLElement>(
        `[data-chat-node-id="${CSS.escape(scrollTargetId)}"]`
      );
      if (targetEl) {
        const containerRect = container.getBoundingClientRect();
        const targetRect = targetEl.getBoundingClientRect();
        const targetTop = Math.max(0, container.scrollTop + (targetRect.top - containerRect.top) - 16);
        container.scrollTop = targetTop;
        saveScrollPosition(scrollMemoryKey, targetTop);
        onVisibleNodeChangeRef.current?.(rawTargetId);
      }
    });

    return () => {
      window.cancelAnimationFrame(frame);
      if (pulseTimeout !== undefined) window.clearTimeout(pulseTimeout);
      for (const el of pulsedEls) {
        el.classList.remove('folio-highlight-pulse');
      }
    };
  }, [conversation.id, conversation.activeNodeId, jumpTarget, scrollMemoryKey, searchHighlight, isStreaming]);

  // Live scroll-position tracker: report which message tile is currently in the reading band for 2D-Baum sync
  const lastReportedVisibleNodeRef = useRef<string | null>(null);
  useEffect(() => {
    if (!onVisibleNodeChange) return;
    const container = scrollContainerRef.current;
    if (!container) return;

    let rafId = 0;
    const detectVisibleNode = () => {
      rafId = 0;
      const els = container.querySelectorAll<HTMLElement>('[data-chat-node-id]');
      if (els.length === 0) {
        if (lastReportedVisibleNodeRef.current !== null) {
          lastReportedVisibleNodeRef.current = null;
          onVisibleNodeChange(null);
        }
        return;
      }

      const cRect = container.getBoundingClientRect();
      const anchorY = cRect.top + cRect.height * 0.35;
      let bestId: string | null = null;
      let bestDist = Infinity;

      for (const el of els) {
        const id = el.dataset.chatNodeId;
        if (!id) continue;
        const r = el.getBoundingClientRect();
        if (r.height === 0) continue;
        if (r.top <= anchorY && r.bottom >= anchorY) {
          bestId = id;
          bestDist = 0;
          break;
        }
        const dist = Math.min(Math.abs(r.top - anchorY), Math.abs(r.bottom - anchorY));
        if (dist < bestDist) {
          bestDist = dist;
          bestId = id;
        }
      }

      if (bestId && bestId !== lastReportedVisibleNodeRef.current) {
        lastReportedVisibleNodeRef.current = bestId;
        onVisibleNodeChange(bestId);
      }
    };

    const scheduleDetect = () => {
      if (rafId) return;
      rafId = window.requestAnimationFrame(detectVisibleNode);
    };

    scheduleDetect();
    container.addEventListener('scroll', scheduleDetect, { passive: true });
    return () => {
      container.removeEventListener('scroll', scheduleDetect);
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [conversation.id, activePath.length, onVisibleNodeChange]);

  // When a brand-new stream starts, re-engage auto-follow once so the user sees the reply begin
  useEffect(() => {
    if (isStreaming && streamingNodeId && streamingNodeId !== prevStreamingNodeIdRef.current) {
      prevStreamingNodeIdRef.current = streamingNodeId;
      isPinnedToBottomRef.current = true;
      setIsDetachedFromBottom(false);
    } else if (!isStreaming) {
      prevStreamingNodeIdRef.current = null;
    }
  }, [isStreaming, streamingNodeId]);

  // Follow the bottom while Gemini streams ONLY if the user hasn't scrolled up to read!
  useEffect(() => {
    if (!isStreaming || searchHighlight || !isPinnedToBottomRef.current) return;
    const container = scrollContainerRef.current;
    if (!container) return;
    const maxTop = Math.max(0, container.scrollHeight - container.clientHeight);
    if (maxTop - container.scrollTop > 1) {
      isProgrammaticScrollRef.current = true;
      container.scrollTop = container.scrollHeight;
    }
  }, [isStreaming, streamingNodeId, streamingText.length, searchHighlight]);

  // Scroll smoothly to clicked search hit and highlight matching words via CSS Custom Highlight API
  useEffect(() => {
    const cssAny = (globalThis as unknown as { CSS?: { highlights?: Map<string, unknown> } }).CSS;
    const HighlightCtor = (globalThis as unknown as { Highlight?: new (...ranges: Range[]) => unknown }).Highlight;

    const clearHighlights = () => {
      try {
        cssAny?.highlights?.delete('folio-search-hit');
      } catch {
        // Ignore if unsupported
      }
    };

    if (!searchHighlight) {
      clearHighlights();
      return;
    }

    const frame = window.requestAnimationFrame(() => {
      const container = scrollContainerRef.current;
      if (!container) return;
      const targetEl = container.querySelector<HTMLElement>(
        `[data-chat-node-id="${CSS.escape(searchHighlight.nodeId)}"]`
      );
      if (!targetEl) return;

      targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' });

      if (cssAny?.highlights && HighlightCtor) {
        const tokens = searchHighlight.query
          .toLowerCase()
          .split(/\s+/)
          .filter((t) => t.length >= 2);
        const searchTerms =
          searchHighlight.query.trim().length >= 2
            ? [searchHighlight.query.trim().toLowerCase(), ...tokens]
            : tokens;
        const uniqueTerms = Array.from(new Set(searchTerms));
        const ranges: Range[] = [];

        const walker = document.createTreeWalker(targetEl, NodeFilter.SHOW_TEXT);
        let textNode = walker.nextNode();
        while (textNode) {
          const text = textNode.textContent ?? '';
          const lower = text.toLowerCase();
          for (const term of uniqueTerms) {
            let startIdx = 0;
            while (startIdx < lower.length) {
              const found = lower.indexOf(term, startIdx);
              if (found === -1) break;
              try {
                const range = document.createRange();
                range.setStart(textNode, found);
                range.setEnd(textNode, found + term.length);
                ranges.push(range);
              } catch {
                // Ignore invalid text offsets
              }
              startIdx = found + term.length;
            }
          }
          textNode = walker.nextNode();
        }

        if (ranges.length > 0) {
          try {
            cssAny.highlights.set('folio-search-hit', new HighlightCtor(...ranges));
          } catch {
            // Ignore if browser rejects highlight
          }
        } else {
          clearHighlights();
        }
      }
    });

    return () => {
      window.cancelAnimationFrame(frame);
      clearHighlights();
    };
  }, [searchHighlight, activePath.length]);

  const handleCopy = async (node: ChatNode) => {
    try {
      const cleaned = node.content
        .replace(/```folio-thoughts[\s\S]*?```\s*/g, '')
        .replace(/\[[^\]]*\]\(#folio-prompt:[^)]*\)/g, '')
        .trim();
      await navigator.clipboard.writeText(cleaned || node.content);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      setCopiedId(node.id);
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        setCopiedId((prev) => (prev === node.id ? null : prev));
      }, 1500);
    } catch {
      // Ignore clipboard permission denial
    }
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = input.trim();
    if ((!trimmed && attachments.length === 0) || isStreaming) return;

    const targetParent = branchParentId !== null ? branchParentId : conversation.activeNodeId;
    onSendMessage(trimmed, {
      parentId: targetParent,
      branchLabel: branchLabelInput.trim() || undefined,
      sourceQuote: branchQuote,
      inlineQuote: branchParentId === null ? inlineQuote : undefined,
      isBranchStart: branchParentId !== null,
      includeSummary: branchParentId !== null ? includeBranchSummary : true,
      attachments: attachments.length > 0 ? attachments : undefined,
    });
    setInput('');
    setAttachments([]);
    setBranchLabelInput('');
  };

  const handleEditBranchSubmit = (node: ChatNode, e: FormEvent) => {
    e.preventDefault();
    const trimmed = editDraft.trim();
    if (!trimmed || isStreaming) return;
    if (onEditAndResendNode) {
      onEditAndResendNode(node.id, trimmed);
    } else {
      onSendMessage(trimmed, {
        parentId: node.parentId,
        branchLabel: editBranchLabel.trim() || undefined,
      });
    }
    setEditingUserNodeId(null);
    setEditDraft('');
    setEditBranchLabel('');
  };

  const openInlineEdit = (node: ChatNode) => {
    setEditingUserNodeId(node.id);
    setEditDraft(node.content);
    setEditBranchLabel('');
  };

  if (activePath.length === 0) {
    return (
      <section
        aria-label="Chat-Konversation"
        className="flex flex-col items-center justify-center h-full min-w-0 bg-[#FAFAFB] dark:bg-[#0D1017] px-4 sm:px-6 pb-16"
      >
        <div className="w-full max-w-2xl space-y-6">
          <h2 className="text-center font-display text-2xl sm:text-3xl font-medium tracking-tight text-slate-800 dark:text-slate-100">
            Womit fangen wir an?
          </h2>

          <GeminiComposer
            value={input}
            onChange={setInput}
            onSubmit={handleSubmit}
            onStopStreaming={onStopStreaming}
            isStreaming={isStreaming}
            isDictating={isDictating}
            onToggleDictation={onToggleDictation}
            attachments={attachments}
            onAttachmentsChange={setAttachments}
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
            textareaRef={textareaRef}
            placeholder="Frag Gemini"
            ariaLabel="Nachricht an Gemini"
          />
        </div>
      </section>
    );
  }

  return (
    <section
      aria-label="Chat-Konversation"
      className="flex flex-col h-full min-w-0 bg-[#FAFAFB] dark:bg-[#0D1017]"
    >
      {/* Messages Stream */}
      <div
        ref={scrollContainerRef}
        onScroll={(e) => handleScrollContainerScroll(e.currentTarget)}
        onWheel={(e) => {
          // Immediately detach auto-scroll the instant the user scrolls upward!
          if (e.deltaY < 0) {
            cancelSmoothScrollToBottom();
            if (isPinnedToBottomRef.current) {
              isPinnedToBottomRef.current = false;
              setIsDetachedFromBottom(true);
            }
          }
        }}
        onTouchStart={() => {
          if (isSmoothScrollingToBottomRef.current) {
            cancelSmoothScrollToBottom();
          }
        }}
        onTouchMove={() => {
          const el = scrollContainerRef.current;
          if (!el) return;
          const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
          if (distFromBottom > 48) {
            isPinnedToBottomRef.current = false;
            setIsDetachedFromBottom(true);
          }
        }}
        className="flex-1 overflow-y-auto px-4 sm:px-6 py-6"
      >
        <div className="mx-auto max-w-3xl space-y-6 pb-20">
            {activePath.map((node, index) => {
              const baseSiblingInfo = getSiblingInfo(conversation, node.id);
              const parentOutgoingMerges =
                node.role === 'user' && node.parentId
                  ? getOutgoingBranchChildren(conversation, node.parentId).filter(
                      (b) =>
                        b.mergeParentIds &&
                        b.mergeParentIds.length >= 2 &&
                        !baseSiblingInfo.siblings.some((s) => s.id === b.id)
                    )
                  : [];
              const combinedSiblings = [...baseSiblingInfo.siblings, ...parentOutgoingMerges];
              const siblingInfo = {
                siblings: combinedSiblings,
                index: combinedSiblings.findIndex((s) => s.id === node.id),
                total: combinedSiblings.length,
              };
              const children = getChildren(conversation, node.id);
              const nextNodeInPath = activePath[index + 1];
              const outgoingBranches =
                node.role === 'model' ? getOutgoingBranchChildren(conversation, node.id) : [];
              // On leaf assistant messages (where there is no sibling switcher directly below),
              // show clickable branch pills for any outgoing merged branches so you can jump straight to them.
              const leafOutgoingBranches =
                node.role === 'model' && !nextNodeInPath ? outgoingBranches : [];
              const isStreamingThis = isStreaming && streamingNodeId === node.id;
              const isAbandoned = node.status === 'abandoned';
              const isBranchOrigin = branchParentId === node.id;
              const isEditingThis = editingUserNodeId === node.id;
              const isSearchHit = searchHighlight?.nodeId === node.id;

              return (
                <article
                  key={node.id}
                  data-testid={`chat-node-${node.id}`}
                  data-chat-node-id={node.id}
                  className="space-y-2.5 scroll-mt-4"
                >
                  {isSearchHit && searchHighlight && (
                    <div className="flex items-center justify-between gap-2 rounded-lg border border-amber-300/90 dark:border-amber-700/80 bg-amber-50/90 dark:bg-amber-950/40 px-3 py-1.5 text-xs text-amber-900 dark:text-amber-200">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <Search className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400 shrink-0" aria-hidden="true" />
                        <span className="font-medium truncate">
                          Suchtreffer: „{searchHighlight.query}“
                        </span>
                      </div>
                      {onClearSearchHighlight && (
                        <button
                          type="button"
                          onClick={onClearSearchHighlight}
                          aria-label="Markierung entfernen"
                          className="inline-flex h-5 w-5 items-center justify-center rounded text-amber-700 dark:text-amber-300 hover:bg-amber-200/60 dark:hover:bg-amber-900/60 shrink-0"
                        >
                          <X className="h-3 w-3" aria-hidden="true" />
                        </button>
                      )}
                    </div>
                  )}
                  {/* Sibling Branch Switcher whenever this point has > 1 parallel branches */}
                  {siblingInfo.total > 1 && (
                    <div
                      aria-label="Parallele Branches wechseln"
                      className="flex flex-wrap items-center gap-1.5 pb-1 text-xs"
                    >
                      <div className="inline-flex items-center gap-0.5 rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#131823] p-0.5">
                        <button
                          type="button"
                          disabled={siblingInfo.index <= 0}
                          onClick={() =>
                            onSelectBranchNode(siblingInfo.siblings[siblingInfo.index - 1].id, true)
                          }
                          aria-label="Vorheriger Branch"
                          className="inline-flex h-6 w-6 items-center justify-center rounded text-slate-500 hover:bg-slate-100 hover:text-slate-900 dark:hover:bg-slate-800 dark:hover:text-slate-100 disabled:opacity-30 transition-colors"
                        >
                          <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                        <span className="px-1.5 font-mono text-[11px] text-slate-600 dark:text-slate-300 tabular-nums whitespace-nowrap">
                          {siblingInfo.index + 1} / {siblingInfo.total}
                        </span>
                        <button
                          type="button"
                          disabled={siblingInfo.index >= siblingInfo.total - 1}
                          onClick={() =>
                            onSelectBranchNode(siblingInfo.siblings[siblingInfo.index + 1].id, true)
                          }
                          aria-label="Nächster Branch"
                          className="inline-flex h-6 w-6 items-center justify-center rounded text-slate-500 hover:bg-slate-100 hover:text-slate-900 dark:hover:bg-slate-800 dark:hover:text-slate-100 disabled:opacity-30 transition-colors"
                        >
                          <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </div>

                      <div className="flex flex-wrap items-center gap-1">
                        {siblingInfo.siblings.map((sib, sibIdx) => {
                          const isCurrentSib = sib.id === node.id;
                          const isMergeSib = Boolean(
                            sib.mergeParentIds && sib.mergeParentIds.length >= 2
                          );
                          const sibLabel =
                            sib.branchLabel?.trim() ||
                            deriveBranchLabel(sib.content, 24) ||
                            `Branch ${sibIdx + 1}`;
                          const sibEnded = sib.status === 'abandoned';

                          return (
                            <button
                              key={sib.id}
                              type="button"
                              onClick={() => onSelectBranchNode(sib.id, true)}
                              className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                                isCurrentSib
                                  ? 'bg-blue-600 text-white'
                                  : isMergeSib
                                    ? 'bg-violet-50/80 dark:bg-violet-950/35 border border-violet-200 dark:border-violet-800/80 text-violet-700 dark:text-violet-300 hover:border-violet-400 dark:hover:border-violet-600'
                                    : 'bg-white dark:bg-[#131823] border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:border-slate-300 dark:hover:border-slate-700 hover:text-slate-900 dark:hover:text-white'
                              }`}
                            >
                              {isMergeSib && (
                                <GitMerge className="h-3 w-3 shrink-0" aria-hidden="true" />
                              )}
                              <span className="max-w-[160px] truncate">{sibLabel}</span>
                              {sibEnded && (
                                <Ban className="h-3 w-3 opacity-75 shrink-0" aria-hidden="true" />
                              )}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* Message Body */}
                  {node.role === 'user' ? (
                    <div className="flex justify-end">
                      <div
                        className={`w-full max-w-[88%] sm:max-w-[82%] rounded-2xl border px-4 py-3.5 transition-all ${
                          isEditingThis
                            ? 'bg-white dark:bg-[#141821] border-blue-500'
                            : isSearchHit
                              ? 'user-prompt-bubble rounded-tr-sm bg-blue-600 dark:bg-blue-600/95 border-amber-300 ring-2 ring-amber-400/80 shadow-md text-white'
                              : 'user-prompt-bubble rounded-tr-sm bg-blue-600 dark:bg-blue-600/95 border-blue-600 dark:border-blue-500 shadow-sm text-white'
                        }`}
                      >
                        <div
                          className={`flex items-center justify-between gap-2 mb-1.5 text-[11px] ${
                            isEditingThis
                              ? 'text-slate-500 dark:text-slate-400'
                              : 'text-blue-100/90'
                          }`}
                        >
                          <div className="flex items-center gap-1.5 min-w-0">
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
                            {node.branchLabel && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span
                                  className={`truncate font-medium ${
                                    isEditingThis
                                      ? 'text-blue-600 dark:text-blue-400'
                                      : 'rounded-full bg-white/15 px-1.5 py-0.5 text-[10.5px] text-white'
                                  }`}
                                >
                                  {node.branchLabel}
                                </span>
                              </>
                            )}
                          </div>
                          <span className="font-mono tabular-nums shrink-0">#{index + 1}</span>
                        </div>

                        {isEditingThis ? (
                          <form
                            onSubmit={(e) => handleEditBranchSubmit(node, e)}
                            className="space-y-2.5"
                          >
                            <textarea
                              rows={3}
                              autoFocus
                              value={editDraft}
                              onChange={(e) => setEditDraft(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Escape') {
                                  e.preventDefault();
                                  setEditingUserNodeId(null);
                                }
                              }}
                              aria-label="Prompt bearbeiten"
                              className="w-full resize-none rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 px-3 py-2 text-sm text-slate-900 dark:text-slate-100 focus:border-blue-500 focus:outline-none"
                            />
                            <div className="flex items-center justify-end gap-2">
                              <button
                                type="button"
                                onClick={() => setEditingUserNodeId(null)}
                                className="rounded-lg px-3 py-1.5 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                              >
                                Abbrechen
                              </button>
                              <button
                                type="submit"
                                disabled={!editDraft.trim() || isStreaming}
                                className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-40 transition-colors"
                              >
                                <Send className="h-3.5 w-3.5" aria-hidden="true" />
                                <span>Speichern & neu senden</span>
                              </button>
                            </div>
                          </form>
                        ) : (
                          <>
                            {node.attachments && node.attachments.length > 0 && (
                              <div className="mb-2.5 flex flex-wrap gap-2">
                                {node.attachments.map((att) =>
                                  att.mimeType.startsWith('image/') && att.dataUrl ? (
                                    <img
                                      key={att.id}
                                      src={att.dataUrl}
                                      alt={att.name}
                                      className="h-24 w-24 rounded-xl object-cover border border-white/25"
                                    />
                                  ) : (
                                    <span
                                      key={att.id}
                                      className="inline-flex items-center gap-1.5 rounded-lg border border-white/20 bg-white/15 px-2.5 py-1 text-xs text-white"
                                    >
                                      <FileText className="h-3.5 w-3.5 text-blue-100 shrink-0" aria-hidden="true" />
                                      <span className="truncate max-w-[180px]">{att.name}</span>
                                    </span>
                                  )
                                )}
                              </div>
                            )}
                            {node.sourceQuote && (
                              <div className="mb-2 flex items-start gap-2 rounded-lg border border-white/25 bg-white/12 px-2.5 py-1.5 text-xs text-blue-50">
                                <Quote
                                  className="h-3.5 w-3.5 mt-0.5 text-blue-100 shrink-0"
                                  aria-hidden="true"
                                />
                                <span className="italic line-clamp-2">„{node.sourceQuote}“</span>
                              </div>
                            )}
                            <StreamingText
                              text={node.content}
                              isStreaming={false}
                              geminiChatId={node.geminiChatId ?? findBranchGeminiChatId(conversation, node.id)}
                              className="text-[15px] leading-relaxed text-white break-words"
                            />
                            <div className="mt-2.5 pt-2 border-t border-white/15 flex flex-wrap items-center gap-1 text-xs">
                              <button
                                type="button"
                                onClick={() => openInlineEdit(node)}
                                disabled={isStreaming}
                                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-blue-100/90 hover:bg-white/15 hover:text-white transition-colors whitespace-nowrap"
                              >
                                <Pencil className="h-3 w-3" aria-hidden="true" />
                                <span>Bearbeiten</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => handleCopy(node)}
                                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-blue-100/90 hover:bg-white/15 hover:text-white transition-colors whitespace-nowrap"
                              >
                                {copiedId === node.id ? (
                                  <Check className="h-3 w-3 text-emerald-200" aria-hidden="true" />
                                ) : (
                                  <Copy className="h-3 w-3" aria-hidden="true" />
                                )}
                                <span>{copiedId === node.id ? 'Kopiert' : 'Kopieren'}</span>
                              </button>
                              {isBranchEntryNode(conversation, node.id) && (
                                <button
                                  type="button"
                                  onClick={() => onDeleteSubtree(node.id)}
                                  aria-label={
                                    node.parentId === null
                                      ? 'Gesamten Hauptchat und alle Sub-Branches löschen'
                                      : 'Diesen Branch löschen'
                                  }
                                  title={
                                    node.parentId === null
                                      ? 'Gesamten Hauptchat inkl. aller Sub-Branches in Folio & Gemini löschen'
                                      : 'Diesen Branch (und zugehörigen Gemini-Chat) löschen'
                                  }
                                  className="ml-auto inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-blue-100/80 hover:bg-red-500/35 hover:text-white transition-colors whitespace-nowrap"
                                >
                                  <Trash2 className="h-3 w-3" aria-hidden="true" />
                                  <span>
                                    {node.parentId === null ? 'Hauptchat löschen' : 'Branch löschen'}
                                  </span>
                                </button>
                              )}
                            </div>
                          </>
                        )}
                      </div>
                    </div>
                  ) : (
                    /* Assistant (Gemini) Message */
                    <div
                      className={`rounded-2xl border px-5 py-4 transition-all ${
                        isSearchHit
                          ? 'bg-amber-50/50 dark:bg-amber-950/25 border-amber-400 ring-2 ring-amber-400/50 shadow-sm'
                          : isBranchOrigin
                            ? 'bg-blue-50/40 dark:bg-blue-950/20 border-blue-500/70'
                            : isAbandoned
                              ? 'bg-slate-100/70 dark:bg-[#11151E]/80 border-dashed border-amber-400/70 dark:border-amber-500/40'
                              : 'bg-white dark:bg-[#131823] border-slate-200/80 dark:border-slate-800/90'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 mb-2 text-xs text-slate-500 dark:text-slate-400">
                        <div className="flex items-center gap-1.5">
                          <Sparkles
                            className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400 shrink-0"
                            aria-hidden="true"
                          />
                          <span className="font-display font-semibold text-slate-900 dark:text-slate-100">
                            Gemini
                          </span>
                          {(() => {
                            const badgeLabel = getNodeModelBadgeLabel(node);
                            return badgeLabel ? (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="text-[11px]">{badgeLabel}</span>
                              </>
                            ) : null;
                          })()}
                          {children.length > 1 && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="text-[11px] text-blue-600 dark:text-blue-400 font-medium tabular-nums">
                                {children.length} Branches ab hier
                              </span>
                            </>
                          )}
                          {isAbandoned && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-700 dark:text-amber-400">
                                <Ban className="h-3 w-3" aria-hidden="true" />
                                <span>Branch abgebrochen</span>
                              </span>
                            </>
                          )}
                        </div>
                        <span className="font-mono text-[11px] tabular-nums">#{index + 1}</span>
                      </div>

                      {node.error ? (
                        <div className="rounded-lg border border-red-200 dark:border-red-900/70 bg-red-50/70 dark:bg-red-950/30 p-3.5 text-sm text-red-800 dark:text-red-200">
                          <div className="flex items-start gap-2">
                            <AlertCircle className="h-4 w-4 mt-0.5 shrink-0 text-red-600 dark:text-red-400" aria-hidden="true" />
                            <div className="space-y-2 flex-1">
                              <p className="text-xs leading-relaxed">{node.error}</p>
                              <button
                                type="button"
                                onClick={() => onRetryNode(node.id)}
                                disabled={isStreaming}
                                className="inline-flex items-center gap-1.5 rounded-md bg-red-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-red-700 transition-colors"
                              >
                                <RotateCcw className="h-3 w-3" aria-hidden="true" />
                                <span>Erneut versuchen</span>
                              </button>
                            </div>
                          </div>
                        </div>
                      ) : (
                        <div data-branchable-node-id={node.id}>
                          <StreamingText
                            text={isStreamingThis ? streamingText : node.content}
                            isStreaming={isStreamingThis}
                            phase={streamingPhase}
                            geminiChatId={node.geminiChatId ?? findBranchGeminiChatId(conversation, node.id)}
                            branchHighlights={
                              isStreamingThis
                                ? undefined
                                : branchHighlightsByNodeId.get(node.id)
                            }
                            viewMode={viewMode}
                            onBranchHighlightClick={handleBranchHighlightClick}
                            onSuggestedPrompt={
                              !isStreaming
                                ? (promptText) =>
                                    onSendMessage(promptText, {
                                      parentId: node.id,
                                      isBranchStart: false,
                                      preferNativeFollowUpChip: true,
                                    })
                                : undefined
                            }
                            className="text-[16px] text-slate-800 dark:text-slate-200"
                          />
                        </div>
                      )}

                      {/* Outgoing branches / merged branches on leaf messages */}
                      {leafOutgoingBranches.length > 0 && (
                        <div className="mt-3 pt-2.5 border-t border-slate-100 dark:border-slate-800/80 flex flex-wrap items-center gap-1.5">
                          <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400 mr-0.5">
                            Weiterführende Branches:
                          </span>
                          {leafOutgoingBranches.map((branchNode, bIdx) => {
                            const isMergeBranch = Boolean(
                              branchNode.mergeParentIds && branchNode.mergeParentIds.length >= 2
                            );
                            const label =
                              branchNode.branchLabel?.trim() ||
                              deriveBranchLabel(branchNode.content, 26) ||
                              `Branch ${bIdx + 1}`;
                            return (
                              <button
                                key={branchNode.id}
                                type="button"
                                onClick={() => onSelectBranchNode(branchNode.id, true)}
                                className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                                  isMergeBranch
                                    ? 'bg-violet-50/80 dark:bg-violet-950/35 border border-violet-200 dark:border-violet-800/80 text-violet-700 dark:text-violet-300 hover:border-violet-400 dark:hover:border-violet-600'
                                    : 'bg-white dark:bg-[#131823] border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-200 hover:border-blue-400 dark:hover:border-blue-500/70'
                                }`}
                              >
                                {isMergeBranch ? (
                                  <GitMerge className="h-3 w-3 shrink-0" aria-hidden="true" />
                                ) : (
                                  <GitBranch className="h-3 w-3 shrink-0" aria-hidden="true" />
                                )}
                                <span className="max-w-[180px] truncate">{label}</span>
                              </button>
                            );
                          })}
                        </div>
                      )}

                      {/* Assistant Message Action Bar */}
                      {!isStreamingThis && (
                        <div className="mt-3.5 pt-2.5 border-t border-slate-100 dark:border-slate-800/80 flex flex-wrap items-center gap-1">
                          <button
                            type="button"
                            onClick={() => onStartBranchFrom(node.id)}
                            aria-label={`Neuen Branch ab Antwort #${index + 1} erstellen`}
                            title="Neuen Branch ab hier erstellen"
                            className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                              isBranchOrigin
                                ? 'bg-blue-600 text-white'
                                : 'text-blue-700 dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-950/50'
                            }`}
                          >
                            <GitBranchPlus className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Abzweigen</span>
                          </button>

                          {onQueueBranchNode && (
                            <button
                              type="button"
                              onClick={() => onQueueBranchNode(node.id)}
                              aria-label={`Abzweigung ab Antwort #${index + 1} in Branch-Merkliste vormerken`}
                              title="Ohne Markierung in der Branch-Merkliste vormerken"
                              className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-violet-700 dark:text-violet-400 hover:bg-violet-50 dark:hover:bg-violet-950/50 transition-colors whitespace-nowrap cursor-pointer"
                            >
                              <BookmarkPlus className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>Vormerken</span>
                            </button>
                          )}

                          <div data-chat-action-menu className="relative inline-flex items-center">
                            <button
                              type="button"
                              onClick={() => {
                                setOpenRetryMenuNodeId(null);
                                onRetryNode(node.id, 'refresh');
                              }}
                              disabled={isStreaming}
                              aria-label={`Antwort #${index + 1} wiederholen`}
                              title="Antwort über Geminis Wiederholen-Funktion neu generieren"
                              className="inline-flex items-center gap-1 rounded-l-md px-2 py-1 text-xs font-medium text-slate-600 dark:text-slate-400 hover:bg-slate-100 hover:text-slate-900 dark:hover:bg-slate-800 dark:hover:text-slate-100 disabled:opacity-40 transition-colors whitespace-nowrap"
                            >
                              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>Wiederholen</span>
                            </button>
                            {(isExtensionMode || Boolean(onFeedbackNode)) && (
                              <button
                                type="button"
                                onClick={() => {
                                  setOpenMoreMenuNodeId(null);
                                  setOpenRetryMenuNodeId((prev) =>
                                    prev === node.id ? null : node.id
                                  );
                                }}
                                disabled={isStreaming}
                                aria-haspopup="menu"
                                aria-expanded={openRetryMenuNodeId === node.id}
                                aria-label="Weitere Wiederholen-Optionen (Länger / Kürzer)"
                                title="Antwort anpassen: Länger / Kürzer / Wiederholen"
                                className="inline-flex items-center justify-center rounded-r-md px-1 py-1 text-slate-500 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100 disabled:opacity-40 transition-colors"
                              >
                                <ChevronDown className="h-3 w-3" aria-hidden="true" />
                              </button>
                            )}
                            {openRetryMenuNodeId === node.id && (
                              <div
                                role="menu"
                                className="absolute left-0 bottom-full mb-1.5 z-30 min-w-[162px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#181f2c] p-1 shadow-lg text-xs"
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
                                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                                  >
                                    <span>{opt.label}</span>
                                  </button>
                                ))}
                              </div>
                            )}
                          </div>

                          <button
                            type="button"
                            onClick={() => handleCopy(node)}
                            className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-slate-500 dark:text-slate-400 hover:bg-slate-100 hover:text-slate-900 dark:hover:bg-slate-800 dark:hover:text-slate-100 transition-colors whitespace-nowrap"
                          >
                            {copiedId === node.id ? (
                              <Check className="h-3.5 w-3.5 text-emerald-600" aria-hidden="true" />
                            ) : (
                              <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                            )}
                            <span>{copiedId === node.id ? 'Kopiert' : 'Kopieren'}</span>
                          </button>

                          {onToggleTtsNode && (
                            <button
                              type="button"
                              onClick={() => onToggleTtsNode(node.id)}
                              aria-label={speakingNodeId === node.id ? 'Vorlesen stoppen' : 'Antwort vorlesen'}
                              title={speakingNodeId === node.id ? 'Vorlesen stoppen' : 'Vorlesen (Gemini TTS)'}
                              className={`inline-flex h-6 w-6 items-center justify-center rounded-md transition-colors cursor-pointer ${
                                speakingNodeId === node.id
                                  ? 'bg-blue-50 text-blue-600 dark:bg-blue-950/50 dark:text-blue-400'
                                  : 'text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200'
                              }`}
                            >
                              {speakingNodeId === node.id ? (
                                <VolumeX className="h-3.5 w-3.5" aria-hidden="true" />
                              ) : (
                                <Volume2 className="h-3.5 w-3.5" aria-hidden="true" />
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
                                title="Gute Antwort (Gemini-Feedback)"
                                className={`inline-flex h-6 w-6 items-center justify-center rounded-md transition-colors cursor-pointer ${
                                  node.feedback === 'good'
                                    ? 'bg-emerald-50 text-emerald-600 dark:bg-emerald-950/50 dark:text-emerald-400'
                                    : 'text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200'
                                }`}
                              >
                                <ThumbsUp className="h-3.5 w-3.5" aria-hidden="true" />
                              </button>
                              <button
                                type="button"
                                onClick={() => onFeedbackNode(node.id, 'bad')}
                                aria-label="Schlechte Antwort"
                                aria-pressed={node.feedback === 'bad'}
                                title="Schlechte Antwort (Gemini-Feedback)"
                                className={`inline-flex h-6 w-6 items-center justify-center rounded-md transition-colors cursor-pointer ${
                                  node.feedback === 'bad'
                                    ? 'bg-red-50 text-red-600 dark:bg-red-950/50 dark:text-red-400'
                                    : 'text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200'
                                }`}
                              >
                                <ThumbsDown className="h-3.5 w-3.5" aria-hidden="true" />
                              </button>
                            </div>
                          )}

                          {onResponseActionNode && (
                            <div data-chat-action-menu className="relative inline-flex items-center">
                              <button
                                type="button"
                                onClick={() => {
                                  setOpenRetryMenuNodeId(null);
                                  setOpenMoreMenuNodeId((prev) => (prev === node.id ? null : node.id));
                                }}
                                aria-haspopup="menu"
                                aria-expanded={openMoreMenuNodeId === node.id}
                                aria-label="Weitere Gemini-Aktionen"
                                title="Weitere Gemini-Aktionen (Überprüfen, Docs, Gmail)"
                                className="inline-flex h-6 w-6 items-center justify-center rounded-md text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200 transition-colors cursor-pointer"
                              >
                                <MoreHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                              </button>
                              {openMoreMenuNodeId === node.id && (
                                <div
                                  role="menu"
                                  className="absolute left-0 bottom-full mb-1.5 z-30 min-w-[205px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#181f2c] p-1 shadow-lg text-xs"
                                >
                                  <button
                                    type="button"
                                    role="menuitem"
                                    onClick={() => {
                                      setOpenMoreMenuNodeId(null);
                                      onResponseActionNode(node.id, 'double_check');
                                    }}
                                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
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
                                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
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
                                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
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
                            aria-label={
                              isAbandoned
                                ? `Branch ab Antwort #${index + 1} fortsetzen`
                                : `Branch bei Antwort #${index + 1} beenden`
                            }
                            title={
                              isAbandoned
                                ? 'Diesen Zweig wieder fortsetzen'
                                : 'Diesen Zweig als beendet/abgebrochen markieren'
                            }
                            className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-slate-600 dark:text-slate-400 hover:bg-slate-100 hover:text-slate-900 dark:hover:bg-slate-800 dark:hover:text-slate-100 transition-colors whitespace-nowrap"
                          >
                            {isAbandoned ? (
                              <>
                                <RotateCcw className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" aria-hidden="true" />
                                <span>Fortsetzen</span>
                              </>
                            ) : (
                              <>
                                <Ban className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" aria-hidden="true" />
                                <span>Beenden</span>
                              </>
                            )}
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </article>
              );
            })}
            <div ref={scrollEndRef} className="h-10" />
          </div>
      </div>

      {/* Gemini-Style Floating Composer Footer */}
      <div className="relative shrink-0 bg-gradient-to-t from-[#FAFAFB] via-[#FAFAFB]/95 to-transparent dark:from-[#0D1017] dark:via-[#0D1017]/95 px-4 sm:px-6 pt-2 pb-3.5">
        {/* Floating Scroll-to-Bottom Button whenever user scrolled up (especially during live streaming!) */}
        {isDetachedFromBottom && activePath.length > 0 && (
          <button
            type="button"
            onClick={scrollToBottomAndReattach}
            data-testid="chat-scroll-to-bottom-btn"
            title="Nach unten zum Ende der Antwort scrollen"
            aria-label="Nach unten zum Ende des Chats scrollen"
            className={`absolute -top-11 right-5 z-20 inline-flex items-center gap-1.5 rounded-full border shadow-md backdrop-blur-sm transition-all cursor-pointer ${
              isStreaming
                ? 'border-blue-300 dark:border-blue-700/80 bg-white/95 dark:bg-[#161C29]/95 px-3 py-1.5 text-xs font-medium text-blue-700 dark:text-blue-300 hover:bg-blue-50 dark:hover:bg-blue-950/60'
                : 'h-8 w-8 justify-center border-slate-200 dark:border-slate-700 bg-white/95 dark:bg-[#161C29]/95 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            {isStreaming && (
              <span className="h-1.5 w-1.5 rounded-full bg-blue-500 animate-pulse shrink-0" aria-hidden="true" />
            )}
            <ArrowDown className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            {isStreaming && <span className="whitespace-nowrap">Schreibt unten weiter</span>}
          </button>
        )}

        <div className="mx-auto max-w-3xl space-y-2.5">
          {/* Inline Quote Banner (stays inside the current running Gemini chat!) */}
          {!branchTargetNode && inlineQuote && (
            <div className="flex items-start justify-between gap-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/90 dark:bg-[#161C29] px-3 py-2 text-xs">
              <div className="flex items-start gap-2 min-w-0">
                <Quote
                  className="h-3.5 w-3.5 mt-0.5 text-blue-600 dark:text-blue-400 shrink-0"
                  aria-hidden="true"
                />
                <div className="min-w-0">
                  <span className="font-medium text-slate-700 dark:text-slate-200 mr-1.5">
                    Zitat im laufenden Chat:
                  </span>
                  <span className="italic text-slate-600 dark:text-slate-300 line-clamp-2">
                    „{inlineQuote}“
                  </span>
                </div>
              </div>
              {onClearInlineQuote && (
                <button
                  type="button"
                  onClick={onClearInlineQuote}
                  aria-label="Zitat entfernen"
                  className="inline-flex h-6 w-6 items-center justify-center rounded-md text-slate-400 hover:bg-slate-200/70 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200 shrink-0"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              )}
            </div>
          )}

          {/* Active Branching Context Banner */}
          {branchTargetNode && (
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 rounded-lg border border-blue-200 dark:border-blue-900/80 bg-blue-50/70 dark:bg-blue-950/30 px-3 py-2 text-xs">
              <div className="flex items-center justify-between sm:justify-start gap-2 min-w-0 flex-1">
                <div className="flex items-center gap-2 min-w-0">
                  <GitBranchPlus
                    className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400 shrink-0"
                    aria-hidden="true"
                  />
                  <span className="font-medium text-blue-900 dark:text-blue-200 whitespace-nowrap">
                    {branchQuote ? 'Textstelle verzweigen:' : 'Neuer Branch ab:'}
                  </span>
                  <span className="truncate text-blue-800/80 dark:text-blue-300/80 italic">
                    {branchQuote
                      ? `„${deriveBranchLabel(branchQuote, 52)}“`
                      : deriveBranchLabel(branchTargetNode.content, 52)}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={onCancelBranchTarget}
                  aria-label="Verzweigung abbrechen"
                  className="sm:hidden inline-flex h-6 w-6 items-center justify-center rounded-md text-blue-700 dark:text-blue-300 hover:bg-blue-100 dark:hover:bg-blue-900/60 transition-colors shrink-0"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <label className="inline-flex items-center gap-1.5 text-[11px] font-medium text-blue-900 dark:text-blue-200 cursor-pointer select-none whitespace-nowrap">
                  <input
                    type="checkbox"
                    checked={includeBranchSummary}
                    onChange={(e) => setIncludeBranchSummary(e.target.checked)}
                    className="h-3.5 w-3.5 rounded border-blue-300 text-blue-600 focus:ring-blue-500 cursor-pointer"
                  />
                  <span>Summary mitgeben</span>
                </label>
                <input
                  type="text"
                  value={branchLabelInput}
                  onChange={(e) => setBranchLabelInput(e.target.value)}
                  placeholder="Branch-Name (optional)"
                  aria-label="Optionaler Branch-Name"
                  className="flex-1 sm:flex-none sm:w-40 rounded-md border border-blue-200 dark:border-blue-800 bg-white dark:bg-[#141821] px-2.5 py-1 text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={onCancelBranchTarget}
                  aria-label="Verzweigung abbrechen"
                  className="hidden sm:inline-flex h-6 w-6 items-center justify-center rounded-md text-blue-700 dark:text-blue-300 hover:bg-blue-100 dark:hover:bg-blue-900/60 transition-colors"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
            </div>
          )}

          {/* Abandoned Leaf Notice */}
          {isCurrentLeafAbandoned && activeLeaf && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200 dark:border-amber-900/60 bg-amber-50/70 dark:bg-amber-950/25 px-3 py-2 text-xs text-amber-900 dark:text-amber-200">
              <div className="flex items-center gap-2">
                <Ban className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400 shrink-0" aria-hidden="true" />
                <span>Dieser Branch wurde als abgebrochen markiert.</span>
              </div>
              <button
                type="button"
                onClick={() => onToggleAbandoned(activeLeaf.id)}
                className="font-medium text-amber-800 dark:text-amber-300 underline underline-offset-2 hover:text-amber-950 dark:hover:text-amber-100 whitespace-nowrap"
              >
                Branch wieder fortsetzen
              </button>
            </div>
          )}

          {/* Gemini-Style Auto-Growing & Expandable Prompt Composer */}
          <GeminiComposer
            value={input}
            onChange={setInput}
            onSubmit={handleSubmit}
            onStopStreaming={onStopStreaming}
            isStreaming={isStreaming}
            isDictating={isDictating}
            onToggleDictation={onToggleDictation}
            attachments={attachments}
            onAttachmentsChange={setAttachments}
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
            textareaRef={textareaRef}
            placeholder={
              branchTargetNode
                ? 'Neue Frage für diesen Branch eingeben...'
                : 'Frag Gemini'
            }
            ariaLabel="Nachricht an Gemini"
            footerLeft={
              <div className="flex items-center gap-1.5 min-w-0">
                <span>
                  {contextMode === 'compact'
                    ? contextPreview.isBranched
                      ? 'Branch-Kontext: Kurzes Summary + Bezugspunkt'
                      : 'Chat-Kontext: Sparsam (letzte Nachrichten)'
                    : 'Kontext: Kompletter Verlauf'}
                </span>
                <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">
                  ·
                </span>
                <span data-testid="context-token-estimate">
                  ~{contextPreview.estimatedTokens} Input-Tokens
                </span>
              </div>
            }
            footerRight={
              <button
                type="button"
                onClick={onToggleContextMode}
                className="font-medium text-blue-600 dark:text-blue-400 hover:underline underline-offset-2 whitespace-nowrap"
              >
                {contextMode === 'compact' ? 'Auf Voll umstellen' : 'Auf Sparsam umstellen'}
              </button>
            }
          />
        </div>
      </div>

      <BranchHighlightPopover
        state={highlightPopover}
        viewMode={viewMode}
        onClose={() => setHighlightPopover(null)}
        onOpenBranch={(branchNodeId, targetMode) => {
          if (onOpenBranchFromHighlight) {
            onOpenBranchFromHighlight(branchNodeId, targetMode);
          } else {
            onSelectBranchNode(branchNodeId, true);
          }
        }}
        onFocusQueuedItem={(queuedItemId) => onFocusQueuedBranch?.(queuedItemId)}
        colorPrefs={colorPrefs}
        onUpdateNoteHighlight={onUpdateNoteHighlight}
        onDeleteNoteHighlight={onDeleteNoteHighlight}
        onOpenNoteInNotes={onOpenNoteInNotes}
      />
    </section>
  );
}

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ClipboardEvent as ReactClipboardEvent,
  type DragEvent as ReactDragEvent,
  type FormEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  FileText,
  Lock,
  Maximize2,
  Mic,
  Minimize2,
  Paperclip,
  Plus,
  Square,
  X,
} from 'lucide-react';
import {
  INTELLIGENCE_PRESETS,
  resolveIntelligencePreset,
  type ChatAttachment,
  type GeminiModelId,
  type IntelligencePresetId,
} from '../types/chat';
import type { GeminiToolOption, GeminiUiState } from '../extension/types';

export interface GeminiComposerProps {
  value: string;
  onChange: (nextValue: string) => void;
  onSubmit: (e: FormEvent) => void;
  onStopStreaming?: () => void;
  onFocus?: () => void;
  isStreaming?: boolean;
  isDictating?: boolean;
  onToggleDictation?: () => void;
  attachments?: ChatAttachment[];
  onAttachmentsChange?: (next: ChatAttachment[]) => void;
  geminiTools?: GeminiToolOption[];
  hasGeminiToolsDrawer?: boolean;
  onToggleGeminiTool?: (toolLabel: string) => void;
  onRequestGeminiTools?: () => void;
  /** Native Gemini model & thinking-level switcher (Extension mode) */
  isExtensionMode?: boolean;
  geminiUiState?: GeminiUiState | null;
  onSelectGeminiModel?: (modelLabel: string) => void;
  onSelectGeminiThinkingLevel?: (thinkingLevelLabel: string) => void;
  onRequestGeminiUiState?: () => void;
  /** Standalone intelligence preset switcher (non-Extension mode) */
  activePresetId?: IntelligencePresetId;
  activeModelFallback?: GeminiModelId;
  onChangePreset?: (presetId: IntelligencePresetId) => void;
  disabled?: boolean;
  placeholder?: string;
  ariaLabel?: string;
  compact?: boolean;
  textareaRef?: RefObject<HTMLTextAreaElement | null>;
  /** Optional callback ref (useful for multi-column maps like FolioColumnsView) */
  onTextareaRef?: (el: HTMLTextAreaElement | null) => void;
  /** Optional footer slot (e.g. token estimate / context mode toggle) */
  footerLeft?: ReactNode;
  footerRight?: ReactNode;
}

const MAX_ATTACHMENT_BYTES = 18 * 1024 * 1024; // 18 MB safety cap per file
const MAX_ATTACHMENTS = 10;

interface AnchorPos {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function readFileAsAttachment(file: File): Promise<ChatAttachment | null> {
  if (file.size > MAX_ATTACHMENT_BYTES) return Promise.resolve(null);
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = typeof reader.result === 'string' ? reader.result : '';
      if (!dataUrl) {
        resolve(null);
        return;
      }
      resolve({
        id: `att_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        name: file.name || (file.type.startsWith('image/') ? 'Bild.png' : 'Datei'),
        mimeType: file.type || 'application/octet-stream',
        size: file.size,
        dataUrl,
      });
    };
    reader.onerror = () => resolve(null);
    reader.readAsDataURL(file);
  });
}

/**
 * Gemini-identical floating composer:
 * - Single-line pill (`+` left, input center, Model switcher + Mic/Send right)
 * - Unified `+` button (morphs into `×` when open) combining File/Image upload & native Gemini Tools
 * - Inline Model Switcher matching Gemini's native popover (including locked models & Thinking level submenu)
 * - Portal-rendered menus so narrow Spalten columns never clip popovers
 * - Stable DOM structure across Pill/Card/Fullscreen so Undo (Cmd+Z) and file input never drop
 */
export function GeminiComposer({
  value,
  onChange,
  onSubmit,
  onStopStreaming,
  onFocus,
  isStreaming = false,
  isDictating = false,
  onToggleDictation,
  attachments = [],
  onAttachmentsChange,
  geminiTools = [],
  hasGeminiToolsDrawer = false,
  onToggleGeminiTool,
  onRequestGeminiTools,
  isExtensionMode = false,
  geminiUiState = null,
  onSelectGeminiModel,
  onSelectGeminiThinkingLevel,
  onRequestGeminiUiState,
  activePresetId,
  activeModelFallback,
  onChangePreset,
  disabled = false,
  placeholder = 'Frag Gemini',
  ariaLabel = 'Nachricht an Gemini',
  compact = false,
  textareaRef: externalRef,
  onTextareaRef,
  footerLeft,
  footerRight,
}: GeminiComposerProps) {
  const internalRef = useRef<HTMLTextAreaElement | null>(null);
  const formRef = useRef<HTMLFormElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const plusBtnRef = useRef<HTMLButtonElement | null>(null);
  const plusMenuPortalRef = useRef<HTMLDivElement | null>(null);
  const modelBtnRef = useRef<HTMLButtonElement | null>(null);
  const modelMenuPortalRef = useRef<HTMLDivElement | null>(null);
  const thinkingSubmenuRef = useRef<HTMLDivElement | null>(null);
  const noticeTimerRef = useRef<number | null>(null);
  const loadingToolsTimerRef = useRef<number | null>(null);
  const loadingModelsTimerRef = useRef<number | null>(null);
  const prevExpandedRef = useRef<boolean>(false);
  const attachmentsRef = useRef<ChatAttachment[]>(attachments);
  attachmentsRef.current = attachments;
  const isMountedRef = useRef<boolean>(true);
  const submitEpochRef = useRef<number>(0);
  const multilineTriggerLenRef = useRef<number>(0);
  const multilineTriggerWidthRef = useRef<number>(0);

  const [isExpanded, setIsExpanded] = useState(false);
  const [isMultiline, setIsMultiline] = useState(false);
  const [isDragOver, setIsDragOver] = useState(false);
  const [attachmentNotice, setAttachmentNotice] = useState<string | null>(null);
  const [containerWidth, setContainerWidth] = useState<number>(0);

  const [plusMenuOpen, setPlusMenuOpen] = useState(false);
  const [plusAnchor, setPlusAnchor] = useState<AnchorPos | null>(null);
  const [loadingTools, setLoadingTools] = useState(false);

  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const [modelAnchor, setModelAnchor] = useState<AnchorPos | null>(null);
  const [loadingModels, setLoadingModels] = useState(false);
  const [thinkingSubmenuOpen, setThinkingSubmenuOpen] = useState(false);

  const setMergedTextareaRef = useCallback(
    (el: HTMLTextAreaElement | null) => {
      internalRef.current = el;
      if (externalRef) {
        (externalRef as { current: HTMLTextAreaElement | null }).current = el;
      }
      onTextareaRef?.(el);
    },
    [externalRef, onTextareaRef]
  );

  const showNotice = useCallback((msg: string, durationMs = 3200) => {
    if (!isMountedRef.current) return;
    if (noticeTimerRef.current !== null) {
      window.clearTimeout(noticeTimerRef.current);
    }
    setAttachmentNotice(msg);
    noticeTimerRef.current = window.setTimeout(() => {
      noticeTimerRef.current = null;
      if (isMountedRef.current) {
        setAttachmentNotice(null);
      }
    }, durationMs);
  }, []);

  // Clean up all timers on unmount
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current);
      if (loadingToolsTimerRef.current !== null) window.clearTimeout(loadingToolsTimerRef.current);
      if (loadingModelsTimerRef.current !== null) window.clearTimeout(loadingModelsTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (geminiTools.length > 0) {
      setLoadingTools(false);
      if (loadingToolsTimerRef.current !== null) {
        window.clearTimeout(loadingToolsTimerRef.current);
        loadingToolsTimerRef.current = null;
      }
    }
  }, [geminiTools.length]);

  useEffect(() => {
    if (geminiUiState) {
      setLoadingModels(false);
      if (loadingModelsTimerRef.current !== null) {
        window.clearTimeout(loadingModelsTimerRef.current);
        loadingModelsTimerRef.current = null;
      }
    }
  }, [geminiUiState]);

  // Observe composer width so resizing Spalten columns or viewport recalculates line-wrapping cleanly
  useEffect(() => {
    const form = formRef.current;
    if (!form || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      const width = Math.round(entries[0]?.contentRect.width ?? 0);
      if (width > 0) {
        setContainerWidth((prev) => (Math.abs(prev - width) >= 8 ? width : prev));
      }
    });
    ro.observe(form);
    return () => ro.disconnect();
  }, []);

  // Close menus on outside click, viewport resize, or outside scroll
  useEffect(() => {
    if (!plusMenuOpen && !modelMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        plusMenuOpen &&
        !plusBtnRef.current?.contains(target) &&
        !plusMenuPortalRef.current?.contains(target)
      ) {
        setPlusMenuOpen(false);
      }
      if (
        modelMenuOpen &&
        !modelBtnRef.current?.contains(target) &&
        !modelMenuPortalRef.current?.contains(target) &&
        !thinkingSubmenuRef.current?.contains(target)
      ) {
        setModelMenuOpen(false);
        setThinkingSubmenuOpen(false);
      }
    };
    const onResize = () => {
      setPlusMenuOpen(false);
      setModelMenuOpen(false);
      setThinkingSubmenuOpen(false);
    };
    const onScroll = (e: Event) => {
      const target = e.target as Node | null;
      if (
        target &&
        (plusMenuPortalRef.current?.contains(target) ||
          modelMenuPortalRef.current?.contains(target) ||
          thinkingSubmenuRef.current?.contains(target))
      ) {
        return;
      }
      setPlusMenuOpen(false);
      setModelMenuOpen(false);
      setThinkingSubmenuOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('resize', onResize);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [plusMenuOpen, modelMenuOpen]);

  // Unified Escape key priority: close open popover menus BEFORE collapsing fullscreen!
  useEffect(() => {
    if (!plusMenuOpen && !modelMenuOpen && !isExpanded) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (thinkingSubmenuOpen) {
        e.stopPropagation();
        setThinkingSubmenuOpen(false);
        return;
      }
      if (plusMenuOpen || modelMenuOpen) {
        e.stopPropagation();
        setPlusMenuOpen(false);
        setModelMenuOpen(false);
        return;
      }
      if (isExpanded) {
        e.stopPropagation();
        setIsExpanded(false);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [plusMenuOpen, modelMenuOpen, thinkingSubmenuOpen, isExpanded]);

  // Refocus textarea cleanly on BOTH expand and collapse without losing Undo history
  useEffect(() => {
    if (prevExpandedRef.current !== isExpanded) {
      prevExpandedRef.current = isExpanded;
      window.requestAnimationFrame(() => {
        internalRef.current?.focus();
      });
    }
  }, [isExpanded]);

  const hasContent = value.trim().length > 0;
  const hasAttachments = attachments.length > 0;
  const activeTools = geminiTools.filter((t) => t.active);
  const canSend = (hasContent || hasAttachments) && !isStreaming && !disabled;
  const isLocked = disabled || isStreaming;
  const isCardMode = isExpanded || isMultiline || hasAttachments || activeTools.length > 0;
  const showExpandBtn = isExpanded || isMultiline;

  const hasToolsSection = Boolean(
    onToggleGeminiTool && (geminiTools.length > 0 || hasGeminiToolsDrawer)
  );
  const showPlusButton = Boolean(onAttachmentsChange || hasToolsSection);

  const showModelSwitcher = Boolean(
    (isExtensionMode && onSelectGeminiModel) || (!isExtensionMode && onChangePreset)
  );
  const resolvedPreset = resolveIntelligencePreset(activePresetId, activeModelFallback);

  // Match Gemini's ~7-line vertical growth before showing internal scrollbar
  const maxNormalHeight = compact ? 154 : 186;
  const singleLineThreshold = compact ? 42 : 48;
  const collapseLineHeight = compact ? 32 : 36;

  // Auto-resize textarea height cleanly & instantaneously (zero dead space below text,
  // zero stale scrollTop clipping top lines after paste, and accurate hysteresis with Model Switcher).
  useLayoutEffect(() => {
    const el = internalRef.current;
    if (!el) return;

    if (isExpanded) {
      el.style.height = '100%';
      return;
    }

    el.style.height = '0px';
    const measuredHeight = el.scrollHeight;
    const minLineHeight = compact ? 22 : 24;
    const nextHeight = Math.max(minLineHeight, Math.min(measuredHeight, maxNormalHeight));
    el.style.height = `${nextHeight}px`;

    if (measuredHeight <= maxNormalHeight) {
      el.scrollTop = 0;
    } else {
      const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);
      if (el.scrollTop > maxScroll) {
        el.scrollTop = maxScroll;
      }
    }

    const hasNewline = value.includes('\n');
    if (value.length === 0) {
      multilineTriggerLenRef.current = 0;
      multilineTriggerWidthRef.current = 0;
      setIsMultiline(false);
      return;
    }
    if (hasNewline) {
      multilineTriggerLenRef.current = 0;
      setIsMultiline(true);
      return;
    }

    setIsMultiline((prev) => {
      if (!prev) {
        if (measuredHeight > singleLineThreshold) {
          multilineTriggerLenRef.current = value.length;
          multilineTriggerWidthRef.current = containerWidth;
          return true;
        }
        return false;
      }
      // Account for inline `+`, Model Switcher, and Mic/Send button widths so deleting never bounces
      const reservedControlsPx = showModelSwitcher
        ? compact
          ? 165
          : 255
        : compact
          ? 100
          : 140;
      const safeSingleLineChars = Math.max(
        6,
        Math.floor((el.clientWidth - reservedControlsPx) / 8.8)
      );
      const canCollapseByLengthOrWidth =
        multilineTriggerLenRef.current === 0 ||
        value.length < multilineTriggerLenRef.current ||
        containerWidth > multilineTriggerWidthRef.current + 16;
      if (
        canCollapseByLengthOrWidth &&
        measuredHeight <= collapseLineHeight &&
        value.length <= safeSingleLineChars
      ) {
        multilineTriggerLenRef.current = 0;
        return false;
      }
      return true;
    });
  }, [
    value,
    isExpanded,
    isMultiline,
    attachments.length,
    compact,
    containerWidth,
    showModelSwitcher,
    maxNormalHeight,
    singleLineThreshold,
    collapseLineHeight,
  ]);

  const addFiles = async (fileList: FileList | File[]) => {
    if (!onAttachmentsChange || isLocked) return;
    const files = Array.from(fileList);
    if (files.length === 0) return;

    const startEpoch = submitEpochRef.current;
    const remainingSlots = Math.max(0, MAX_ATTACHMENTS - attachmentsRef.current.length);
    if (remainingSlots === 0) {
      showNotice(`Maximal ${MAX_ATTACHMENTS} Dateien pro Nachricht.`);
      return;
    }

    const acceptedSlice = files.slice(0, remainingSlots);
    const truncatedCount = files.length - acceptedSlice.length;
    const withinSizeFiles = acceptedSlice.filter((f) => f.size <= MAX_ATTACHMENT_BYTES);
    const skippedTooBig = withinSizeFiles.length < acceptedSlice.length;
    const results = await Promise.all(withinSizeFiles.map(readFileAsAttachment));
    if (!isMountedRef.current || submitEpochRef.current !== startEpoch) return;

    const valid = results.filter((a): a is ChatAttachment => Boolean(a));
    const failedReads = withinSizeFiles.length - valid.length;
    if (valid.length > 0) {
      const latest = attachmentsRef.current;
      const availableNow = Math.max(0, MAX_ATTACHMENTS - latest.length);
      const toAdd = valid.slice(0, availableNow);
      if (toAdd.length > 0) {
        const nextAttachments = [...latest, ...toAdd];
        attachmentsRef.current = nextAttachments;
        onAttachmentsChange(nextAttachments);
      }
      if (toAdd.length < valid.length) {
        showNotice(`Maximal ${MAX_ATTACHMENTS} Dateien pro Nachricht.`, 3500);
        return;
      }
    }
    if (skippedTooBig) {
      showNotice('Dateien über 18 MB wurden übersprungen.', 3500);
    } else if (failedReads > 0) {
      showNotice('Einige Dateien konnten nicht gelesen werden.', 3500);
    } else if (truncatedCount > 0) {
      showNotice(`Maximal ${MAX_ATTACHMENTS} Dateien pro Nachricht (${truncatedCount} übersprungen).`, 3500);
    }
  };

  const handlePaste = (e: ReactClipboardEvent<HTMLTextAreaElement>) => {
    if (!onAttachmentsChange || isLocked) return;
    const files: File[] = [];
    const items = e.clipboardData?.items;
    if (items) {
      for (let i = 0; i < items.length; i++) {
        if (items[i].kind === 'file') {
          const f = items[i].getAsFile();
          if (f) files.push(f);
        }
      }
    }
    if (files.length > 0) {
      e.preventDefault();
      void addFiles(files);
    }
  };

  const handleDragOver = (e: ReactDragEvent<HTMLFormElement>) => {
    if (!onAttachmentsChange || isLocked) return;
    if (e.dataTransfer?.types?.includes('Files')) {
      e.preventDefault();
      if (!isDragOver) setIsDragOver(true);
    }
  };

  const handleDragLeave = (e: ReactDragEvent<HTMLFormElement>) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
      setIsDragOver(false);
    }
  };

  const handleDrop = (e: ReactDragEvent<HTMLFormElement>) => {
    if (!onAttachmentsChange || isLocked) return;
    const hasFiles =
      (e.dataTransfer?.files && e.dataTransfer.files.length > 0) ||
      Boolean(e.dataTransfer?.types?.includes('Files'));
    if (!hasFiles) return;
    e.preventDefault();
    setIsDragOver(false);
    if (e.dataTransfer?.files && e.dataTransfer.files.length > 0) {
      void addFiles(e.dataTransfer.files);
    }
  };

  const removeAttachment = (attId: string) => {
    onAttachmentsChange?.(attachments.filter((a) => a.id !== attId));
  };

  const handleFormSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!canSend) return;
    submitEpochRef.current += 1;
    setPlusMenuOpen(false);
    setModelMenuOpen(false);
    setThinkingSubmenuOpen(false);
    setIsExpanded(false);
    onSubmit(e);
  };

  const handlePlusClick = () => {
    if (isLocked) return;
    // Ergonomic fast-path: if there are no Gemini Tools (Standalone mode), open OS file picker directly
    if (!hasToolsSection && onAttachmentsChange) {
      fileInputRef.current?.click();
      return;
    }

    const next = !plusMenuOpen;
    setModelMenuOpen(false);
    setThinkingSubmenuOpen(false);
    if (next && plusBtnRef.current) {
      const r = plusBtnRef.current.getBoundingClientRect();
      setPlusAnchor({ left: r.left, right: r.right, top: r.top, bottom: r.bottom });
      if (geminiTools.length === 0 && onRequestGeminiTools) {
        setLoadingTools(true);
        if (loadingToolsTimerRef.current !== null) {
          window.clearTimeout(loadingToolsTimerRef.current);
        }
        loadingToolsTimerRef.current = window.setTimeout(() => {
          loadingToolsTimerRef.current = null;
          setLoadingTools(false);
        }, 2600);
        onRequestGeminiTools();
      }
    }
    setPlusMenuOpen(next);
  };

  const handleModelBtnClick = () => {
    if (isLocked) return;
    const next = !modelMenuOpen;
    setPlusMenuOpen(false);
    setThinkingSubmenuOpen(false);
    if (next && modelBtnRef.current) {
      const r = modelBtnRef.current.getBoundingClientRect();
      setModelAnchor({ left: r.left, right: r.right, top: r.top, bottom: r.bottom });
      if (isExtensionMode && onRequestGeminiUiState) {
        if (!geminiUiState || geminiUiState.models.length <= 1) {
          setLoadingModels(true);
          if (loadingModelsTimerRef.current !== null) {
            window.clearTimeout(loadingModelsTimerRef.current);
          }
          loadingModelsTimerRef.current = window.setTimeout(() => {
            loadingModelsTimerRef.current = null;
            setLoadingModels(false);
          }, 2600);
        }
        onRequestGeminiUiState();
      }
    }
    setModelMenuOpen(next);
  };

  const plusButtonEl = showPlusButton ? (
    <button
      ref={plusBtnRef}
      type="button"
      disabled={isLocked}
      onClick={handlePlusClick}
      aria-haspopup={hasToolsSection ? 'menu' : undefined}
      aria-expanded={hasToolsSection ? plusMenuOpen : undefined}
      aria-label={hasToolsSection ? 'Dateien & Tools hinzufügen' : 'Dateien oder Bilder hinzufügen'}
      title={
        hasToolsSection
          ? 'Dateien hochladen & Gemini-Tools'
          : 'Dateien oder Bilder hinzufügen (oder per Drag & Drop / Einfügen)'
      }
      data-testid="composer-attach-btn"
      className={`relative inline-flex ${
        compact ? 'h-8 w-8' : 'h-9 w-9'
      } items-center justify-center rounded-full transition-colors cursor-pointer shrink-0 disabled:opacity-40 disabled:cursor-not-allowed ${
        plusMenuOpen
          ? 'bg-slate-200/85 dark:bg-slate-700/85 text-slate-900 dark:text-white'
          : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-white'
      }`}
    >
      <Plus
        className={`${compact ? 'h-4 w-4' : 'h-5 w-5'} transition-transform duration-150 ${
          plusMenuOpen ? 'rotate-45' : ''
        }`}
        aria-hidden="true"
      />
      {activeTools.length > 0 && !plusMenuOpen && (
        <span
          aria-hidden="true"
          className="absolute top-1.5 right-1.5 h-1.5 w-1.5 rounded-full bg-blue-600 dark:bg-blue-400"
        />
      )}
    </button>
  ) : null;

  const modelTriggerLabel = isExtensionMode
    ? geminiUiState?.activeModelLabel || 'Gemini'
    : resolvedPreset.shortLabel;

  const modelSwitcherEl = showModelSwitcher ? (
    <button
      ref={modelBtnRef}
      type="button"
      disabled={isLocked}
      onClick={handleModelBtnClick}
      aria-haspopup="menu"
      aria-expanded={modelMenuOpen}
      title={
        isExtensionMode
          ? `Gemini-Modell: ${modelTriggerLabel}`
          : `${resolvedPreset.label} – ${resolvedPreset.description}`
      }
      data-testid="composer-model-switcher"
      className={`inline-flex items-center gap-1 rounded-full font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
        compact ? 'h-7 px-2 text-[11.5px]' : 'h-8 px-3 text-xs'
      } ${
        modelMenuOpen
          ? 'bg-slate-200/85 dark:bg-slate-700/85 text-slate-900 dark:text-white'
          : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-white'
      }`}
    >
      <span
        className={`truncate ${
          compact
            ? isCardMode
              ? 'max-w-[115px]'
              : 'max-w-[74px]'
            : 'max-w-[140px]'
        }`}
      >
        {modelTriggerLabel}
      </span>
      {modelMenuOpen ? (
        <ChevronUp className="h-3.5 w-3.5 opacity-75 shrink-0" aria-hidden="true" />
      ) : (
        <ChevronDown className="h-3.5 w-3.5 opacity-75 shrink-0" aria-hidden="true" />
      )}
    </button>
  ) : null;

  const showSendButton = !isStreaming && (hasContent || hasAttachments || !onToggleDictation);
  const showMicButton = Boolean(
    onToggleDictation && !isStreaming && (!compact || !showSendButton)
  );

  // Portal: Unified `+` Menu (Uploads + Gemini Tools)
  const plusMenuPortal =
    plusMenuOpen && plusAnchor && typeof document !== 'undefined'
      ? createPortal(
          <div
            ref={plusMenuPortalRef}
            role="menu"
            data-testid="composer-tools-menu"
            style={{
              left: `${Math.max(12, Math.min(window.innerWidth - 252, plusAnchor.left))}px`,
              bottom: `${Math.max(12, window.innerHeight - plusAnchor.top + 8)}px`,
            }}
            className="fixed z-[70] w-60 rounded-2xl border border-slate-200/90 dark:border-slate-700 bg-white dark:bg-[#181f2c] p-1.5 shadow-2xl text-xs"
          >
            {onAttachmentsChange && (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setPlusMenuOpen(false);
                  fileInputRef.current?.click();
                }}
                className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left font-medium text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
              >
                <Paperclip className="h-4 w-4 text-slate-500 dark:text-slate-400 shrink-0" aria-hidden="true" />
                <span>Dateien &amp; Bilder hochladen</span>
              </button>
            )}

            {onAttachmentsChange && hasToolsSection && (
              <div className="my-1 border-t border-slate-100 dark:border-slate-800" />
            )}

            {hasToolsSection && (
              <>
                <div className="px-2.5 py-1 text-[10.5px] font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500">
                  Gemini-Tools
                </div>
                {geminiTools.length > 0 ? (
                  geminiTools.map((tool) => (
                    <button
                      key={tool.id}
                      type="button"
                      role="menuitemcheckbox"
                      aria-checked={tool.active}
                      onClick={() => {
                        onToggleGeminiTool?.(tool.label);
                        setPlusMenuOpen(false);
                      }}
                      className="flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left font-medium text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                    >
                      <span className="truncate">{tool.label}</span>
                      {tool.active && (
                        <Check className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400 shrink-0" aria-hidden="true" />
                      )}
                    </button>
                  ))
                ) : loadingTools ? (
                  <div className="px-2.5 py-2 text-slate-500 dark:text-slate-400">
                    Tools werden aus Gemini geladen…
                  </div>
                ) : (
                  <div className="px-2.5 py-2 text-slate-500 dark:text-slate-400">
                    Keine weiteren Tools im aktuellen Gemini-Tab gefunden.
                  </div>
                )}
              </>
            )}
          </div>,
          document.body
        )
      : null;

  // Portal: Gemini-identical Model Switcher + Thinking Level Submenu
  const thinkingLevels = geminiUiState?.thinkingLevels ?? [];
  const hasThinkingSubmenu = Boolean(
    isExtensionMode && thinkingLevels.length > 0 && onSelectGeminiThinkingLevel
  );

  const modelMenuRightPx = modelAnchor
    ? Math.max(12, Math.min(window.innerWidth - 268, window.innerWidth - modelAnchor.right))
    : 12;
  const modelMenuBottomPx = modelAnchor
    ? Math.max(12, window.innerHeight - modelAnchor.top + 8)
    : 72;

  const modelMenuPortal =
    modelMenuOpen && modelAnchor && typeof document !== 'undefined'
      ? createPortal(
          <>
            <div
              ref={modelMenuPortalRef}
              role="menu"
              data-testid="composer-model-menu"
              style={{
                right: `${modelMenuRightPx}px`,
                bottom: `${modelMenuBottomPx}px`,
              }}
              className="fixed z-[70] w-64 rounded-2xl border border-slate-200/90 dark:border-slate-700 bg-white dark:bg-[#181f2c] p-1.5 shadow-2xl text-xs"
            >
              {isExtensionMode ? (
                <>
                  {geminiUiState && geminiUiState.models.length > 0 ? (
                    geminiUiState.models.map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        role="menuitemradio"
                        aria-checked={m.active}
                        disabled={Boolean(m.locked)}
                        onMouseEnter={() => setThinkingSubmenuOpen(false)}
                        onClick={() => {
                          if (m.locked) return;
                          setModelMenuOpen(false);
                          setThinkingSubmenuOpen(false);
                          onSelectGeminiModel?.(m.label);
                        }}
                        className={`flex w-full items-start gap-2.5 rounded-xl px-2.5 py-2 text-left transition-colors ${
                          m.locked
                            ? 'opacity-50 cursor-not-allowed'
                            : 'hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer'
                        }`}
                      >
                        <span className="mt-0.5 inline-flex h-4 w-4 items-center justify-center shrink-0">
                          {m.locked ? (
                            <Lock className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
                          ) : m.active ? (
                            <Check className="h-3.5 w-3.5 text-slate-900 dark:text-white" aria-hidden="true" />
                          ) : null}
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="font-medium text-slate-900 dark:text-slate-100 truncate">
                            {m.label}
                          </div>
                          {m.description && (
                            <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400 line-clamp-2">
                              {m.description}
                            </div>
                          )}
                        </div>
                      </button>
                    ))
                  ) : loadingModels ? (
                    <div className="px-3 py-2 text-slate-500 dark:text-slate-400">
                      Modelle werden aus Gemini geladen…
                    </div>
                  ) : (
                    <div className="px-3 py-2 text-slate-500 dark:text-slate-400">
                      Keine weiteren Modelle im aktuellen Gemini-Tab gefunden.
                    </div>
                  )}

                  {hasThinkingSubmenu && (
                    <>
                      <div className="my-1 border-t border-slate-100 dark:border-slate-800" />
                      <button
                        type="button"
                        role="menuitem"
                        aria-haspopup="menu"
                        aria-expanded={thinkingSubmenuOpen}
                        data-testid="composer-thinking-level-trigger"
                        onMouseEnter={() => setThinkingSubmenuOpen(true)}
                        onClick={() => setThinkingSubmenuOpen((prev) => !prev)}
                        className={`flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left font-medium text-slate-800 dark:text-slate-100 transition-colors cursor-pointer ${
                          thinkingSubmenuOpen
                            ? 'bg-slate-100 dark:bg-slate-800'
                            : 'hover:bg-slate-100 dark:hover:bg-slate-800'
                        }`}
                      >
                        <span className="pl-6">Thinking level</span>
                        <ChevronRight className="h-3.5 w-3.5 text-slate-400 shrink-0" aria-hidden="true" />
                      </button>
                    </>
                  )}
                </>
              ) : (
                <>
                  <div className="px-2.5 py-1 text-[10.5px] font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500">
                    Intelligenzstufe
                  </div>
                  {INTELLIGENCE_PRESETS.map((preset) => {
                    const isActive = preset.id === resolvedPreset.id;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        role="menuitemradio"
                        aria-checked={isActive}
                        onClick={() => {
                          setModelMenuOpen(false);
                          onChangePreset?.(preset.id);
                        }}
                        className="flex w-full items-start gap-2.5 rounded-xl px-2.5 py-2 text-left hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                      >
                        <span className="mt-0.5 inline-flex h-4 w-4 items-center justify-center shrink-0">
                          {isActive && (
                            <Check className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" aria-hidden="true" />
                          )}
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="font-medium text-slate-900 dark:text-slate-100 truncate">
                            {preset.shortLabel}
                          </div>
                          <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400 line-clamp-2">
                            {preset.description}
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </>
              )}
            </div>

            {/* Thinking Level Submenu (opens beside the model menu, matching Gemini) */}
            {hasThinkingSubmenu && thinkingSubmenuOpen && (() => {
              const submenuWidth = 208;
              const preferredRight =
                modelMenuRightPx >= 230
                  ? modelMenuRightPx - 224
                  : modelMenuRightPx + 262;
              const clampedSubmenuRight = Math.max(
                12,
                Math.min(window.innerWidth - submenuWidth - 12, preferredRight)
              );
              return (
              <div
                ref={thinkingSubmenuRef}
                role="menu"
                data-testid="composer-thinking-level-submenu"
                style={{
                  right: `${clampedSubmenuRight}px`,
                  bottom: `${modelMenuBottomPx}px`,
                }}
                className="fixed z-[71] w-52 rounded-2xl border border-slate-200/90 dark:border-slate-700 bg-white dark:bg-[#181f2c] p-1.5 shadow-2xl text-xs"
              >
                {thinkingLevels.map((lvl) => (
                  <button
                    key={lvl.id}
                    type="button"
                    role="menuitemradio"
                    aria-checked={lvl.active}
                    onClick={() => {
                      setModelMenuOpen(false);
                      setThinkingSubmenuOpen(false);
                      onSelectGeminiThinkingLevel?.(lvl.label);
                    }}
                    className="flex w-full items-start gap-2.5 rounded-xl px-2.5 py-2 text-left hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                  >
                    <span className="mt-0.5 inline-flex h-4 w-4 items-center justify-center shrink-0">
                      {lvl.active && (
                        <Check className="h-3.5 w-3.5 text-slate-900 dark:text-white" aria-hidden="true" />
                      )}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="font-medium text-slate-900 dark:text-slate-100 truncate">
                        {lvl.label}
                      </div>
                      {lvl.description && (
                        <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400 line-clamp-2">
                          {lvl.description}
                        </div>
                      )}
                    </div>
                  </button>
                ))}
              </div>
              );
            })()}
          </>,
          document.body
        )
      : null;

  return (
    <>
      {/* Persistent outer wrapper so toggling Fullscreen NEVER unmounts <form> or <textarea> (preserves Cmd+Z undo!) */}
      <div
        role={isExpanded ? 'dialog' : undefined}
        aria-modal={isExpanded ? true : undefined}
        aria-label={isExpanded ? 'Eingabefeld im Vollbild' : undefined}
        onMouseDown={(e) => {
          if (isExpanded && e.target === e.currentTarget) {
            setIsExpanded(false);
          }
        }}
        className={
          isExpanded
            ? 'fixed inset-0 z-50 bg-slate-950/25 dark:bg-slate-950/55 backdrop-blur-[2px] flex items-center justify-center p-4 sm:p-8'
            : ''
        }
      >
        <div className={isExpanded ? 'w-full max-w-3xl h-[68vh] min-h-[340px] max-h-[680px]' : ''}>
          <form
            ref={formRef}
            onSubmit={handleFormSubmit}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
            className={`relative flex flex-col border transition-[border-color,box-shadow,background-color] duration-150 ${
              isDragOver
                ? 'border-blue-500 ring-2 ring-blue-500/35 bg-blue-50/30 dark:bg-blue-950/25'
                : 'border-slate-200/90 dark:border-slate-700/90 bg-white dark:bg-[#161B26] focus-within:border-blue-400/80 dark:focus-within:border-blue-500/70'
            } ${
              isExpanded
                ? 'h-full w-full rounded-[28px] shadow-2xl px-5 pt-4 pb-3.5'
                : isCardMode
                  ? `${compact ? 'rounded-2xl px-3.5 pt-2.5 pb-2' : 'rounded-[28px] px-4 pt-3.5 pb-2.5'} shadow-[0_4px_20px_rgba(15,23,42,0.08)] dark:shadow-[0_4px_20px_rgba(0,0,0,0.35)]`
                  : `${compact ? 'rounded-2xl px-2.5 py-1.5' : 'rounded-[28px] px-3 py-2'} shadow-[0_2px_14px_rgba(15,23,42,0.06)] dark:shadow-[0_2px_14px_rgba(0,0,0,0.3)]`
            }`}
          >
            {/* Stable hidden file input (never unmounts on Pill <-> Card switch) */}
            {onAttachmentsChange && (
              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept="image/*,.pdf,.txt,.md,.csv,.json,.js,.ts,.tsx,.jsx,.py,.html,.css,.xml,.yaml,.yml,.doc,.docx,.xls,.xlsx,.ppt,.pptx"
                className="hidden"
                onChange={(e) => {
                  if (e.target.files && e.target.files.length > 0) {
                    void addFiles(e.target.files);
                    e.target.value = '';
                  }
                }}
              />
            )}

            {/* Top-right Vollbild / Minimieren icon button (ONLY when multiline/expanded) */}
            {showExpandBtn && (
              <button
                type="button"
                onClick={() => setIsExpanded((prev) => !prev)}
                title={isExpanded ? 'Minimieren (Esc)' : 'Vollbild'}
                aria-label={isExpanded ? 'Eingabefeld minimieren' : 'Eingabefeld im Vollbild öffnen'}
                data-testid="composer-expand-btn"
                className={`absolute ${
                  isExpanded ? 'top-3.5 right-3.5 h-8 w-8' : 'top-2.5 right-2.5 h-7 w-7'
                } inline-flex items-center justify-center rounded-full text-slate-500 dark:text-slate-400 hover:bg-slate-100 hover:text-slate-900 dark:hover:bg-slate-800 dark:hover:text-white transition-colors z-10 cursor-pointer`}
              >
                {isExpanded ? (
                  <Minimize2 className="h-4 w-4" aria-hidden="true" />
                ) : (
                  <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />
                )}
              </button>
            )}

            {/* Gemini-style Attachment Strip ABOVE textarea */}
            {hasAttachments && (
              <div
                data-testid="composer-attachments-strip"
                className={`flex flex-wrap items-center gap-2 mb-2.5 ${showExpandBtn ? 'pr-9' : ''}`}
              >
                {attachments.map((att) => {
                  const isImage = att.mimeType.startsWith('image/');
                  if (isImage) {
                    return (
                      <div
                        key={att.id}
                        className={`group relative ${
                          compact ? 'h-14 w-14' : 'h-[72px] w-[72px]'
                        } rounded-xl overflow-hidden border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-900 shrink-0 shadow-xs`}
                      >
                        <img
                          src={att.dataUrl}
                          alt={att.name}
                          className="h-full w-full object-cover"
                        />
                        <button
                          type="button"
                          onClick={() => removeAttachment(att.id)}
                          aria-label={`${att.name} entfernen`}
                          title="Anhang entfernen"
                          className="absolute top-1 right-1 inline-flex h-5 w-5 items-center justify-center rounded-full bg-slate-900/75 text-white hover:bg-red-600 transition-colors cursor-pointer"
                        >
                          <X className="h-3 w-3" aria-hidden="true" />
                        </button>
                      </div>
                    );
                  }

                  return (
                    <div
                      key={att.id}
                      className="inline-flex items-center gap-2 max-w-[220px] rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900/80 pl-2.5 pr-1.5 py-1.5 text-xs text-slate-700 dark:text-slate-200 shadow-xs"
                    >
                      <FileText className="h-4 w-4 text-blue-600 dark:text-blue-400 shrink-0" aria-hidden="true" />
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-medium leading-tight">{att.name}</div>
                        <div className="text-[10px] text-slate-400 dark:text-slate-500 tabular-nums">
                          {formatBytes(att.size)}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => removeAttachment(att.id)}
                        aria-label={`${att.name} entfernen`}
                        title="Datei entfernen"
                        className="inline-flex h-5 w-5 items-center justify-center rounded-full text-slate-400 hover:bg-slate-200/80 hover:text-slate-800 dark:hover:bg-slate-800 dark:hover:text-white transition-colors shrink-0 cursor-pointer"
                      >
                        <X className="h-3 w-3" aria-hidden="true" />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}

            {attachmentNotice && (
              <div className="mb-1.5 text-[11px] text-amber-600 dark:text-amber-400 font-medium">
                {attachmentNotice}
              </div>
            )}

            {/* Textarea + inline/bottom controls */}
            <div
              className={`flex ${
                isCardMode ? 'flex-col flex-1 min-h-0 gap-1.5' : 'items-center gap-1.5'
              }`}
            >
              {/* Single-line pill left slot: unified `+` button */}
              {!isCardMode && plusButtonEl}

              <textarea
                ref={setMergedTextareaRef}
                rows={1}
                value={value}
                onFocus={onFocus}
                onPaste={handlePaste}
                onChange={(e) => onChange(e.target.value)}
                onKeyDown={(e) => {
                  if (
                    e.key === 'Enter' &&
                    !e.shiftKey &&
                    !e.nativeEvent.isComposing &&
                    e.keyCode !== 229
                  ) {
                    e.preventDefault();
                    handleFormSubmit(e);
                  }
                }}
                placeholder={isDictating ? 'Hört zu… Sprich jetzt' : placeholder}
                aria-label={ariaLabel}
                className={`w-full resize-none bg-transparent text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none leading-relaxed ${
                  isExpanded
                    ? 'flex-1 text-[15px] pr-11 overflow-y-auto'
                    : isCardMode
                      ? `${compact ? 'text-sm' : 'text-[15px]'} ${showExpandBtn ? (compact ? 'pr-8' : 'pr-9') : ''} overflow-y-auto`
                      : `${compact ? 'text-sm' : 'text-[15px]'} py-0 px-1 overflow-hidden`
                }`}
              />

              {/* Action bar (inline right on single-line pill; bottom bar in card mode) */}
              <div
                className={`flex items-center ${
                  isCardMode ? 'justify-between pt-0.5' : 'justify-end shrink-0'
                } gap-1.5`}
              >
                {isCardMode && (
                  <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                    {plusButtonEl}
                    {activeTools.map((tool) => (
                      <button
                        key={tool.id}
                        type="button"
                        onClick={() => onToggleGeminiTool?.(tool.label)}
                        title={`${tool.label} deaktivieren`}
                        className="inline-flex items-center gap-1 rounded-full bg-blue-50 dark:bg-blue-950/50 border border-blue-200 dark:border-blue-800 px-2.5 py-0.5 text-[11px] font-medium text-blue-700 dark:text-blue-300 hover:bg-blue-100 dark:hover:bg-blue-900/60 transition-colors cursor-pointer"
                      >
                        <span>{tool.label}</span>
                        <X className="h-3 w-3" aria-hidden="true" />
                      </button>
                    ))}
                    <div className="text-[11px] text-slate-400 dark:text-slate-500 truncate min-w-0 flex items-center gap-2">
                      {isDictating ? (
                        <span className="inline-flex items-center gap-1.5 text-blue-600 dark:text-blue-400 font-medium">
                          <span className="h-2 w-2 rounded-full bg-red-500 animate-pulse" />
                          Hört zu…
                        </span>
                      ) : isExpanded ? (
                        'Shift+Enter für Zeilenumbruch · Esc zum Minimieren'
                      ) : (
                        ''
                      )}
                    </div>
                  </div>
                )}

                <div className="flex items-center gap-1 shrink-0">
                  {/* Live dictation indicator in single-line pill mode */}
                  {!isCardMode && isDictating && (
                    <span
                      className="inline-flex items-center gap-1 text-[11px] font-medium text-blue-600 dark:text-blue-400 mr-1"
                      aria-live="polite"
                    >
                      <span className="h-2 w-2 rounded-full bg-red-500 animate-pulse" />
                      <span className="hidden sm:inline">Hört zu…</span>
                    </span>
                  )}

                  {modelSwitcherEl}

                  {showMicButton && (
                    <button
                      type="button"
                      onClick={onToggleDictation}
                      disabled={disabled}
                      aria-label={isDictating ? 'Diktieren beenden' : 'Mikrofon verwenden'}
                      aria-pressed={isDictating}
                      title={isDictating ? 'Diktieren beenden' : 'Mikrofon verwenden (Gemini Diktat)'}
                      data-testid="composer-mic-btn"
                      className={`relative inline-flex ${
                        compact ? 'h-8 w-8' : 'h-9 w-9'
                      } items-center justify-center rounded-full transition-all cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                        isDictating
                          ? 'bg-blue-600 text-white shadow-sm ring-4 ring-blue-500/25 dark:ring-blue-400/25'
                          : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-white'
                      }`}
                    >
                      {isDictating && (
                        <span
                          className="absolute inset-0 rounded-full bg-blue-500/35 animate-ping"
                          aria-hidden="true"
                        />
                      )}
                      <Mic className={`relative ${compact ? 'h-4 w-4' : 'h-4.5 w-4.5'}`} aria-hidden="true" />
                    </button>
                  )}

                  {isStreaming && onStopStreaming ? (
                    <button
                      type="button"
                      onClick={onStopStreaming}
                      aria-label="Generierung stoppen"
                      title="Stopp"
                      className={`inline-flex ${
                        compact ? 'h-8 w-8' : 'h-9 w-9'
                      } items-center justify-center rounded-full bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 hover:opacity-90 transition-opacity cursor-pointer shrink-0`}
                    >
                      <Square className="h-3 w-3 fill-current" aria-hidden="true" />
                    </button>
                  ) : showSendButton ? (
                    <button
                      type="submit"
                      disabled={!canSend}
                      aria-label="Nachricht senden"
                      title="Senden (Enter)"
                      className={`inline-flex ${
                        compact ? 'h-8 w-8' : 'h-9 w-9'
                      } items-center justify-center rounded-full transition-colors cursor-pointer shrink-0 ${
                        canSend
                          ? 'bg-blue-600 text-white hover:bg-blue-700 shadow-xs'
                          : 'bg-slate-100 dark:bg-slate-800 text-slate-400 dark:text-slate-500 cursor-not-allowed'
                      }`}
                    >
                      <ArrowUp className={compact ? 'h-4 w-4' : 'h-4.5 w-4.5'} aria-hidden="true" />
                    </button>
                  ) : null}
                </div>
              </div>
            </div>
          </form>
        </div>
      </div>

      {(footerLeft || footerRight) && !isExpanded && (
        <div className="mt-1.5 px-2 flex items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
          <div className="truncate min-w-0">{footerLeft}</div>
          <div className="shrink-0">{footerRight}</div>
        </div>
      )}

      {plusMenuPortal}
      {modelMenuPortal}
    </>
  );
}

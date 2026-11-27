import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  ArrowRight,
  Bookmark,
  ChevronDown,
  ChevronUp,
  FileText,
  GitBranchPlus,
  GripHorizontal,
  GripVertical,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import type { QueuedBranchItem } from '../types/chat';

interface BranchQueueTrayProps {
  items: QueuedBranchItem[];
  isStreaming: boolean;
  newestItemId: string | null;
  focusedItemRequest?: { itemId: string; triggeredAt: number } | null;
  canAddWithoutSelection?: boolean;
  onAddWithoutSelection?: () => void;
  resolveParentLabel?: (nodeId: string) => string | null;
  onUpdatePrompt: (itemId: string, prompt: string) => void;
  onToggleItemSummary: (itemId: string) => void;
  onSendItem: (itemId: string) => void;
  onRemoveItem: (itemId: string) => void;
  onClearAll: () => void;
  onFocusSourceNode?: (nodeId: string) => void;
  queueShortcutLabel?: string;
}

/**
 * Unobtrusive, draggable floating "Branch-Merkliste" tray (draggable in BOTH expanded & collapsed states).
 * Collects highlighted passages (`Alt+B` / `Vormerken`) or unquoted branch ideas (`+` / `Vormerken` / `Alt+B`)
 * while you finish reading a long reply, lets you jot down a prompt per item, toggle per-item Summary inclusion,
 * discard (`X` on the left) if answered later, or launch any branch immediately (`→` on the right).
 */
export function BranchQueueTray({
  items,
  isStreaming,
  newestItemId,
  focusedItemRequest,
  canAddWithoutSelection = true,
  onAddWithoutSelection,
  resolveParentLabel,
  onUpdatePrompt,
  onToggleItemSummary,
  onSendItem,
  onRemoveItem,
  onClearAll,
  onFocusSourceNode,
  queueShortcutLabel = 'Alt+B',
}: BranchQueueTrayProps) {
  const [isCollapsed, setIsCollapsed] = useState(false);
  const [collapsedPos, setCollapsedPos] = useState<{ x: number; y: number } | null>(null);
  const [expandedPos, setExpandedPos] = useState<{ x: number; y: number } | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const dragOriginRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
    moved: boolean;
  } | null>(null);
  const trayRef = useRef<HTMLElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const itemRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const textareaRefs = useRef<Record<string, HTMLTextAreaElement | null>>({});
  const prevCountRef = useRef<number>(items.length);
  const lastFocusRequestRef = useRef<number>(0);

  // Clamp a coordinate cleanly inside the viewport
  const clampPosition = (pos: { x: number; y: number }, collapsed: boolean) => {
    const estWidth = collapsed
      ? 88
      : Math.min(392, window.innerWidth - 24);
    const estHeight = collapsed
      ? 40
      : Math.min(Math.round(window.innerHeight * 0.48) + 96, window.innerHeight - 76);
    const measuredW =
      trayRef.current && isCollapsed === collapsed ? trayRef.current.offsetWidth || estWidth : estWidth;
    const measuredH =
      trayRef.current && isCollapsed === collapsed ? trayRef.current.offsetHeight || estHeight : estHeight;
    return {
      x: Math.max(12, Math.min(Math.max(12, window.innerWidth - measuredW - 12), pos.x)),
      y: Math.max(60, Math.min(Math.max(60, window.innerHeight - measuredH - 12), pos.y)),
    };
  };

  const handleExpand = () => {
    // Remember exact collapsed position before opening, and anchor expanded tray nearby within viewport
    if (collapsedPos) {
      setExpandedPos((prev) => clampPosition(prev ?? collapsedPos, false));
    }
    setIsCollapsed(false);
  };

  const handleCollapse = () => {
    // Always return to the exact position where the pill sat before expanding!
    setIsCollapsed(true);
  };

  // Auto-expand and scroll to newest item whenever a highlight is collected
  useEffect(() => {
    if (items.length > prevCountRef.current) {
      if (collapsedPos) {
        setExpandedPos((prev) => clampPosition(prev ?? collapsedPos, false));
      }
      setIsCollapsed(false);
      window.requestAnimationFrame(() => {
        if (listRef.current) {
          listRef.current.scrollTop = listRef.current.scrollHeight;
        }
      });
    }
    prevCountRef.current = items.length;
  }, [items.length, collapsedPos]);

  // Expand & focus a specific queued item when the user clicks its highlight in the chat text
  useEffect(() => {
    if (!focusedItemRequest || focusedItemRequest.triggeredAt === lastFocusRequestRef.current) {
      return;
    }
    lastFocusRequestRef.current = focusedItemRequest.triggeredAt;
    if (!items.some((i) => i.id === focusedItemRequest.itemId)) return;

    if (collapsedPos) {
      setExpandedPos((prev) => clampPosition(prev ?? collapsedPos, false));
    }
    setIsCollapsed(false);

    const frame = window.requestAnimationFrame(() => {
      itemRefs.current[focusedItemRequest.itemId]?.scrollIntoView({
        behavior: 'smooth',
        block: 'nearest',
      });
      textareaRefs.current[focusedItemRequest.itemId]?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [focusedItemRequest, items, collapsedPos]);

  // Reset drag state if tray empties mid-drag
  useEffect(() => {
    if (items.length === 0) {
      setIsDragging(false);
      dragOriginRef.current = null;
    }
  }, [items.length]);

  // Auto-size textareas for pre-existing multi-line prompts on mount or re-expand
  useEffect(() => {
    if (isCollapsed || items.length === 0) return;
    for (const item of items) {
      const el = textareaRefs.current[item.id];
      if (!el) continue;
      el.style.height = 'auto';
      el.style.height = `${Math.min(el.scrollHeight, 96)}px`;
    }
  }, [isCollapsed, items.length]);

  // Keep custom dragged positions inside viewport on window resize
  const hasCustomPos = Boolean(collapsedPos || expandedPos);
  useEffect(() => {
    if (!hasCustomPos) return;
    const onResize = () => {
      setCollapsedPos((prev) => (prev ? clampPosition(prev, true) : null));
      setExpandedPos((prev) => (prev ? clampPosition(prev, false) : null));
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [hasCustomPos]);

  if (items.length === 0) return null;

  const beginDrag = (e: ReactPointerEvent<HTMLElement>, allowOnButton = false) => {
    if (e.button !== 0) return;
    if (!allowOnButton && e.target instanceof Element && e.target.closest('button')) return;
    const rect = trayRef.current?.getBoundingClientRect();
    if (!rect) return;
    setIsDragging(true);
    dragOriginRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      origX: rect.left,
      origY: rect.top,
      moved: false,
    };
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore if pointer capture unavailable
    }
  };

  const moveDrag = (e: ReactPointerEvent<HTMLElement>) => {
    const origin = dragOriginRef.current;
    if (!isDragging || !origin || origin.pointerId !== e.pointerId) return;
    const dx = e.clientX - origin.startX;
    const dy = e.clientY - origin.startY;
    if (!origin.moved && Math.hypot(dx, dy) > 4) {
      origin.moved = true;
    }
    if (!origin.moved) return;
    const width = trayRef.current?.offsetWidth ?? (isCollapsed ? 88 : 392);
    const height = trayRef.current?.offsetHeight ?? (isCollapsed ? 40 : 260);
    const nextPos = {
      x: Math.max(12, Math.min(Math.max(12, window.innerWidth - width - 12), origin.origX + dx)),
      y: Math.max(60, Math.min(Math.max(60, window.innerHeight - height - 12), origin.origY + dy)),
    };
    if (isCollapsed) {
      setCollapsedPos(nextPos);
      // Clear previous expanded override so next expand opens cleanly near the new pill spot
      setExpandedPos(null);
    } else {
      setExpandedPos(nextPos);
    }
  };

  const endDrag = (e: ReactPointerEvent<HTMLElement>, onClickIfNotDragged?: () => void) => {
    const origin = dragOriginRef.current;
    if (!isDragging || (origin && origin.pointerId !== e.pointerId)) return;
    const wasDragged = Boolean(origin?.moved);
    setIsDragging(false);
    dragOriginRef.current = null;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore
    }
    if (!wasDragged && onClickIfNotDragged) {
      onClickIfNotDragged();
    }
  };

  const handlePromptKeyDown = (
    item: QueuedBranchItem,
    e: ReactKeyboardEvent<HTMLTextAreaElement>
  ) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      const canSend = !isStreaming && (Boolean(item.sourceQuote?.trim()) || Boolean(item.prompt.trim()));
      if (canSend) {
        onSendItem(item.id);
      }
    }
  };

  const activePos = isCollapsed ? collapsedPos : expandedPos;
  const positionStyle = activePos
    ? { left: `${activePos.x}px`, top: `${activePos.y}px` }
    : { right: '20px', bottom: '94px' };

  if (isCollapsed) {
    return (
      <aside
        ref={trayRef}
        data-testid="branch-queue-tray-collapsed"
        aria-label={`Branch-Merkliste (${items.length} vorgemerkt, eingeklappt)`}
        style={positionStyle}
        className="fixed z-40 select-none"
      >
        <div
          role="button"
          tabIndex={0}
          onPointerDown={(e) => beginDrag(e, true)}
          onPointerMove={moveDrag}
          onPointerUp={(e) => endDrag(e, handleExpand)}
          onPointerCancel={(e) => endDrag(e)}
          onLostPointerCapture={(e) => endDrag(e)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              handleExpand();
            }
          }}
          title={`Branch-Merkliste (${items.length} vorgemerkt) · Ziehen zum Verschieben · Klicken zum Aufklappen`}
          className={`inline-flex items-center gap-1.5 rounded-full border border-violet-300/90 dark:border-violet-700/80 bg-white/95 dark:bg-[#141925]/95 backdrop-blur-md px-2.5 py-1.5 text-xs font-medium text-slate-800 dark:text-slate-100 shadow-xl hover:border-violet-400 dark:hover:border-violet-500 transition-colors ${
            isDragging ? 'cursor-grabbing ring-2 ring-violet-500/35' : 'cursor-grab'
          }`}
        >
          <GripVertical
            className="h-3.5 w-3.5 text-slate-400 dark:text-slate-500 shrink-0"
            aria-hidden="true"
          />
          <span className="inline-flex h-5 min-w-[20px] px-1 items-center justify-center rounded-full bg-violet-600 text-[11px] font-semibold text-white tabular-nums shrink-0">
            {items.length}
          </span>
          <ChevronUp className="h-3.5 w-3.5 text-slate-400 shrink-0" aria-hidden="true" />
        </div>
      </aside>
    );
  }

  return (
    <aside
      ref={trayRef}
      data-testid="branch-queue-tray"
      aria-label="Branch-Merkliste"
      style={positionStyle}
      className="fixed z-40 w-[min(392px,calc(100vw-24px))] flex flex-col rounded-2xl border border-violet-200/90 dark:border-violet-800/80 bg-white/95 dark:bg-[#141925]/95 backdrop-blur-md shadow-2xl overflow-hidden"
    >
      {/* Draggable Header */}
      <div
        onPointerDown={(e) => beginDrag(e, false)}
        onPointerMove={moveDrag}
        onPointerUp={(e) => endDrag(e)}
        onPointerCancel={(e) => endDrag(e)}
        onLostPointerCapture={(e) => endDrag(e)}
        className={`px-3.5 py-2.5 border-b border-slate-200/80 dark:border-slate-800 flex items-center justify-between gap-2 select-none ${
          isDragging ? 'cursor-grabbing' : 'cursor-grab'
        }`}
      >
        <div className="flex items-center gap-2 min-w-0">
          <span className="inline-flex h-5 w-5 items-center justify-center rounded-md bg-violet-100 dark:bg-violet-950/70 text-violet-600 dark:text-violet-300 shrink-0">
            <Bookmark className="h-3 w-3" aria-hidden="true" />
          </span>
          <span className="font-display text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
            Branch-Merkliste
          </span>
          <span className="inline-flex h-4.5 min-w-[18px] items-center justify-center rounded-full bg-violet-600 px-1.5 font-mono text-[10px] font-semibold text-white tabular-nums shrink-0">
            {items.length}
          </span>
          <GripHorizontal
            className="h-3.5 w-3.5 text-slate-300 dark:text-slate-600 shrink-0"
            aria-hidden="true"
          />
        </div>

        <div className="flex items-center gap-0.5 shrink-0">
          {onAddWithoutSelection && (
            <button
              type="button"
              disabled={!canAddWithoutSelection}
              onClick={onAddWithoutSelection}
              data-testid="branch-queue-add-unquoted-btn"
              title={`Neue Abzweigung ohne Markierung hinzufügen (${queueShortcutLabel})`}
              aria-label="Neue Abzweigung ohne Markierung hinzufügen"
              className="inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-[11px] font-medium text-violet-700 dark:text-violet-300 bg-violet-50/90 dark:bg-violet-950/60 hover:bg-violet-100 dark:hover:bg-violet-900/70 disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer mr-0.5"
            >
              <Plus className="h-3 w-3 shrink-0" aria-hidden="true" />
              <span>Neu</span>
            </button>
          )}
          <button
            type="button"
            onClick={onClearAll}
            title="Alle vorgemerkten Branches verwerfen"
            aria-label="Alle vorgemerkten Branches entfernen"
            className="inline-flex h-6 w-6 items-center justify-center rounded-md text-slate-400 hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950/50 dark:hover:text-red-400 transition-colors cursor-pointer"
          >
            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={handleCollapse}
            title="Merkliste einklappen"
            aria-label="Merkliste einklappen"
            className="inline-flex h-6 w-6 items-center justify-center rounded-md text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200 transition-colors cursor-pointer"
          >
            <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Collected Potential Branches List */}
      <div
        ref={listRef}
        className="max-h-[48vh] overflow-y-auto p-2.5 space-y-2"
      >
        {items.map((item) => {
          const isNewest = item.id === newestItemId;
          const cleanedQuote = item.sourceQuote?.trim() || '';
          const hasQuote = cleanedQuote.length > 0;
          const canSend = !isStreaming && (hasQuote || Boolean(item.prompt.trim()));
          const parentPreview = !hasQuote ? resolveParentLabel?.(item.parentNodeId) : null;
          const summaryTooltip = item.includeSummary
            ? 'Summary mitgeben: Aktiv (Klick zum Deaktivieren)'
            : 'Ohne Summary starten (Klick für Kontext-Summary)';

          return (
            <div
              key={item.id}
              ref={(el) => {
                itemRefs.current[item.id] = el;
              }}
              data-testid={`queued-branch-item-${item.id}`}
              className={`flex items-stretch gap-1.5 rounded-xl border p-2 transition-all ${
                isNewest
                  ? 'border-violet-400/90 dark:border-violet-500/80 bg-violet-50/40 dark:bg-violet-950/25 ring-2 ring-violet-400/25'
                  : 'border-slate-200/90 dark:border-slate-800 bg-slate-50/60 dark:bg-[#10141E]/80 hover:border-slate-300 dark:hover:border-slate-700'
              }`}
            >
              {/* LEFT: Dismiss X button */}
              <button
                type="button"
                onClick={() => onRemoveItem(item.id)}
                title="Doch nicht nötig – entfernen"
                aria-label="Vorgemerkten Branch verwerfen"
                className="inline-flex w-6 shrink-0 items-center justify-center self-start mt-0.5 h-6 rounded-lg text-slate-400 hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950/60 dark:hover:text-red-400 transition-colors cursor-pointer"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>

              {/* CENTER: Highlighted Quote (or unquoted branch anchor) + Auto-Growing Inline Prompt */}
              <div className="flex-1 min-w-0 space-y-1.5">
                {hasQuote ? (
                  <button
                    type="button"
                    onClick={() => onFocusSourceNode?.(item.parentNodeId)}
                    title="Zur zitierten Nachricht springen"
                    className="w-full text-left border-l-2 border-violet-500/80 pl-2 text-[11.5px] leading-snug text-slate-700 dark:text-slate-300 italic line-clamp-2 hover:text-violet-700 dark:hover:text-violet-300 transition-colors cursor-pointer"
                  >
                    „{cleanedQuote}“
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => onFocusSourceNode?.(item.parentNodeId)}
                    title="Zur Ausgangsnachricht springen"
                    className="w-full flex items-center gap-1.5 text-left text-[11px] leading-snug text-slate-500 dark:text-slate-400 hover:text-violet-700 dark:hover:text-violet-300 transition-colors cursor-pointer"
                  >
                    <GitBranchPlus
                      className="h-3 w-3 text-violet-500/90 dark:text-violet-400 shrink-0"
                      aria-hidden="true"
                    />
                    <span className="font-medium text-violet-700 dark:text-violet-300 shrink-0">
                      Ohne Markierung
                    </span>
                    {parentPreview && (
                      <span className="truncate text-slate-400 dark:text-slate-500">
                        · {parentPreview}
                      </span>
                    )}
                  </button>
                )}

                <textarea
                  ref={(el) => {
                    textareaRefs.current[item.id] = el;
                  }}
                  rows={1}
                  value={item.prompt}
                  onChange={(e) => {
                    onUpdatePrompt(item.id, e.target.value);
                    const el = e.currentTarget;
                    el.style.height = 'auto';
                    el.style.height = `${Math.min(el.scrollHeight, 96)}px`;
                  }}
                  onKeyDown={(e) => handlePromptKeyDown(item, e)}
                  placeholder={
                    hasQuote
                      ? 'Prompt / Frage dazu (optional, Enter sendet)…'
                      : 'Prompt / Frage für Abzweigung (Enter sendet)…'
                  }
                  aria-label="Prompt für vorgemerkten Branch"
                  className="w-full resize-none rounded-lg border border-slate-200/90 dark:border-slate-700/80 bg-white dark:bg-[#161C29] px-2 py-1 text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:border-blue-500 focus:outline-none leading-snug overflow-y-auto"
                />
              </div>

              {/* RIGHT: Per-Item Summary Toggle Icon (with instant hover/focus tooltip) + Send Branch Button */}
              <div className="flex items-center gap-1 shrink-0 self-center">
                <div className="relative group/summary">
                  <button
                    type="button"
                    onClick={() => onToggleItemSummary(item.id)}
                    aria-pressed={item.includeSummary}
                    aria-label={summaryTooltip}
                    title={summaryTooltip}
                    data-testid={`queued-branch-summary-toggle-${item.id}`}
                    className={`inline-flex h-7 w-7 items-center justify-center rounded-lg border transition-all cursor-pointer focus-visible:outline-2 focus-visible:outline-blue-500 ${
                      item.includeSummary
                        ? 'border-blue-300/90 dark:border-blue-600/80 bg-blue-50 dark:bg-blue-950/60 text-blue-600 dark:text-blue-300 hover:bg-blue-100 dark:hover:bg-blue-900/60'
                        : 'border-slate-200/90 dark:border-slate-700/80 bg-transparent text-slate-400 dark:text-slate-500 hover:text-slate-600 dark:hover:text-slate-300 hover:border-slate-300 dark:hover:border-slate-600 opacity-75'
                    }`}
                  >
                    <FileText className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                  {/* Accessible instant hover/focus tooltip (positioned left so scroll container never clips it) */}
                  <span
                    role="tooltip"
                    className="pointer-events-none absolute right-full top-1/2 -translate-y-1/2 mr-1.5 z-50 whitespace-nowrap rounded-md bg-slate-900 dark:bg-slate-800 px-2 py-1 text-[10.5px] font-medium text-white shadow-lg opacity-0 translate-x-0.5 group-hover/summary:opacity-100 group-hover/summary:translate-x-0 group-focus-within/summary:opacity-100 group-focus-within/summary:translate-x-0 transition-all border border-slate-700/60"
                  >
                    {item.includeSummary ? 'Summary mitgeben: An' : 'Summary mitgeben: Aus'}
                  </span>
                </div>

                <button
                  type="button"
                  disabled={!canSend}
                  onClick={() => onSendItem(item.id)}
                  title={
                    isStreaming
                      ? 'Wartet, bis die laufende Antwort fertig ist…'
                      : !hasQuote && !item.prompt.trim()
                        ? 'Bitte zuerst einen Prompt eingeben'
                        : 'Diesen Branch jetzt starten (absenden)'
                  }
                  aria-label="Vorgemerkten Branch jetzt absenden"
                  className="inline-flex w-8 h-8 items-center justify-center rounded-lg bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-40 disabled:cursor-not-allowed shadow-xs transition-colors cursor-pointer"
                >
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {/* Compact Footer Tip */}
      <div className="px-3.5 py-1.5 border-t border-slate-200/70 dark:border-slate-800/80 bg-slate-50/70 dark:bg-[#10141E]/70 flex items-center justify-between gap-2 text-[10.5px] text-slate-400 dark:text-slate-500">
        <span className="inline-flex items-center gap-1 truncate">
          <FileText className="h-3 w-3 text-blue-500/80 shrink-0" aria-hidden="true" />
          <span>= Summary pro Branch wählbar</span>
        </span>
        <span className="shrink-0">
          Markieren / + · <kbd className="font-mono">{queueShortcutLabel}</kbd>
        </span>
      </div>
    </aside>
  );
}

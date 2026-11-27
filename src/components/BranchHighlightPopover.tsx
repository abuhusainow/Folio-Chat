import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  Bookmark,
  Columns2,
  GitBranch,
  GitMerge,
  MessageSquareText,
  PanelsTopLeft,
  Trash2,
  X,
} from 'lucide-react';
import type { WorkspaceViewMode } from '../types/chat';
import {
  createDefaultColorPrefs,
  darkenHex,
  DEFAULT_HIGHLIGHT_COLOR,
  getQuickFiveColors,
  hexToRgba,
  normalizeHexColor,
  type BranchColorPrefs,
} from '../utils/branchColors';
import type { TextBranchHighlight } from '../utils/branchHighlights';

export interface ActiveHighlightPopoverState {
  highlights: TextBranchHighlight[];
  top: number;
  left: number;
}

export interface BranchHighlightPopoverProps {
  state: ActiveHighlightPopoverState | null;
  viewMode: WorkspaceViewMode;
  onClose: () => void;
  onOpenBranch: (branchNodeId: string, targetMode?: 'chat' | 'split' | 'columns') => void;
  onFocusQueuedItem: (queuedItemId: string) => void;
  colorPrefs?: BranchColorPrefs;
  onUpdateNoteHighlight?: (
    highlightId: string,
    patch: { color?: string; note?: string }
  ) => void;
  onDeleteNoteHighlight?: (highlightId: string) => void;
  onOpenNoteInNotes?: (highlightId: string) => void;
}

/**
 * Compact floating picker & inline editor shown when clicking a highlighted text passage
 * that is linked to note highlights, branches, and/or queued ("Vorgemerkt") items.
 */
export function BranchHighlightPopover({
  state,
  viewMode,
  onClose,
  onOpenBranch,
  onFocusQueuedItem,
  colorPrefs,
  onUpdateNoteHighlight,
  onDeleteNoteHighlight,
  onOpenNoteInNotes,
}: BranchHighlightPopoverProps) {
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const stateRef = useRef(state);
  stateRef.current = state;

  const [localColors, setLocalColors] = useState<Record<string, string>>({});
  const [localNotes, setLocalNotes] = useState<Record<string, string>>({});
  const [measuredPos, setMeasuredPos] = useState<{ left: number; top: number } | null>(null);

  const effectiveColorPrefs = useMemo(
    () => colorPrefs ?? createDefaultColorPrefs(),
    [colorPrefs]
  );

  const quickColors = useMemo(() => {
    const colors = getQuickFiveColors(effectiveColorPrefs);
    return colors.length > 0 ? colors : [DEFAULT_HIGHLIGHT_COLOR];
  }, [effectiveColorPrefs]);

  const highlightIdsKey = state
    ? `${state.left}:${state.top}:${state.highlights.map((h) => h.id).join('|')}`
    : '';

  // Sync local color & note state only when the opened popover target/highlights change
  useEffect(() => {
    const current = stateRef.current;
    if (!current || !highlightIdsKey) {
      setLocalColors({});
      setLocalNotes({});
      return;
    }
    const nextColors: Record<string, string> = {};
    const nextNotes: Record<string, string> = {};
    for (const item of current.highlights) {
      if (item.kind === 'note') {
        const hlId = item.noteHighlightId ?? item.id;
        nextColors[hlId] = normalizeHexColor(item.color ?? DEFAULT_HIGHLIGHT_COLOR);
        nextNotes[hlId] = item.noteComment ?? '';
      }
    }
    setLocalColors(nextColors);
    setLocalNotes(nextNotes);
  }, [highlightIdsKey]);

  const isOpen = Boolean(state && state.highlights.length > 0);

  useEffect(() => {
    if (!isOpen) return;

    const onMouseDown = (e: MouseEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
        onCloseRef.current();
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onCloseRef.current();
      }
    };

    const onScroll = (e: Event) => {
      if (popoverRef.current && e.target instanceof Node && popoverRef.current.contains(e.target)) {
        return;
      }
      onCloseRef.current();
    };

    window.addEventListener('mousedown', onMouseDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      window.removeEventListener('mousedown', onMouseDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [isOpen]);

  const updatePopoverPosition = useCallback(() => {
    const current = stateRef.current;
    const el = popoverRef.current;
    if (!current || !el) return;

    const pad = 12;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const rect = el.getBoundingClientRect();
    const width = rect.width;
    const height = rect.height;

    const rawLeft = current.left - width / 2;
    const left = Math.min(Math.max(rawLeft, pad), Math.max(pad, vw - width - pad));

    const aboveTop = current.top - 8 - height;
    const belowTop = current.top + 28;
    const preferredTop = aboveTop >= pad ? aboveTop : belowTop;
    const top = Math.min(Math.max(preferredTop, pad), Math.max(pad, vh - height - pad));

    setMeasuredPos((prev) => (prev && prev.left === left && prev.top === top ? prev : { left, top }));
  }, []);

  useLayoutEffect(() => {
    if (!isOpen) {
      setMeasuredPos(null);
      return;
    }
    updatePopoverPosition();
    window.addEventListener('resize', updatePopoverPosition);
    return () => window.removeEventListener('resize', updatePopoverPosition);
  }, [isOpen, highlightIdsKey, updatePopoverPosition]);

  if (!state || state.highlights.length === 0) return null;

  const noteCount = state.highlights.filter((h) => h.kind === 'note').length;
  const otherCount = state.highlights.length - noteCount;
  const hasNotes = noteCount > 0;

  let headerTitle: string;
  if (noteCount > 0 && otherCount === 0) {
    headerTitle = noteCount === 1 ? 'Markierung' : `Markierungen (${noteCount})`;
  } else if (noteCount > 0 && otherCount > 0) {
    headerTitle = `Markierungen & Branches (${state.highlights.length})`;
  } else {
    headerTitle = `Verknüpfte Branches (${state.highlights.length})`;
  }

  const fallbackWidth = Math.min(hasNotes ? 360 : 320, Math.max(0, window.innerWidth - 24));
  const fallbackLeft = Math.min(
    Math.max(state.left - fallbackWidth / 2, 12),
    Math.max(12, window.innerWidth - fallbackWidth - 12)
  );
  const fallbackTop = Math.min(
    Math.max(state.top + 28, 12),
    Math.max(12, window.innerHeight - 160)
  );
  const renderedLeft = measuredPos?.left ?? fallbackLeft;
  const renderedTop = measuredPos?.top ?? fallbackTop;

  return (
    <div
      ref={popoverRef}
      role="dialog"
      aria-label={headerTitle}
      data-testid="branch-highlight-popover"
      style={{
        top: `${renderedTop}px`,
        left: `${renderedLeft}px`,
      }}
      className={`fixed z-50 ${
        hasNotes ? 'w-[min(360px,calc(100vw-24px))]' : 'w-[min(320px,calc(100vw-24px))]'
      } rounded-xl border border-slate-200 dark:border-slate-700 bg-white/98 dark:bg-[#161C29]/98 backdrop-blur-md shadow-2xl overflow-hidden`}
    >
      <div className="flex items-center justify-between gap-2 px-3 py-2 border-b border-slate-100 dark:border-slate-800">
        <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
          {headerTitle}
        </span>
        <button
          type="button"
          onClick={onClose}
          aria-label="Schließen"
          className="inline-flex h-5 w-5 items-center justify-center rounded-md text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200 transition-colors cursor-pointer"
        >
          <X className="h-3 w-3" aria-hidden="true" />
        </button>
      </div>

      <div className="p-2 space-y-2 max-h-[420px] overflow-y-auto">
        {state.highlights.map((item) => {
          if (item.kind === 'note') {
            const hlId = item.noteHighlightId ?? item.id;
            const activeColor = normalizeHexColor(
              localColors[hlId] ?? item.color ?? DEFAULT_HIGHLIGHT_COLOR
            );
            const noteValue = localNotes[hlId] ?? item.noteComment ?? '';
            const quotePreview = item.quote.trim() || item.label;

            return (
              <div
                key={item.id}
                data-testid={`note-highlight-card-${hlId}`}
                className="rounded-lg border border-slate-200/80 dark:border-slate-700/80 bg-slate-50/60 dark:bg-slate-900/50 p-2.5 space-y-2"
              >
                {/* Quote excerpt with emoji and colored accent */}
                <div
                  className="flex items-start gap-2 rounded-md border-l-[3px] px-2.5 py-1.5 text-xs text-slate-800 dark:text-slate-100"
                  style={{
                    borderLeftColor: darkenHex(activeColor, 0.72),
                    backgroundColor: hexToRgba(activeColor, 0.24),
                  }}
                >
                  <span className="text-sm leading-4 shrink-0 select-none" aria-hidden="true">
                    {item.noteEmoji || '💡'}
                  </span>
                  <p className="flex-1 min-w-0 line-clamp-3 leading-relaxed">
                    „{quotePreview}“
                  </p>
                </div>

                {/* 5 Quick colors */}
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[10px] font-medium text-slate-500 dark:text-slate-400">
                    Farbe
                  </span>
                  <div className="inline-flex items-center gap-1.5" role="group" aria-label="Markierungsfarbe ändern">
                    {quickColors.map((hex) => {
                      const normalized = normalizeHexColor(hex);
                      const isSelected = normalized === activeColor;
                      return (
                        <button
                          key={normalized}
                          type="button"
                          onClick={() => {
                            setLocalColors((prev) => ({ ...prev, [hlId]: normalized }));
                            onUpdateNoteHighlight?.(hlId, { color: normalized });
                          }}
                          title={`Farbe ${normalized}`}
                          aria-label={`Farbe ${normalized}`}
                          aria-pressed={isSelected}
                          style={{
                            backgroundColor: normalized,
                            borderColor: darkenHex(normalized, 0.72),
                          }}
                          className={`h-4.5 w-4.5 rounded-full border transition-transform hover:scale-110 cursor-pointer ${
                            isSelected
                              ? 'ring-2 ring-blue-500 ring-offset-1 ring-offset-white dark:ring-offset-[#161C29] scale-105'
                              : ''
                          }`}
                        />
                      );
                    })}
                  </div>
                </div>

                {/* Inline note textarea */}
                <div>
                  <textarea
                    rows={2}
                    value={noteValue}
                    placeholder="Notiz zu dieser Markierung…"
                    aria-label="Notiz zu dieser Markierung"
                    onChange={(e) => {
                      const nextNote = e.target.value;
                      setLocalNotes((prev) => ({ ...prev, [hlId]: nextNote }));
                      onUpdateNoteHighlight?.(hlId, { note: nextNote });
                    }}
                    onBlur={() => {
                      onUpdateNoteHighlight?.(hlId, { note: noteValue });
                    }}
                    onKeyDown={(e) => {
                      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                        e.preventDefault();
                        e.stopPropagation();
                        onUpdateNoteHighlight?.(hlId, { note: noteValue });
                        onClose();
                      }
                    }}
                    className="w-full resize-none rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950/70 px-2.5 py-1.5 text-xs text-slate-800 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
                  />
                </div>

                {/* Actions */}
                {(onOpenNoteInNotes || onDeleteNoteHighlight) && (
                  <div className="flex items-center justify-between gap-2 pt-0.5">
                    {onOpenNoteInNotes ? (
                      <button
                        type="button"
                        onClick={() => {
                          onOpenNoteInNotes(hlId);
                          onClose();
                        }}
                        className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-blue-600 dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-950/50 transition-colors cursor-pointer"
                      >
                        <span>In Notes öffnen</span>
                        <ArrowRight className="h-3 w-3" aria-hidden="true" />
                      </button>
                    ) : (
                      <span />
                    )}

                    {onDeleteNoteHighlight && (
                      <button
                        type="button"
                        onClick={() => {
                          onDeleteNoteHighlight(hlId);
                          onClose();
                        }}
                        className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/50 transition-colors cursor-pointer"
                      >
                        <Trash2 className="h-3 w-3" aria-hidden="true" />
                        <span>Markierung entfernen</span>
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          }

          if (item.kind === 'queued' && item.queuedItemId) {
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  onFocusQueuedItem(item.queuedItemId!);
                  onClose();
                }}
                className="w-full flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs hover:bg-violet-50 dark:hover:bg-violet-950/40 transition-colors cursor-pointer"
              >
                <Bookmark
                  className="h-3.5 w-3.5 text-violet-600 dark:text-violet-400 shrink-0"
                  aria-hidden="true"
                />
                <span className="flex-1 min-w-0 truncate font-medium text-slate-800 dark:text-slate-100">
                  {item.label}
                </span>
                <span className="rounded bg-violet-100 dark:bg-violet-900/60 px-1.5 py-0.5 text-[10px] font-medium text-violet-700 dark:text-violet-300 shrink-0">
                  Vorgemerkt
                </span>
              </button>
            );
          }

          if (item.kind === 'branch' && item.branchNodeId) {
            const branchId = item.branchNodeId;
            return (
              <div
                key={item.id}
                className="flex items-center gap-1 rounded-lg hover:bg-slate-100/80 dark:hover:bg-slate-800/70 transition-colors pr-1"
              >
                <button
                  type="button"
                  onClick={() => {
                    onOpenBranch(branchId);
                    onClose();
                  }}
                  className="flex-1 min-w-0 flex items-center gap-2 px-2.5 py-1.5 text-left text-xs cursor-pointer"
                >
                  {item.color ? (
                    <span
                      className="h-2.5 w-2.5 rounded-full shrink-0 border border-black/10"
                      style={{ backgroundColor: item.color }}
                      aria-hidden="true"
                    />
                  ) : item.isMergeBranch ? (
                    <GitMerge
                      className="h-3.5 w-3.5 text-violet-600 dark:text-violet-400 shrink-0"
                      aria-hidden="true"
                    />
                  ) : (
                    <GitBranch
                      className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400 shrink-0"
                      aria-hidden="true"
                    />
                  )}
                  <span className="flex-1 min-w-0 truncate font-medium text-slate-800 dark:text-slate-100">
                    {item.label}
                  </span>
                  {item.isOpen && (
                    <span className="rounded bg-blue-100 dark:bg-blue-900/60 px-1.5 py-0.5 text-[10px] font-medium text-blue-700 dark:text-blue-300 shrink-0">
                      Offen
                    </span>
                  )}
                </button>

                <div className="flex items-center gap-0.5 shrink-0">
                  {viewMode !== 'chat' && (
                    <button
                      type="button"
                      onClick={() => {
                        onOpenBranch(branchId, 'chat');
                        onClose();
                      }}
                      title="Im Flow Chat öffnen"
                      aria-label={`Branch „${item.label}“ im Flow Chat öffnen`}
                      className="inline-flex h-6 w-6 items-center justify-center rounded-md text-slate-400 hover:bg-white hover:text-blue-600 dark:hover:bg-slate-700 dark:hover:text-blue-300 transition-colors cursor-pointer"
                    >
                      <MessageSquareText className="h-3 w-3" aria-hidden="true" />
                    </button>
                  )}
                  {viewMode !== 'split' && (
                    <button
                      type="button"
                      onClick={() => {
                        onOpenBranch(branchId, 'split');
                        onClose();
                      }}
                      title="Im Split öffnen"
                      aria-label={`Branch „${item.label}“ im Split öffnen`}
                      className="inline-flex h-6 w-6 items-center justify-center rounded-md text-slate-400 hover:bg-white hover:text-blue-600 dark:hover:bg-slate-700 dark:hover:text-blue-300 transition-colors cursor-pointer"
                    >
                      <PanelsTopLeft className="h-3 w-3" aria-hidden="true" />
                    </button>
                  )}
                  {viewMode !== 'columns' && (
                    <button
                      type="button"
                      onClick={() => {
                        onOpenBranch(branchId, 'columns');
                        onClose();
                      }}
                      title="In Spalten öffnen"
                      aria-label={`Branch „${item.label}“ in Spalten öffnen`}
                      className="inline-flex h-6 w-6 items-center justify-center rounded-md text-slate-400 hover:bg-white hover:text-blue-600 dark:hover:bg-slate-700 dark:hover:text-blue-300 transition-colors cursor-pointer"
                    >
                      <Columns2 className="h-3 w-3" aria-hidden="true" />
                    </button>
                  )}
                </div>
              </div>
            );
          }

          return (
            <div
              key={item.id}
              className="flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs text-sky-700 dark:text-sky-300"
            >
              <GitBranch className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span className="truncate">{item.label}</span>
              <span className="ml-auto rounded bg-sky-100 dark:bg-sky-900/50 px-1.5 py-0.5 text-[10px] font-medium shrink-0">
                Entwurf
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

import { useEffect, useRef } from 'react';
import {
  Bookmark,
  Columns2,
  GitBranch,
  GitMerge,
  MessageSquareText,
  PanelsTopLeft,
  X,
} from 'lucide-react';
import type { WorkspaceViewMode } from '../types/chat';
import type { TextBranchHighlight } from '../utils/branchHighlights';

export interface ActiveHighlightPopoverState {
  highlights: TextBranchHighlight[];
  top: number;
  left: number;
}

interface BranchHighlightPopoverProps {
  state: ActiveHighlightPopoverState | null;
  viewMode: WorkspaceViewMode;
  onClose: () => void;
  onOpenBranch: (branchNodeId: string, targetMode?: 'chat' | 'split' | 'columns') => void;
  onFocusQueuedItem: (queuedItemId: string) => void;
}

/**
 * Compact floating picker shown when clicking a highlighted text passage
 * that is linked to multiple branches and/or queued ("Vorgemerkt") items.
 */
export function BranchHighlightPopover({
  state,
  viewMode,
  onClose,
  onOpenBranch,
  onFocusQueuedItem,
}: BranchHighlightPopoverProps) {
  const popoverRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!state) return;

    const onMouseDown = (e: MouseEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
        onClose();
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };

    window.addEventListener('mousedown', onMouseDown);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [state, onClose]);

  if (!state || state.highlights.length === 0) return null;

  const clampedLeft = Math.max(
    156,
    Math.min(window.innerWidth - 156, state.left)
  );
  const openBelow = state.top < 170;
  const clampedTop = openBelow
    ? Math.min(window.innerHeight - 160, state.top + 28)
    : Math.max(64, state.top - 8);

  return (
    <div
      ref={popoverRef}
      role="dialog"
      aria-label="Verknüpfte Branches auswählen"
      data-testid="branch-highlight-popover"
      style={{
        top: `${clampedTop}px`,
        left: `${clampedLeft}px`,
        transform: openBelow ? 'translate(-50%, 0)' : 'translate(-50%, -100%)',
      }}
      className="fixed z-50 w-[min(320px,calc(100vw-24px))] rounded-xl border border-slate-200 dark:border-slate-700 bg-white/98 dark:bg-[#161C29]/98 backdrop-blur-md shadow-2xl overflow-hidden"
    >
      <div className="flex items-center justify-between gap-2 px-3 py-2 border-b border-slate-100 dark:border-slate-800">
        <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
          Verknüpfte Branches ({state.highlights.length})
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

      <div className="p-1.5 space-y-1 max-h-60 overflow-y-auto">
        {state.highlights.map((item) => {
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

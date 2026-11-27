import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  GitBranch,
  GitMerge,
  GripHorizontal,
  Layers,
  Send,
  X,
} from 'lucide-react';
import type { Conversation } from '../types/chat';
import {
  buildMergedBranchContext,
  countVisibleSelectedTiles,
  formatTokenCount,
  type MergeBranchOptions,
  type MergeContextMode,
} from '../utils/mergeContext';
import { useDraggablePopover } from '../hooks/useDraggablePopover';

export interface MergeBranchPopoverProps {
  conversation: Conversation;
  selectedTileIds: string[];
  showUserTiles: boolean;
  onSubmit: (prompt: string, options: MergeBranchOptions) => void;
  onClose: () => void;
  disabled?: boolean;
  initialPosition?: { x: number; y: number };
}

function formatUsagePercent(percent: number, forceAtLeast50: boolean): string {
  if (!Number.isFinite(percent) || percent <= 0) return '0 %';
  if (percent < 1) return '<1 %';
  if (forceAtLeast50) {
    return `${Math.max(50, Math.round(percent))} %`;
  }
  return `${Math.min(49, Math.round(percent))} %`;
}

export function MergeBranchPopover({
  conversation,
  selectedTileIds,
  showUserTiles,
  onSubmit,
  onClose,
  disabled = false,
  initialPosition,
}: MergeBranchPopoverProps) {
  const [mergeLabel, setMergeLabel] = useState('');
  const [mergePrompt, setMergePrompt] = useState('');
  const [entryModes, setEntryModes] = useState<Record<string, MergeContextMode>>({});

  // Reset form state when switching conversations
  useEffect(() => {
    setMergeLabel('');
    setMergePrompt('');
    setEntryModes({});
  }, [conversation.id]);

  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  // Close on Escape (capture phase so popover intercepts before canvas listeners)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onCloseRef.current();
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, []);

  const resolvedInitialPosition = useMemo(() => {
    if (initialPosition) return initialPosition;
    if (typeof window === 'undefined') return { x: 16, y: 16 };
    return {
      x: Math.max(12, Math.round((window.innerWidth - 460) / 2)),
      y: Math.max(12, Math.round(window.innerHeight - 520)),
    };
  }, [initialPosition]);

  const resetKey = initialPosition
    ? `${conversation.id}:${initialPosition.x}:${initialPosition.y}`
    : conversation.id;

  const { popoverRef, style, isDragging, dragHandleProps, popoverProps } =
    useDraggablePopover<HTMLDivElement>({
      initialPosition: resolvedInitialPosition,
      resetKey,
    });

  // Intentionally omit mergePrompt and mergeLabel so typing does not recompute token counts
  const preview = useMemo(
    () =>
      buildMergedBranchContext(conversation, selectedTileIds, '', {
        entryModes,
        showUserTiles,
      }),
    [conversation, selectedTileIds, entryModes, showUserTiles]
  );

  const visibleSelectedCount = useMemo(
    () => countVisibleSelectedTiles(conversation, selectedTileIds, showUserTiles),
    [conversation, selectedTileIds, showUserTiles]
  );

  const branchEntryCount = useMemo(
    () => preview.entries.filter((e) => e.kind === 'branch').length,
    [preview.entries]
  );
  const tileEntryCount = preview.entries.length - branchEntryCount;

  const rawPercentLabel = formatUsagePercent(
    preview.rawContextUsagePercent,
    preview.forceSummaryAll
  );
  const effectivePercentLabel = formatUsagePercent(
    preview.effectiveContextUsagePercent,
    preview.effectiveContextUsagePercent >= 50
  );

  const canSubmit =
    !disabled && mergePrompt.trim().length > 0 && preview.entries.length > 0;

  const handleSetEntryMode = (entryId: string, mode: MergeContextMode) => {
    if (preview.forceSummaryAll && mode === 'full') return;
    setEntryModes((prev) => ({
      ...prev,
      [entryId]: mode,
    }));
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;

    const resolvedModes: Record<string, MergeContextMode> = {};
    for (const entry of preview.entries) {
      resolvedModes[entry.entryId] = entry.effectiveMode;
    }

    onSubmit(mergePrompt.trim(), {
      branchLabel: mergeLabel.trim() || undefined,
      entryModes: resolvedModes,
      includeSummary: true,
      showUserTiles,
    });
  };

  return (
    <div
      ref={popoverRef}
      style={style}
      {...popoverProps}
      data-node-popover="true"
      data-testid="merge-branch-popover"
      role="dialog"
      aria-label="Neuer Merge-Branch"
      className={`fixed z-50 w-[440px] max-w-[calc(100vw-24px)] rounded-2xl border border-violet-200 dark:border-violet-800/80 bg-white/98 dark:bg-[#151A25]/98 shadow-2xl text-xs text-slate-800 dark:text-slate-100 backdrop-blur-md overflow-hidden ${
        isDragging ? 'ring-2 ring-violet-500/40' : ''
      }`}
    >
      {/* Draggable Header Bar */}
      <div
        {...dragHandleProps}
        data-testid="merge-popover-drag-handle"
        className="flex items-center justify-between gap-2 px-3.5 py-2.5 border-b border-slate-100 dark:border-slate-800/90 bg-slate-50/75 dark:bg-slate-900/50 cursor-grab active:cursor-grabbing select-none"
      >
        <div className="flex items-center gap-1.5 min-w-0 font-display font-semibold text-slate-900 dark:text-slate-100">
          <GripHorizontal
            className="h-3.5 w-3.5 text-slate-400 shrink-0"
            aria-hidden="true"
          />
          <GitMerge
            className="h-4 w-4 text-violet-600 dark:text-violet-400 shrink-0"
            aria-hidden="true"
          />
          <span className="truncate">Neuer Merge-Branch</span>
          <span className="shrink-0 rounded-full bg-violet-100 dark:bg-violet-950/70 px-1.5 py-0.5 text-[10px] font-medium text-violet-700 dark:text-violet-300 tabular-nums">
            {visibleSelectedCount} {visibleSelectedCount === 1 ? 'Kachel' : 'Kacheln'}
          </span>
        </div>

        <button
          type="button"
          onClick={onClose}
          aria-label="Merge-Fenster schließen"
          className="inline-flex h-6 w-6 items-center justify-center rounded-md text-slate-400 hover:bg-slate-200/70 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200 transition-colors cursor-pointer shrink-0"
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>

      {/* Body Form */}
      <form onSubmit={handleSubmit} className="p-3.5 space-y-3">
        {/* >= 50% Forced Summary Warning Banner */}
        {preview.forceSummaryAll ? (
          <div
            data-testid="merge-force-summary-banner"
            role="status"
            className="flex items-start gap-2 rounded-xl border border-amber-200 dark:border-amber-800/80 bg-amber-50/95 dark:bg-amber-950/40 px-2.5 py-2 text-[11px] leading-snug text-amber-900 dark:text-amber-200"
          >
            <AlertTriangle
              className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5"
              aria-hidden="true"
            />
            <div className="space-y-0.5">
              <div className="font-semibold">
                Kontextauslastung ≥ 50 % ({rawPercentLabel}) — Summary automatisch aktiv
              </div>
              <div className="text-amber-800/90 dark:text-amber-300/90 tabular-nums">
                Roh-Auswahl: ~{formatTokenCount(preview.rawTotalTokens)}t · Effektiv:{' '}
                ~{formatTokenCount(preview.effectiveTotalTokens)}t ({effectivePercentLabel}).
                „Gesamter Chat“ ist ab 50 % deaktiviert.
              </div>
            </div>
          </div>
        ) : (
          /* < 50% Live Token Summary Bar */
          <div
            data-testid="merge-token-summary"
            className="flex items-center justify-between gap-2 rounded-lg border border-slate-200/80 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-900/50 px-2.5 py-1.5 text-[11px] text-slate-600 dark:text-slate-300"
          >
            <div className="flex items-center gap-1.5 min-w-0 truncate">
              {branchEntryCount > 0 && (
                <span className="font-medium text-indigo-700 dark:text-indigo-300">
                  {branchEntryCount} {branchEntryCount === 1 ? 'Branch' : 'Branches'}
                </span>
              )}
              {branchEntryCount > 0 && tileEntryCount > 0 && (
                <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">
                  ·
                </span>
              )}
              {tileEntryCount > 0 && (
                <span className="font-medium text-sky-700 dark:text-sky-300">
                  {tileEntryCount} {tileEntryCount === 1 ? 'Kachel' : 'Kacheln'}
                </span>
              )}
              {preview.entries.length === 0 && (
                <span className="text-slate-400">Keine gültigen Einträge ausgewählt</span>
              )}
            </div>
            <div className="shrink-0 font-mono text-[11px] tabular-nums text-slate-700 dark:text-slate-200">
              <span>
                ~{formatTokenCount(preview.effectiveTotalTokens)}t ({effectivePercentLabel})
              </span>
              {preview.effectiveTotalTokens !== preview.rawTotalTokens && (
                <span className="ml-1.5 text-[10px] text-slate-400 dark:text-slate-500">
                  Basis {rawPercentLabel}
                </span>
              )}
            </div>
          </div>
        )}

        {/* Per-Branch / Per-Kachel Scrollable Entry List */}
        {preview.entries.length > 0 && (
          <div
            data-testid="merge-entry-list"
            className="max-h-52 overflow-y-auto space-y-1.5 pr-0.5"
          >
            {preview.entries.map((entry) => {
              const isBranch = entry.kind === 'branch';
              const isFull = entry.effectiveMode === 'full';
              const fullDisabled = preview.forceSummaryAll || disabled;

              return (
                <div
                  key={entry.entryId}
                  data-testid={`merge-entry-${entry.entryId}`}
                  className="rounded-xl border border-slate-200/90 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-900/45 px-2.5 py-2 space-y-1.5"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      {isBranch ? (
                        <span className="inline-flex items-center gap-1 shrink-0 rounded-full border border-indigo-200 dark:border-indigo-800/80 bg-indigo-50 dark:bg-indigo-950/60 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-700 dark:text-indigo-300">
                          <GitBranch className="h-2.5 w-2.5" aria-hidden="true" />
                          <span>Branch</span>
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 shrink-0 rounded-full border border-sky-200 dark:border-sky-800/80 bg-sky-50 dark:bg-sky-950/60 px-1.5 py-0.5 text-[10px] font-semibold text-sky-700 dark:text-sky-300">
                          <Layers className="h-2.5 w-2.5" aria-hidden="true" />
                          <span>Kachel</span>
                        </span>
                      )}

                      <span
                        className="truncate font-medium text-slate-800 dark:text-slate-100"
                        title={entry.branchLabel}
                      >
                        {entry.branchLabel}
                      </span>

                      {isBranch && (
                        <span className="shrink-0 text-[10px] text-slate-400 dark:text-slate-500 tabular-nums">
                          ({entry.displayTileCount}{' '}
                          {entry.displayTileCount === 1 ? 'Kachel' : 'Kacheln'})
                        </span>
                      )}
                    </div>

                    <span
                      className="shrink-0 font-mono text-[10px] text-slate-500 dark:text-slate-400 tabular-nums pt-0.5"
                      title={
                        isFull
                          ? `Vollständiger Kontext: ~${entry.fullTokens} Tokens`
                          : `Summary: ~${entry.summaryTokens} Tokens (statt ~${entry.fullTokens} Tokens)`
                      }
                    >
                      {isFull
                        ? `~${formatTokenCount(entry.fullTokens)}t`
                        : `~${formatTokenCount(entry.summaryTokens)}t / ${formatTokenCount(entry.fullTokens)}t`}
                    </span>
                  </div>

                  {!isBranch && entry.previewText && (
                    <p
                      className="line-clamp-1 text-[11px] text-slate-500 dark:text-slate-400 leading-snug"
                      title={entry.previewText}
                    >
                      {entry.previewText}
                    </p>
                  )}

                  {/* Per-Entry 2-Way Segmented Mode Toggle */}
                  <div
                    role="radiogroup"
                    aria-label={`Kontext-Modus für ${entry.branchLabel}`}
                    className="grid grid-cols-2 gap-1 rounded-lg bg-slate-200/70 dark:bg-slate-800/90 p-0.5"
                  >
                    <button
                      type="button"
                      role="radio"
                      aria-checked={isFull}
                      disabled={fullDisabled}
                      aria-disabled={fullDisabled}
                      onClick={() => handleSetEntryMode(entry.entryId, 'full')}
                      title={
                        preview.forceSummaryAll
                          ? 'Deaktiviert: Gesamtauswahl ist ≥ 50 % des Kontextfensters (Summary erzwungen)'
                          : 'Gesamten Chat-Verlauf dieses Eintrags ungekürzt mitgeben'
                      }
                      className={`rounded-md px-2 py-1 text-[11px] font-medium transition-colors text-center ${
                        isFull
                          ? 'bg-white dark:bg-[#1E2636] text-violet-700 dark:text-violet-300 shadow-xs'
                          : fullDisabled
                            ? 'text-slate-400 dark:text-slate-600 cursor-not-allowed opacity-60'
                            : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200 cursor-pointer'
                      }`}
                    >
                      Gesamter Chat
                    </button>
                    <button
                      type="button"
                      role="radio"
                      aria-checked={!isFull}
                      disabled={disabled}
                      aria-disabled={disabled}
                      onClick={() => handleSetEntryMode(entry.entryId, 'summary')}
                      title="Kompakte Zusammenfassung dieses Eintrags mitgeben"
                      className={`rounded-md px-2 py-1 text-[11px] font-medium transition-colors text-center ${
                        !isFull
                          ? 'bg-white dark:bg-[#1E2636] text-amber-700 dark:text-amber-300 shadow-xs'
                          : disabled
                            ? 'text-slate-400 dark:text-slate-600 cursor-not-allowed opacity-60'
                            : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200 cursor-pointer'
                      }`}
                    >
                      Summary
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Optional Branch Name Input */}
        <input
          type="text"
          value={mergeLabel}
          onChange={(e) => setMergeLabel(e.target.value)}
          disabled={disabled}
          placeholder="Name des Merge-Branches (optional)"
          aria-label="Name des Merge-Branches (optional)"
          className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/80 dark:bg-slate-900/70 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:border-violet-500 focus:bg-white dark:focus:bg-slate-900 focus:outline-none focus:ring-2 focus:ring-violet-500/20 disabled:opacity-60"
        />

        {/* Required Question / Prompt Textarea */}
        <textarea
          rows={3}
          value={mergePrompt}
          onChange={(e) => setMergePrompt(e.target.value)}
          disabled={disabled}
          onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
              e.preventDefault();
              if (canSubmit) {
                e.currentTarget.form?.requestSubmit();
              }
            }
          }}
          placeholder="Frage für den zusammengeführten neuen Chat..."
          aria-label="Frage für den Merge-Branch"
          autoFocus
          className="w-full resize-none rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/80 dark:bg-slate-900/70 px-3 py-2 text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:border-violet-500 focus:bg-white dark:focus:bg-slate-900 focus:outline-none focus:ring-2 focus:ring-violet-500/20 leading-relaxed disabled:opacity-60"
        />

        {/* Footer Actions */}
        <div className="flex items-center justify-between gap-2 pt-0.5">
          <span className="text-[10px] text-slate-400 dark:text-slate-500 select-none">
            Strg+Enter zum Erstellen
          </span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 text-[11px] font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
            >
              Abbrechen
            </button>
            <button
              type="submit"
              disabled={!canSubmit}
              data-testid="merge-branch-submit-btn"
              className="inline-flex items-center gap-1.5 rounded-lg bg-violet-600 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-violet-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors cursor-pointer shadow-xs"
            >
              <Send className="h-3 w-3" aria-hidden="true" />
              <span>Merge-Branch erstellen</span>
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}

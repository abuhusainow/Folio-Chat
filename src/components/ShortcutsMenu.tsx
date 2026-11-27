import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  Check,
  Keyboard,
  Palette,
  RotateCcw,
  Settings,
  X,
} from 'lucide-react';
import {
  SHORTCUT_ACTIONS,
  captureShortcutFromEvent,
  findConflictingAction,
  formatShortcut,
  getDefaultShortcuts,
  isShortcutMapDefault,
  shortcutsEqual,
  type ShortcutActionId,
  type ShortcutBinding,
  type ShortcutMap,
} from '../utils/shortcuts';

interface GraphBgPreset {
  label: string;
  hex: string;
  isDark: boolean;
}

const GRAPH_BG_PRESETS: readonly GraphBgPreset[] = [
  // Light-friendly tones
  { label: 'Reinweiß', hex: '#FFFFFF', isDark: false },
  { label: 'Warmes Papier', hex: '#FBF8F1', isDark: false },
  { label: 'Schiefer-Hell', hex: '#EDF1F7', isDark: false },
  { label: 'Salbei-Hell', hex: '#EFF5F1', isDark: false },
  { label: 'Lavendel-Hauch', hex: '#F3F1FA', isDark: false },
  // Dark-friendly tones
  { label: 'Tiefschwarz', hex: '#090B10', isDark: true },
  { label: 'Mitternachtsblau', hex: '#0F172A', isDark: true },
  { label: 'Dunkelgraphit', hex: '#181A20', isDark: true },
  { label: 'Waldnacht', hex: '#0D1917', isDark: true },
  { label: 'Nachtviolett', hex: '#161224', isDark: true },
];

interface ShortcutsMenuProps {
  shortcuts: ShortcutMap;
  isWindows: boolean;
  isDark: boolean;
  graphBgColor: string | null;
  onChangeGraphBgColor: (color: string | null) => void;
  onChangeShortcut: (actionId: ShortcutActionId, binding: ShortcutBinding) => void;
  onResetShortcuts: () => void;
}

export function ShortcutsMenu({
  shortcuts,
  isWindows,
  isDark,
  graphBgColor,
  onChangeGraphBgColor,
  onChangeShortcut,
  onResetShortcuts,
}: ShortcutsMenuProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [recordingAction, setRecordingAction] = useState<ShortcutActionId | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'error' | 'info'; message: string } | null>(null);
  const triggerButtonRef = useRef<HTMLButtonElement | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);

  const defaults = getDefaultShortcuts(isWindows);
  const isAllDefault = isShortcutMapDefault(shortcuts, isWindows) && !graphBgColor;
  const normalizedBgColor = graphBgColor ? graphBgColor.toUpperCase() : null;
  const pickerValue = normalizedBgColor ?? (isDark ? '#0B0E14' : '#F5F7FA');

  const handleClose = useCallback(() => {
    setRecordingAction(null);
    setFeedback(null);
    setIsOpen(false);
    window.requestAnimationFrame(() => {
      triggerButtonRef.current?.focus();
    });
  }, []);

  useEffect(() => {
    if (isOpen) {
      dialogRef.current?.focus();
    }
  }, [isOpen]);

  // Close modal on Escape when not recording; while recording, capture key combinations
  useEffect(() => {
    if (!isOpen) return;

    const onKeyDown = (e: KeyboardEvent) => {
      if (recordingAction) {
        e.preventDefault();
        e.stopPropagation();

        if (e.key === 'Escape' && !e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey) {
          setRecordingAction(null);
          setFeedback(null);
          return;
        }

        // Ignore pure modifier and lock keys while the user is holding them down
        if (
          e.key === 'Control' ||
          e.key === 'Alt' ||
          e.key === 'Shift' ||
          e.key === 'Meta' ||
          e.key === 'AltGraph' ||
          e.key === 'OS' ||
          e.key === 'CapsLock' ||
          e.key === 'NumLock' ||
          e.key === 'ScrollLock'
        ) {
          return;
        }

        const captured = captureShortcutFromEvent(e);
        if (!captured) {
          setFeedback({
            type: 'info',
            message: isWindows
              ? 'Bitte mit Strg oder Alt kombinieren (z. B. Strg+B) oder eine F-Taste drücken.'
              : 'Bitte mit Alt, Ctrl oder ⌘ kombinieren (z. B. Alt+B) oder eine F-Taste drücken.',
          });
          return;
        }

        const conflictId = findConflictingAction(shortcuts, recordingAction, captured);
        if (conflictId) {
          const conflictMeta = SHORTCUT_ACTIONS.find((a) => a.id === conflictId);
          setFeedback({
            type: 'error',
            message: `${formatShortcut(captured, isWindows)} ist bereits für „${conflictMeta?.label ?? conflictId}“ vergeben.`,
          });
          return;
        }

        onChangeShortcut(recordingAction, captured);
        setRecordingAction(null);
        setFeedback(null);
        return;
      }

      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        handleClose();
      }
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [isOpen, recordingAction, shortcuts, isWindows, onChangeShortcut, handleClose]);

  const quickSummary = `${formatShortcut(shortcuts.queueBranch, isWindows)} · ${formatShortcut(
    shortcuts.highlightSelection,
    isWindows
  )}`;

  return (
    <>
      {/* Compact sidebar trigger button */}
      <button
        ref={triggerButtonRef}
        type="button"
        onClick={() => setIsOpen(true)}
        data-testid="sidebar-shortcuts-btn"
        aria-label="Einstellungen & Tastenkürzel öffnen"
        title={`Einstellungen & Tastenkürzel (${quickSummary})`}
        className="w-full flex items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/70 transition-colors cursor-pointer"
      >
        <span className="flex items-center gap-2 min-w-0">
          <Settings
            className="h-3.5 w-3.5 shrink-0 text-slate-500 dark:text-slate-400"
            aria-hidden="true"
          />
          <span className="flex flex-col min-w-0 leading-tight">
            <span className="truncate text-[12px] font-medium text-slate-700 dark:text-slate-200">
              Einstellungen
            </span>
            <span className="truncate text-[10.5px] font-normal text-slate-400 dark:text-slate-500 font-mono">
              {quickSummary}
            </span>
          </span>
        </span>
        {normalizedBgColor && (
          <span
            aria-hidden="true"
            title={`2D-Baum Hintergrund: ${normalizedBgColor}`}
            style={{ backgroundColor: normalizedBgColor }}
            className="h-3.5 w-3.5 shrink-0 rounded-full border border-slate-300 dark:border-slate-600 shadow-2xs"
          />
        )}
      </button>

      {/* Settings Modal (2D-Baum Appearance + Shortcuts) */}
      {isOpen &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={dialogRef}
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            aria-labelledby="shortcuts-dialog-title"
            className="fixed inset-0 z-[70] flex items-center justify-center p-4 bg-slate-950/45 backdrop-blur-[2px] focus:outline-none"
            onMouseDown={(e) => {
              if (e.target === e.currentTarget) handleClose();
            }}
          >
            <div className="w-full max-w-lg rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#11151E] shadow-2xl overflow-hidden text-slate-900 dark:text-slate-100">
              {/* Header */}
              <div className="flex items-center justify-between gap-3 px-5 py-4 border-b border-slate-200/80 dark:border-slate-800/80">
                <div className="flex items-center gap-2.5 min-w-0">
                  <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-violet-50 dark:bg-violet-950/60 text-violet-600 dark:text-violet-400 shrink-0">
                    <Settings className="h-4 w-4" aria-hidden="true" />
                  </span>
                  <div className="min-w-0">
                    <h2
                      id="shortcuts-dialog-title"
                      className="text-sm font-semibold tracking-tight text-slate-900 dark:text-slate-100"
                    >
                      Einstellungen
                    </h2>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      Erscheinungsbild (2D-Baum) &amp; Tastenkürzel
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={handleClose}
                  aria-label="Schließen"
                  className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200 transition-colors cursor-pointer"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>

              {/* Body */}
              <div className="px-5 py-4 space-y-5 max-h-[72vh] overflow-y-auto">
                {/* Section 1: 2D-Baum Hintergrundfarbe */}
                <section aria-labelledby="settings-graph-bg-heading" className="space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <Palette
                        className="h-3.5 w-3.5 shrink-0 text-blue-600 dark:text-blue-400"
                        aria-hidden="true"
                      />
                      <h3
                        id="settings-graph-bg-heading"
                        className="text-xs font-semibold tracking-tight text-slate-800 dark:text-slate-100"
                      >
                        2D-Baum Hintergrundfarbe
                      </h3>
                    </div>
                    <span className="font-mono text-[10.5px] text-slate-500 dark:text-slate-400">
                      {normalizedBgColor ?? 'Standard (Theme)'}
                    </span>
                  </div>

                  <div className="rounded-xl border border-slate-200/80 dark:border-slate-800/80 bg-slate-50/40 dark:bg-slate-900/30 p-3.5 space-y-3">
                    {/* Standard (Theme) Default Option */}
                    <div className="flex items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => onChangeGraphBgColor(null)}
                        data-testid="graph-bg-default-btn"
                        aria-pressed={!normalizedBgColor}
                        className={`flex items-center gap-2.5 rounded-lg border px-2.5 py-1.5 text-left text-xs font-medium transition-all cursor-pointer ${
                          !normalizedBgColor
                            ? 'border-blue-500 bg-blue-50/80 dark:bg-blue-950/45 text-blue-700 dark:text-blue-300 ring-2 ring-blue-500/25'
                            : 'border-slate-200 dark:border-slate-700/80 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:border-slate-300 dark:hover:border-slate-600'
                        }`}
                      >
                        <span
                          aria-hidden="true"
                          style={{
                            background: 'linear-gradient(135deg, #F5F7FA 50%, #0B0E14 50%)',
                          }}
                          className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md border border-slate-300 dark:border-slate-600 shadow-2xs"
                        />
                        <span>Standard (Theme)</span>
                        {!normalizedBgColor && (
                          <Check
                            className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400 shrink-0"
                            aria-hidden="true"
                          />
                        )}
                      </button>

                      {normalizedBgColor && (
                        <button
                          type="button"
                          onClick={() => onChangeGraphBgColor(null)}
                          data-testid="graph-bg-reset-btn"
                          title="Auf Theme-Standard zurücksetzen"
                          className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium text-slate-500 hover:bg-slate-200/70 hover:text-slate-800 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100 transition-colors cursor-pointer"
                        >
                          <RotateCcw className="h-3 w-3" aria-hidden="true" />
                          <span>Zurücksetzen</span>
                        </button>
                      )}
                    </div>

                    {/* Curated Swatches Grid (5 light + 5 dark) */}
                    <div
                      role="group"
                      aria-label="Farbvorlagen für den 2D-Baum"
                      className="grid grid-cols-5 gap-2"
                    >
                      {GRAPH_BG_PRESETS.map((preset) => {
                        const isSelected = normalizedBgColor === preset.hex;
                        return (
                          <button
                            key={preset.hex}
                            type="button"
                            onClick={() => onChangeGraphBgColor(preset.hex)}
                            data-testid={`graph-bg-preset-${preset.hex.slice(1).toLowerCase()}`}
                            aria-label={`${preset.label} (${preset.hex})`}
                            aria-pressed={isSelected}
                            title={`${preset.label} (${preset.hex})`}
                            className={`group flex flex-col items-center gap-1 rounded-lg border p-1.5 transition-all cursor-pointer ${
                              isSelected
                                ? 'border-blue-500 bg-blue-50/70 dark:bg-blue-950/40 ring-2 ring-blue-500/25'
                                : 'border-slate-200/80 dark:border-slate-800 bg-white/80 dark:bg-slate-900/60 hover:border-slate-300 dark:hover:border-slate-600'
                            }`}
                          >
                            <span
                              style={{ backgroundColor: preset.hex }}
                              className="flex h-6 w-full items-center justify-center rounded-md border border-slate-300/80 dark:border-slate-700 shadow-2xs"
                            >
                              {isSelected && (
                                <Check
                                  className={`h-3.5 w-3.5 ${
                                    preset.isDark ? 'text-white' : 'text-slate-900'
                                  }`}
                                  aria-hidden="true"
                                />
                              )}
                            </span>
                            <span className="w-full truncate text-center text-[10px] font-medium text-slate-600 dark:text-slate-300">
                              {preset.label}
                            </span>
                          </button>
                        );
                      })}
                    </div>

                    {/* Native Color Picker + Hex Preview */}
                    <div className="flex items-center justify-between gap-3 pt-1 border-t border-slate-200/70 dark:border-slate-800/80">
                      <label
                        htmlFor="folio-graph-bg-color-input"
                        className="flex items-center gap-2.5 text-xs font-medium text-slate-700 dark:text-slate-200 cursor-pointer"
                      >
                        <input
                          id="folio-graph-bg-color-input"
                          type="color"
                          value={pickerValue}
                          onChange={(e) => onChangeGraphBgColor(e.target.value)}
                          data-testid="graph-bg-color-picker"
                          aria-label="Eigene 2D-Baum Hintergrundfarbe wählen"
                          className="h-7 w-9 rounded-md border border-slate-300 dark:border-slate-700 bg-transparent p-0.5 cursor-pointer"
                        />
                        <span>Eigene Farbe</span>
                      </label>
                      <span className="rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 font-mono text-[11px] text-slate-600 dark:text-slate-300">
                        {normalizedBgColor ?? pickerValue}
                      </span>
                    </div>
                  </div>
                </section>

                {/* Section 2: Tastenkürzel */}
                <section aria-labelledby="settings-shortcuts-heading" className="space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <Keyboard
                        className="h-3.5 w-3.5 shrink-0 text-violet-600 dark:text-violet-400"
                        aria-hidden="true"
                      />
                      <h3
                        id="settings-shortcuts-heading"
                        className="text-xs font-semibold tracking-tight text-slate-800 dark:text-slate-100"
                      >
                        Tastenkürzel
                      </h3>
                    </div>
                    <span className="text-[10.5px] text-slate-500 dark:text-slate-400">
                      {isWindows
                        ? 'Windows · Standard mit Strg'
                        : 'macOS / Standard · Standard mit Alt'}
                    </span>
                  </div>

                  <p className="text-[11.5px] text-slate-500 dark:text-slate-400 leading-relaxed">
                    Klicke auf ein Kürzel und drücke deine gewünschte Tastenkombination. Mit{' '}
                    <kbd className="rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 px-1 py-0.5 font-mono text-[10px]">
                      Esc
                    </kbd>{' '}
                    brichst du die Eingabe ab.
                  </p>

                  {feedback && (
                    <div
                      role="alert"
                      className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-[11.5px] ${
                        feedback.type === 'error'
                          ? 'border-red-200 dark:border-red-900/70 bg-red-50/80 dark:bg-red-950/40 text-red-700 dark:text-red-300'
                          : 'border-amber-200 dark:border-amber-900/70 bg-amber-50/80 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300'
                      }`}
                    >
                      <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" aria-hidden="true" />
                      <span>{feedback.message}</span>
                    </div>
                  )}

                  <div className="divide-y divide-slate-100 dark:divide-slate-800/80 rounded-xl border border-slate-200/80 dark:border-slate-800/80 bg-slate-50/40 dark:bg-slate-900/30">
                    {SHORTCUT_ACTIONS.map((action) => {
                      const binding = shortcuts[action.id];
                      const defaultBinding = defaults[action.id];
                      const isRecording = recordingAction === action.id;
                      const isModified = !shortcutsEqual(binding, defaultBinding);

                      return (
                        <div
                          key={action.id}
                          className="flex items-center justify-between gap-3 px-3.5 py-2.5"
                        >
                          <div className="min-w-0">
                            <div className="text-xs font-medium text-slate-800 dark:text-slate-100">
                              {action.label}
                            </div>
                            <div className="text-[11px] text-slate-500 dark:text-slate-400 leading-snug">
                              {action.description}
                            </div>
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0">
                            {isModified && !isRecording && (
                              <button
                                type="button"
                                onClick={() => {
                                  const conflictId = findConflictingAction(
                                    shortcuts,
                                    action.id,
                                    defaultBinding
                                  );
                                  if (conflictId) {
                                    const conflictMeta = SHORTCUT_ACTIONS.find(
                                      (a) => a.id === conflictId
                                    );
                                    setFeedback({
                                      type: 'error',
                                      message: `${formatShortcut(defaultBinding, isWindows)} ist bereits für „${conflictMeta?.label ?? conflictId}“ vergeben.`,
                                    });
                                    return;
                                  }
                                  onChangeShortcut(action.id, defaultBinding);
                                  setRecordingAction(null);
                                  setFeedback(null);
                                }}
                                title={`Auf Standard (${formatShortcut(defaultBinding, isWindows)}) zurücksetzen`}
                                aria-label={`${action.label} zurücksetzen`}
                                className="inline-flex h-7 w-7 items-center justify-center rounded-md text-slate-400 hover:bg-slate-200/70 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200 transition-colors cursor-pointer"
                              >
                                <RotateCcw className="h-3 w-3" aria-hidden="true" />
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => {
                                setFeedback(null);
                                setRecordingAction((prev) => (prev === action.id ? null : action.id));
                              }}
                              data-testid={`shortcut-record-${action.id}`}
                              className={`min-w-[84px] rounded-lg border px-2.5 py-1.5 font-mono text-[11px] font-medium text-center transition-all cursor-pointer ${
                                isRecording
                                  ? 'border-blue-500 bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300 ring-2 ring-blue-500/30 animate-pulse'
                                  : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:border-blue-400 dark:hover:border-blue-500'
                              }`}
                            >
                              {isRecording ? 'Taste drücken…' : formatShortcut(binding, isWindows)}
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </section>
              </div>

              {/* Footer */}
              <div className="flex items-center justify-between gap-2 px-5 py-3.5 border-t border-slate-200/80 dark:border-slate-800/80 bg-slate-50/70 dark:bg-slate-900/40">
                <button
                  type="button"
                  disabled={isAllDefault}
                  onClick={() => {
                    onResetShortcuts();
                    onChangeGraphBgColor(null);
                    setRecordingAction(null);
                    setFeedback(null);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800 disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
                >
                  <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Standard wiederherstellen</span>
                </button>

                <button
                  type="button"
                  onClick={handleClose}
                  className="inline-flex items-center justify-center rounded-lg bg-blue-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-blue-700 transition-colors cursor-pointer"
                >
                  Fertig
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}
    </>
  );
}

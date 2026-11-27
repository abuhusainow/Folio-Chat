import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowLeft, Ban, Check, Palette, PanelRightOpen, Plus, Tag, Trash2, X } from 'lucide-react';
import type { BranchColorScope } from '../types/chat';
import {
  darkenHex,
  getQuickFiveColors,
  normalizeHexColor,
  type BranchColorPrefs,
} from '../utils/branchColors';
import { useDraggablePopover } from '../hooks/useDraggablePopover';

export interface NodeColorTitlePopoverProps {
  anchor: { x: number; y: number };
  currentTitle: string;
  currentColor: string | null;
  hasOwnColor: boolean;
  colorPrefs: BranchColorPrefs;
  onApplyColor: (color: string | undefined, scope: BranchColorScope, persistAsDefault?: boolean) => void;
  onChangeDefaultScope: (scope: BranchColorScope) => void;
  onDeleteSavedColor: (color: string) => void;
  onSaveTitle: (title: string) => void;
  onOpenAsOwnWindow?: () => void;
  onDeleteBranch?: () => void;
  isRootBranch?: boolean;
  onClose: () => void;
  isMultiSelect?: boolean;
  selectedCount?: number;
  hasAnyColor?: boolean;
  nodeOwnScope?: BranchColorScope;
}

export function NodeColorTitlePopover({
  anchor,
  currentTitle,
  currentColor,
  hasOwnColor,
  colorPrefs,
  onApplyColor,
  onChangeDefaultScope,
  onDeleteSavedColor,
  onSaveTitle,
  onOpenAsOwnWindow,
  onDeleteBranch,
  isRootBranch = false,
  onClose,
  isMultiSelect = false,
  selectedCount,
  hasAnyColor = false,
  nodeOwnScope,
}: NodeColorTitlePopoverProps) {
  const [view, setView] = useState<'main' | 'palette'>('main');
  const [titleDraft, setTitleDraft] = useState(currentTitle);
  const [customHex, setCustomHex] = useState('#CFFAFE');
  const [savedFeedback, setSavedFeedback] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);

  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const savedFeedbackTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setTitleDraft(currentTitle);
  }, [currentTitle]);

  useEffect(() => {
    setView('main');
    setSavedFeedback(false);
    setConfirmingDelete(false);
    if (savedFeedbackTimerRef.current !== null) {
      window.clearTimeout(savedFeedbackTimerRef.current);
      savedFeedbackTimerRef.current = null;
    }
  }, [anchor.x, anchor.y, isMultiSelect]);

  useEffect(() => {
    return () => {
      if (savedFeedbackTimerRef.current !== null) {
        window.clearTimeout(savedFeedbackTimerRef.current);
        savedFeedbackTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onCloseRef.current();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, []);

  const quickFive = getQuickFiveColors(colorPrefs);
  const activeScope: BranchColorScope = nodeOwnScope ?? colorPrefs.defaultScope;
  const effectiveScope: BranchColorScope = isMultiSelect ? 'branch' : activeScope;
  const showRemoveButton = isMultiSelect ? Boolean(currentColor || hasAnyColor) : hasOwnColor;
  const countLabel = `${selectedCount ?? 0} ${selectedCount === 1 ? 'Kachel' : 'Kacheln'}`;

  const popoverWidth = 286;
  const resetKey = `${anchor.x}:${anchor.y}:${isMultiSelect ? 'multi' : 'single'}`;
  const {
    popoverRef,
    style: popoverStyle,
    dragHandleProps,
    popoverProps,
  } = useDraggablePopover<HTMLDivElement>({
    initialPosition: { x: anchor.x - popoverWidth / 2, y: anchor.y },
    resetKey,
    padding: 12,
  });

  const handleTitleSubmit = (e: FormEvent) => {
    e.preventDefault();
    onSaveTitle(titleDraft.trim());
    setSavedFeedback(true);
    if (savedFeedbackTimerRef.current !== null) {
      window.clearTimeout(savedFeedbackTimerRef.current);
    }
    savedFeedbackTimerRef.current = window.setTimeout(() => {
      savedFeedbackTimerRef.current = null;
      setSavedFeedback(false);
    }, 1200);
  };

  return (
    <div
      ref={popoverRef}
      data-node-popover="true"
      {...popoverProps}
      style={{
        ...popoverStyle,
        width: `${popoverWidth}px`,
      }}
      className="fixed z-50 rounded-xl border border-slate-200 dark:border-slate-700/90 bg-white dark:bg-[#151A25] shadow-xl p-3 text-xs text-slate-800 dark:text-slate-100 select-none"
    >
      {view === 'main' ? (
        <div className="space-y-3">
          {/* Header */}
          <div
            {...dragHandleProps}
            className="flex items-center justify-between gap-2 cursor-grab active:cursor-grabbing select-none"
          >
            <div className="flex items-center gap-1.5 font-display font-semibold text-slate-900 dark:text-slate-100">
              <Palette className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" aria-hidden="true" />
              <span>{isMultiSelect ? `Zweig anpassen · ${countLabel}` : 'Zweig anpassen'}</span>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Popup schließen"
              className="inline-flex h-6 w-6 items-center justify-center rounded-md text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>

          {/* 5 Recent/Default Color Circles + 6th Palette Circle */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
              <span>Farbe</span>
              {showRemoveButton && (
                <button
                  type="button"
                  onClick={() => onApplyColor(undefined, effectiveScope, false)}
                  className="inline-flex items-center gap-1 text-[10px] font-medium text-slate-500 hover:text-red-600 dark:text-slate-400 dark:hover:text-red-400"
                >
                  <Ban className="h-2.5 w-2.5" aria-hidden="true" />
                  <span>Entfernen</span>
                </button>
              )}
            </div>

            <div className="flex items-center gap-2">
              {quickFive.map((hex) => {
                const isSelected = currentColor?.toUpperCase() === hex.toUpperCase();
                return (
                  <button
                    key={hex}
                    type="button"
                    onClick={() =>
                      onApplyColor(isSelected ? undefined : hex, effectiveScope, false)
                    }
                    title={
                      isSelected
                        ? `Farbe ${hex} entfernen (zurück zu Standard)`
                        : `Farbe ${hex} anwenden`
                    }
                    aria-label={
                      isSelected
                        ? `Farbe ${hex} entfernen`
                        : `Farbe ${hex} anwenden`
                    }
                    style={{
                      backgroundColor: hex,
                      borderColor: darkenHex(hex, 0.72),
                    }}
                    className={`relative h-8 w-8 rounded-full border-2 flex items-center justify-center transition-transform hover:scale-110 cursor-pointer ${
                      isSelected ? 'ring-2 ring-offset-2 ring-blue-600 dark:ring-offset-[#151A25]' : ''
                    }`}
                  >
                    {isSelected && (
                      <Check
                        className="h-3.5 w-3.5"
                        style={{ color: darkenHex(hex, 0.38) }}
                        aria-hidden="true"
                      />
                    )}
                  </button>
                );
              })}

              {/* 6th Circle: Switch to full color palette & custom color picker */}
              <button
                type="button"
                onClick={() => setView('palette')}
                title="Weitere Farben & eigene Farbe hinzufügen"
                aria-label="Weitere Farben auswählen"
                data-testid="open-color-palette-btn"
                style={{
                  background:
                    'conic-gradient(from 0deg, #DBEAFE, #DCFCE7, #FEF3C7, #FCE7F3, #EDE9FE, #DBEAFE)',
                }}
                className="h-8 w-8 rounded-full border-2 border-slate-300 dark:border-slate-600 flex items-center justify-center text-slate-700 hover:scale-110 transition-transform cursor-pointer shrink-0"
              >
                <span className="flex h-5 w-5 items-center justify-center rounded-full bg-white/90 dark:bg-slate-900/90 text-slate-700 dark:text-slate-200">
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                </span>
              </button>
            </div>
          </div>

          {isMultiSelect ? (
            <p className="rounded-lg bg-slate-50 dark:bg-slate-800/60 px-2.5 py-1.5 text-[11px] leading-snug text-slate-500 dark:text-slate-400">
              Färbt alle markierten Kacheln — ohne unmarkierte Zweige.
            </p>
          ) : (
            <>
              {/* Persisted Scope Toggle: Kachel + Sub-Kacheln vs Nur diese Kachel */}
              <div className="space-y-1">
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  Färbe-Modus (bleibt als Standard)
                </div>
                <div
                  role="radiogroup"
                  aria-label="Färbe-Modus"
                  className="grid grid-cols-2 gap-1 rounded-lg bg-slate-100 dark:bg-slate-800/80 p-0.5"
                >
                  <button
                    type="button"
                    role="radio"
                    aria-checked={activeScope === 'subtree'}
                    onClick={() => onChangeDefaultScope('subtree')}
                    className={`rounded-md px-2 py-1.5 text-[11px] font-medium transition-colors text-center ${
                      activeScope === 'subtree'
                        ? 'bg-white dark:bg-[#1E2636] text-blue-700 dark:text-blue-300 shadow-xs'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                    }`}
                  >
                    Kachel + Sub-Kacheln
                  </button>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={activeScope === 'branch'}
                    onClick={() => onChangeDefaultScope('branch')}
                    className={`rounded-md px-2 py-1.5 text-[11px] font-medium transition-colors text-center ${
                      activeScope === 'branch'
                        ? 'bg-white dark:bg-[#1E2636] text-blue-700 dark:text-blue-300 shadow-xs'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                    }`}
                  >
                    Nur diese Kachel
                  </button>
                </div>
              </div>

              {/* Option: Titel vergeben */}
              <form onSubmit={handleTitleSubmit} className="space-y-1.5 pt-1 border-t border-slate-100 dark:border-slate-800">
                <label
                  htmlFor="folio-tile-branch-title"
                  className="flex items-center gap-1.5 text-[11px] font-medium text-slate-600 dark:text-slate-300"
                >
                  <Tag className="h-3 w-3 text-slate-400" aria-hidden="true" />
                  <span>Titel vergeben</span>
                </label>
                <div className="flex items-center gap-1.5">
                  <input
                    id="folio-tile-branch-title"
                    type="text"
                    value={titleDraft}
                    onChange={(e) => setTitleDraft(e.target.value)}
                    placeholder="Eigener Zweig-Titel..."
                    className="flex-1 min-w-0 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/80 dark:bg-slate-900/70 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:border-blue-500 focus:bg-white dark:focus:bg-slate-900 focus:outline-none"
                  />
                  <button
                    type="submit"
                    aria-label="Titel speichern"
                    className="inline-flex h-7 items-center gap-1 rounded-lg bg-blue-600 px-2.5 text-[11px] font-medium text-white hover:bg-blue-700 transition-colors shrink-0"
                  >
                    <Check className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{savedFeedback ? 'OK' : 'Setzen'}</span>
                  </button>
                </div>
              </form>

              {onOpenAsOwnWindow && (
                <div className="pt-2 border-t border-slate-100 dark:border-slate-800">
                  <button
                    type="button"
                    data-testid="popover-open-own-window-btn"
                    onClick={() => {
                      onOpenAsOwnWindow();
                      onClose();
                    }}
                    className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/90 dark:bg-slate-800/70 px-2.5 py-1.5 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:border-blue-400 hover:bg-blue-50/70 hover:text-blue-700 dark:hover:border-blue-500/70 dark:hover:bg-blue-950/40 dark:hover:text-blue-300 transition-colors cursor-pointer"
                  >
                    <PanelRightOpen className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>Als eigenes Fenster öffnen</span>
                  </button>
                </div>
              )}

              {onDeleteBranch && (
                <div className="pt-2 border-t border-slate-100 dark:border-slate-800">
                  {confirmingDelete ? (
                    <div className="space-y-1.5">
                      <p className="text-[10.5px] leading-snug text-red-600 dark:text-red-400">
                        {isRootBranch
                          ? 'Gesamten Hauptchat inkl. aller Sub-Branches unwiderruflich löschen?'
                          : 'Diesen Branch inkl. aller darunterliegenden Sub-Branches löschen?'}
                      </p>
                      <div className="grid grid-cols-2 gap-1.5">
                        <button
                          type="button"
                          onClick={() => setConfirmingDelete(false)}
                          className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1B2230] px-2.5 py-1.5 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                        >
                          Abbrechen
                        </button>
                        <button
                          type="button"
                          data-testid="popover-confirm-delete-branch-btn"
                          onClick={() => {
                            onDeleteBranch();
                            onClose();
                          }}
                          className="inline-flex items-center justify-center gap-1 rounded-lg bg-red-600 px-2.5 py-1.5 text-[11px] font-medium text-white hover:bg-red-700 transition-colors cursor-pointer"
                        >
                          <Trash2 className="h-3 w-3 shrink-0" aria-hidden="true" />
                          <span>Löschen</span>
                        </button>
                      </div>
                    </div>
                  ) : (
                    <button
                      type="button"
                      data-testid="popover-delete-branch-btn"
                      onClick={() => setConfirmingDelete(true)}
                      className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg border border-red-200/90 dark:border-red-900/70 bg-red-50/70 dark:bg-red-950/30 px-2.5 py-1.5 text-[11px] font-medium text-red-700 dark:text-red-300 hover:bg-red-600 hover:text-white hover:border-red-600 dark:hover:bg-red-600 dark:hover:text-white transition-colors cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      <span>
                        {isRootBranch
                          ? 'Hauptchat & Branches löschen'
                          : 'Branch & Sub-Branches löschen'}
                      </span>
                    </button>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      ) : (
        /* View 2: Full Saved/Default Colors Grid (max 6 columns) + Custom Color Picker */
        <div className="space-y-3" data-testid="color-palette-view">
          <div
            {...dragHandleProps}
            className="flex items-center justify-between gap-2 cursor-grab active:cursor-grabbing select-none"
          >
            <button
              type="button"
              onClick={() => setView('main')}
              className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white"
            >
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{isMultiSelect ? `Farben · ${countLabel}` : 'Farben'}</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Popup schließen"
              className="inline-flex h-6 w-6 items-center justify-center rounded-md text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>

          {/* Saved/Default Colors Grid — Max 6 Columns, auto-wrapping into rows */}
          <div className="space-y-1.5">
            <div className="text-[11px] text-slate-500 dark:text-slate-400">
              Standard-Farben ({colorPrefs.savedColors.length}) · Hover zum Löschen
            </div>

            {colorPrefs.savedColors.length === 0 ? (
              <p className="text-[11px] text-slate-400 italic py-2">
                Keine Standard-Farben gespeichert. Unten eine neue hinzufügen.
              </p>
            ) : (
              <div
                className="grid grid-cols-6 gap-2 max-h-36 overflow-y-auto py-1 px-0.5"
                data-testid="saved-colors-grid"
              >
                {colorPrefs.savedColors.map((hex) => {
                  const isSelected = currentColor?.toUpperCase() === hex.toUpperCase();
                  return (
                    <div key={hex} className="relative group/swatch flex items-center justify-center">
                      <button
                        type="button"
                        onClick={() => {
                          onApplyColor(isSelected ? undefined : hex, effectiveScope, false);
                          setView('main');
                        }}
                        title={
                          isSelected
                            ? `Farbe ${hex} entfernen`
                            : `Farbe ${hex} anwenden`
                        }
                        aria-label={
                          isSelected
                            ? `Farbe ${hex} entfernen`
                            : `Farbe ${hex} anwenden`
                        }
                        style={{
                          backgroundColor: hex,
                          borderColor: darkenHex(hex, 0.72),
                        }}
                        className={`h-8 w-8 rounded-full border-2 flex items-center justify-center transition-transform hover:scale-110 cursor-pointer ${
                          isSelected
                            ? 'ring-2 ring-offset-1 ring-blue-600 dark:ring-offset-[#151A25]'
                            : ''
                        }`}
                      >
                        {isSelected && (
                          <Check
                            className="h-3.5 w-3.5"
                            style={{ color: darkenHex(hex, 0.38) }}
                            aria-hidden="true"
                          />
                        )}
                      </button>

                      {/* Delete button on hover */}
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onDeleteSavedColor(hex);
                        }}
                        aria-label={`Standardfarbe ${hex} löschen`}
                        title="Aus Standards entfernen"
                        className="absolute -top-1 -right-1 h-4 w-4 rounded-full bg-slate-800 dark:bg-slate-200 text-white dark:text-slate-900 flex items-center justify-center opacity-0 group-hover/swatch:opacity-100 focus:opacity-100 transition-opacity shadow-xs cursor-pointer"
                      >
                        <X className="h-2.5 w-2.5" aria-hidden="true" />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Custom Color Picker: Einmalig vs Speichern */}
          <div className="space-y-2 pt-2 border-t border-slate-100 dark:border-slate-800">
            <div className="text-[11px] font-medium text-slate-600 dark:text-slate-300">
              Eigene Farbe wählen
            </div>
            <div className="flex items-center gap-2">
              <label className="relative h-8 w-10 rounded-lg overflow-hidden border border-slate-300 dark:border-slate-600 cursor-pointer shrink-0">
                <input
                  type="color"
                  value={customHex}
                  onChange={(e) => setCustomHex(normalizeHexColor(e.target.value))}
                  aria-label="Eigene Farbe auswählen"
                  className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                />
                <span
                  className="block h-full w-full"
                  style={{ backgroundColor: customHex }}
                />
              </label>

              <span className="font-mono text-[11px] text-slate-600 dark:text-slate-300 flex-1">
                {customHex}
              </span>
            </div>

            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={() => {
                  onApplyColor(customHex, effectiveScope, false);
                  setView('main');
                }}
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1B2230] px-2.5 py-1.5 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors cursor-pointer"
              >
                Einmalig
              </button>
              <button
                type="button"
                onClick={() => {
                  onApplyColor(customHex, effectiveScope, true);
                  setView('main');
                }}
                className="rounded-lg bg-blue-600 px-2.5 py-1.5 text-[11px] font-medium text-white hover:bg-blue-700 transition-colors cursor-pointer"
              >
                Speichern
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

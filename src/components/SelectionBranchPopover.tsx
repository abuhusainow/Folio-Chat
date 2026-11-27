import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpRight,
  BookmarkPlus,
  ChevronDown,
  Highlighter,
  Palette,
  PanelRightOpen,
  Plus,
  Quote,
  Trash2,
} from 'lucide-react';
import type { HighlightAnchor } from '../types/chat';
import {
  createDefaultColorPrefs,
  darkenHex,
  DEFAULT_HIGHLIGHT_COLOR,
  getLastUsedHighlightColor,
  getQuickFiveColors,
  normalizeHexColor,
  type BranchColorPrefs,
} from '../utils/branchColors';
import {
  formatShortcut,
  getDefaultShortcuts,
  isWindowsPlatform,
  matchesShortcut,
  type ShortcutMap,
} from '../utils/shortcuts';

interface SelectionState {
  nodeId: string;
  text: string;
  noteText: string;
  anchor?: HighlightAnchor;
  top: number;
  left: number;
}

interface ConfirmPillState {
  highlightId: string;
  color: string;
  note: string;
  top: number;
  left: number;
  noteOpen: boolean;
}

export interface SelectionBranchPopoverProps {
  onBranchSelection: (nodeId: string, quotedText: string, openSidePane: boolean) => void;
  onQueueBranchSelection?: (nodeId: string, quotedText: string) => void;
  onQueueBranchWithoutSelection?: () => void;
  colorPrefs?: BranchColorPrefs;
  onCreateNoteHighlight?: (
    nodeId: string,
    quote: string,
    color: string,
    anchor?: HighlightAnchor
  ) => string | null;
  onUpdateNoteHighlight?: (
    highlightId: string,
    patch: { color?: string; note?: string }
  ) => void;
  onDeleteNoteHighlight?: (highlightId: string) => void;
  onOpenNoteInNotes?: (highlightId: string) => void;
  shortcuts?: ShortcutMap;
  isWindows?: boolean;
}

function extractSelectionAnchor(
  branchableEl: HTMLElement,
  range: Range,
  noteText: string
): HighlightAnchor {
  try {
    const beforeRange = document.createRange();
    beforeRange.selectNodeContents(branchableEl);
    beforeRange.setEnd(range.startContainer, range.startOffset);
    const beforeNormalized = beforeRange.toString().replace(/\s+/g, ' ').trimEnd();
    const prefix = beforeNormalized.slice(-24).trimStart();

    const afterRange = document.createRange();
    afterRange.selectNodeContents(branchableEl);
    afterRange.setStart(range.endContainer, range.endOffset);
    const afterNormalized = afterRange.toString().replace(/\s+/g, ' ').trimStart();
    const suffix = afterNormalized.slice(0, 24).trimEnd();

    let occurrenceIndex: number | undefined;
    const needle = noteText.toLowerCase();
    if (needle.length >= 2) {
      const hay = beforeNormalized.toLowerCase();
      let count = 0;
      let idx = 0;
      while ((idx = hay.indexOf(needle, idx)) !== -1) {
        count += 1;
        idx += Math.max(1, needle.length);
      }
      occurrenceIndex = count;
    }

    return {
      exact: noteText,
      ...(prefix ? { prefix } : {}),
      ...(suffix ? { suffix } : {}),
      ...(typeof occurrenceIndex === 'number' ? { occurrenceIndex } : {}),
    };
  } catch {
    return { exact: noteText };
  }
}

/**
 * Displays a crisp floating toolbar whenever the user highlights text
 * inside a Gemini assistant message (`[data-branchable-node-id]`), letting them:
 * - Branch immediately (`Rechts verzweigen`)
 * - Queue as a reading note for later (`Vormerken` / `Alt+B` / `Alt+Klick` on Branch)
 * - Highlight & annotate into Notes (`Markieren` / `Alt+H`), morphing into a confirm pill
 * - Quote inside the current chat (`Zitieren`)
 */
export function SelectionBranchPopover({
  onBranchSelection,
  onQueueBranchSelection,
  onQueueBranchWithoutSelection,
  colorPrefs,
  onCreateNoteHighlight,
  onUpdateNoteHighlight,
  onDeleteNoteHighlight,
  onOpenNoteInNotes,
  shortcuts,
  isWindows,
}: SelectionBranchPopoverProps) {
  const detectedWindows = useMemo(() => isWindows ?? isWindowsPlatform(), [isWindows]);
  const activeShortcuts = useMemo(
    () => shortcuts ?? getDefaultShortcuts(detectedWindows),
    [shortcuts, detectedWindows]
  );
  const queueShortcutLabel = useMemo(
    () => formatShortcut(activeShortcuts.queueBranch, detectedWindows),
    [activeShortcuts.queueBranch, detectedWindows]
  );
  const highlightShortcutLabel = useMemo(
    () => formatShortcut(activeShortcuts.highlightSelection, detectedWindows),
    [activeShortcuts.highlightSelection, detectedWindows]
  );
  const [selection, setSelection] = useState<SelectionState | null>(null);
  const [colorTrayOpen, setColorTrayOpen] = useState(false);
  const [confirmPill, setConfirmPill] = useState<ConfirmPillState | null>(null);
  const [isHovered, setIsHovered] = useState(false);
  const [isNoteFocused, setIsNoteFocused] = useState(false);
  const [isColorPickerOpen, setIsColorPickerOpen] = useState(false);

  const selectionRef = useRef<SelectionState | null>(null);
  selectionRef.current = selection;

  const confirmPillRef = useRef<ConfirmPillState | null>(null);
  confirmPillRef.current = confirmPill;

  const colorTrayOpenRef = useRef(false);
  colorTrayOpenRef.current = colorTrayOpen;

  const noteTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const customColorInputRef = useRef<HTMLInputElement | null>(null);
  const selectionUpdateTimerRef = useRef<number | null>(null);
  const [measuredPos, setMeasuredPos] = useState<{ left: number; top: number } | null>(null);

  const effectiveColorPrefs = useMemo(
    () => colorPrefs ?? createDefaultColorPrefs(),
    [colorPrefs]
  );

  const quickColors = useMemo(() => {
    const colors = getQuickFiveColors(effectiveColorPrefs);
    return colors.length > 0 ? colors : [DEFAULT_HIGHLIGHT_COLOR];
  }, [effectiveColorPrefs]);

  const lastUsedColor = useMemo(
    () => getLastUsedHighlightColor(effectiveColorPrefs),
    [effectiveColorPrefs]
  );

  const [customTrayColor, setCustomTrayColor] = useState<string>(lastUsedColor);
  useEffect(() => {
    if (colorTrayOpen) {
      setCustomTrayColor(lastUsedColor);
    }
  }, [colorTrayOpen, lastUsedColor]);

  const extractCurrentSelection = useCallback((): SelectionState | null => {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null;

    const rawText = sel.toString().replace(/\s+/g, ' ').trim();
    if (rawText.length < 3) return null;

    const range = sel.getRangeAt(0);
    const containerEl =
      range.commonAncestorContainer.nodeType === Node.ELEMENT_NODE
        ? (range.commonAncestorContainer as HTMLElement)
        : range.commonAncestorContainer.parentElement;

    const branchableEl = containerEl?.closest<HTMLElement>('[data-branchable-node-id]');
    const nodeId = branchableEl?.dataset.branchableNodeId;
    if (!nodeId || !branchableEl) return null;

    const rect = range.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) return null;

    const pad = 12;
    const rawCenterX = rect.left + rect.width / 2;
    const clampedLeft = Math.min(Math.max(rawCenterX, pad), Math.max(pad, window.innerWidth - pad));
    const top = Math.min(Math.max(64, rect.top - 10), Math.max(64, window.innerHeight - pad));
    const anchor = extractSelectionAnchor(branchableEl, range, rawText);

    return {
      nodeId,
      text: rawText,
      noteText: rawText,
      anchor,
      top,
      left: clampedLeft,
    };
  }, []);

  const triggerCreateHighlight = useCallback(
    (target: SelectionState, rawColor?: string) => {
      if (!onCreateNoteHighlight) return;
      const color = normalizeHexColor(rawColor ?? lastUsedColor);
      const highlightId = onCreateNoteHighlight(
        target.nodeId,
        target.noteText,
        color,
        target.anchor
      );
      window.getSelection()?.removeAllRanges();
      setSelection(null);
      setColorTrayOpen(false);

      if (highlightId) {
        setIsHovered(false);
        setIsNoteFocused(false);
        setIsColorPickerOpen(false);
        setConfirmPill({
          highlightId,
          color,
          note: '',
          top: target.top,
          left: target.left,
          noteOpen: false,
        });
      }
    },
    [onCreateNoteHighlight, lastUsedColor]
  );

  useEffect(() => {
    const clearPendingSelectionUpdate = () => {
      if (selectionUpdateTimerRef.current !== null) {
        window.clearTimeout(selectionUpdateTimerRef.current);
        selectionUpdateTimerRef.current = null;
      }
    };

    const updateSelection = () => {
      selectionUpdateTimerRef.current = null;
      const next = extractCurrentSelection();
      if (next) {
        setConfirmPill(null);
        setColorTrayOpen(false);
        setSelection(next);
      } else {
        setSelection(null);
        setColorTrayOpen(false);
      }
    };

    const scheduleSelectionUpdate = () => {
      clearPendingSelectionUpdate();
      selectionUpdateTimerRef.current = window.setTimeout(updateSelection, 10);
    };

    const handleMouseUp = (e: MouseEvent) => {
      if (e.target instanceof Element && e.target.closest('[data-selection-popover="true"]')) {
        return;
      }
      scheduleSelectionUpdate();
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      if (e.target instanceof Element && e.target.closest('[data-selection-popover="true"]')) {
        return;
      }
      scheduleSelectionUpdate();
    };

    const handleMouseDown = (e: MouseEvent) => {
      if (e.target instanceof Element && e.target.closest('[data-selection-popover="true"]')) {
        return;
      }
      clearPendingSelectionUpdate();
      setSelection(null);
      setColorTrayOpen(false);
      setConfirmPill(null);
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (confirmPillRef.current) {
          e.preventDefault();
          e.stopPropagation();
          clearPendingSelectionUpdate();
          setConfirmPill(null);
          return;
        }
        if (colorTrayOpenRef.current) {
          e.preventDefault();
          e.stopPropagation();
          setColorTrayOpen(false);
          return;
        }
        if (selectionRef.current) {
          e.preventDefault();
          e.stopPropagation();
          clearPendingSelectionUpdate();
          setSelection(null);
          setColorTrayOpen(false);
          return;
        }
      }

      // Shortcut for Highlight ("Markieren"): immediately highlight selected text with last-used color
      if (
        onCreateNoteHighlight &&
        matchesShortcut(e, activeShortcuts.highlightSelection)
      ) {
        const current = selectionRef.current ?? extractCurrentSelection();
        if (current) {
          e.preventDefault();
          e.stopPropagation();
          triggerCreateHighlight(current);
          return;
        }
      }

      // Shortcut for Queue ("Vormerken"): collect highlighted text (or queue without selection) into Branch-Merkliste
      if (!onQueueBranchSelection && !onQueueBranchWithoutSelection) return;
      if (matchesShortcut(e, activeShortcuts.queueBranch)) {
        const current = selectionRef.current ?? extractCurrentSelection();
        if (current && onQueueBranchSelection) {
          e.preventDefault();
          e.stopPropagation();
          window.getSelection()?.removeAllRanges();
          setSelection(null);
          setColorTrayOpen(false);
          onQueueBranchSelection(current.nodeId, current.text);
          return;
        }
        if (!current && onQueueBranchWithoutSelection) {
          const activeEl = document.activeElement;
          const isEditable =
            activeEl instanceof HTMLInputElement ||
            activeEl instanceof HTMLTextAreaElement ||
            (activeEl instanceof HTMLElement && activeEl.isContentEditable);
          if (isEditable) return;
          e.preventDefault();
          e.stopPropagation();
          onQueueBranchWithoutSelection();
        }
      }
    };

    document.addEventListener('mouseup', handleMouseUp);
    document.addEventListener('keyup', handleKeyUp);
    document.addEventListener('mousedown', handleMouseDown);
    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      clearPendingSelectionUpdate();
      document.removeEventListener('mouseup', handleMouseUp);
      document.removeEventListener('keyup', handleKeyUp);
      document.removeEventListener('mousedown', handleMouseDown);
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [
    activeShortcuts,
    extractCurrentSelection,
    onCreateNoteHighlight,
    onQueueBranchSelection,
    onQueueBranchWithoutSelection,
    triggerCreateHighlight,
  ]);

  // Auto-fade confirm pill after 3.5s unless hovered, note field open/focused, or color picker open
  useEffect(() => {
    if (!confirmPill) return;
    if (isHovered || confirmPill.noteOpen || isNoteFocused || isColorPickerOpen) return;

    const timer = window.setTimeout(() => {
      setConfirmPill(null);
    }, 3500);
    return () => window.clearTimeout(timer);
  }, [confirmPill, isHovered, isNoteFocused, isColorPickerOpen]);

  // Close active popover immediately on scroll outside the popover or viewport resize
  const hasActivePopover = Boolean(confirmPill || selection);
  useEffect(() => {
    if (!hasActivePopover) return;
    const handleScroll = (e: Event) => {
      if (e.target instanceof Element && e.target.closest('[data-selection-popover="true"]')) {
        return;
      }
      setConfirmPill(null);
      setSelection(null);
      setColorTrayOpen(false);
    };
    const handleResize = () => {
      if (selectionRef.current) {
        setSelection(null);
        setColorTrayOpen(false);
      }
    };
    window.addEventListener('scroll', handleScroll, true);
    window.addEventListener('resize', handleResize);
    return () => {
      window.removeEventListener('scroll', handleScroll, true);
      window.removeEventListener('resize', handleResize);
    };
  }, [hasActivePopover]);

  // Measure rendered popover and clamp both horizontally and vertically inside viewport
  const targetAnchorTop = confirmPill?.top ?? selection?.top ?? null;
  const targetAnchorLeft = confirmPill?.left ?? selection?.left ?? null;
  const activeMode = confirmPill ? 'confirm' : selection ? 'selection' : 'none';

  const measureAndClamp = useCallback(() => {
    const el = popoverRef.current;
    if (!el || targetAnchorTop === null || targetAnchorLeft === null) return;
    const pad = 12;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const rect = el.getBoundingClientRect();
    const halfWidth = rect.width / 2;

    const clampedLeft =
      rect.width + pad * 2 >= vw
        ? vw / 2
        : Math.min(Math.max(targetAnchorLeft, pad + halfWidth), vw - pad - halfWidth);
    const minTop = Math.min(Math.max(pad + rect.height, 48), Math.max(pad, vh - pad));
    const clampedTop = Math.min(Math.max(targetAnchorTop, minTop), Math.max(minTop, vh - pad));

    setMeasuredPos((prev) =>
      prev && prev.left === clampedLeft && prev.top === clampedTop
        ? prev
        : { left: clampedLeft, top: clampedTop }
    );
  }, [targetAnchorLeft, targetAnchorTop]);

  useLayoutEffect(() => {
    if (activeMode === 'none') {
      setMeasuredPos(null);
      return;
    }
    measureAndClamp();
    window.addEventListener('resize', measureAndClamp);
    return () => window.removeEventListener('resize', measureAndClamp);
  }, [activeMode, measureAndClamp]);

  // Commit custom color from color tray only on native `change` event (not every `input` drag pixel)
  useEffect(() => {
    const input = customColorInputRef.current;
    if (!colorTrayOpen || !input) return;
    const handleNativeChange = () => {
      const current = selectionRef.current;
      if (current) {
        triggerCreateHighlight(current, input.value);
      }
    };
    input.addEventListener('change', handleNativeChange);
    return () => input.removeEventListener('change', handleNativeChange);
  }, [colorTrayOpen, triggerCreateHighlight]);

  // Focus inline note textarea when opened
  useEffect(() => {
    if (!confirmPill?.noteOpen) return;
    const timer = window.setTimeout(() => {
      noteTextareaRef.current?.focus();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [confirmPill?.noteOpen, confirmPill?.highlightId]);

  if (confirmPill) {
    const activeColor = normalizeHexColor(confirmPill.color);
    const fallbackPillLeft = Math.min(
      Math.max(confirmPill.left, 12),
      Math.max(12, window.innerWidth - 12)
    );
    const pillLeft = measuredPos?.left ?? fallbackPillLeft;
    const pillTop = measuredPos?.top ?? confirmPill.top;
    const openTrayAbove = pillTop > window.innerHeight - 170;

    return (
      <div
        ref={popoverRef}
        data-selection-popover="true"
        data-testid="highlight-confirm-pill"
        role="toolbar"
        aria-label="Markierung bearbeiten"
        onMouseEnter={() => setIsHovered(true)}
        onMouseLeave={() => setIsHovered(false)}
        style={{
          top: `${pillTop}px`,
          left: `${pillLeft}px`,
          transform: 'translate(-50%, -100%)',
        }}
        className="fixed z-50"
      >
        <div className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white/98 dark:bg-[#161C29]/98 backdrop-blur-md px-2 py-1.5 shadow-xl">
          {/* 5 Quick colors + Custom Color Picker */}
          <div className="inline-flex items-center gap-1" role="group" aria-label="Markierungsfarbe ändern">
            {quickColors.map((hex) => {
              const normalized = normalizeHexColor(hex);
              const isSelected = normalized === activeColor;
              return (
                <button
                  key={normalized}
                  type="button"
                  onClick={() => {
                    setConfirmPill((prev) => (prev ? { ...prev, color: normalized } : prev));
                    onUpdateNoteHighlight?.(confirmPill.highlightId, { color: normalized });
                  }}
                  title={`Farbe ${normalized}`}
                  aria-label={`Markierungsfarbe ${normalized}`}
                  aria-pressed={isSelected}
                  style={{
                    backgroundColor: normalized,
                    borderColor: darkenHex(normalized, 0.72),
                  }}
                  className={`h-5 w-5 rounded-full border transition-transform hover:scale-110 cursor-pointer ${
                    isSelected
                      ? 'ring-2 ring-blue-500 ring-offset-1 ring-offset-white dark:ring-offset-[#161C29] scale-105'
                      : ''
                  }`}
                />
              );
            })}

            <label
              title="Eigene Farbe wählen"
              className="relative inline-flex h-5 w-5 items-center justify-center rounded-full border border-slate-300 dark:border-slate-600 bg-slate-50 dark:bg-slate-800 text-slate-500 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 transition-colors cursor-pointer"
            >
              <Palette className="h-3 w-3" aria-hidden="true" />
              <input
                type="color"
                value={activeColor}
                aria-label="Eigene Markierungsfarbe wählen"
                onClick={() => setIsColorPickerOpen(true)}
                onFocus={() => setIsColorPickerOpen(true)}
                onBlur={() => setIsColorPickerOpen(false)}
                onChange={(e) => {
                  const next = normalizeHexColor(e.target.value);
                  setConfirmPill((prev) => (prev ? { ...prev, color: next } : prev));
                  onUpdateNoteHighlight?.(confirmPill.highlightId, { color: next });
                }}
                className="absolute inset-0 h-full w-full opacity-0 cursor-pointer"
              />
            </label>
          </div>

          <span className="h-4 w-px bg-slate-200 dark:bg-slate-700" aria-hidden="true" />

          {/* + Notiz */}
          <button
            type="button"
            data-testid="confirm-pill-add-note-btn"
            onClick={() =>
              setConfirmPill((prev) => (prev ? { ...prev, noteOpen: !prev.noteOpen } : prev))
            }
            aria-expanded={confirmPill.noteOpen}
            className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
              confirmPill.noteOpen || confirmPill.note.trim()
                ? 'bg-amber-100/90 dark:bg-amber-900/50 text-amber-800 dark:text-amber-200'
                : 'text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            <Plus className="h-3 w-3" aria-hidden="true" />
            <span>Notiz</span>
          </button>

          {/* In Notes ↗ */}
          {onOpenNoteInNotes && (
            <button
              type="button"
              data-testid="confirm-pill-open-notes-btn"
              onClick={() => {
                const id = confirmPill.highlightId;
                setConfirmPill(null);
                onOpenNoteInNotes(id);
              }}
              title="Markierung in Notes öffnen"
              className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-blue-600 dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-950/50 transition-colors whitespace-nowrap cursor-pointer"
            >
              <span>In Notes</span>
              <ArrowUpRight className="h-3 w-3" aria-hidden="true" />
            </button>
          )}

          {/* Entfernen */}
          {onDeleteNoteHighlight && (
            <button
              type="button"
              data-testid="confirm-pill-delete-btn"
              onClick={() => {
                const id = confirmPill.highlightId;
                setConfirmPill(null);
                onDeleteNoteHighlight(id);
              }}
              title="Markierung entfernen"
              aria-label="Markierung entfernen"
              className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/50 transition-colors whitespace-nowrap cursor-pointer"
            >
              <Trash2 className="h-3 w-3" aria-hidden="true" />
              <span className="hidden sm:inline">Entfernen</span>
            </button>
          )}
        </div>

        {/* Inline note textarea */}
        {confirmPill.noteOpen && (
          <div
            className={`absolute left-1/2 -translate-x-1/2 w-[min(320px,calc(100vw-24px))] rounded-xl border border-slate-200 dark:border-slate-700 bg-white/98 dark:bg-[#161C29]/98 backdrop-blur-md p-2.5 shadow-xl ${
              openTrayAbove ? 'bottom-full mb-1.5' : 'top-full mt-1.5'
            }`}
          >
            <textarea
              ref={noteTextareaRef}
              rows={2}
              value={confirmPill.note}
              placeholder="Notiz zu dieser Stelle hinzufügen…"
              onFocus={() => setIsNoteFocused(true)}
              onBlur={() => {
                setIsNoteFocused(false);
                onUpdateNoteHighlight?.(confirmPill.highlightId, { note: confirmPill.note });
              }}
              onChange={(e) => {
                const nextNote = e.target.value;
                setConfirmPill((prev) => (prev ? { ...prev, note: nextNote } : prev));
                onUpdateNoteHighlight?.(confirmPill.highlightId, { note: nextNote });
              }}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                  e.preventDefault();
                  e.stopPropagation();
                  onUpdateNoteHighlight?.(confirmPill.highlightId, { note: confirmPill.note });
                  setConfirmPill(null);
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  e.stopPropagation();
                  setConfirmPill(null);
                }
              }}
              className="w-full resize-none rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-900/60 px-2.5 py-1.5 text-xs text-slate-800 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
            />
            <div className="mt-1 flex items-center justify-between text-[10px] text-slate-400 dark:text-slate-500">
              <span>Wird automatisch gespeichert</span>
              <span>⌘/Ctrl+Enter zum Schließen</span>
            </div>
          </div>
        )}
      </div>
    );
  }

  if (!selection) return null;

  const trigger = (openSidePane: boolean) => {
    const { nodeId, text } = selection;
    window.getSelection()?.removeAllRanges();
    setSelection(null);
    setColorTrayOpen(false);
    onBranchSelection(nodeId, text, openSidePane);
  };

  const triggerQueue = () => {
    if (!onQueueBranchSelection) return;
    const { nodeId, text } = selection;
    window.getSelection()?.removeAllRanges();
    setSelection(null);
    setColorTrayOpen(false);
    onQueueBranchSelection(nodeId, text);
  };

  const selectionLeft = measuredPos?.left ?? selection.left;
  const selectionTop = measuredPos?.top ?? selection.top;
  const openColorTrayAbove = selectionTop > window.innerHeight - 120;

  return (
    <div
      ref={popoverRef}
      data-selection-popover="true"
      role="toolbar"
      aria-label="Ausgewählte Textstelle verzweigen oder markieren"
      style={{
        top: `${selectionTop}px`,
        left: `${selectionLeft}px`,
        transform: 'translate(-50%, -100%)',
      }}
      className="fixed z-50"
    >
      <div className="inline-flex items-center gap-1 rounded-xl border border-slate-200 dark:border-slate-700 bg-white/98 dark:bg-[#161C29]/98 backdrop-blur-md p-1 shadow-xl">
        <button
          type="button"
          onClick={(e) => {
            if ((detectedWindows ? e.ctrlKey || e.altKey : e.altKey) && onQueueBranchSelection) {
              triggerQueue();
            } else {
              trigger(true);
            }
          }}
          title={`Neuen Gemini-Chat als Abzweigung rechts starten (${detectedWindows ? 'Strg' : 'Alt'}+Klick zum Vormerken)`}
          className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-blue-700 transition-colors whitespace-nowrap cursor-pointer"
        >
          <PanelRightOpen className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Rechts verzweigen</span>
        </button>

        {onQueueBranchSelection && (
          <button
            type="button"
            onClick={triggerQueue}
            data-testid="selection-queue-branch-btn"
            title={`Für später in der Branch-Merkliste sammeln ohne den Lesefluss zu unterbrechen (${queueShortcutLabel})`}
            className="inline-flex items-center gap-1.5 rounded-lg bg-violet-50 dark:bg-violet-950/50 border border-violet-200/80 dark:border-violet-800/80 px-2.5 py-1.5 text-xs font-medium text-violet-700 dark:text-violet-300 hover:bg-violet-100 dark:hover:bg-violet-900/60 transition-colors whitespace-nowrap cursor-pointer"
          >
            <BookmarkPlus className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Vormerken</span>
            <kbd className="hidden sm:inline-block rounded bg-violet-100/90 dark:bg-violet-900/70 px-1 py-0.5 font-mono text-[10px] text-violet-600 dark:text-violet-300">
              {queueShortcutLabel}
            </kbd>
          </button>
        )}

        {onCreateNoteHighlight && (
          <div className="inline-flex items-stretch rounded-lg border border-amber-200/90 dark:border-amber-800/70 bg-amber-50/90 dark:bg-amber-950/40 overflow-hidden">
            <button
              type="button"
              onClick={() => triggerCreateHighlight(selection)}
              data-testid="selection-highlight-btn"
              title={`Textstelle farbig markieren & in Notes sammeln (${highlightShortcutLabel})`}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-amber-900 dark:text-amber-200 hover:bg-amber-100/80 dark:hover:bg-amber-900/50 transition-colors whitespace-nowrap cursor-pointer"
            >
              <Highlighter className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span
                className="h-2.5 w-2.5 rounded-full border shrink-0"
                style={{
                  backgroundColor: lastUsedColor,
                  borderColor: darkenHex(lastUsedColor, 0.72),
                }}
                aria-hidden="true"
              />
              <span>Markieren</span>
              <kbd className="hidden sm:inline-block rounded bg-amber-100/90 dark:bg-amber-900/70 px-1 py-0.5 font-mono text-[10px] text-amber-800 dark:text-amber-200">
                {highlightShortcutLabel}
              </kbd>
            </button>
            <button
              type="button"
              onClick={() => setColorTrayOpen((open) => !open)}
              data-testid="selection-highlight-color-toggle"
              aria-label="Markierungsfarbe wählen"
              aria-expanded={colorTrayOpen}
              title="Farbe direkt auswählen"
              className="inline-flex items-center justify-center border-l border-amber-200/90 dark:border-amber-800/70 px-1.5 text-amber-800 dark:text-amber-200 hover:bg-amber-100/80 dark:hover:bg-amber-900/50 transition-colors cursor-pointer"
            >
              <ChevronDown
                className={`h-3.5 w-3.5 transition-transform ${colorTrayOpen ? 'rotate-180' : ''}`}
                aria-hidden="true"
              />
            </button>
          </div>
        )}

        <button
          type="button"
          onClick={() => trigger(false)}
          title="Textstelle im laufenden Chat zitieren (bleibt im selben Gemini-Chat)"
          className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap cursor-pointer"
        >
          <Quote className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" aria-hidden="true" />
          <span>Zitieren</span>
        </button>
      </div>

      {/* Compact color tray opened via split-button chevron */}
      {onCreateNoteHighlight && colorTrayOpen && (
        <div
          data-testid="selection-highlight-color-tray"
          className={`absolute left-1/2 -translate-x-1/2 inline-flex items-center gap-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white/98 dark:bg-[#161C29]/98 backdrop-blur-md px-2.5 py-1.5 shadow-xl ${
            openColorTrayAbove ? 'bottom-full mb-1.5' : 'top-full mt-1.5'
          }`}
        >
          {quickColors.map((hex) => {
            const normalized = normalizeHexColor(hex);
            const isSelected = normalized === lastUsedColor;
            return (
              <button
                key={normalized}
                type="button"
                onClick={() => triggerCreateHighlight(selection, normalized)}
                title={`Mit ${normalized} markieren`}
                aria-label={`Mit Farbe ${normalized} markieren`}
                style={{
                  backgroundColor: normalized,
                  borderColor: darkenHex(normalized, 0.72),
                }}
                className={`h-5 w-5 rounded-full border transition-transform hover:scale-110 cursor-pointer ${
                  isSelected
                    ? 'ring-2 ring-blue-500 ring-offset-1 ring-offset-white dark:ring-offset-[#161C29]'
                    : ''
                }`}
              />
            );
          })}

          <label
            title="Eigene Farbe wählen & markieren"
            className="relative inline-flex h-5 w-5 items-center justify-center rounded-full border border-slate-300 dark:border-slate-600 bg-slate-50 dark:bg-slate-800 text-slate-500 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 transition-colors cursor-pointer"
          >
            <Palette className="h-3 w-3" aria-hidden="true" />
            <input
              ref={customColorInputRef}
              type="color"
              value={customTrayColor}
              aria-label="Eigene Markierungsfarbe wählen"
              onChange={(e) => {
                setCustomTrayColor(normalizeHexColor(e.target.value));
              }}
              className="absolute inset-0 h-full w-full opacity-0 cursor-pointer"
            />
          </label>
        </div>
      )}
    </div>
  );
}

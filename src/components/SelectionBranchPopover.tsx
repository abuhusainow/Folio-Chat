import { useCallback, useEffect, useRef, useState } from 'react';
import { BookmarkPlus, PanelRightOpen, Quote } from 'lucide-react';

interface SelectionState {
  nodeId: string;
  text: string;
  top: number;
  left: number;
}

interface SelectionBranchPopoverProps {
  onBranchSelection: (nodeId: string, quotedText: string, openSidePane: boolean) => void;
  onQueueBranchSelection?: (nodeId: string, quotedText: string) => void;
}

/**
 * Displays a crisp floating toolbar whenever the user highlights text
 * inside a Gemini assistant message (`[data-branchable-node-id]`), letting them:
 * - Branch immediately (`Rechts verzweigen`)
 * - Queue as a reading note for later (`Vormerken` / `Alt+B` / `Alt+Klick` on Branch)
 * - Quote inside the current chat (`Zitieren`)
 */
export function SelectionBranchPopover({
  onBranchSelection,
  onQueueBranchSelection,
}: SelectionBranchPopoverProps) {
  const [selection, setSelection] = useState<SelectionState | null>(null);
  const selectionRef = useRef<SelectionState | null>(null);
  selectionRef.current = selection;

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
    if (!nodeId) return null;

    const rect = range.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) return null;

    const clampedLeft = Math.max(160, Math.min(window.innerWidth - 160, rect.left + rect.width / 2));
    const top = Math.max(64, rect.top - 10);

    return {
      nodeId,
      text: rawText.slice(0, 280),
      top,
      left: clampedLeft,
    };
  }, []);

  useEffect(() => {
    const updateSelection = () => {
      setSelection(extractCurrentSelection());
    };

    const handleMouseUp = () => {
      window.setTimeout(updateSelection, 10);
    };

    const handleKeyUp = () => {
      window.setTimeout(updateSelection, 10);
    };

    const handleMouseDown = (e: MouseEvent) => {
      if (e.target instanceof Element && e.target.closest('[data-selection-popover="true"]')) {
        return;
      }
      setSelection(null);
    };

    // Shortcut Alt+B (Option+B on macOS): instantly collect highlighted text into Branch-Merkliste
    const handleKeyDown = (e: KeyboardEvent) => {
      if (!onQueueBranchSelection) return;
      if (e.altKey && !e.metaKey && !e.ctrlKey && (e.code === 'KeyB' || e.key.toLowerCase() === 'b')) {
        const current = selectionRef.current ?? extractCurrentSelection();
        if (!current) return;
        e.preventDefault();
        e.stopPropagation();
        window.getSelection()?.removeAllRanges();
        setSelection(null);
        onQueueBranchSelection(current.nodeId, current.text);
      }
    };

    document.addEventListener('mouseup', handleMouseUp);
    document.addEventListener('keyup', handleKeyUp);
    document.addEventListener('mousedown', handleMouseDown);
    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      document.removeEventListener('mouseup', handleMouseUp);
      document.removeEventListener('keyup', handleKeyUp);
      document.removeEventListener('mousedown', handleMouseDown);
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [extractCurrentSelection, onQueueBranchSelection]);

  if (!selection) return null;

  const trigger = (openSidePane: boolean) => {
    const { nodeId, text } = selection;
    window.getSelection()?.removeAllRanges();
    setSelection(null);
    onBranchSelection(nodeId, text, openSidePane);
  };

  const triggerQueue = () => {
    if (!onQueueBranchSelection) return;
    const { nodeId, text } = selection;
    window.getSelection()?.removeAllRanges();
    setSelection(null);
    onQueueBranchSelection(nodeId, text);
  };

  return (
    <div
      data-selection-popover="true"
      role="toolbar"
      aria-label="Ausgewählte Textstelle verzweigen"
      style={{
        top: `${selection.top}px`,
        left: `${selection.left}px`,
        transform: 'translate(-50%, -100%)',
      }}
      className="fixed z-50 inline-flex items-center gap-1 rounded-xl border border-slate-200 dark:border-slate-700 bg-white/98 dark:bg-[#161C29]/98 backdrop-blur-md p-1 shadow-xl"
    >
      <button
        type="button"
        onClick={(e) => {
          if (e.altKey && onQueueBranchSelection) {
            triggerQueue();
          } else {
            trigger(true);
          }
        }}
        title="Neuen Gemini-Chat als Abzweigung rechts starten (Alt+Klick zum Vormerken)"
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
          title="Für später in der Branch-Merkliste sammeln ohne den Lesefluss zu unterbrechen (Alt+B)"
          className="inline-flex items-center gap-1.5 rounded-lg bg-violet-50 dark:bg-violet-950/50 border border-violet-200/80 dark:border-violet-800/80 px-2.5 py-1.5 text-xs font-medium text-violet-700 dark:text-violet-300 hover:bg-violet-100 dark:hover:bg-violet-900/60 transition-colors whitespace-nowrap cursor-pointer"
        >
          <BookmarkPlus className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Vormerken</span>
          <kbd className="hidden sm:inline-block rounded bg-violet-100/90 dark:bg-violet-900/70 px-1 py-0.5 font-mono text-[10px] text-violet-600 dark:text-violet-300">
            Alt+B
          </kbd>
        </button>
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
  );
}

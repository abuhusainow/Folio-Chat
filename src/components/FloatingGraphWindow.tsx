import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { Maximize2, Minimize2, Network, X } from 'lucide-react';
import type { ActiveViewportMarker, BranchColorScope, Conversation } from '../types/chat';
import type { BranchColorPrefs } from '../utils/branchColors';
import type { MergeBranchOptions } from '../utils/mergeContext';
import { BranchGraph2D } from './BranchGraph2D';

interface FloatingGraphWindowProps {
  conversation: Conversation;
  branchParentId: string | null;
  viewportMarkers?: ActiveViewportMarker[];
  colorPrefs?: BranchColorPrefs;
  isStreaming?: boolean;
  onSelectNode: (nodeId: string, searchQuery?: string) => void;
  onOpenNodeAsWindow?: (nodeId: string) => void;
  onStartBranchFrom: (nodeId: string) => void;
  onSetBranchColor?: (
    nodeId: string,
    color: string | undefined,
    scope: BranchColorScope,
    persistAsDefault?: boolean,
    pairedHiddenUserId?: string
  ) => void;
  onSetMultiBranchColor?: (
    nodeIds: string[],
    color: string | null,
    persistAsDefault?: boolean
  ) => void;
  onChangeDefaultColorScope?: (scope: BranchColorScope, nodeId?: string) => void;
  onDeleteSavedColor?: (color: string) => void;
  onRenameBranch?: (nodeId: string, label: string) => void;
  onCreateMergedBranch?: (
    selectedTileIds: string[],
    prompt: string,
    options?: MergeBranchOptions
  ) => void;
  onDeleteSubtree?: (nodeId: string) => void;
  onClose: () => void;
}

/**
 * Detachable, draggable floating 2D-Baum window so users can keep an overview
 * of all branches while working in Chat or side-by-side Folio-Spalten mode.
 */
export function FloatingGraphWindow({
  conversation,
  branchParentId,
  viewportMarkers,
  colorPrefs,
  isStreaming,
  onSelectNode,
  onOpenNodeAsWindow,
  onStartBranchFrom,
  onSetBranchColor,
  onSetMultiBranchColor,
  onChangeDefaultColorScope,
  onDeleteSavedColor,
  onRenameBranch,
  onCreateMergedBranch,
  onDeleteSubtree,
  onClose,
}: FloatingGraphWindowProps) {
  const [isExpanded, setIsExpanded] = useState(false);
  const windowRef = useRef<HTMLDivElement | null>(null);

  const clampWindowPosition = (x: number, y: number) => {
    if (typeof window === 'undefined') return { x, y };
    const winWidth = windowRef.current?.offsetWidth || Math.min(520, window.innerWidth - 32);
    const winHeight = windowRef.current?.offsetHeight || Math.min(500, window.innerHeight - 104);
    const maxX = Math.max(12, window.innerWidth - winWidth - 12);
    const maxY = Math.max(56, window.innerHeight - Math.min(winHeight, window.innerHeight - 68) - 12);
    return {
      x: Math.max(12, Math.min(maxX, x)),
      y: Math.max(56, Math.min(maxY, y)),
    };
  };

  const [position, setPosition] = useState(() => {
    if (typeof window === 'undefined') return { x: 760, y: 108 };
    const estWidth = Math.min(520, window.innerWidth - 32);
    const estHeight = Math.min(500, window.innerHeight - 104);
    return {
      x: Math.max(12, Math.min(window.innerWidth - estWidth - 12, window.innerWidth - 540)),
      y: Math.max(56, Math.min(window.innerHeight - estHeight - 12, 108)),
    };
  });

  const dragOriginRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
  } | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  // Keep floating window inside viewport if browser resizes
  useEffect(() => {
    const handleResize = () => {
      setPosition((prev) => clampWindowPosition(prev.x, prev.y));
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  const handleHeaderPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || isExpanded || (e.target instanceof Element && e.target.closest('button'))) {
      return;
    }
    setIsDragging(true);
    dragOriginRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      origX: position.x,
      origY: position.y,
    };
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore if pointer capture is unavailable
    }
  };

  const handleHeaderPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const origin = dragOriginRef.current;
    if (!isDragging || !origin || origin.pointerId !== e.pointerId) return;
    const dx = e.clientX - origin.startX;
    const dy = e.clientY - origin.startY;
    setPosition(clampWindowPosition(origin.origX + dx, origin.origY + dy));
  };

  const handleHeaderPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    const origin = dragOriginRef.current;
    if (!isDragging || (origin && origin.pointerId !== e.pointerId)) return;
    setIsDragging(false);
    dragOriginRef.current = null;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore if pointer capture already released
    }
  };

  const windowStyle = isExpanded
    ? {
        top: '68px',
        left: '24px',
        right: '24px',
        bottom: '24px',
      }
    : {
        top: `${position.y}px`,
        left: `${position.x}px`,
        width: 'min(520px, calc(100vw - 32px))',
        height: 'min(500px, calc(100vh - 104px))',
      };

  return (
    <div
      ref={windowRef}
      role="dialog"
      aria-label="Separates 2D-Baum-Fenster"
      data-testid="floating-graph-window"
      style={windowStyle}
      className="fixed z-40 flex flex-col overflow-hidden rounded-xl border border-slate-300/90 dark:border-slate-700 bg-white dark:bg-[#11151E] shadow-2xl"
    >
      {/* Draggable Window Title Bar */}
      <div
        onPointerDown={handleHeaderPointerDown}
        onPointerMove={handleHeaderPointerMove}
        onPointerUp={handleHeaderPointerUp}
        onPointerCancel={handleHeaderPointerUp}
        onLostPointerCapture={handleHeaderPointerUp}
        className={`h-10 shrink-0 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-[#141821] px-3 flex items-center justify-between gap-2 select-none ${
          isExpanded ? 'cursor-default' : isDragging ? 'cursor-grabbing' : 'cursor-grab'
        }`}
      >
        <div className="flex items-center gap-2 min-w-0">
          <Network className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400 shrink-0" aria-hidden="true" />
          <span className="font-display text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
            2D-Baum (Fenster)
          </span>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => setIsExpanded((prev) => !prev)}
            title={isExpanded ? 'Fenster verkleinern' : 'Fenster vergrößern'}
            aria-label={isExpanded ? 'Fenster verkleinern' : 'Fenster vergrößern'}
            className="inline-flex h-7 w-7 items-center justify-center rounded-md text-slate-500 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100 transition-colors"
          >
            {isExpanded ? (
              <Minimize2 className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />
            )}
          </button>
          <button
            type="button"
            onClick={onClose}
            title="Schließen"
            aria-label="2D-Baum-Fenster schließen"
            className="inline-flex h-7 w-7 items-center justify-center rounded-md text-slate-500 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100 transition-colors"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Embedded Live 2D Tree Canvas */}
      <div className="flex-1 min-h-0 flex">
        <BranchGraph2D
          conversation={conversation}
          selectedNodeId={conversation.activeNodeId}
          branchParentId={branchParentId}
          viewportMarkers={viewportMarkers}
          colorPrefs={colorPrefs}
          isStreaming={isStreaming}
          onSelectNode={onSelectNode}
          onOpenNodeAsWindow={onOpenNodeAsWindow}
          onStartBranchFrom={onStartBranchFrom}
          onSetBranchColor={onSetBranchColor}
          onSetMultiBranchColor={onSetMultiBranchColor}
          onChangeDefaultColorScope={onChangeDefaultColorScope}
          onDeleteSavedColor={onDeleteSavedColor}
          onRenameBranch={onRenameBranch}
          onCreateMergedBranch={onCreateMergedBranch}
          onDeleteSubtree={onDeleteSubtree}
        />
      </div>
    </div>
  );
}

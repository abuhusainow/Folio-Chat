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
  graphBgColor?: string | null;
  isStreaming?: boolean;
  onSelectNode: (nodeId: string, searchQuery?: string) => void;
  onOpenNodeAsWindow?: (nodeId: string) => void;
  onCloseNodeWindow?: (nodeId: string) => void;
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

type ResizeDirection = 'n' | 's' | 'e' | 'w' | 'nw' | 'ne' | 'sw' | 'se';

const MIN_WINDOW_WIDTH = 340;
const MIN_WINDOW_HEIGHT = 280;
const VIEWPORT_MARGIN_X = 12;
const VIEWPORT_MIN_TOP = 56;
const VIEWPORT_MARGIN_BOTTOM = 12;

interface WindowRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

function clampWindowRect(rect: WindowRect): WindowRect {
  if (typeof window === 'undefined') return rect;
  const maxWidth = Math.max(MIN_WINDOW_WIDTH, window.innerWidth - VIEWPORT_MARGIN_X * 2);
  const maxHeight = Math.max(
    MIN_WINDOW_HEIGHT,
    window.innerHeight - VIEWPORT_MIN_TOP - VIEWPORT_MARGIN_BOTTOM
  );
  const width = Math.max(MIN_WINDOW_WIDTH, Math.min(maxWidth, rect.width));
  const height = Math.max(MIN_WINDOW_HEIGHT, Math.min(maxHeight, rect.height));
  const maxX = Math.max(VIEWPORT_MARGIN_X, window.innerWidth - width - VIEWPORT_MARGIN_X);
  const maxY = Math.max(VIEWPORT_MIN_TOP, window.innerHeight - height - VIEWPORT_MARGIN_BOTTOM);
  return {
    x: Math.max(VIEWPORT_MARGIN_X, Math.min(maxX, rect.x)),
    y: Math.max(VIEWPORT_MIN_TOP, Math.min(maxY, rect.y)),
    width,
    height,
  };
}

/**
 * Detachable, draggable, resizable floating 2D-Baum window so users can keep an overview
 * of all branches while working in Chat or side-by-side Folio-Spalten mode.
 */
export function FloatingGraphWindow({
  conversation,
  branchParentId,
  viewportMarkers,
  colorPrefs,
  graphBgColor,
  isStreaming,
  onSelectNode,
  onOpenNodeAsWindow,
  onCloseNodeWindow,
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

  const [rect, setRect] = useState<WindowRect>(() => {
    if (typeof window === 'undefined') {
      return { x: 760, y: 108, width: 520, height: 500 };
    }
    const width = Math.min(520, Math.max(MIN_WINDOW_WIDTH, window.innerWidth - 32));
    const height = Math.min(500, Math.max(MIN_WINDOW_HEIGHT, window.innerHeight - 104));
    return clampWindowRect({
      x: window.innerWidth - width - 20,
      y: 108,
      width,
      height,
    });
  });

  const dragOriginRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    origRect: WindowRect;
  } | null>(null);
  const resizeOriginRef = useRef<{
    pointerId: number;
    direction: ResizeDirection;
    startX: number;
    startY: number;
    origRect: WindowRect;
  } | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [resizingDirection, setResizingDirection] = useState<ResizeDirection | null>(null);

  // Keep floating window inside viewport if browser resizes
  useEffect(() => {
    const handleResize = () => {
      setRect((prev) => clampWindowRect(prev));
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
      origRect: rect,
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
    setRect(
      clampWindowRect({
        ...origin.origRect,
        x: origin.origRect.x + dx,
        y: origin.origRect.y + dy,
      })
    );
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

  const handleResizePointerDown = (
    direction: ResizeDirection,
    e: ReactPointerEvent<HTMLDivElement>
  ) => {
    if (e.button !== 0 || isExpanded) return;
    e.preventDefault();
    e.stopPropagation();
    setResizingDirection(direction);
    resizeOriginRef.current = {
      pointerId: e.pointerId,
      direction,
      startX: e.clientX,
      startY: e.clientY,
      origRect: rect,
    };
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore if pointer capture is unavailable
    }
  };

  const handleResizePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const origin = resizeOriginRef.current;
    if (!origin || origin.pointerId !== e.pointerId) return;
    e.stopPropagation();
    const dx = e.clientX - origin.startX;
    const dy = e.clientY - origin.startY;
    const { origRect, direction } = origin;

    const maxViewportRight =
      typeof window !== 'undefined' ? window.innerWidth - VIEWPORT_MARGIN_X : origRect.x + origRect.width + 2000;
    const maxViewportBottom =
      typeof window !== 'undefined' ? window.innerHeight - VIEWPORT_MARGIN_BOTTOM : origRect.y + origRect.height + 2000;

    let nextX = origRect.x;
    let nextY = origRect.y;
    let nextWidth = origRect.width;
    let nextHeight = origRect.height;

    if (direction.includes('e')) {
      const maxW = Math.max(MIN_WINDOW_WIDTH, maxViewportRight - origRect.x);
      nextWidth = Math.max(MIN_WINDOW_WIDTH, Math.min(maxW, origRect.width + dx));
    }
    if (direction.includes('w')) {
      const fixedRight = origRect.x + origRect.width;
      const clampedX = Math.max(
        VIEWPORT_MARGIN_X,
        Math.min(fixedRight - MIN_WINDOW_WIDTH, origRect.x + dx)
      );
      nextX = clampedX;
      nextWidth = fixedRight - clampedX;
    }
    if (direction.includes('s')) {
      const maxH = Math.max(MIN_WINDOW_HEIGHT, maxViewportBottom - origRect.y);
      nextHeight = Math.max(MIN_WINDOW_HEIGHT, Math.min(maxH, origRect.height + dy));
    }
    if (direction.includes('n')) {
      const fixedBottom = origRect.y + origRect.height;
      const clampedY = Math.max(
        VIEWPORT_MIN_TOP,
        Math.min(fixedBottom - MIN_WINDOW_HEIGHT, origRect.y + dy)
      );
      nextY = clampedY;
      nextHeight = fixedBottom - clampedY;
    }

    setRect({ x: nextX, y: nextY, width: nextWidth, height: nextHeight });
  };

  const handleResizePointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    const origin = resizeOriginRef.current;
    if (!origin || origin.pointerId !== e.pointerId) return;
    e.stopPropagation();
    setResizingDirection(null);
    resizeOriginRef.current = null;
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
        top: `${Math.round(rect.y)}px`,
        left: `${Math.round(rect.x)}px`,
        width: `${Math.round(rect.width)}px`,
        height: `${Math.round(rect.height)}px`,
      };

  const resizeHandlers = (direction: ResizeDirection) => ({
    onPointerDown: (e: ReactPointerEvent<HTMLDivElement>) => handleResizePointerDown(direction, e),
    onPointerMove: handleResizePointerMove,
    onPointerUp: handleResizePointerUp,
    onPointerCancel: handleResizePointerUp,
    onLostPointerCapture: handleResizePointerUp,
  });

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
          graphBgColor={graphBgColor}
          isStreaming={isStreaming}
          onSelectNode={onSelectNode}
          onOpenNodeAsWindow={onOpenNodeAsWindow}
          onCloseNodeWindow={onCloseNodeWindow}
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

      {/* Multi-directional Rectangle Resize Handles (4 edges + 4 corners) */}
      {!isExpanded && (
        <>
          {/* Edges */}
          <div
            {...resizeHandlers('n')}
            aria-hidden="true"
            data-testid="floating-graph-resize-n"
            className="absolute top-0 left-3 right-3 h-1.5 cursor-ns-resize z-20 touch-none"
          />
          <div
            {...resizeHandlers('s')}
            aria-hidden="true"
            data-testid="floating-graph-resize-s"
            className="absolute bottom-0 left-3 right-3 h-1.5 cursor-ns-resize z-20 touch-none"
          />
          <div
            {...resizeHandlers('w')}
            aria-hidden="true"
            data-testid="floating-graph-resize-w"
            className="absolute top-3 bottom-3 left-0 w-1.5 cursor-ew-resize z-20 touch-none"
          />
          <div
            {...resizeHandlers('e')}
            aria-hidden="true"
            data-testid="floating-graph-resize-e"
            className="absolute top-3 bottom-3 right-0 w-1.5 cursor-ew-resize z-20 touch-none"
          />

          {/* 4 Corners */}
          <div
            {...resizeHandlers('nw')}
            title="Fenstergröße anpassen"
            aria-hidden="true"
            data-testid="floating-graph-resize-nw"
            className="absolute top-0 left-0 h-3.5 w-3.5 cursor-nwse-resize z-30 touch-none"
          />
          <div
            {...resizeHandlers('ne')}
            title="Fenstergröße anpassen"
            aria-hidden="true"
            data-testid="floating-graph-resize-ne"
            className="absolute top-0 right-0 h-3.5 w-3.5 cursor-nesw-resize z-30 touch-none"
          />
          <div
            {...resizeHandlers('sw')}
            title="Fenstergröße anpassen"
            aria-hidden="true"
            data-testid="floating-graph-resize-sw"
            className="absolute bottom-0 left-0 h-3.5 w-3.5 cursor-nesw-resize z-30 touch-none"
          />
          <div
            {...resizeHandlers('se')}
            title="Fenstergröße anpassen"
            aria-hidden="true"
            data-testid="floating-graph-resize-se"
            className={`absolute bottom-0 right-0 h-4 w-4 cursor-nwse-resize z-30 touch-none flex items-end justify-end p-1 transition-opacity ${
              resizingDirection === 'se' ? 'opacity-100' : 'opacity-50 hover:opacity-100'
            }`}
          >
            <svg
              width="8"
              height="8"
              viewBox="0 0 8 8"
              fill="none"
              className="text-slate-400 dark:text-slate-500 pointer-events-none"
              aria-hidden="true"
            >
              <path
                d="M7 1L1 7M7 4.5L4.5 7"
                stroke="currentColor"
                strokeWidth="1.25"
                strokeLinecap="round"
              />
            </svg>
          </div>
        </>
      )}
    </div>
  );
}

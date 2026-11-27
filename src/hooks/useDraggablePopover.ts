import type React from 'react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

export interface PopoverPoint {
  x: number;
  y: number;
}

export interface PopoverSize {
  width: number;
  height: number;
}

export interface UseDraggablePopoverOptions {
  initialPosition: PopoverPoint;
  resetKey?: string | number;
  padding?: number;
  enabled?: boolean;
}

export interface UseDraggablePopoverResult<T extends HTMLElement = HTMLDivElement> {
  popoverRef: React.RefObject<T | null>;
  position: PopoverPoint;
  isDragging: boolean;
  style: { left: number; top: number };
  dragHandleProps: {
    onPointerDown: React.PointerEventHandler<HTMLElement>;
    onPointerMove: React.PointerEventHandler<HTMLElement>;
    onPointerUp: React.PointerEventHandler<HTMLElement>;
    onPointerCancel: React.PointerEventHandler<HTMLElement>;
    onLostPointerCapture: React.PointerEventHandler<HTMLElement>;
  };
  popoverProps: {
    onPointerDown: React.PointerEventHandler<HTMLElement>;
    onMouseDown: React.MouseEventHandler<HTMLElement>;
    onWheel: React.WheelEventHandler<HTMLElement>;
  };
  resetPosition: () => void;
}

export const DEFAULT_POPOVER_PADDING = 12;

export const INTERACTIVE_DRAG_TARGET_SELECTOR =
  'button, input, textarea, select, a, label, [data-no-drag="true"]';

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? useLayoutEffect : useEffect;

function getViewportSize(): PopoverSize {
  if (typeof window === 'undefined') {
    return { width: 0, height: 0 };
  }
  return {
    width: window.innerWidth,
    height: window.innerHeight,
  };
}

/**
 * Pure helper that clamps a popover's top-left coordinates `{ x, y }` so the
 * popover stays within the viewport with `padding` on all edges.
 * If the popover is larger than the viewport on an axis, it anchors the
 * top/left edge at `padding` so the header / drag handle stays reachable.
 */
export function clampPopoverPosition(
  pos: PopoverPoint,
  size: PopoverSize,
  viewport: PopoverSize,
  padding: number = DEFAULT_POPOVER_PADDING
): PopoverPoint {
  const pad = Math.max(0, Number.isFinite(padding) ? padding : DEFAULT_POPOVER_PADDING);
  const width = Math.max(0, Number.isFinite(size.width) ? size.width : 0);
  const height = Math.max(0, Number.isFinite(size.height) ? size.height : 0);
  const viewportWidth = Math.max(0, Number.isFinite(viewport.width) ? viewport.width : 0);
  const viewportHeight = Math.max(0, Number.isFinite(viewport.height) ? viewport.height : 0);

  const rawX = Number.isFinite(pos.x) ? pos.x : pad;
  const rawY = Number.isFinite(pos.y) ? pos.y : pad;

  const maxX = Math.max(pad, viewportWidth - width - pad);
  const maxY = Math.max(pad, viewportHeight - height - pad);

  return {
    x: Math.min(Math.max(rawX, pad), maxX),
    y: Math.min(Math.max(rawY, pad), maxY),
  };
}

/**
 * Returns `true` if the event target (or an ancestor) is an interactive control
 * or explicitly opted out of dragging via `data-no-drag="true"`.
 */
export function isInteractiveDragTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') {
    return false;
  }

  const candidate = target as {
    closest?: (selector: string) => unknown;
    parentElement?: { closest?: (selector: string) => unknown } | null;
  };

  if (typeof candidate.closest === 'function') {
    return Boolean(candidate.closest(INTERACTIVE_DRAG_TARGET_SELECTOR));
  }

  if (candidate.parentElement && typeof candidate.parentElement.closest === 'function') {
    return Boolean(candidate.parentElement.closest(INTERACTIVE_DRAG_TARGET_SELECTOR));
  }

  return false;
}

interface ActiveDragState {
  pointerId: number;
  startPointerX: number;
  startPointerY: number;
  startPosX: number;
  startPosY: number;
  size: PopoverSize;
}

export function useDraggablePopover<T extends HTMLElement = HTMLDivElement>(
  options: UseDraggablePopoverOptions
): UseDraggablePopoverResult<T> {
  const {
    initialPosition,
    resetKey,
    padding = DEFAULT_POPOVER_PADDING,
    enabled = true,
  } = options;

  const popoverRef = useRef<T | null>(null);
  const initialPositionRef = useRef<PopoverPoint>(initialPosition);
  initialPositionRef.current = initialPosition;

  const paddingRef = useRef<number>(padding);
  paddingRef.current = padding;

  const enabledRef = useRef<boolean>(enabled);
  enabledRef.current = enabled;

  const [position, setPosition] = useState<PopoverPoint>(() =>
    clampPopoverPosition(initialPosition, { width: 0, height: 0 }, getViewportSize(), padding)
  );

  const positionRef = useRef<PopoverPoint>(position);
  positionRef.current = position;

  const [isDragging, setIsDragging] = useState(false);
  const dragStateRef = useRef<ActiveDragState | null>(null);

  const measurePopoverSize = useCallback((): PopoverSize => {
    const el = popoverRef.current;
    if (!el) {
      return { width: 0, height: 0 };
    }
    const rect = el.getBoundingClientRect();
    return { width: rect.width, height: rect.height };
  }, []);

  const updateClampedPosition = useCallback(
    (targetPos: PopoverPoint) => {
      const next = clampPopoverPosition(
        targetPos,
        measurePopoverSize(),
        getViewportSize(),
        paddingRef.current
      );
      setPosition((prev) => (prev.x === next.x && prev.y === next.y ? prev : next));
    },
    [measurePopoverSize]
  );

  const reclampCurrentPosition = useCallback(() => {
    const size = measurePopoverSize();
    const viewport = getViewportSize();
    setPosition((prev) => {
      const next = clampPopoverPosition(prev, size, viewport, paddingRef.current);
      return next.x === prev.x && next.y === prev.y ? prev : next;
    });
  }, [measurePopoverSize]);

  const resetPosition = useCallback(() => {
    dragStateRef.current = null;
    setIsDragging(false);
    updateClampedPosition(initialPositionRef.current);
  }, [updateClampedPosition]);

  // Measure and clamp initial position on mount and whenever `resetKey` changes.
  useIsomorphicLayoutEffect(() => {
    dragStateRef.current = null;
    setIsDragging(false);
    updateClampedPosition(initialPositionRef.current);
  }, [resetKey, updateClampedPosition]);

  // Re-clamp current position if `padding` changes.
  useIsomorphicLayoutEffect(() => {
    reclampCurrentPosition();
  }, [padding, reclampCurrentPosition]);

  // Cancel active drag if dragging is disabled mid-gesture.
  useEffect(() => {
    if (!enabled && dragStateRef.current) {
      dragStateRef.current = null;
      setIsDragging(false);
    }
  }, [enabled]);

  // Keep popover inside viewport whenever its own size or window size changes.
  useIsomorphicLayoutEffect(() => {
    const el = popoverRef.current;
    let resizeObserver: ResizeObserver | null = null;

    if (el && typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => {
        reclampCurrentPosition();
      });
      resizeObserver.observe(el);
    }

    if (typeof window !== 'undefined') {
      window.addEventListener('resize', reclampCurrentPosition);
    }

    return () => {
      resizeObserver?.disconnect();
      if (typeof window !== 'undefined') {
        window.removeEventListener('resize', reclampCurrentPosition);
      }
    };
  }, [resetKey, reclampCurrentPosition]);

  const applyDragMove = useCallback(
    (clientX: number, clientY: number) => {
      const drag = dragStateRef.current;
      if (!drag) return;

      const rawPos: PopoverPoint = {
        x: drag.startPosX + (clientX - drag.startPointerX),
        y: drag.startPosY + (clientY - drag.startPointerY),
      };

      const measured = measurePopoverSize();
      const size = measured.width > 0 || measured.height > 0 ? measured : drag.size;
      const next = clampPopoverPosition(rawPos, size, getViewportSize(), paddingRef.current);

      setPosition((prev) => (prev.x === next.x && prev.y === next.y ? prev : next));
    },
    [measurePopoverSize]
  );

  // Fallback window listeners while dragging so lost capture, failed setPointerCapture,
  // window blur, or handle unmount never leave `isDragging` stuck true.
  useEffect(() => {
    if (!isDragging || typeof window === 'undefined') return;

    const handleWindowPointerMove = (e: PointerEvent) => {
      const drag = dragStateRef.current;
      if (!drag || drag.pointerId !== e.pointerId) return;
      applyDragMove(e.clientX, e.clientY);
    };

    const handleWindowPointerEnd = (e: PointerEvent) => {
      const drag = dragStateRef.current;
      if (!drag || drag.pointerId !== e.pointerId) return;
      dragStateRef.current = null;
      setIsDragging(false);
    };

    const handleWindowBlur = () => {
      if (!dragStateRef.current) return;
      dragStateRef.current = null;
      setIsDragging(false);
    };

    window.addEventListener('pointermove', handleWindowPointerMove);
    window.addEventListener('pointerup', handleWindowPointerEnd);
    window.addEventListener('pointercancel', handleWindowPointerEnd);
    window.addEventListener('blur', handleWindowBlur);

    return () => {
      window.removeEventListener('pointermove', handleWindowPointerMove);
      window.removeEventListener('pointerup', handleWindowPointerEnd);
      window.removeEventListener('pointercancel', handleWindowPointerEnd);
      window.removeEventListener('blur', handleWindowBlur);
    };
  }, [isDragging, applyDragMove]);

  const onPointerDown = useCallback<React.PointerEventHandler<HTMLElement>>(
    (e) => {
      if (!enabledRef.current) return;
      if (e.button !== 0 || e.isPrimary === false) return;
      if (dragStateRef.current) return;
      if (isInteractiveDragTarget(e.target)) return;

      e.stopPropagation();
      e.preventDefault();

      if (typeof e.currentTarget.setPointerCapture === 'function') {
        try {
          e.currentTarget.setPointerCapture(e.pointerId);
        } catch {
          // Ignore capture errors for synthetic or detached pointer events;
          // window-level listeners while `isDragging` handle the fallback.
        }
      }

      dragStateRef.current = {
        pointerId: e.pointerId,
        startPointerX: e.clientX,
        startPointerY: e.clientY,
        startPosX: positionRef.current.x,
        startPosY: positionRef.current.y,
        size: measurePopoverSize(),
      };
      setIsDragging(true);
    },
    [measurePopoverSize]
  );

  const onPointerMove = useCallback<React.PointerEventHandler<HTMLElement>>(
    (e) => {
      const drag = dragStateRef.current;
      if (!drag || drag.pointerId !== e.pointerId) return;

      e.stopPropagation();
      applyDragMove(e.clientX, e.clientY);
    },
    [applyDragMove]
  );

  const finishDrag = useCallback<React.PointerEventHandler<HTMLElement>>((e) => {
    const drag = dragStateRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;

    e.stopPropagation();

    if (
      typeof e.currentTarget.hasPointerCapture === 'function' &&
      typeof e.currentTarget.releasePointerCapture === 'function'
    ) {
      try {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
      } catch {
        // Ignore release errors if capture was already lost.
      }
    }

    dragStateRef.current = null;
    setIsDragging(false);
  }, []);

  const dragHandleProps = useMemo(
    () => ({
      onPointerDown,
      onPointerMove,
      onPointerUp: finishDrag,
      onPointerCancel: finishDrag,
      onLostPointerCapture: finishDrag,
    }),
    [onPointerDown, onPointerMove, finishDrag]
  );

  const popoverProps = useMemo(
    () => ({
      onPointerDown: ((e) => {
        e.stopPropagation();
      }) as React.PointerEventHandler<HTMLElement>,
      onMouseDown: ((e) => {
        e.stopPropagation();
      }) as React.MouseEventHandler<HTMLElement>,
      onWheel: ((e) => {
        e.stopPropagation();
      }) as React.WheelEventHandler<HTMLElement>,
    }),
    []
  );

  const style = useMemo(
    () => ({ left: position.x, top: position.y }),
    [position.x, position.y]
  );

  return {
    popoverRef,
    position,
    isDragging,
    style,
    dragHandleProps,
    popoverProps,
    resetPosition,
  };
}

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  clampPopoverPosition,
  DEFAULT_POPOVER_PADDING,
  INTERACTIVE_DRAG_TARGET_SELECTOR,
  isInteractiveDragTarget,
} from './useDraggablePopover';

describe('clampPopoverPosition', () => {
  const viewport = { width: 1200, height: 800 };
  const popoverSize = { width: 320, height: 240 };

  it('keeps positions unchanged when fully inside viewport with default padding', () => {
    const pos = { x: 200, y: 150 };
    assert.deepEqual(clampPopoverPosition(pos, popoverSize, viewport), { x: 200, y: 150 });
  });

  it('clamps all 4 viewport edges using default padding (12px)', () => {
    const pad = DEFAULT_POPOVER_PADDING;
    assert.equal(pad, 12);

    // Left edge
    assert.deepEqual(clampPopoverPosition({ x: -50, y: 200 }, popoverSize, viewport), {
      x: 12,
      y: 200,
    });

    // Right edge: 1200 - 320 - 12 = 868
    assert.deepEqual(clampPopoverPosition({ x: 1100, y: 200 }, popoverSize, viewport), {
      x: 868,
      y: 200,
    });

    // Top edge
    assert.deepEqual(clampPopoverPosition({ x: 200, y: -30 }, popoverSize, viewport), {
      x: 200,
      y: 12,
    });

    // Bottom edge: 800 - 240 - 12 = 548
    assert.deepEqual(clampPopoverPosition({ x: 200, y: 760 }, popoverSize, viewport), {
      x: 200,
      y: 548,
    });

    // Bottom-right corner simultaneously
    assert.deepEqual(clampPopoverPosition({ x: 2000, y: 2000 }, popoverSize, viewport), {
      x: 868,
      y: 548,
    });
  });

  it('anchors top/left to padding when popover is larger than viewport', () => {
    const tinyViewport = { width: 300, height: 200 };
    const largePopover = { width: 420, height: 360 };

    assert.deepEqual(clampPopoverPosition({ x: 150, y: 120 }, largePopover, tinyViewport, 12), {
      x: 12,
      y: 12,
    });

    assert.deepEqual(clampPopoverPosition({ x: -100, y: -100 }, largePopover, tinyViewport, 16), {
      x: 16,
      y: 16,
    });
  });

  it('supports zero, custom, and negative padding values', () => {
    // Zero padding
    assert.deepEqual(clampPopoverPosition({ x: -10, y: 900 }, popoverSize, viewport, 0), {
      x: 0,
      y: 560,
    });

    // Custom padding (24px)
    assert.deepEqual(clampPopoverPosition({ x: 10, y: 700 }, popoverSize, viewport, 24), {
      x: 24,
      y: 536,
    });

    // Negative padding treated as 0
    assert.deepEqual(clampPopoverPosition({ x: -15, y: 900 }, popoverSize, viewport, -20), {
      x: 0,
      y: 560,
    });
  });

  it('re-clamps upward when popover height grows (e.g. main -> palette view or added entries)', () => {
    // Starts near bottom in compact view (height 220): maxY = 800 - 220 - 12 = 568
    const compactPos = clampPopoverPosition(
      { x: 400, y: 550 },
      { width: 280, height: 220 },
      viewport,
      12
    );
    assert.deepEqual(compactPos, { x: 400, y: 550 });

    // Expands to taller view (height 440): maxY = 800 - 440 - 12 = 348
    const expandedPos = clampPopoverPosition(
      compactPos,
      { width: 280, height: 440 },
      viewport,
      12
    );
    assert.deepEqual(expandedPos, { x: 400, y: 348 });
  });

  it('handles non-finite coordinates gracefully', () => {
    assert.deepEqual(
      clampPopoverPosition({ x: Number.NaN, y: Number.POSITIVE_INFINITY }, popoverSize, viewport, 12),
      { x: 12, y: 12 }
    );
  });
});

describe('isInteractiveDragTarget', () => {
  function createMockElement(matchedTags: string[]): EventTarget {
    const mock = {
      closest(selector: string) {
        assert.equal(selector, INTERACTIVE_DRAG_TARGET_SELECTOR);
        const tokens = selector.split(',').map((s) => s.trim());
        const hit = matchedTags.some((tag) => tokens.includes(tag));
        return hit ? mock : null;
      },
    };
    return mock as unknown as EventTarget;
  }

  it('returns false for null or non-element targets', () => {
    assert.equal(isInteractiveDragTarget(null), false);
    assert.equal(isInteractiveDragTarget({} as EventTarget), false);
  });

  it('returns true for interactive elements and [data-no-drag="true"]', () => {
    const interactiveSelectors = [
      'button',
      'input',
      'textarea',
      'select',
      'a',
      'label',
      '[data-no-drag="true"]',
    ];

    for (const sel of interactiveSelectors) {
      assert.equal(
        isInteractiveDragTarget(createMockElement([sel])),
        true,
        `Expected ${sel} to be treated as an interactive non-drag target`
      );
    }
  });

  it('returns false for non-interactive header elements', () => {
    assert.equal(isInteractiveDragTarget(createMockElement(['div', 'span'])), false);
  });

  it('checks parentElement.closest when target is a text node without .closest', () => {
    const textInsideButton = {
      parentElement: createMockElement(['button']),
    } as unknown as EventTarget;
    assert.equal(isInteractiveDragTarget(textInsideButton), true);

    const textInsideHeader = {
      parentElement: createMockElement(['span']),
    } as unknown as EventTarget;
    assert.equal(isInteractiveDragTarget(textInsideHeader), false);
  });
});


// ---------------------------------------------------------------------------
// Phase 2 expansion: GRAPH-6 clamping edge cases + hook wiring invariants
// ---------------------------------------------------------------------------
import React from 'react';
import { renderToString } from 'react-dom/server';
import { useDraggablePopover, type UseDraggablePopoverResult } from './useDraggablePopover';

describe('GRAPH-6: clampPopoverPosition non-finite / zero / negative inputs', () => {
  const vp = { width: 1000, height: 700 };

  it('treats non-finite size as zero and negative size as zero', () => {
    assert.deepEqual(
      clampPopoverPosition({ x: 5000, y: 5000 }, { width: Number.NaN, height: Number.POSITIVE_INFINITY }, vp, 12),
      { x: 988, y: 688 }
    );
    assert.deepEqual(
      clampPopoverPosition({ x: 5000, y: 5000 }, { width: -300, height: -300 }, vp, 12),
      { x: 988, y: 688 }
    );
  });

  it('treats non-finite / negative viewport as zero-size -> anchors at padding', () => {
    for (const badVp of [
      { width: Number.NaN, height: Number.NaN },
      { width: Number.POSITIVE_INFINITY, height: Number.NEGATIVE_INFINITY },
      { width: -100, height: -100 },
      { width: 0, height: 0 },
    ]) {
      assert.deepEqual(clampPopoverPosition({ x: 400, y: 300 }, { width: 100, height: 100 }, badVp, 12), { x: 12, y: 12 });
    }
  });

  it('falls back to default padding when padding is NaN / Infinity', () => {
    assert.deepEqual(clampPopoverPosition({ x: -5, y: -5 }, { width: 100, height: 100 }, vp, Number.NaN), { x: 12, y: 12 });
    // Infinity is not finite -> default padding too
    assert.deepEqual(
      clampPopoverPosition({ x: -5, y: -5 }, { width: 100, height: 100 }, vp, Number.POSITIVE_INFINITY),
      { x: 12, y: 12 }
    );
  });

  it('non-finite x/y individually fall back to padding while the other axis is preserved', () => {
    assert.deepEqual(clampPopoverPosition({ x: Number.NaN, y: 300 }, { width: 100, height: 100 }, vp, 12), { x: 12, y: 300 });
    assert.deepEqual(clampPopoverPosition({ x: 300, y: Number.NEGATIVE_INFINITY }, { width: 100, height: 100 }, vp, 12), { x: 300, y: 12 });
  });

  it('popover exactly filling the viewport minus padding stays put; 1px larger anchors to padding', () => {
    // width 976 + 2*12 = 1000
    assert.deepEqual(clampPopoverPosition({ x: 12, y: 12 }, { width: 976, height: 676 }, vp, 12), { x: 12, y: 12 });
    assert.deepEqual(clampPopoverPosition({ x: 500, y: 500 }, { width: 977, height: 677 }, vp, 12), { x: 12, y: 12 });
  });

  it('never returns a coordinate below padding or a non-finite number, over a sweep of inputs', () => {
    const vals = [-1e9, -1, 0, 1, 11.9, 12, 500, 1e9, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY];
    for (const x of vals) {
      for (const y of vals) {
        for (const w of [0, 50, 2000, Number.NaN]) {
          const r = clampPopoverPosition({ x, y }, { width: w, height: w }, vp, 12);
          assert.ok(Number.isFinite(r.x) && Number.isFinite(r.y));
          assert.ok(r.x >= 12 && r.y >= 12);
        }
      }
    }
  });

  it('is idempotent', () => {
    const once = clampPopoverPosition({ x: 5000, y: -5000 }, { width: 300, height: 300 }, vp, 12);
    assert.deepEqual(clampPopoverPosition(once, { width: 300, height: 300 }, vp, 12), once);
  });
});

describe('GRAPH-6: isInteractiveDragTarget extra cases', () => {
  it('returns false when parentElement is null / lacks closest', () => {
    assert.equal(isInteractiveDragTarget({ parentElement: null } as unknown as EventTarget), false);
    assert.equal(isInteractiveDragTarget({ parentElement: {} } as unknown as EventTarget), false);
  });

  it('returns false for primitives', () => {
    assert.equal(isInteractiveDragTarget('button' as unknown as EventTarget), false);
  });
});

describe('GRAPH-6: useDraggablePopover hook wiring (server render)', () => {
  function capture(opts: Parameters<typeof useDraggablePopover>[0]): UseDraggablePopoverResult {
    let result!: UseDraggablePopoverResult;
    function Harness() {
      result = useDraggablePopover(opts);
      return null;
    }
    renderToString(React.createElement(Harness));
    return result;
  }

  it('exposes pointer capture-loss handlers on dragHandleProps', () => {
    const r = capture({ initialPosition: { x: 40, y: 50 } });
    assert.equal(typeof r.dragHandleProps.onPointerDown, 'function');
    assert.equal(typeof r.dragHandleProps.onPointerMove, 'function');
    assert.equal(typeof r.dragHandleProps.onPointerUp, 'function');
    assert.equal(typeof r.dragHandleProps.onPointerCancel, 'function');
    assert.equal(typeof (r.dragHandleProps as Record<string, unknown>).onLostPointerCapture, 'function');
    assert.equal(
      (r.dragHandleProps as Record<string, unknown>).onLostPointerCapture,
      r.dragHandleProps.onPointerUp,
      'lost capture must share the same finish-drag handler'
    );
  });

  it('starts not dragging with a finite, padded initial position (SSR: zero viewport anchors to padding)', () => {
    const r = capture({ initialPosition: { x: Number.NaN, y: -20 }, padding: 8 });
    assert.equal(r.isDragging, false);
    assert.deepEqual(r.position, { x: 8, y: 8 });
    assert.deepEqual(r.style, { left: 8, top: 8 });
  });

  it('popoverProps stop propagation of pointerdown / mousedown / wheel', () => {
    const r = capture({ initialPosition: { x: 0, y: 0 } });
    let stops = 0;
    const ev = { stopPropagation: () => void stops++ } as never;
    r.popoverProps.onPointerDown(ev);
    r.popoverProps.onMouseDown(ev);
    r.popoverProps.onWheel(ev);
    assert.equal(stops, 3);
  });

  it('onPointerDown ignores non-primary buttons, secondary pointers and disabled hook', () => {
    const mkEvent = (over: Record<string, unknown> = {}) => {
      const calls = { stop: 0, prevent: 0, capture: 0 };
      const ev = {
        button: 0,
        isPrimary: true,
        pointerId: 1,
        clientX: 10,
        clientY: 10,
        target: { closest: () => null },
        currentTarget: { setPointerCapture: () => void calls.capture++ },
        stopPropagation: () => void calls.stop++,
        preventDefault: () => void calls.prevent++,
        ...over,
      };
      return { ev: ev as never, calls };
    };

    const enabled = capture({ initialPosition: { x: 0, y: 0 } });
    const right = mkEvent({ button: 2 });
    enabled.dragHandleProps.onPointerDown(right.ev);
    assert.deepEqual(right.calls, { stop: 0, prevent: 0, capture: 0 });

    const secondary = mkEvent({ isPrimary: false });
    enabled.dragHandleProps.onPointerDown(secondary.ev);
    assert.deepEqual(secondary.calls, { stop: 0, prevent: 0, capture: 0 });

    const interactive = mkEvent({ target: { closest: () => ({}) } });
    enabled.dragHandleProps.onPointerDown(interactive.ev);
    assert.deepEqual(interactive.calls, { stop: 0, prevent: 0, capture: 0 });

    const disabled = capture({ initialPosition: { x: 0, y: 0 }, enabled: false });
    const left = mkEvent();
    disabled.dragHandleProps.onPointerDown(left.ev);
    assert.deepEqual(left.calls, { stop: 0, prevent: 0, capture: 0 });
  });

  it('finish/move handlers are no-ops (no stopPropagation) when no drag is active', () => {
    const r = capture({ initialPosition: { x: 0, y: 0 } });
    let stops = 0;
    const ev = { pointerId: 1, stopPropagation: () => void stops++, currentTarget: {} } as never;
    r.dragHandleProps.onPointerMove(ev);
    r.dragHandleProps.onPointerUp(ev);
    r.dragHandleProps.onPointerCancel(ev);
    (r.dragHandleProps as Record<string, (e: never) => void>).onLostPointerCapture(ev);
    assert.equal(stops, 0);
  });
});

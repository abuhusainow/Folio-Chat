import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { computePortalClipInset, computePortalGeometry } from './portalGeometry';

describe('computePortalGeometry & computePortalClipInset', () => {
  it('returns hidden geometry when rect is null, too small, or non-finite', () => {
    const vp = { width: 1280, height: 800 };
    assert.equal(computePortalGeometry(null, null, vp).visible, false);
    assert.equal(computePortalGeometry(undefined, null, vp).visible, false);
    assert.equal(
      computePortalGeometry({ left: 10, top: 10, width: 4, height: 200 }, null, vp).visible,
      false
    );
    assert.equal(
      computePortalGeometry({ left: Number.NaN, top: 10, width: 400, height: 200 }, null, vp).visible,
      false
    );
    assert.equal(
      computePortalGeometry({ left: 10, top: 10, width: 400, height: 200 }, null, {
        width: 0,
        height: 800,
      }).visible,
      false
    );
  });

  it('computes zero clipInset when rect is fully inside clipRect and viewport', () => {
    const geom = computePortalGeometry(
      { left: 120, top: 140, width: 700, height: 500 },
      { left: 80, top: 60, right: 1200, bottom: 760 },
      { width: 1280, height: 800 }
    );
    assert.equal(geom.visible, true);
    assert.equal(geom.clipLeft, 120);
    assert.equal(geom.clipTop, 140);
    assert.equal(geom.clipWidth, 700);
    assert.equal(geom.clipHeight, 500);
    const placement = computePortalClipInset(geom);
    assert.equal(placement.absLeft, 120);
    assert.equal(placement.absTop, 140);
    assert.deepEqual(placement.clipInset, { top: 0, right: 0, bottom: 0, left: 0 });
  });

  it('computes accurate clipInset when scrolled partially behind header and composer', () => {
    const geom = computePortalGeometry(
      { left: 100, top: 20, width: 600, height: 800 },
      { left: 150, top: 80, right: 650, bottom: 700 },
      { width: 1280, height: 800 }
    );
    assert.equal(geom.visible, true);
    assert.equal(geom.clipLeft, 150);
    assert.equal(geom.clipTop, 80);
    assert.equal(geom.clipWidth, 500);
    assert.equal(geom.clipHeight, 620);
    assert.equal(geom.iframeLeft, -50);
    assert.equal(geom.iframeTop, -60);
    const placement = computePortalClipInset(geom);
    assert.equal(placement.absLeft, 100);
    assert.equal(placement.absTop, 20);
    assert.deepEqual(placement.clipInset, {
      top: 60,
      right: 50,
      bottom: 120,
      left: 50,
    });
  });

  it('applies overlayOffset and clips against host viewport bounds', () => {
    const geom = computePortalGeometry(
      { left: 50, top: -30, width: 500, height: 400 },
      null,
      { width: 520, height: 350 },
      { left: 20, top: 10 }
    );
    // absLeft = 70, absTop = -20, absRight = 570, absBottom = 380
    // clipped to [0..520, 0..350] -> [70..520, 0..350]
    assert.equal(geom.visible, true);
    assert.equal(geom.clipLeft, 70);
    assert.equal(geom.clipTop, 0);
    assert.equal(geom.clipWidth, 450);
    assert.equal(geom.clipHeight, 350);
    const placement = computePortalClipInset(geom);
    assert.equal(placement.absLeft, 70);
    assert.equal(placement.absTop, -20);
    assert.deepEqual(placement.clipInset, {
      top: 20,
      right: 50,
      bottom: 30,
      left: 0,
    });
  });

  it('returns hidden when scrolled completely outside clipRect or viewport', () => {
    const geom = computePortalGeometry(
      { left: 100, top: 900, width: 600, height: 400 },
      { left: 0, top: 60, right: 1200, bottom: 720 },
      { width: 1280, height: 800 }
    );
    assert.equal(geom.visible, false);
    const placement = computePortalClipInset(geom);
    assert.deepEqual(placement.clipInset, { top: 0, right: 0, bottom: 0, left: 0 });
  });
});


describe('GRAPH-12: non-finite guards & boundary invariants', () => {
  const vp = { width: 1280, height: 800 };
  const rect = { left: 100, top: 100, width: 400, height: 300 };
  const HIDDEN_INSET = { top: 0, right: 0, bottom: 0, left: 0 };

  it('hides when viewport has NaN / Infinity / negative dimensions', () => {
    for (const bad of [
      { width: Number.NaN, height: 800 },
      { width: 1280, height: Number.NaN },
      { width: Number.POSITIVE_INFINITY, height: 800 },
      { width: 1280, height: Number.POSITIVE_INFINITY },
      { width: -10, height: 800 },
      { width: 1280, height: 0 },
    ]) {
      assert.equal(computePortalGeometry(rect, null, bad).visible, false, JSON.stringify(bad));
    }
  });

  it('hides when overlayOffset is non-finite', () => {
    for (const off of [
      { left: Number.NaN, top: 0 },
      { left: 0, top: Number.NaN },
      { left: Number.POSITIVE_INFINITY, top: 0 },
      { left: 0, top: Number.NEGATIVE_INFINITY },
    ]) {
      assert.equal(computePortalGeometry(rect, null, vp, off).visible, false);
    }
  });

  it('hides when clipRect contains non-finite edges', () => {
    const ok = { left: 0, top: 0, right: 1280, bottom: 800 };
    for (const key of ['left', 'top', 'right', 'bottom'] as const) {
      for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
        const clip = { ...ok, [key]: bad };
        const geom = computePortalGeometry(rect, clip, vp);
        assert.equal(geom.visible, false, `${key}=${bad}`);
        assert.deepEqual(computePortalClipInset(geom).clipInset, HIDDEN_INSET);
      }
    }
  });

  it('hides when rect has Infinity dimensions', () => {
    assert.equal(computePortalGeometry({ ...rect, width: Number.POSITIVE_INFINITY }, null, vp).visible, false);
    assert.equal(computePortalGeometry({ ...rect, top: Number.NEGATIVE_INFINITY }, null, vp).visible, false);
  });

  it('never returns NaN/Infinity fields for any malformed input', () => {
    const bads = [Number.NaN, Number.POSITIVE_INFINITY, -1, 0];
    for (const b of bads) {
      const geoms = [
        computePortalGeometry(rect, null, { width: b, height: b }),
        computePortalGeometry(rect, null, vp, { left: b, top: b }),
        computePortalGeometry(rect, { left: b, top: b, right: b, bottom: b }, vp),
      ];
      for (const g of geoms) {
        for (const v of Object.values(g)) {
          if (typeof v === 'number') assert.ok(Number.isFinite(v));
        }
        const p = computePortalClipInset(g);
        assert.ok(Number.isFinite(p.absLeft) && Number.isFinite(p.absTop));
        for (const v of Object.values(p.clipInset)) assert.ok(Number.isFinite(v) && v >= 0);
      }
    }
  });

  it('computePortalClipInset returns zeroed placement for non-finite or negative geometry', () => {
    const base = {
      visible: true,
      clipLeft: 10,
      clipTop: 10,
      clipWidth: 100,
      clipHeight: 100,
      iframeLeft: 0,
      iframeTop: 0,
      iframeWidth: 100,
      iframeHeight: 100,
    };
    for (const key of Object.keys(base).filter((k) => k !== 'visible')) {
      const nan = computePortalClipInset({ ...base, [key]: Number.NaN });
      assert.deepEqual(nan, { absLeft: 0, absTop: 0, clipInset: HIDDEN_INSET }, `NaN ${key}`);
      const inf = computePortalClipInset({ ...base, [key]: Number.POSITIVE_INFINITY });
      assert.deepEqual(inf, { absLeft: 0, absTop: 0, clipInset: HIDDEN_INSET }, `Inf ${key}`);
    }
    for (const key of ['clipWidth', 'clipHeight', 'iframeWidth', 'iframeHeight']) {
      const neg = computePortalClipInset({ ...base, [key]: -5 });
      assert.deepEqual(neg.clipInset, HIDDEN_INSET, `negative ${key}`);
    }
    // sanity: valid geometry untouched
    assert.deepEqual(computePortalClipInset(base).clipInset, HIDDEN_INSET);
    assert.equal(computePortalClipInset(base).absLeft, 10);
  });

  it('8px visibility boundary: exactly 8 is visible, below 8 is hidden', () => {
    assert.equal(computePortalGeometry({ left: 10, top: 10, width: 8, height: 8 }, null, vp).visible, true);
    assert.equal(computePortalGeometry({ left: 10, top: 10, width: 7.99, height: 100 }, null, vp).visible, false);
    assert.equal(computePortalGeometry({ left: 10, top: 10, width: 100, height: 7.99 }, null, vp).visible, false);
  });

  it('hides when the clipped intersection is under 8px even if rect is large', () => {
    // Only 7px of the rect remain horizontally inside the viewport
    assert.equal(computePortalGeometry({ left: 1273, top: 10, width: 400, height: 200 }, null, vp).visible, false);
    // Exactly 8px remains -> visible
    const g = computePortalGeometry({ left: 1272, top: 10, width: 400, height: 200 }, null, vp);
    assert.equal(g.visible, true);
    assert.equal(g.clipWidth, 8);
    // Only 7px remain vertically inside clipRect
    assert.equal(
      computePortalGeometry(rect, { left: 0, top: 0, right: 1280, bottom: 107 }, vp).visible,
      false
    );
  });

  it('inverted clipRect (right < left or bottom < top) hides the portal', () => {
    assert.equal(computePortalGeometry(rect, { left: 600, top: 0, right: 200, bottom: 800 }, vp).visible, false);
    assert.equal(computePortalGeometry(rect, { left: 0, top: 600, right: 1280, bottom: 200 }, vp).visible, false);
  });

  it('negative overlayOffset shifts the rect and still clamps to viewport origin', () => {
    const g = computePortalGeometry({ left: 30, top: 30, width: 200, height: 200 }, null, vp, { left: -50, top: -50 });
    // abs = (-20,-20) .. (180,180) -> clipped to (0,0)..(180,180)
    assert.equal(g.visible, true);
    assert.equal(g.clipLeft, 0);
    assert.equal(g.clipTop, 0);
    assert.equal(g.clipWidth, 180);
    assert.equal(g.iframeLeft, -20);
    const p = computePortalClipInset(g);
    assert.equal(p.absLeft, -20);
    assert.deepEqual(p.clipInset, { top: 20, right: 0, bottom: 0, left: 20 });
  });

  it('subpixel rect keeps inset + clip width == iframe width (rounding invariant)', () => {
    const rects = [
      { left: 10.337, top: 20.119, width: 333.333, height: 222.222 },
      { left: -45.678, top: -12.345, width: 500.5, height: 400.25 },
      { left: 1000.999, top: 700.001, width: 600.7, height: 300.3 },
    ];
    for (const r of rects) {
      const g = computePortalGeometry(r, { left: 20.5, top: 30.5, right: 1200.25, bottom: 760.75 }, vp);
      if (!g.visible) continue;
      const p = computePortalClipInset(g);
      const { left, right, top, bottom } = p.clipInset;
      assert.ok(Math.abs(left + g.clipWidth + right - g.iframeWidth) < 0.02, 'horizontal invariant');
      assert.ok(Math.abs(top + g.clipHeight + bottom - g.iframeHeight) < 0.02, 'vertical invariant');
      for (const v of [left, right, top, bottom]) assert.ok(v >= 0);
    }
  });

  it('clipRect larger than viewport is bounded by the viewport', () => {
    const g = computePortalGeometry(
      { left: 0, top: 0, width: 2000, height: 2000 },
      { left: -500, top: -500, right: 5000, bottom: 5000 },
      vp
    );
    assert.equal(g.visible, true);
    assert.equal(g.clipLeft, 0);
    assert.equal(g.clipTop, 0);
    assert.equal(g.clipWidth, 1280);
    assert.equal(g.clipHeight, 800);
  });
});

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

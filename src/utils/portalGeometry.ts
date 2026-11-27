export interface PortalViewportRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface PortalClipRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface PortalClipInset {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface ComputedPortalGeometry {
  visible: boolean;
  clipLeft: number;
  clipTop: number;
  clipWidth: number;
  clipHeight: number;
  iframeLeft: number;
  iframeTop: number;
  iframeWidth: number;
  iframeHeight: number;
}

export interface ElevatedPortalPlacement {
  absLeft: number;
  absTop: number;
  clipInset: PortalClipInset;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/**
 * Derives viewport-absolute coordinates and `clip-path: inset(...)` distances
 * from `ComputedPortalGeometry` for in-place `position: fixed` elevation of a
 * live `<web-preview>` iframe without reparenting it in the DOM.
 */
export function computePortalClipInset(geom: ComputedPortalGeometry): ElevatedPortalPlacement {
  if (
    !geom.visible ||
    !Number.isFinite(geom.clipLeft) ||
    !Number.isFinite(geom.clipTop) ||
    !Number.isFinite(geom.clipWidth) ||
    !Number.isFinite(geom.clipHeight) ||
    !Number.isFinite(geom.iframeLeft) ||
    !Number.isFinite(geom.iframeTop) ||
    !Number.isFinite(geom.iframeWidth) ||
    !Number.isFinite(geom.iframeHeight) ||
    geom.clipWidth < 0 ||
    geom.clipHeight < 0 ||
    geom.iframeWidth < 0 ||
    geom.iframeHeight < 0
  ) {
    return {
      absLeft: 0,
      absTop: 0,
      clipInset: { top: 0, right: 0, bottom: 0, left: 0 },
    };
  }
  const absLeft = round2(geom.clipLeft + geom.iframeLeft);
  const absTop = round2(geom.clipTop + geom.iframeTop);
  const top = Math.max(0, round2(-geom.iframeTop));
  const left = Math.max(0, round2(-geom.iframeLeft));
  const right = Math.max(0, round2(geom.iframeWidth - left - geom.clipWidth));
  const bottom = Math.max(0, round2(geom.iframeHeight - top - geom.clipHeight));
  return {
    absLeft,
    absTop,
    clipInset: { top, right, bottom, left },
  };
}

/**
 * Computes the clipped outer box and inner offset so a live
 * `https://gemini.google.com` `<web-preview>` iframe elevated in-place sits
 * pixel-perfectly inside a Folio Chat `InteractiveAppCard` preview slot without
 * ever bleeding over headers, sidebars, or composers during scrolling.
 */
export function computePortalGeometry(
  rect: PortalViewportRect | null | undefined,
  clipRect: PortalClipRect | null | undefined,
  viewport: { width: number; height: number },
  overlayOffset: { left: number; top: number } = { left: 0, top: 0 }
): ComputedPortalGeometry {
  const hidden: ComputedPortalGeometry = {
    visible: false,
    clipLeft: 0,
    clipTop: 0,
    clipWidth: 0,
    clipHeight: 0,
    iframeLeft: 0,
    iframeTop: 0,
    iframeWidth: 0,
    iframeHeight: 0,
  };

  if (
    !rect ||
    !viewport ||
    !overlayOffset ||
    !Number.isFinite(rect.left) ||
    !Number.isFinite(rect.top) ||
    !Number.isFinite(rect.width) ||
    !Number.isFinite(rect.height) ||
    !Number.isFinite(viewport.width) ||
    !Number.isFinite(viewport.height) ||
    !Number.isFinite(overlayOffset.left) ||
    !Number.isFinite(overlayOffset.top) ||
    rect.width < 8 ||
    rect.height < 8 ||
    viewport.width <= 0 ||
    viewport.height <= 0
  ) {
    return hidden;
  }

  if (
    clipRect &&
    (!Number.isFinite(clipRect.left) ||
      !Number.isFinite(clipRect.top) ||
      !Number.isFinite(clipRect.right) ||
      !Number.isFinite(clipRect.bottom))
  ) {
    return hidden;
  }

  const absLeft = rect.left + overlayOffset.left;
  const absTop = rect.top + overlayOffset.top;
  const absRight = absLeft + rect.width;
  const absBottom = absTop + rect.height;

  const boundLeft = clipRect ? Math.max(0, clipRect.left + overlayOffset.left) : 0;
  const boundTop = clipRect ? Math.max(0, clipRect.top + overlayOffset.top) : 0;
  const boundRight = clipRect
    ? Math.min(viewport.width, clipRect.right + overlayOffset.left)
    : viewport.width;
  const boundBottom = clipRect
    ? Math.min(viewport.height, clipRect.bottom + overlayOffset.top)
    : viewport.height;

  const clipLeft = Math.max(boundLeft, absLeft);
  const clipTop = Math.max(boundTop, absTop);
  const clipRight = Math.min(boundRight, absRight);
  const clipBottom = Math.min(boundBottom, absBottom);

  const clipWidth = clipRight - clipLeft;
  const clipHeight = clipBottom - clipTop;

  if (!Number.isFinite(clipWidth) || !Number.isFinite(clipHeight) || clipWidth < 8 || clipHeight < 8) {
    return hidden;
  }

  return {
    visible: true,
    clipLeft: round2(clipLeft),
    clipTop: round2(clipTop),
    clipWidth: round2(clipWidth),
    clipHeight: round2(clipHeight),
    iframeLeft: round2(absLeft - clipLeft),
    iframeTop: round2(absTop - clipTop),
    iframeWidth: round2(rect.width),
    iframeHeight: round2(rect.height),
  };
}

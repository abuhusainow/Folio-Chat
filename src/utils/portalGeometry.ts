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

/**
 * Computes the clipped outer box and inner iframe offset so a native
 * `https://gemini.google.com` portal iframe sits pixel-perfectly inside a
 * Folio Chat `InteractiveAppCard` preview slot without ever bleeding over
 * headers, sidebars, or composers during scrolling.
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
    !Number.isFinite(rect.left) ||
    !Number.isFinite(rect.top) ||
    !Number.isFinite(rect.width) ||
    !Number.isFinite(rect.height) ||
    rect.width < 8 ||
    rect.height < 8 ||
    viewport.width <= 0 ||
    viewport.height <= 0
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

  if (clipWidth < 8 || clipHeight < 8) {
    return hidden;
  }

  return {
    visible: true,
    clipLeft: Math.round(clipLeft * 100) / 100,
    clipTop: Math.round(clipTop * 100) / 100,
    clipWidth: Math.round(clipWidth * 100) / 100,
    clipHeight: Math.round(clipHeight * 100) / 100,
    iframeLeft: Math.round((absLeft - clipLeft) * 100) / 100,
    iframeTop: Math.round((absTop - clipTop) * 100) / 100,
    iframeWidth: Math.round(rect.width * 100) / 100,
    iframeHeight: Math.round(rect.height * 100) / 100,
  };
}

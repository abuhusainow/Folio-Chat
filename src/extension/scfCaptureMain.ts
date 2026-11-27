/**
 * Folio Chat — SCF Preview MAIN-World Capture (`world: "MAIN"`, `run_at: "document_start"`)
 *
 * Runs inside `https://*.scf.usercontent.goog/*` (and `blob:https://*.scf.usercontent.goog/*`
 * via `match_origin_as_fallback: true`) BEFORE Google's Secure Content Frame bootstrapper executes.
 *
 * Intercepts `URL.createObjectURL(blob)` to capture the 100% pristine, pre-execution HTML source
 * of Gemini Luminous / Canvas visualizations before scripts mutate the DOM or revoke the blob.
 * Communicates with the isolated-world `scfCapture.ts` in the same frame via `CustomEvent`.
 */

(() => {
  if (window === window.top) return;

  const GUARD_KEY = '__folioScfCaptureMainInstalled_v1__';
  const win = window as unknown as Record<string, unknown>;
  if (win[GUARD_KEY]) return;
  win[GUARD_KEY] = true;

  const MAX_HTML_BYTES = 3 * 1024 * 1024;
  const MAX_ENTRIES = 12;
  const REVOKE_GRACE_MS = 15_000;

  interface CapturedEntry {
    html: string;
    blobUrl: string;
    scfOrigin: string;
    capturedAt: number;
  }

  let latestEntry: CapturedEntry | null = null;
  let lastCapturedHash = '';
  const capturedBlobUrls = new Set<string>();
  const pendingCaptureUrls = new Set<string>();
  const pendingRevokeTimers = new Map<string, number>();

  function isGeminiReferrer(ref: string): boolean {
    if (!ref) return false;
    try {
      return new URL(ref).origin.toLowerCase() === 'https://gemini.google.com';
    } catch {
      return false;
    }
  }

  function resolveScfOrigin(): string {
    try {
      const ancestors = window.location.ancestorOrigins;
      if (ancestors && ancestors.length > 0) {
        for (let i = 0; i < ancestors.length; i++) {
          if (/^chrome-extension:/i.test(ancestors[i])) {
            return '';
          }
        }
      }
    } catch {
      // Ignore
    }
    try {
      if (window.location.origin && /^https:\/\/[^/]+\.usercontent\.goog$/i.test(window.location.origin)) {
        return window.location.origin.toLowerCase();
      }
      const raw = window.location.href.replace(/^blob:/i, '');
      const parsed = new URL(raw);
      if (parsed.protocol === 'https:' && /\.usercontent\.goog$/i.test(parsed.hostname)) {
        return parsed.origin.toLowerCase();
      }
    } catch {
      // Ignore malformed URLs
    }
    try {
      const ref = (document.referrer ?? '').trim();
      if (ref) {
        const refParsed = new URL(ref);
        if (refParsed.protocol === 'https:' && /\.usercontent\.goog$/i.test(refParsed.hostname)) {
          return refParsed.origin.toLowerCase();
        }
      }
    } catch {
      // Ignore
    }
    const hrefLower = (window.location.href || '').toLowerCase();
    const isVirtualDocUrl =
      hrefLower === 'about:srcdoc' ||
      hrefLower === 'about:blank' ||
      hrefLower.startsWith('blob:') ||
      hrefLower.startsWith('data:');
    if (isVirtualDocUrl) {
      let isGeminiContext = false;
      try {
        const ancestors = window.location.ancestorOrigins;
        if (ancestors && ancestors.length > 0) {
          for (let i = 0; i < ancestors.length; i++) {
            const orig = ancestors[i];
            if (/^https:\/\/[^/]+\.usercontent\.goog$/i.test(orig)) {
              return orig.toLowerCase();
            }
            if (/^https:\/\/gemini\.google\.com$/i.test(orig)) {
              isGeminiContext = true;
            }
          }
        }
      } catch {
        // Ignore
      }
      if (!isGeminiContext && isGeminiReferrer((document.referrer ?? '').trim())) {
        isGeminiContext = true;
      }
      if (isGeminiContext) {
        const slug = (document.title || '')
          .trim()
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-+|-+$/g, '')
          .slice(0, 48);
        return `srcdoc:${slug || 'gemini-preview'}`;
      }
    }
    return '';
  }

  const initialScfOrigin = resolveScfOrigin();
  if (!initialScfOrigin) return;

  function getCurrentScfOrigin(): string {
    if (initialScfOrigin.startsWith('srcdoc:')) {
      return resolveScfOrigin() || initialScfOrigin;
    }
    return initialScfOrigin;
  }

  function computeSimpleHash(str: string): string {
    let hash = 5381;
    for (let i = 0; i < str.length; i++) {
      hash = ((hash << 5) + hash + str.charCodeAt(i)) | 0;
    }
    return `${str.length}_${hash >>> 0}`;
  }

  function looksLikeVisualizationHtml(text: string): boolean {
    const trimmed = text.trim();
    if (trimmed.length < 120 || trimmed.length > MAX_HTML_BYTES) return false;
    const hasDocStructure =
      /<!doctype\s+html/i.test(trimmed) ||
      /<html[\s>]/i.test(trimmed) ||
      /<body[\s>]/i.test(trimmed);
    if (!hasDocStructure) return false;

    return (
      /<(canvas|svg|script|style|table|form|input|button|h1|h2|h3)\b/i.test(trimmed) ||
      trimmed.length >= 600
    );
  }

  function trackCapturedBlobUrl(blobUrl: string): void {
    if (!blobUrl) return;
    if (capturedBlobUrls.has(blobUrl)) {
      capturedBlobUrls.delete(blobUrl);
    }
    capturedBlobUrls.add(blobUrl);
    while (capturedBlobUrls.size > MAX_ENTRIES) {
      const oldest = capturedBlobUrls.values().next().value;
      if (oldest === undefined) break;
      capturedBlobUrls.delete(oldest);
    }
  }

  function recordCapturedHtml(html: string, blobUrl: string): void {
    const trimmed = html.trim();
    if (!looksLikeVisualizationHtml(trimmed)) return;

    trackCapturedBlobUrl(blobUrl);
    const currentOrigin = getCurrentScfOrigin();
    const htmlHash = computeSimpleHash(trimmed);
    const isDuplicateHtml = htmlHash === lastCapturedHash && latestEntry?.html === trimmed;
    lastCapturedHash = htmlHash;

    const entry: CapturedEntry = {
      html: trimmed,
      blobUrl,
      scfOrigin: currentOrigin,
      capturedAt: Date.now(),
    };
    latestEntry = entry;

    if (isDuplicateHtml) return;

    try {
      window.dispatchEvent(
        new CustomEvent('folio-scf-blob-captured', {
          detail: entry,
        })
      );
    } catch {
      // Never disrupt SCF frame execution
    }
  }

  const origCreateObjectURL = URL.createObjectURL.bind(URL);
  const origRevokeObjectURL = URL.revokeObjectURL.bind(URL);

  try {
    URL.createObjectURL = function patchedScfCreateObjectURL(obj: Blob | MediaSource): string {
      const url = origCreateObjectURL(obj);
      try {
        if (obj instanceof Blob && obj.size >= 120 && obj.size <= MAX_HTML_BYTES) {
          const mime = (obj.type || '').toLowerCase();
          if (!mime || mime.includes('html') || mime.includes('text/plain')) {
            pendingCaptureUrls.add(url);
            void obj
              .text()
              .then((text) => recordCapturedHtml(text, url))
              .catch(() => {
                // Ignore read failure
              })
              .finally(() => {
                pendingCaptureUrls.delete(url);
              });
          }
        }
      } catch {
        // Never disrupt native URL.createObjectURL
      }
      return url;
    };

    URL.revokeObjectURL = function patchedScfRevokeObjectURL(url: string): void {
      if (typeof url === 'string') {
        if (pendingRevokeTimers.has(url)) {
          return;
        }
        if (pendingCaptureUrls.has(url) || capturedBlobUrls.has(url)) {
          const timerId = window.setTimeout(() => {
            pendingRevokeTimers.delete(url);
            try {
              origRevokeObjectURL(url);
            } catch {
              // Ignore
            }
          }, REVOKE_GRACE_MS);
          pendingRevokeTimers.set(url, timerId);
          return;
        }
      }
      origRevokeObjectURL(url);
    };
  } catch {
    // Graceful degradation if URL methods are non-writable
  }

  window.addEventListener('folio-scf-main-req', (event: Event) => {
    const detail = (event as CustomEvent<{ reqId?: unknown }>).detail;
    if (!detail || typeof detail.reqId !== 'string' || !detail.reqId) return;
    try {
      window.dispatchEvent(
        new CustomEvent('folio-scf-main-res', {
          detail: {
            reqId: detail.reqId,
            ok: Boolean(latestEntry),
            html: latestEntry?.html ?? '',
            blobUrl: latestEntry?.blobUrl ?? '',
            scfOrigin: getCurrentScfOrigin(),
          },
        })
      );
    } catch {
      // Never disrupt SCF frame execution
    }
  });
})();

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

  const capturedEntries: CapturedEntry[] = [];
  const pendingRevokeTimers = new Map<string, number>();

  function resolveScfOrigin(): string {
    try {
      if (window.location.origin && /^https:\/\/[^/]+\.usercontent\.goog$/i.test(window.location.origin)) {
        return window.location.origin.toLowerCase();
      }
      const raw = window.location.href.replace(/^blob:/i, '');
      const parsed = new URL(raw);
      if (/\.usercontent\.goog$/i.test(parsed.hostname)) {
        return parsed.origin.toLowerCase();
      }
    } catch {
      // Ignore malformed URLs
    }
    return '';
  }

  const scfOrigin = resolveScfOrigin();
  if (!scfOrigin) return;

  function looksLikeVisualizationHtml(text: string): boolean {
    const trimmed = text.trim();
    if (trimmed.length < 120 || trimmed.length > MAX_HTML_BYTES) return false;
    if (/<!doctype\s+html/i.test(trimmed) || /<html[\s>]/i.test(trimmed)) {
      return /<\/html>/i.test(trimmed) || /<body[\s>]/i.test(trimmed);
    }
    return (
      /<(canvas|svg|script|style)\b/i.test(trimmed) &&
      /<(div|main|section|body|canvas|svg)\b/i.test(trimmed)
    );
  }

  function recordCapturedHtml(html: string, blobUrl: string): void {
    const trimmed = html.trim();
    if (!looksLikeVisualizationHtml(trimmed)) return;

    const existingIdx = capturedEntries.findIndex(
      (e) => e.blobUrl === blobUrl || e.html === trimmed
    );
    if (existingIdx !== -1) {
      capturedEntries.splice(existingIdx, 1);
    }
    const entry: CapturedEntry = {
      html: trimmed,
      blobUrl,
      scfOrigin,
      capturedAt: Date.now(),
    };
    capturedEntries.push(entry);
    if (capturedEntries.length > MAX_ENTRIES) {
      capturedEntries.shift();
    }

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
            void obj
              .text()
              .then((text) => recordCapturedHtml(text, url))
              .catch(() => {
                // Ignore read failure
              });
          }
        }
      } catch {
        // Never disrupt native URL.createObjectURL
      }
      return url;
    };

    URL.revokeObjectURL = function patchedScfRevokeObjectURL(url: string): void {
      if (
        typeof url === 'string' &&
        capturedEntries.some((e) => e.blobUrl === url) &&
        !pendingRevokeTimers.has(url)
      ) {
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
      origRevokeObjectURL(url);
    };
  } catch {
    // Graceful degradation if URL methods are non-writable
  }

  window.addEventListener('folio-scf-main-req', (event: Event) => {
    const detail = (event as CustomEvent<{ reqId?: string }>).detail;
    if (!detail?.reqId) return;
    const latest = capturedEntries.length > 0 ? capturedEntries[capturedEntries.length - 1] : null;
    window.dispatchEvent(
      new CustomEvent('folio-scf-main-res', {
        detail: {
          reqId: detail.reqId,
          ok: Boolean(latest),
          html: latest?.html ?? '',
          blobUrl: latest?.blobUrl ?? '',
          scfOrigin,
        },
      })
    );
  });
})();

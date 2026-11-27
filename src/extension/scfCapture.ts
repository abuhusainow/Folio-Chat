/**
 * Folio Chat — SCF Preview Isolated-World Capture (`run_at: "document_idle"`)
 *
 * Runs inside `https://*.scf.usercontent.goog/*` and `blob:https://*.scf.usercontent.goog/*`
 * (via MV3 `all_frames: true` + `match_origin_as_fallback: true`).
 *
 * 3-tier HTML extraction:
 * 1. Pristine pre-execution HTML captured by `scfCaptureMain.ts` (`URL.createObjectURL` hook).
 * 2. Same-origin `fetch(window.location.href)` inside a `blob:` document (recovers exact original
 *    HTML even when the extension is reloaded after the Gemini chat was already open!).
 * 3. Live DOM fallback (`<!DOCTYPE html>\n` + `document.documentElement.outerHTML`) if the blob
 *    URL was already revoked.
 *
 * Sends `{ type: 'FOLIO_SCF_HTML_CAPTURED', scfOrigin, frameUrl, html, title, source }`
 * to `background.ts`, which relays it to the owning Gemini tab's `content.ts`.
 */

import { getChromeApi } from './chromeApi';

(() => {
  if (window === window.top) return;

  const GUARD_KEY = '__folioScfCaptureIsolatedInstalled_v1__';
  const win = window as unknown as Record<string, unknown>;
  if (win[GUARD_KEY]) return;
  win[GUARD_KEY] = true;

  const MAX_HTML_BYTES = 3 * 1024 * 1024;
  const chromeApi = getChromeApi();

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
      // Ignore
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

  function looksLikeRenderableHtml(raw: string): boolean {
    const trimmed = raw.trim();
    if (trimmed.length < 120 || trimmed.length > MAX_HTML_BYTES) return false;
    const hasDocStructure =
      /<!doctype\s+html/i.test(trimmed) ||
      /<html[\s>]/i.test(trimmed) ||
      /<body[\s>]/i.test(trimmed);
    if (!hasDocStructure) return false;

    // Exclude empty Google SCF bootstrapper shells that contain no actual visualization markup
    const hasVisualOrInteractiveContent =
      /<(canvas|svg|script|style|table|form|input|button|h1|h2|h3)\b/i.test(trimmed) ||
      trimmed.length >= 600;
    return hasVisualOrInteractiveContent;
  }

  function extractTitle(html: string): string {
    const titleMatch = html.match(/<title[^>]*>([^<]{1,120})<\/title>/i);
    if (titleMatch?.[1]?.trim()) return titleMatch[1].trim();
    const h1Match = html.match(/<h1[^>]*>([^<]{1,120})<\/h1>/i);
    if (h1Match?.[1]?.trim()) return h1Match[1].trim();
    const h2Match = html.match(/<h2[^>]*>([^<]{1,120})<\/h2>/i);
    if (h2Match?.[1]?.trim()) return h2Match[1].trim();
    const domHeading = document.querySelector('h1, h2, [class*="headline"], [class*="title"]');
    const domText = (domHeading?.textContent ?? '').replace(/\s+/g, ' ').trim();
    if (domText && domText.length <= 120) return domText;
    return '';
  }

  function requestMainWorldCapturedHtml(timeoutMs = 350): Promise<string> {
    return new Promise((resolve) => {
      const reqId = `scf_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
      let settled = false;

      const finish = (html: string) => {
        if (settled) return;
        settled = true;
        window.removeEventListener('folio-scf-main-res', onRes);
        window.clearTimeout(timer);
        resolve(html);
      };

      const onRes = (ev: Event) => {
        const detail = (ev as CustomEvent<{ reqId?: string; ok?: boolean; html?: string }>).detail;
        if (!detail || detail.reqId !== reqId) return;
        finish(detail.ok && typeof detail.html === 'string' ? detail.html.trim() : '');
      };

      const timer = window.setTimeout(() => finish(''), timeoutMs);
      window.addEventListener('folio-scf-main-res', onRes);
      window.dispatchEvent(new CustomEvent('folio-scf-main-req', { detail: { reqId } }));
    });
  }

  async function captureFromBlobLocation(): Promise<string> {
    if (window.location.protocol !== 'blob:') return '';
    try {
      const res = await fetch(window.location.href);
      if (!res.ok) return '';
      const text = (await res.text()).trim();
      return looksLikeRenderableHtml(text) ? text : '';
    } catch {
      return '';
    }
  }

  function captureFromLiveDom(): string {
    const docEl = document.documentElement;
    const body = document.body;
    if (!docEl || !body) return '';
    const bodyHtml = body.innerHTML.trim();
    // Skip empty bootstrap shells
    if (
      bodyHtml.length < 120 &&
      !body.querySelector('canvas, svg, table, form, iframe, [class*="widget"], [class*="card"]')
    ) {
      return '';
    }
    const serialized = `<!DOCTYPE html>\n${docEl.outerHTML}`;
    return looksLikeRenderableHtml(serialized) ? serialized : '';
  }

  let lastSentKey = '';
  let latestPristineHtml = '';
  let latestPristineSource: 'scf-main-blob' | 'scf-blob-fetch' | '' = '';
  const retryTimers: number[] = [];

  function clearRetryTimers(): void {
    while (retryTimers.length > 0) {
      const id = retryTimers.pop();
      if (id !== undefined) {
        window.clearTimeout(id);
      }
    }
  }

  function sendCapturedHtml(html: string, source: string, force = false): void {
    const trimmed = html.trim();
    if (!looksLikeRenderableHtml(trimmed)) return;

    const runtime = chromeApi?.runtime;
    if (typeof runtime?.sendMessage !== 'function') return;

    const sig = `${window.location.href}::${computeSimpleHash(trimmed)}`;
    if (!force && sig === lastSentKey) return;
    const prevSentKey = lastSentKey;
    lastSentKey = sig;

    const title = extractTitle(trimmed);
    const currentScfOrigin = getCurrentScfOrigin();
    try {
      runtime.sendMessage(
        {
          type: 'FOLIO_SCF_HTML_CAPTURED',
          scfOrigin: currentScfOrigin,
          frameUrl: window.location.href,
          html: trimmed,
          title: title || undefined,
          source,
        },
        () => {
          const lastErr = chromeApi?.runtime?.lastError;
          if (lastErr) {
            if (lastSentKey === sig) {
              lastSentKey = prevSentKey;
            }
            return;
          }
          if (source !== 'scf-dom-fallback') {
            clearRetryTimers();
          }
        }
      );
    } catch {
      if (lastSentKey === sig) {
        lastSentKey = prevSentKey;
      }
    }
  }

  async function runCapturePipeline(force = false): Promise<void> {
    // Tier 1: Pristine pre-execution HTML from MAIN-world URL.createObjectURL hook
    if (latestPristineHtml) {
      sendCapturedHtml(latestPristineHtml, latestPristineSource || 'scf-main-blob', force);
      return;
    }
    const fromMain = await requestMainWorldCapturedHtml();
    if (latestPristineHtml) {
      sendCapturedHtml(latestPristineHtml, latestPristineSource || 'scf-main-blob', force);
      return;
    }
    if (fromMain && looksLikeRenderableHtml(fromMain)) {
      latestPristineHtml = fromMain;
      latestPristineSource = 'scf-main-blob';
      sendCapturedHtml(fromMain, 'scf-main-blob', force);
      return;
    }

    // Tier 2: Same-origin fetch(location.href) inside blob:https://*.scf.usercontent.goog/<uuid>
    const fromBlobFetch = await captureFromBlobLocation();
    if (latestPristineHtml) {
      sendCapturedHtml(latestPristineHtml, latestPristineSource || 'scf-main-blob', force);
      return;
    }
    if (fromBlobFetch) {
      latestPristineHtml = fromBlobFetch;
      latestPristineSource = 'scf-blob-fetch';
      sendCapturedHtml(fromBlobFetch, 'scf-blob-fetch', force);
      return;
    }

    // Tier 3: Live DOM fallback (only when no pristine HTML exists and actual content is mounted)
    if (latestPristineHtml) return;
    const fromDom = captureFromLiveDom();
    if (fromDom) {
      sendCapturedHtml(fromDom, 'scf-dom-fallback', force);
    }
  }

  // Live listener for MAIN-world blob captures that occur after document_idle
  window.addEventListener('folio-scf-blob-captured', (ev: Event) => {
    const detail = (ev as CustomEvent<{ html?: unknown }>).detail;
    if (typeof detail?.html === 'string' && looksLikeRenderableHtml(detail.html)) {
      latestPristineHtml = detail.html.trim();
      latestPristineSource = 'scf-main-blob';
      sendCapturedHtml(latestPristineHtml, 'scf-main-blob', false);
    }
  });

  // On-demand capture trigger (from "Code synchronisieren" / background relay)
  chromeApi?.runtime?.onMessage?.addListener((rawMsg, _sender, sendResponse) => {
    const msg = rawMsg as { type?: string } | null;
    if (msg?.type === 'FOLIO_REQUEST_SCF_CAPTURE') {
      void runCapturePipeline(true)
        .catch(() => {
          // Ignore unexpected capture errors
        })
        .finally(() => {
          try {
            sendResponse({ ok: true, scfOrigin: getCurrentScfOrigin() });
          } catch {
            // Ignore
          }
        });
      return true;
    }
    return undefined;
  });

  window.addEventListener('pagehide', clearRetryTimers, { once: true });

  // Initial capture + staggered retries for late-hydrating visualizations
  void runCapturePipeline(false);
  retryTimers.push(window.setTimeout(() => void runCapturePipeline(false), 600));
  retryTimers.push(window.setTimeout(() => void runCapturePipeline(false), 2000));
})();

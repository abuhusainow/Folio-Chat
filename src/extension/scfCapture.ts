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
      // Ignore
    }
    return '';
  }

  const scfOrigin = resolveScfOrigin();
  if (!scfOrigin) return;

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

  function sendCapturedHtml(html: string, source: string, force = false): void {
    const trimmed = html.trim();
    if (!looksLikeRenderableHtml(trimmed)) return;

    const sig = `${window.location.href}::${computeSimpleHash(trimmed)}`;
    if (!force && sig === lastSentKey) return;
    lastSentKey = sig;

    const title = extractTitle(trimmed);
    try {
      chromeApi?.runtime?.sendMessage?.(
        {
          type: 'FOLIO_SCF_HTML_CAPTURED',
          scfOrigin,
          frameUrl: window.location.href,
          html: trimmed,
          title: title || undefined,
          source,
        },
        () => {
          void chromeApi?.runtime?.lastError;
        }
      );
    } catch {
      // Ignore runtime messaging failures when extension reloads
    }
  }

  async function runCapturePipeline(force = false): Promise<void> {
    // Tier 1: Pristine pre-execution HTML from MAIN-world URL.createObjectURL hook
    if (latestPristineHtml) {
      sendCapturedHtml(latestPristineHtml, 'scf-main-blob', force);
      return;
    }
    const fromMain = await requestMainWorldCapturedHtml();
    if (fromMain && looksLikeRenderableHtml(fromMain)) {
      latestPristineHtml = fromMain;
      sendCapturedHtml(fromMain, 'scf-main-blob', force);
      return;
    }

    // Tier 2: Same-origin fetch(location.href) inside blob:https://*.scf.usercontent.goog/<uuid>
    const fromBlobFetch = await captureFromBlobLocation();
    if (fromBlobFetch) {
      latestPristineHtml = fromBlobFetch;
      sendCapturedHtml(fromBlobFetch, 'scf-blob-fetch', force);
      return;
    }

    // Tier 3: Live DOM fallback (only when actual visualization content is mounted)
    const fromDom = captureFromLiveDom();
    if (fromDom) {
      sendCapturedHtml(fromDom, 'scf-dom-fallback', force);
    }
  }

  // Live listener for MAIN-world blob captures that occur after document_idle
  window.addEventListener('folio-scf-blob-captured', (ev: Event) => {
    const detail = (ev as CustomEvent<{ html?: string }>).detail;
    if (detail?.html && looksLikeRenderableHtml(detail.html)) {
      latestPristineHtml = detail.html.trim();
      sendCapturedHtml(latestPristineHtml, 'scf-main-blob', false);
    }
  });

  // On-demand capture trigger (from "Code synchronisieren" / background relay)
  chromeApi?.runtime?.onMessage?.addListener((rawMsg, _sender, sendResponse) => {
    const msg = rawMsg as { type?: string } | null;
    if (msg?.type === 'FOLIO_REQUEST_SCF_CAPTURE') {
      void runCapturePipeline(true).finally(() => {
        try {
          sendResponse({ ok: true, scfOrigin });
        } catch {
          // Ignore
        }
      });
      return true;
    }
    return undefined;
  });

  // Initial capture + staggered retries for late-hydrating visualizations
  void runCapturePipeline(false);
  window.setTimeout(() => void runCapturePipeline(false), 600);
  window.setTimeout(() => void runCapturePipeline(false), 2000);
})();

import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Check,
  Code2,
  Copy,
  Download,
  ExternalLink,
  Eye,
  Loader2,
  Maximize2,
  Minimize2,
  RotateCw,
  Sparkles,
  X,
} from 'lucide-react';
import { getChromeApi } from '../extension/chromeApi';
import {
  isExtensionMode,
  openGeminiChatInNativeUI,
  removeNativePortalFrame,
  requestGeminiSync,
  requestHydrateCanvasApp,
  syncNativePortalFrame,
} from '../extension/bridge';
import { useMessageGeminiChatId } from './GeminiChatContext';
import type { PortalClipRect } from '../extension/types';

const TITLE_COMMENT_RE = /^\s*<!--\s*folio-title:\s*([^\n]+?)\s*-->\s*\r?\n?/i;
const FRAME_URL_COMMENT_RE = /^\s*<!--\s*folio-frame-url:\s*(https?:\/\/[^\s]+?)\s*-->\s*\r?\n?/i;
const HTML_TITLE_TAG_RE = /<title[^>]*>([^<]{1,120})<\/title>/i;
const HTML_H1_TAG_RE = /<h1[^>]*>([^<]{1,100})<\/h1>/i;

export function extractTitleFromHtml(html: string, fallback = 'Interaktive Web-Anwendung'): string {
  const titleMatch = html.match(HTML_TITLE_TAG_RE);
  if (titleMatch?.[1]?.trim()) return titleMatch[1].trim();
  const h1Match = html.match(HTML_H1_TAG_RE);
  if (h1Match?.[1]?.trim()) return h1Match[1].trim();
  return fallback;
}

export function parseFolioAppBlock(raw: string): {
  title: string;
  html: string;
  frameUrl?: string;
} {
  let rest = raw;
  let title = '';
  let frameUrl: string | undefined;

  const titleMatch = rest.match(TITLE_COMMENT_RE);
  if (titleMatch) {
    title = titleMatch[1].trim();
    rest = rest.slice(titleMatch[0].length);
  }
  const frameMatch = rest.match(FRAME_URL_COMMENT_RE);
  if (frameMatch) {
    frameUrl = frameMatch[1].trim();
    rest = rest.slice(frameMatch[0].length);
  }
  const html = rest.trim();
  const resolvedTitle =
    title && title !== 'Interaktive Visualisierung'
      ? title
      : extractTitleFromHtml(html, title || 'Interaktive Web-Anwendung');
  return frameUrl
    ? { title: resolvedTitle, html, frameUrl }
    : { title: resolvedTitle, html };
}

export function parseFolioAppFrameBlock(
  raw: string
): { title: string; src: string; code?: string } | null {
  try {
    const parsed = JSON.parse(raw.trim()) as {
      title?: unknown;
      src?: unknown;
      code?: unknown;
    };
    const src = typeof parsed.src === 'string' ? parsed.src.trim() : '';
    if (!/^https?:\/\//i.test(src)) return null;
    const title =
      typeof parsed.title === 'string' && parsed.title.trim()
        ? parsed.title.trim()
        : 'Interaktive Visualisierung';
    const code =
      typeof parsed.code === 'string' && parsed.code.trim().length > 0
        ? parsed.code.trim()
        : undefined;
    return code ? { title, src, code } : { title, src };
  } catch {
    return null;
  }
}

export function parseFolioAppLoadingBlock(raw: string): {
  title: string;
  subtitle: string;
  canvasTitle?: string;
} {
  try {
    const parsed = JSON.parse(raw.trim()) as {
      title?: unknown;
      subtitle?: unknown;
      canvasTitle?: unknown;
    };
    const title =
      typeof parsed.title === 'string' && parsed.title.trim()
        ? parsed.title.trim()
        : 'Interaktives visuelles Element wird generiert…';
    const subtitle =
      typeof parsed.subtitle === 'string' && parsed.subtitle.trim()
        ? parsed.subtitle.trim()
        : 'Code wird strukturiert, dies kann eine Minute dauern';
    const canvasTitle =
      typeof parsed.canvasTitle === 'string' && parsed.canvasTitle.trim()
        ? parsed.canvasTitle.trim()
        : undefined;
    return canvasTitle ? { title, subtitle, canvasTitle } : { title, subtitle };
  } catch {
    return {
      title: 'Interaktives visuelles Element wird generiert…',
      subtitle: 'Code wird strukturiert, dies kann eine Minute dauern',
    };
  }
}

export function isInteractiveHtmlDocument(code: string): boolean {
  const trimmed = code.trim();
  if (trimmed.length < 120) return false;
  return (
    /<!doctype\s+html/i.test(trimmed) ||
    /<html[\s>]/i.test(trimmed) ||
    (/<script[\s>]/i.test(trimmed) && /<(canvas|svg|div|section|main|form|input|button)\b/i.test(trimmed)) ||
    (/<canvas[\s>]/i.test(trimmed) && /<style[\s>]/i.test(trimmed))
  );
}

export function isCompleteHtmlDocument(code: string): boolean {
  const trimmed = code.trim();
  if (/<\/html>\s*$/i.test(trimmed)) return true;
  if (/<\/svg>\s*$/i.test(trimmed)) return true;
  if (!/<html[\s>]/i.test(trimmed) && /<\/(script|div|section|main|body)>\s*$/i.test(trimmed)) {
    return true;
  }
  return false;
}

export function wrapStandaloneSvgAsHtml(svgCode: string, title = 'Interaktive Grafik'): string {
  return `<!doctype html>
<html lang="de">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${title.replace(/[<>&"]/g, '')}</title>
  <style>
    html, body {
      margin: 0;
      padding: 16px;
      width: 100%;
      min-height: 100%;
      box-sizing: border-box;
      display: flex;
      align-items: center;
      justify-content: center;
      background: #ffffff;
      font-family: system-ui, -apple-system, sans-serif;
    }
    svg {
      max-width: 100%;
      height: auto;
      display: block;
    }
  </style>
</head>
<body>
${svgCode}
</body>
</html>`;
}

function slugifyFilename(title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .replace(/ß/g, 'ss')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return slug || 'folio-interactive-app';
}

function shouldUseSandboxBridge(): boolean {
  if (typeof window === 'undefined') return false;
  if (window.location.protocol === 'chrome-extension:') return true;
  try {
    return new URLSearchParams(window.location.search).get('sandbox') === '1';
  } catch {
    return false;
  }
}

function getSandboxPageUrl(): string {
  const chromeApi = getChromeApi();
  const extUrl = chromeApi?.runtime?.getURL?.('sandbox.html');
  if (extUrl) return extUrl;
  return './sandbox.html';
}

function computeSimpleHash(str: string): string {
  let hash = 5381;
  for (let i = 0; i < str.length; i++) {
    hash = ((hash << 5) + hash + str.charCodeAt(i)) | 0;
  }
  return `${str.length}_${hash >>> 0}`;
}

function openHtmlSafely(html: string, title = 'folio-interactive-app'): void {
  // Never open untrusted HTML in a same-origin blob: tab (MV3 CSP blocks inline scripts
  // and web mode would execute under the host origin). Export as a standalone .html file instead.
  try {
    const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${slugifyFilename(title)}.html`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
  } catch {
    // Ignore download errors
  }
}

function isSameOriginUrl(url: string): boolean {
  if (typeof window === 'undefined') return true;
  try {
    return new URL(url, window.location.href).origin === window.location.origin;
  } catch {
    return true;
  }
}

function computeAncestorScrollClipRect(el: HTMLElement): PortalClipRect | null {
  let clip: PortalClipRect | null = null;
  let curr = el.parentElement;
  while (curr && curr !== document.body && curr !== document.documentElement) {
    const style = window.getComputedStyle(curr);
    const clipsY =
      style.overflowY === 'auto' || style.overflowY === 'scroll' || style.overflowY === 'hidden' || style.overflowY === 'clip';
    const clipsX =
      style.overflowX === 'auto' || style.overflowX === 'scroll' || style.overflowX === 'hidden' || style.overflowX === 'clip';
    if (clipsY || clipsX) {
      const r = curr.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        if (!clip) {
          clip = { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
        } else {
          clip = {
            left: Math.max(clip.left, r.left),
            top: Math.max(clip.top, r.top),
            right: Math.min(clip.right, r.right),
            bottom: Math.min(clip.bottom, r.bottom),
          };
        }
      }
    }
    curr = curr.parentElement;
  }
  return clip;
}

const BLOCKING_OVERLAY_SELECTOR =
  '[role="dialog"], [aria-modal="true"], [data-testid="floating-graph-window"], [data-selection-popover="true"], [role="menu"], [role="listbox"]';

function isScfBootstrapFrameUrl(url?: string): boolean {
  if (!url) return false;
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host.endsWith('.scf.usercontent.goog') || host.endsWith('.usercontent.goog');
  } catch {
    return false;
  }
}

interface NativeGeminiPortalSlotProps {
  frameUrl: string;
  title: string;
  reloadKey: number;
  heightClass: string;
  heightPx?: number;
  fullscreen?: boolean;
  paused?: boolean;
  onSyncCode?: () => void;
  onOpenInGemini?: () => void;
  onStatusChange?: (status: 'connecting' | 'attached' | 'unavailable') => void;
}

/**
 * Coordinates in-place CSS elevation of Gemini's live `<web-preview>` iframe
 * on `https://gemini.google.com` (zero DOM reparenting, clipped strictly to
 * this slot's scroll viewport). Never spawns a blank clone iframe; when no live
 * `<web-preview>` is mounted in Gemini's DOM, shows an honest fallback with
 * working sync / open-in-Gemini controls.
 */
function NativeGeminiPortalSlot({
  frameUrl,
  title,
  reloadKey,
  heightClass,
  heightPx,
  fullscreen = false,
  paused = false,
  onSyncCode,
  onOpenInGemini,
  onStatusChange,
}: NativeGeminiPortalSlotProps) {
  const reactId = useId();
  const portalId = useMemo(
    () => `portal_${reactId.replace(/[^a-zA-Z0-9_-]/g, '')}_${fullscreen ? 'fs' : 'inline'}`,
    [reactId, fullscreen]
  );
  const slotRef = useRef<HTMLDivElement | null>(null);
  const [portalStatus, setPortalStatus] = useState<'connecting' | 'attached' | 'unavailable'>(
    'connecting'
  );

  useEffect(() => {
    onStatusChange?.(portalStatus);
  }, [portalStatus, onStatusChange]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.source !== window.parent && event.source !== window) return;
      if (
        event.origin !== window.location.origin &&
        event.origin !== 'https://gemini.google.com'
      ) {
        return;
      }
      const data = event.data as {
        source?: string;
        type?: string;
        portalId?: string;
        attached?: boolean;
      } | null;
      if (
        !data ||
        data.source !== 'folio-portal-host' ||
        data.type !== 'FOLIO_PORTAL_STATUS' ||
        data.portalId !== portalId
      ) {
        return;
      }
      setPortalStatus(data.attached ? 'attached' : 'unavailable');
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [portalId]);

  useEffect(() => {
    setPortalStatus('connecting');
    let rafId = 0;

    const pushSync = () => {
      rafId = 0;
      const el = slotRef.current;
      if (!el || paused) {
        syncNativePortalFrame({
          portalId,
          frameUrl,
          title,
          rect: null,
          clipRect: null,
          fullscreen,
          reloadKey,
        });
        return;
      }

      // Never float an inline portal over an open Folio modal, FloatingGraph, popover, or menu
      if (!fullscreen && document.querySelector(BLOCKING_OVERLAY_SELECTOR)) {
        syncNativePortalFrame({
          portalId,
          frameUrl,
          title,
          rect: null,
          clipRect: null,
          fullscreen,
          reloadKey,
        });
        return;
      }

      const r = el.getBoundingClientRect();
      const clipRect = fullscreen ? null : computeAncestorScrollClipRect(el);
      syncNativePortalFrame({
        portalId,
        frameUrl,
        title,
        rect:
          r.width >= 8 && r.height >= 8
            ? { left: r.left, top: r.top, width: r.width, height: r.height }
            : null,
        clipRect,
        fullscreen,
        reloadKey,
      });
    };

    const scheduleSync = () => {
      if (rafId) return;
      rafId = window.requestAnimationFrame(pushSync);
    };

    pushSync();
    // Re-sync once after layout settles (e.g. font/KaTeX reflow or sidebar animation)
    const settleTimer = window.setTimeout(pushSync, 160);
    // If host never confirms attachment within 1.5s, transition out of spinner to honest fallback
    const fallbackTimer = window.setTimeout(() => {
      setPortalStatus((prev) => (prev === 'connecting' ? 'unavailable' : prev));
    }, 1500);

    window.addEventListener('scroll', scheduleSync, true);
    window.addEventListener('resize', scheduleSync);

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined' && slotRef.current) {
      ro = new ResizeObserver(scheduleSync);
      ro.observe(slotRef.current);
      if (document.documentElement) {
        ro.observe(document.documentElement);
      }
    }

    let mo: MutationObserver | null = null;
    if (!fullscreen && typeof MutationObserver !== 'undefined' && document.body) {
      mo = new MutationObserver(scheduleSync);
      mo.observe(document.body, { childList: true, subtree: false });
    }

    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      window.clearTimeout(settleTimer);
      window.clearTimeout(fallbackTimer);
      window.removeEventListener('scroll', scheduleSync, true);
      window.removeEventListener('resize', scheduleSync);
      ro?.disconnect();
      mo?.disconnect();
      removeNativePortalFrame(portalId);
    };
  }, [portalId, frameUrl, title, reloadKey, fullscreen, paused, heightPx]);

  const inlineStyle = heightPx ? { height: `${heightPx}px` } : undefined;

  return (
    <div
      ref={slotRef}
      data-testid="interactive-app-native-portal"
      data-portal-status={portalStatus}
      style={inlineStyle}
      className={`relative w-full bg-white dark:bg-[#141923] flex flex-col items-center justify-center gap-3 px-6 text-center text-xs text-slate-500 dark:text-slate-400 select-none ${
        heightPx ? '' : heightClass
      }`}
    >
      {portalStatus === 'unavailable' ? (
        <>
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-blue-600/10 dark:bg-blue-500/15 text-blue-600 dark:text-blue-400">
            <Sparkles className="h-5 w-5" aria-hidden="true" />
          </div>
          <div className="max-w-sm space-y-1">
            <p className="text-sm font-medium text-slate-800 dark:text-slate-100">
              Interaktive Vorschau noch nicht synchronisiert
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Klicke auf „Code synchronisieren“, um den HTML-Code direkt aus Gemini zu laden, oder öffne den Chat in Gemini.
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2">
            {onSyncCode && (
              <button
                type="button"
                onClick={onSyncCode}
                className="inline-flex items-center gap-1.5 rounded-full bg-blue-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-blue-700 transition-colors cursor-pointer"
              >
                <RotateCw className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Code synchronisieren</span>
              </button>
            )}
            {onOpenInGemini && (
              <button
                type="button"
                onClick={onOpenInGemini}
                className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 transition-colors cursor-pointer"
              >
                <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                <span>In Gemini öffnen</span>
              </button>
            )}
          </div>
        </>
      ) : (
        <>
          <Loader2 className="h-4 w-4 animate-spin text-blue-500/70" aria-hidden="true" />
          <span>Interaktive Gemini-Vorschau wird eingeblendet…</span>
        </>
      )}
    </div>
  );
}

interface SandboxIframeProps {
  html?: string;
  frameUrl?: string;
  preferNativePortal?: boolean;
  onSandboxRuntimeError?: (message: string) => void;
  title: string;
  reloadKey: number;
  onReload: () => void;
  heightClass: string;
  heightPx?: number;
  fullscreen?: boolean;
  portalPaused?: boolean;
  onSyncCode?: () => void;
  onOpenInGemini?: () => void;
  onPortalStatusChange?: (status: 'connecting' | 'attached' | 'unavailable') => void;
}

function SandboxIframe({
  html,
  frameUrl,
  preferNativePortal = false,
  onSandboxRuntimeError,
  title,
  reloadKey,
  onReload,
  heightClass,
  heightPx,
  fullscreen = false,
  portalPaused = false,
  onSyncCode,
  onOpenInGemini,
  onPortalStatusChange,
}: SandboxIframeProps) {
  const appId = useId();
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const renderedRef = useRef(false);
  const onSandboxRuntimeErrorRef = useRef(onSandboxRuntimeError);
  const [sandboxTimedOut, setSandboxTimedOut] = useState(false);

  useEffect(() => {
    onSandboxRuntimeErrorRef.current = onSandboxRuntimeError;
  }, [onSandboxRuntimeError]);

  const effectiveHtml = preferNativePortal && frameUrl ? undefined : html;
  const useSandboxBridge = Boolean(effectiveHtml && shouldUseSandboxBridge());
  const htmlKey = useMemo(() => (effectiveHtml ? computeSimpleHash(effectiveHtml) : ''), [effectiveHtml]);
  const sandboxUrl = useMemo(
    () => (useSandboxBridge ? getSandboxPageUrl() : ''),
    [useSandboxBridge]
  );

  const pushHtmlToSandbox = useCallback(() => {
    if (!useSandboxBridge || !effectiveHtml || renderedRef.current) return;
    const win = iframeRef.current?.contentWindow;
    if (!win) return;
    try {
      win.postMessage(
        {
          type: 'FOLIO_SANDBOX_RENDER',
          appId,
          title,
          html: effectiveHtml,
        },
        '*'
      );
    } catch {
      // Ignore postMessage failure if iframe was unmounted
    }
  }, [useSandboxBridge, effectiveHtml, appId, title]);

  useEffect(() => {
    renderedRef.current = false;
    setSandboxTimedOut(false);
    if (!useSandboxBridge || !effectiveHtml) return;

    const onMessage = (event: MessageEvent) => {
      const data = event.data as { type?: string; appId?: string; message?: string } | null;
      if (!data || typeof data !== 'object') return;
      const fromOurFrame =
        event.source !== null && event.source === iframeRef.current?.contentWindow;

      if (data.type === 'FOLIO_SANDBOX_READY' && fromOurFrame) {
        pushHtmlToSandbox();
      } else if (
        data.type === 'FOLIO_SANDBOX_RENDERED' &&
        fromOurFrame &&
        data.appId === appId
      ) {
        renderedRef.current = true;
        setSandboxTimedOut(false);
      } else if (
        data.type === 'FOLIO_SANDBOX_ERROR' &&
        fromOurFrame &&
        data.appId === appId &&
        typeof data.message === 'string'
      ) {
        onSandboxRuntimeErrorRef.current?.(data.message);
      }
    };

    window.addEventListener('message', onMessage);

    // Bounded retry loop so fast-loading local sandbox.html never misses the handshake
    let attempts = 0;
    const retryTimer = window.setInterval(() => {
      if (renderedRef.current) {
        window.clearInterval(retryTimer);
        return;
      }
      attempts += 1;
      pushHtmlToSandbox();
      if (attempts >= 16) {
        window.clearInterval(retryTimer);
        if (!renderedRef.current) {
          setSandboxTimedOut(true);
        }
      }
    }, 140);

    pushHtmlToSandbox();

    return () => {
      window.removeEventListener('message', onMessage);
      window.clearInterval(retryTimer);
    };
  }, [useSandboxBridge, effectiveHtml, htmlKey, reloadKey, appId, pushHtmlToSandbox]);

  const inlineStyle = heightPx ? { height: `${heightPx}px` } : undefined;
  const isWebSandboxTest =
    useSandboxBridge &&
    typeof window !== 'undefined' &&
    window.location.protocol !== 'chrome-extension:';

  if (effectiveHtml && useSandboxBridge) {
    return (
      <div className="relative w-full h-full">
        <iframe
          key={`sb-${reloadKey}-${htmlKey}`}
          ref={iframeRef}
          src={sandboxUrl}
          title={title}
          onLoad={pushHtmlToSandbox}
          sandbox={
            isWebSandboxTest
              ? 'allow-scripts allow-forms allow-modals allow-popups'
              : undefined
          }
          data-testid="interactive-app-iframe"
          style={inlineStyle}
          className={`block w-full border-0 bg-white ${heightPx ? '' : heightClass}`}
        />
        {sandboxTimedOut && (
          <div
            data-testid="interactive-app-sandbox-fallback"
            className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-white/95 dark:bg-[#141923]/95 p-6 text-center"
          >
            <p className="text-sm font-medium text-slate-800 dark:text-slate-100">
              Die interaktive Vorschau konnte im Erweiterungs-Frame nicht geladen werden.
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md">
              Falls du die Chrome-Erweiterung gerade aktualisiert hast, lade sie unter{' '}
              <code className="font-mono">chrome://extensions</code> neu oder öffne die Ansicht direkt in einem eigenen Tab.
            </p>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onReload}
                className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 dark:border-slate-700 px-3.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <RotateCw className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Erneut versuchen</span>
              </button>
              <button
                type="button"
                onClick={() => openHtmlSafely(effectiveHtml, title)}
                className="inline-flex items-center gap-1.5 rounded-full bg-blue-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-blue-700 cursor-pointer"
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Als HTML herunterladen</span>
              </button>
            </div>
          </div>
        )}
      </div>
    );
  }

  if (effectiveHtml) {
    return (
      <iframe
        key={`doc-${reloadKey}-${htmlKey}`}
        ref={iframeRef}
        srcDoc={effectiveHtml}
        title={title}
        sandbox="allow-scripts allow-forms allow-modals allow-popups"
        data-testid="interactive-app-iframe"
        style={inlineStyle}
        className={`block w-full border-0 bg-white ${heightPx ? '' : heightClass}`}
      />
    );
  }

  if (frameUrl) {
    if (isExtensionMode()) {
      return (
        <NativeGeminiPortalSlot
          frameUrl={frameUrl}
          title={title}
          reloadKey={reloadKey}
          heightClass={heightClass}
          heightPx={heightPx}
          fullscreen={fullscreen}
          paused={portalPaused}
          onSyncCode={onSyncCode}
          onOpenInGemini={onOpenInGemini}
          onStatusChange={onPortalStatusChange}
        />
      );
    }

    const frameSandbox = isSameOriginUrl(frameUrl)
      ? 'allow-scripts allow-forms allow-popups'
      : 'allow-scripts allow-same-origin allow-forms allow-popups';

    return (
      <iframe
        key={`url-${reloadKey}`}
        src={frameUrl}
        title={title}
        sandbox={frameSandbox}
        referrerPolicy="no-referrer"
        data-testid="interactive-app-iframe"
        style={inlineStyle}
        className={`block w-full border-0 bg-white ${heightPx ? '' : heightClass}`}
      />
    );
  }

  return null;
}

export interface InteractiveAppCardProps {
  title: string;
  subtitle?: string;
  canvasTitle?: string;
  htmlCode?: string;
  rawCode?: string;
  codeLanguage?: 'html' | 'svg';
  frameUrl?: string;
  isLoading?: boolean;
}

export function InteractiveAppCard({
  title,
  subtitle,
  canvasTitle,
  htmlCode,
  rawCode,
  codeLanguage = 'html',
  frameUrl,
  isLoading = false,
}: InteractiveAppCardProps) {
  const messageGeminiChatId = useMessageGeminiChatId();
  const sourceCode = rawCode ?? htmlCode ?? '';
  const hasCode = sourceCode.trim().length > 0;
  const hasPreview = Boolean((htmlCode && htmlCode.trim()) || frameUrl);
  const canSwitchPortal = Boolean(htmlCode && frameUrl && isExtensionMode());

  const [activeTab, setActiveTab] = useState<'preview' | 'code'>('preview');
  const [preferNativePortal, setPreferNativePortal] = useState(false);
  const [portalStatus, setPortalStatus] = useState<'connecting' | 'attached' | 'unavailable'>(
    'connecting'
  );
  const [runtimeError, setRuntimeError] = useState<string | null>(null);
  const isScfFrame = isScfBootstrapFrameUrl(frameUrl);
  const handleOpenInGemini = useCallback(() => {
    if (messageGeminiChatId) {
      openGeminiChatInNativeUI(messageGeminiChatId, true);
    }
  }, [messageGeminiChatId]);
  const handleSyncCode = useCallback(() => {
    requestGeminiSync();
  }, []);
  const [reloadKey, setReloadKey] = useState(0);
  const [copied, setCopied] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [customHeight, setCustomHeight] = useState<number | undefined>(undefined);
  const [isHydratingCard, setIsHydratingCard] = useState(false);
  const [hydrateTimedOut, setHydrateTimedOut] = useState(false);
  const autoHydratedRef = useRef(false);
  const hydrateTimerRef = useRef<number | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const resizeCleanupRef = useRef<(() => void) | null>(null);

  const triggerHydrateCanvas = useCallback(() => {
    if (!isExtensionMode()) return;
    setIsHydratingCard(true);
    setHydrateTimedOut(false);
    if (hydrateTimerRef.current !== null) {
      window.clearTimeout(hydrateTimerRef.current);
    }
    hydrateTimerRef.current = window.setTimeout(() => {
      hydrateTimerRef.current = null;
      setIsHydratingCard(false);
      setHydrateTimedOut(true);
    }, 5500);

    if (canvasTitle) {
      requestHydrateCanvasApp({
        targetGeminiChatId: messageGeminiChatId,
        title: canvasTitle,
      });
    } else {
      requestGeminiSync();
    }
  }, [canvasTitle, messageGeminiChatId]);

  useEffect(() => {
    return () => {
      if (hydrateTimerRef.current !== null) {
        window.clearTimeout(hydrateTimerRef.current);
      }
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      resizeCleanupRef.current?.();
      resizeCleanupRef.current = null;
    };
  }, []);

  // Auto-hydrate once when a Canvas card appears in extension mode (e.g. already loaded underneath in Gemini)
  useEffect(() => {
    if (!isLoading || hasPreview || !isExtensionMode() || autoHydratedRef.current) return;
    autoHydratedRef.current = true;
    const t = window.setTimeout(() => {
      triggerHydrateCanvas();
    }, 250);
    return () => window.clearTimeout(t);
  }, [isLoading, hasPreview, triggerHydrateCanvas]);

  useEffect(() => {
    if (!isFullscreen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsFullscreen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isFullscreen]);

  const handleCopy = async () => {
    if (!hasCode) return;
    try {
      await navigator.clipboard.writeText(sourceCode);
      setCopied(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        setCopied(false);
      }, 1600);
    } catch {
      // Ignore clipboard denial
    }
  };

  const handleExport = () => {
    if (!hasCode) return;
    const ext = codeLanguage === 'svg' ? 'svg' : 'html';
    const mime = codeLanguage === 'svg' ? 'image/svg+xml;charset=utf-8' : 'text/html;charset=utf-8';
    const blob = new Blob([sourceCode], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${slugifyFilename(title)}.${ext}`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };

  const handleStartResize = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    resizeCleanupRef.current?.();
    const startY = e.clientY;
    const startHeight = customHeight ?? 560;
    const onMove = (ev: PointerEvent) => {
      const next = Math.max(320, Math.min(1100, Math.round(startHeight + (ev.clientY - startY))));
      setCustomHeight(next);
    };
    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', cleanup);
      window.removeEventListener('pointercancel', cleanup);
      if (resizeCleanupRef.current === cleanup) {
        resizeCleanupRef.current = null;
      }
    };
    resizeCleanupRef.current = cleanup;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', cleanup);
    window.addEventListener('pointercancel', cleanup);
  };

  if (isLoading && !hasPreview) {
    const showSpinner = isHydratingCard || (!canvasTitle && !hydrateTimedOut);
    return (
      <div
        data-testid="interactive-app-loading-card"
        className="my-4 rounded-2xl border border-slate-200/90 dark:border-slate-700/80 bg-gradient-to-br from-slate-50 via-white to-blue-50/40 dark:from-[#161c28] dark:via-[#141923] dark:to-blue-950/25 px-5 py-5 shadow-2xs"
      >
        <div className="flex flex-wrap items-center justify-between gap-3.5">
          <div className="flex items-center gap-3.5 min-w-0 flex-1">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-blue-600/10 dark:bg-blue-500/15 text-blue-600 dark:text-blue-400">
              {showSpinner ? (
                <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" />
              ) : (
                <Sparkles className="h-5 w-5" aria-hidden="true" />
              )}
            </div>
            <div className="min-w-0 flex-1">
              <div className="font-display text-[14.5px] font-semibold text-slate-900 dark:text-slate-100">
                {title}
              </div>
              <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                {isHydratingCard
                  ? 'Interaktive Vorschau wird aus Gemini geladen…'
                  : hydrateTimedOut
                    ? 'Vorschau konnte noch nicht aus Gemini gelesen werden. Klicke „Vorschau laden“, sobald Gemini fertig ist.'
                    : subtitle || 'Klicke „Vorschau laden“, um diese interaktive Web-Anwendung zu öffnen.'}
              </div>
            </div>
          </div>
          {isExtensionMode() && (
            <button
              type="button"
              disabled={isHydratingCard}
              onClick={triggerHydrateCanvas}
              className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 disabled:opacity-60 transition-colors cursor-pointer shrink-0"
            >
              {isHydratingCard ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-600 dark:text-blue-400" aria-hidden="true" />
              ) : canvasTitle ? (
                <Eye className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" aria-hidden="true" />
              ) : (
                <RotateCw className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>
                {isHydratingCard
                  ? 'Wird geladen…'
                  : canvasTitle
                    ? 'Vorschau laden'
                    : 'Synchronisieren'}
              </span>
            </button>
          )}
        </div>
      </div>
    );
  }

  const renderCardContent = (fullscreenMode: boolean) => (
    <div
      data-testid={fullscreenMode ? 'interactive-app-fullscreen-card' : 'interactive-app-card'}
      className={
        fullscreenMode
          ? 'flex flex-col w-full h-full max-w-[1440px] max-h-[94vh] rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#141923] shadow-2xl overflow-hidden'
          : 'my-4 rounded-2xl border border-slate-200/90 dark:border-slate-700/80 bg-white dark:bg-[#141923] shadow-xs overflow-hidden'
      }
    >
      {/* Gemini-style Interactive App Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 border-b border-slate-200/85 dark:border-slate-800 bg-[#f8fafd] dark:bg-[#181f2c]">
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-blue-600/10 dark:bg-blue-500/15 text-blue-600 dark:text-blue-400">
            <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
          </span>
          <span className="font-display text-[14px] font-medium text-slate-900 dark:text-slate-100 truncate">
            {title}
          </span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {/* Code | Preview Segmented Pill */}
          {hasCode && hasPreview && (
            <div
              role="tablist"
              aria-label="Ansicht wechseln"
              className="inline-flex items-center rounded-full bg-slate-200/80 dark:bg-slate-800/90 p-0.5 text-xs font-medium"
            >
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'code'}
                onClick={() => setActiveTab('code')}
                data-testid="interactive-app-tab-code"
                className={`inline-flex items-center gap-1 rounded-full px-3 py-1 transition-all cursor-pointer ${
                  activeTab === 'code'
                    ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-2xs'
                    : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <Code2 className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Code</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'preview'}
                onClick={() => setActiveTab('preview')}
                data-testid="interactive-app-tab-preview"
                className={`inline-flex items-center gap-1 rounded-full px-3 py-1 transition-all cursor-pointer ${
                  activeTab === 'preview'
                    ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-2xs'
                    : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Preview</span>
              </button>
            </div>
          )}

          {/* Export Button */}
          {hasCode && (
            <button
              type="button"
              onClick={handleExport}
              title={`Als .${codeLanguage === 'svg' ? 'svg' : 'html'}-Datei herunterladen`}
              data-testid="interactive-app-export"
              className="inline-flex items-center gap-1.5 rounded-full border border-slate-200/90 dark:border-slate-700 bg-white dark:bg-slate-800/80 px-2.5 py-1 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 transition-colors cursor-pointer"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="hidden sm:inline">Export</span>
            </button>
          )}

          {/* Copy Code */}
          {hasCode && (
            <button
              type="button"
              onClick={handleCopy}
              title={copied ? 'Kopiert!' : 'Code kopieren'}
              aria-label="Code kopieren"
              className="inline-flex h-7 w-7 items-center justify-center rounded-full text-slate-500 hover:bg-slate-200/70 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-700/80 dark:hover:text-white transition-colors cursor-pointer"
            >
              {copied ? (
                <Check className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
              ) : (
                <Copy className="h-3.5 w-3.5" aria-hidden="true" />
              )}
            </button>
          )}

          {/* Reload Interactive Preview */}
          {hasPreview && activeTab === 'preview' && (
            <button
              type="button"
              onClick={() => setReloadKey((k) => k + 1)}
              title="Visualisierung zurücksetzen"
              aria-label="Visualisierung zurücksetzen"
              className="inline-flex h-7 w-7 items-center justify-center rounded-full text-slate-500 hover:bg-slate-200/70 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-700/80 dark:hover:text-white transition-colors cursor-pointer"
            >
              <RotateCw className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          )}

          {/* Open in new tab / download standalone HTML (never execute untrusted HTML in same-origin blob tab) */}
          {htmlCode ? (
            <button
              type="button"
              onClick={() => openHtmlSafely(htmlCode, title)}
              title="Als eigenständige HTML-Datei herunterladen"
              aria-label="Als eigenständige HTML-Datei herunterladen"
              className="inline-flex h-7 w-7 items-center justify-center rounded-full text-slate-500 hover:bg-slate-200/70 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-700/80 dark:hover:text-white transition-colors cursor-pointer"
            >
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          ) : frameUrl && !isScfFrame ? (
            <a
              href={frameUrl}
              target="_blank"
              rel="noopener noreferrer"
              title="In neuem Tab öffnen"
              aria-label="In neuem Tab öffnen"
              className="inline-flex h-7 w-7 items-center justify-center rounded-full text-slate-500 hover:bg-slate-200/70 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-700/80 dark:hover:text-white transition-colors"
            >
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
            </a>
          ) : frameUrl && isExtensionMode() && messageGeminiChatId ? (
            <button
              type="button"
              onClick={handleOpenInGemini}
              title="In Gemini öffnen"
              aria-label="In Gemini öffnen"
              className="inline-flex h-7 w-7 items-center justify-center rounded-full text-slate-500 hover:bg-slate-200/70 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-700/80 dark:hover:text-white transition-colors cursor-pointer"
            >
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          ) : null}

          {/* Fullscreen Toggle */}
          <button
            type="button"
            onClick={() => setIsFullscreen((prev) => !prev)}
            title={fullscreenMode ? 'Vollbild schließen (Esc)' : 'Im Vollbild öffnen'}
            aria-label={fullscreenMode ? 'Vollbild schließen' : 'Im Vollbild öffnen'}
            data-testid="interactive-app-fullscreen-toggle"
            className="inline-flex h-7 w-7 items-center justify-center rounded-full text-slate-500 hover:bg-slate-200/70 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-700/80 dark:hover:text-white transition-colors cursor-pointer"
          >
            {fullscreenMode ? (
              <X className="h-4 w-4" aria-hidden="true" />
            ) : (
              <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />
            )}
          </button>
        </div>
      </div>

      {/* Body: Live Preview or Code */}
      {activeTab === 'code' && hasCode ? (
        <div
          data-testid="interactive-app-code-view"
          className={
            fullscreenMode
              ? 'flex-1 overflow-auto bg-[#0f131b] text-slate-200 p-4 font-mono text-xs leading-relaxed'
              : 'max-h-[560px] overflow-auto bg-[#0f131b] text-slate-200 p-4 font-mono text-xs leading-relaxed'
          }
        >
          <pre className="!m-0 !p-0 !bg-transparent !text-inherit whitespace-pre overflow-x-auto">
            <code>{sourceCode}</code>
          </pre>
        </div>
      ) : (
        <div className={fullscreenMode ? 'flex-1 min-h-0 bg-white' : 'relative bg-white'}>
          {!fullscreenMode && isFullscreen ? (
            <div
              style={customHeight ? { height: `${customHeight}px` } : undefined}
              className={`flex flex-col items-center justify-center gap-2 bg-slate-50 dark:bg-[#141923] text-xs text-slate-500 dark:text-slate-400 ${
                customHeight ? '' : 'h-[560px]'
              }`}
            >
              <span>Wird im Vollbildmodus angezeigt…</span>
            </div>
          ) : (
            <SandboxIframe
              html={htmlCode}
              frameUrl={frameUrl}
              preferNativePortal={preferNativePortal}
              onSandboxRuntimeError={setRuntimeError}
              title={title}
              reloadKey={reloadKey}
              onReload={() => {
                setRuntimeError(null);
                setReloadKey((k) => k + 1);
              }}
              heightClass={fullscreenMode ? 'h-full' : 'h-[560px]'}
              heightPx={fullscreenMode ? undefined : customHeight}
              fullscreen={fullscreenMode}
              portalPaused={!fullscreenMode && isFullscreen}
              onSyncCode={handleSyncCode}
              onOpenInGemini={messageGeminiChatId ? handleOpenInGemini : undefined}
              onPortalStatusChange={setPortalStatus}
            />
          )}
          {(canSwitchPortal || runtimeError) && !fullscreenMode && (
            <div className="px-3.5 py-1.5 border-t border-slate-200/80 dark:border-slate-800 bg-slate-50/90 dark:bg-[#181f2c] flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600 dark:text-slate-300">
              <span className="truncate">
                {runtimeError && !preferNativePortal
                  ? `Sandbox-Hinweis: ${runtimeError}`
                  : preferNativePortal
                    ? 'Ansicht: Gemini Live-Portal'
                    : 'Ansicht: Lokale Sandbox'}
              </span>
              {canSwitchPortal && (
                <button
                  type="button"
                  onClick={() => {
                    setRuntimeError(null);
                    setPreferNativePortal((p) => !p);
                  }}
                  className="inline-flex items-center gap-1 rounded-full border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2.5 py-0.5 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 cursor-pointer shrink-0"
                >
                  <span>
                    {preferNativePortal ? 'Zur lokalen Sandbox wechseln' : 'Als Gemini-Live laden'}
                  </span>
                </button>
              )}
            </div>
          )}
          {frameUrl && !htmlCode && isExtensionMode() && (
            <div className="px-3.5 py-2 border-t border-slate-200/80 dark:border-slate-800 bg-slate-50/90 dark:bg-[#181f2c] flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-slate-600 dark:text-slate-300">
              <span>
                {portalStatus === 'attached'
                  ? 'Live über Gemini-Vorschau verbunden'
                  : portalStatus === 'unavailable'
                    ? 'Vorschau bereit zur Synchronisierung'
                    : 'Verbinde mit Gemini-Vorschau…'}
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleSyncCode}
                  className="inline-flex items-center gap-1 rounded-full border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2.5 py-0.5 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 cursor-pointer"
                >
                  <RotateCw className="h-3 w-3" aria-hidden="true" />
                  <span>Code synchronisieren</span>
                </button>
                {!isScfFrame ? (
                  <a
                    href={frameUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 rounded-full bg-blue-600 px-2.5 py-0.5 text-[11px] font-medium text-white hover:bg-blue-700 no-underline"
                  >
                    <ExternalLink className="h-3 w-3" aria-hidden="true" />
                    <span>Im Tab öffnen</span>
                  </a>
                ) : messageGeminiChatId ? (
                  <button
                    type="button"
                    onClick={handleOpenInGemini}
                    className="inline-flex items-center gap-1 rounded-full bg-blue-600 px-2.5 py-0.5 text-[11px] font-medium text-white hover:bg-blue-700 cursor-pointer"
                  >
                    <ExternalLink className="h-3 w-3" aria-hidden="true" />
                    <span>In Gemini öffnen</span>
                  </button>
                ) : null}
              </div>
            </div>
          )}
          {!fullscreenMode && (
            <div
              onPointerDown={handleStartResize}
              title="Ziehen, um die Höhe anzupassen · Doppelklick zum Zurücksetzen"
              onDoubleClick={() => setCustomHeight(undefined)}
              className="flex items-center justify-center h-3.5 bg-slate-50 dark:bg-[#181f2c] border-t border-slate-200/75 dark:border-slate-800 cursor-ns-resize select-none hover:bg-blue-50/70 dark:hover:bg-slate-800 transition-colors"
            >
              <span className="h-1 w-10 rounded-full bg-slate-300 dark:bg-slate-600" />
            </div>
          )}
        </div>
      )}

      {fullscreenMode && (
        <div className="px-4 py-1.5 border-t border-slate-200/80 dark:border-slate-800 bg-[#f8fafd] dark:bg-[#181f2c] flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
          <span>Interaktive Sandbox — lokal & isoliert ausgeführt</span>
          <button
            type="button"
            onClick={() => setIsFullscreen(false)}
            className="inline-flex items-center gap-1 font-medium text-slate-700 dark:text-slate-200 hover:text-blue-600 dark:hover:text-blue-400 cursor-pointer"
          >
            <Minimize2 className="h-3 w-3" aria-hidden="true" />
            <span>Schließen (Esc)</span>
          </button>
        </div>
      )}
    </div>
  );

  return (
    <>
      {renderCardContent(false)}
      {isFullscreen &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-label={title}
            onClick={(e) => {
              if (e.target === e.currentTarget) setIsFullscreen(false);
            }}
            className="fixed inset-0 z-[9998] bg-slate-950/65 backdrop-blur-xs p-3 sm:p-6 flex items-center justify-center"
          >
            {renderCardContent(true)}
          </div>,
          document.body
        )}
    </>
  );
}

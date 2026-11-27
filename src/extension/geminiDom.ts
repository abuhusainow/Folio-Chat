import { extractGeminiChatId } from '../utils/geminiSync';
import { stripOuterMathDelimiters } from '../utils/mathNormalize';
import type {
  GeminiModelOption,
  GeminiPromptAttachment,
  GeminiResponseAction,
  GeminiThinkingLevelOption,
  GeminiToolOption,
  GeminiUiState,
  RegenerateMode,
  ScrapedGeminiChat,
  ScrapedGeminiMessage,
} from './types';

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

interface MainWorldResponseDetail {
  reqId?: string;
  ok?: boolean;
  dataUrl?: string;
  mimeType?: string;
  size?: number;
  text?: string;
  code?: string;
  source?: string;
  error?: string;
}

/**
 * Sends a request across the ISOLATED <-> MAIN world boundary via `CustomEvent`
 * to `mainWorld.ts` (installed at `document_start`). Gracefully times out when
 * running outside the Chrome Extension (e.g. unit tests / JSDOM).
 */
function requestMainWorld(
  payload: Record<string, unknown>,
  timeoutMs = 750
): Promise<MainWorldResponseDetail | null> {
  if (typeof window === 'undefined' || typeof CustomEvent !== 'function') {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    const reqId = `mw_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
    let settled = false;

    const finish = (res: MainWorldResponseDetail | null) => {
      if (settled) return;
      settled = true;
      window.removeEventListener('folio-main-res', onRes);
      window.clearTimeout(timer);
      resolve(res);
    };

    const onRes = (ev: Event) => {
      const detail = (ev as CustomEvent<MainWorldResponseDetail>).detail;
      if (!detail || detail.reqId !== reqId) return;
      finish(detail);
    };

    const timer = window.setTimeout(() => finish(null), timeoutMs);
    window.addEventListener('folio-main-res', onRes);
    window.dispatchEvent(new CustomEvent('folio-main-req', { detail: { ...payload, reqId } }));
  });
}

export async function fetchBlobDataUrlFromMainWorld(
  url: string
): Promise<{ dataUrl: string; mimeType: string; size?: number } | null> {
  if (!url.startsWith('blob:')) return null;
  const res = await requestMainWorld({ action: 'GET_BLOB_DATA_URL', url }, 1200);
  if (res?.ok && typeof res.dataUrl === 'string' && res.dataUrl.startsWith('data:')) {
    return {
      dataUrl: res.dataUrl,
      mimeType: res.mimeType || 'application/octet-stream',
      size: res.size,
    };
  }
  return null;
}

export async function fetchBlobTextFromMainWorld(url: string): Promise<string> {
  if (!url.startsWith('blob:')) return '';
  const res = await requestMainWorld({ action: 'GET_BLOB_TEXT', url }, 1200);
  if (res?.ok && typeof res.text === 'string' && res.text.trim().length > 0) {
    return res.text.trim();
  }
  return '';
}

export async function extractEditorCodeFromMainWorld(scope?: Element): Promise<string> {
  if (typeof window === 'undefined' || typeof CustomEvent !== 'function') {
    return '';
  }
  let targetId: string | undefined;
  if (scope && typeof scope.setAttribute === 'function') {
    targetId = `ext_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    scope.setAttribute('data-folio-extract-target', targetId);
  }
  try {
    const res = await requestMainWorld(
      { action: 'EXTRACT_EDITOR_CODE', targetId },
      900
    );
    if (res?.ok && typeof res.code === 'string' && res.code.trim().length > 0) {
      return res.code.trim();
    }
    return '';
  } finally {
    if (scope && targetId && typeof scope.removeAttribute === 'function') {
      scope.removeAttribute('data-folio-extract-target');
    }
  }
}

export async function getCapturedHtmlFromMainWorld(titleHint?: string): Promise<string> {
  if (typeof window === 'undefined' || typeof CustomEvent !== 'function') {
    return '';
  }
  const res = await requestMainWorld({ action: 'GET_CAPTURED_HTML', titleHint }, 600);
  if (res?.ok && typeof res.code === 'string' && res.code.trim().length >= 120) {
    return res.code.trim();
  }
  return '';
}

export function clearCapturedHtmlInMainWorld(): void {
  if (typeof window === 'undefined' || typeof CustomEvent !== 'function') {
    return;
  }
  try {
    const reqId = `mw_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
    window.dispatchEvent(
      new CustomEvent('folio-main-req', { detail: { action: 'CLEAR_CAPTURED_HTML', reqId } })
    );
  } catch {
    // Ignore detached/restricted window
  }
}

function isVisible(el: Element | null): el is HTMLElement {
  if (!el) return false;
  if (typeof HTMLElement !== 'undefined' && !(el instanceof HTMLElement)) return false;
  if (typeof window === 'undefined' || typeof window.getComputedStyle !== 'function') {
    return true;
  }
  const style = window.getComputedStyle(el);
  if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
    return false;
  }
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

function isContentImage(img: HTMLImageElement): boolean {
  const src =
    img.getAttribute('data-folio-persisted-src') ||
    img.currentSrc ||
    img.getAttribute('src') ||
    '';
  if (!src || src.startsWith('data:image/svg+xml')) return false;

  const cls = (img.className || '').toLowerCase();
  const alt = (img.getAttribute('alt') || '').toLowerCase();
  if (
    cls.includes('avatar') ||
    cls.includes('favicon') ||
    cls.includes('icon') ||
    alt.includes('avatar') ||
    alt.includes('profile')
  ) {
    return false;
  }

  // Skip tiny UI icons (when dimensions are known)
  const w = img.naturalWidth || img.width || (typeof img.getBoundingClientRect === 'function' ? img.getBoundingClientRect().width : 0);
  const h = img.naturalHeight || img.height || (typeof img.getBoundingClientRect === 'function' ? img.getBoundingClientRect().height : 0);
  if (w > 0 && h > 0 && w < 48 && h < 48) {
    return false;
  }

  return true;
}

export function resolveImageSrc(img: HTMLImageElement): string {
  const persisted = img.getAttribute('data-folio-persisted-src')?.trim();
  if (persisted) return persisted;
  // Preserve exact src (including authenticated googleusercontent.com URLs and live blob: URLs)
  return (img.currentSrc || img.getAttribute('src') || '').trim();
}

const MAX_BLOB_DATA_URL_BYTES = 6 * 1024 * 1024; // 6 MB cap for animated GIFs / WebPs
const STATIC_IMAGE_CANVAS_THRESHOLD = 1.5 * 1024 * 1024; // Re-encode static >1.5 MB PNGs via WebP/JPEG

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () =>
      typeof reader.result === 'string'
        ? resolve(reader.result)
        : reject(new Error('FileReader result empty'));
    reader.onerror = () => reject(new Error('FileReader failed'));
    reader.readAsDataURL(blob);
  });
}

/**
 * Draws an already-decoded `<img>` element onto an offscreen canvas and encodes it
 * as WebP (or JPEG fallback). Crucial when Gemini revokes a `blob:` URL right after
 * decoding the image into the DOM (`fetch(blobUrl)` fails, but live pixels are still intact!).
 */
export function drawImageElementToDataUrl(img: HTMLImageElement, maxDim = 1440): string {
  if (typeof document === 'undefined') return '';
  const natW = img.naturalWidth || 0;
  const natH = img.naturalHeight || 0;
  if (!img.complete || natW < 2 || natH < 2) return '';

  const scale = Math.min(1, maxDim / Math.max(natW, natH));
  const targetW = Math.max(1, Math.round(natW * scale));
  const targetH = Math.max(1, Math.round(natH * scale));

  try {
    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) return '';
    ctx.drawImage(img, 0, 0, targetW, targetH);

    const webp = canvas.toDataURL('image/webp', 0.9);
    if (webp.startsWith('data:image/webp') && webp.length <= 2_600_000) {
      return webp;
    }
    const jpeg = canvas.toDataURL('image/jpeg', 0.86);
    if (jpeg.startsWith('data:image/jpeg') && jpeg.length <= 2_600_000) {
      return jpeg;
    }
    return webp.startsWith('data:image/') ? webp : '';
  } catch {
    // Tainted cross-origin canvas or unsupported environment
    return '';
  }
}

async function waitForImageDecode(img: HTMLImageElement, timeoutMs = 2200): Promise<void> {
  if (img.complete && img.naturalWidth > 0) return;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (img.complete && img.naturalWidth > 0) return;
    await sleep(100);
  }
}

/**
 * Captures a short-lived `blob:` image from Gemini's DOM into a permanent `data:` URL:
 * 1. Queries our MAIN-world `URL.createObjectURL` interceptor first (lossless even after `URL.revokeObjectURL()`!).
 * 2. Tries direct `fetch(blobUrl)` -> `FileReader` so animated GIFs and WebPs keep all frames.
 * 3. Falls back to `<canvas>` pixel capture (with eager decoding) for already-decoded DOM images.
 */
export async function captureLiveImageAsDataUrl(img: HTMLImageElement): Promise<string> {
  const existing = img.getAttribute('data-folio-persisted-src')?.trim();
  if (existing) return existing;

  const src = (img.currentSrc || img.getAttribute('src') || '').trim();
  if (!src || !src.startsWith('blob:')) return '';

  // Ensure lazy images still decode while Folio overlay sits on top
  try {
    if (img.loading === 'lazy') img.loading = 'eager';
  } catch {
    // Ignore read-only environments
  }

  // Strategy 1: MAIN-world Blob cache (immune to URL.revokeObjectURL!)
  const fromMain = await fetchBlobDataUrlFromMainWorld(src);
  if (fromMain?.dataUrl) {
    const mime = (fromMain.mimeType || '').toLowerCase();
    const isAnimatedCandidate = mime.includes('gif') || mime.includes('webp');
    const approxBytes = fromMain.size ?? Math.round((fromMain.dataUrl.length * 3) / 4);
    if (
      fromMain.dataUrl.startsWith('data:image/') &&
      (isAnimatedCandidate || approxBytes <= STATIC_IMAGE_CANVAS_THRESHOLD)
    ) {
      return fromMain.dataUrl;
    }
    await waitForImageDecode(img, 1400);
    const compact = drawImageElementToDataUrl(img);
    if (compact) return compact;
    if (fromMain.dataUrl.startsWith('data:image/') && approxBytes <= MAX_BLOB_DATA_URL_BYTES) {
      return fromMain.dataUrl;
    }
  }

  // Strategy 2: Direct same-origin fetch(blobUrl)
  if (typeof fetch === 'function' && typeof FileReader === 'function') {
    try {
      const res = await fetch(src);
      if (res.ok) {
        const blob = await res.blob();
        const mime = (blob.type || '').toLowerCase();
        const isAnimatedCandidate = mime.includes('gif') || mime.includes('webp');
        if (
          blob.size > 0 &&
          blob.size <= MAX_BLOB_DATA_URL_BYTES &&
          (isAnimatedCandidate || blob.size <= STATIC_IMAGE_CANVAS_THRESHOLD)
        ) {
          const dataUrl = await blobToDataUrl(blob);
          if (dataUrl.startsWith('data:image/')) {
            return dataUrl;
          }
        }
        // Large static image: try compact canvas WebP/JPEG first, fallback to raw blob if <= cap
        await waitForImageDecode(img, 1400);
        const compact = drawImageElementToDataUrl(img);
        if (compact) return compact;
        if (blob.size > 0 && blob.size <= MAX_BLOB_DATA_URL_BYTES) {
          const dataUrl = await blobToDataUrl(blob);
          if (dataUrl.startsWith('data:image/')) return dataUrl;
        }
      }
    } catch {
      // Expected when Gemini calls URL.revokeObjectURL() right after decoding into <img>
    }
  }

  // Strategy 3: Wait for image decode and draw live pixels onto offscreen canvas
  if (typeof img.decode === 'function') {
    try {
      await Promise.race([img.decode(), sleep(1800)]);
    } catch {
      // Ignore decode rejection
    }
  }
  await waitForImageDecode(img, 2400);
  return drawImageElementToDataUrl(img);
}

/**
 * Hydrates all `blob:` content images inside `container` by persisting their real bytes/pixels
 * onto `data-folio-persisted-src` so they never break after revocation or tab reload.
 */
export async function hydrateBlobMediaInTurn(container: Element): Promise<boolean> {
  const imgs = queryAllDeep<HTMLImageElement>(container, 'img');
  let hydratedAny = false;

  for (const img of imgs) {
    if (img.getAttribute('data-folio-persisted-src')) continue;
    const rawSrc = (img.currentSrc || img.getAttribute('src') || '').trim();
    if (!rawSrc.startsWith('blob:')) continue;
    if (!isContentImage(img)) continue;

    const attempts = Number(img.getAttribute('data-folio-blob-attempts') ?? '0');
    if (attempts >= 5) continue;

    const dataUrl = await captureLiveImageAsDataUrl(img);
    if (dataUrl) {
      img.setAttribute('data-folio-persisted-src', dataUrl);
      hydratedAny = true;
    } else if (img.complete) {
      // Only burn an attempt after the image finished loading/failing (don't penalize slow network decodes)
      img.setAttribute('data-folio-blob-attempts', String(attempts + 1));
    }
  }

  return hydratedAny;
}

export function hasUnhydratedBlobMediaInDocument(): boolean {
  if (typeof document === 'undefined' || !document.body) return false;
  const imgs = queryAllDeep<HTMLImageElement>(document.body, 'img');
  return imgs.some((img) => {
    if (img.getAttribute('data-folio-persisted-src')) return false;
    const rawSrc = (img.currentSrc || img.getAttribute('src') || '').trim();
    if (!rawSrc.startsWith('blob:')) return false;
    const attempts = Number(img.getAttribute('data-folio-blob-attempts') ?? '0');
    if (attempts >= 5) return false;
    return isContentImage(img);
  });
}

export async function hydrateBlobMediaInDocument(): Promise<boolean> {
  if (typeof document === 'undefined' || !document.body) return false;
  return hydrateBlobMediaInTurn(document.body);
}

/**
 * Detects whether Gemini is currently generating or decoding an AI image/video in `container`
 * so `observeGeminiResponse` does not finalize before the image finishes rendering.
 */
export function hasGeneratingMedia(container: Element): boolean {
  const mediaLoaders = queryAllDeep(
    container,
    'generated-image mat-progress-spinner, generated-image mat-progress-bar, generated-image [role="progressbar"], generated-image .shimmer, generated-image .loading, image-generation-progress, [data-test-id*="image-generation-loading"], [class*="image-placeholder"], [class*="generating-image"]'
  );
  if (mediaLoaders.length > 0) return true;

  const genImageHosts = queryAllDeep(container, 'generated-image, single-image');
  for (const host of genImageHosts) {
    const imgs = queryAllDeep<HTMLImageElement>(host, 'img').filter(isContentImage);
    if (imgs.length === 0) {
      const txt = (host.textContent ?? '').toLowerCase();
      if (!txt || /erstell|generier|loading|creating|generating|bild/.test(txt)) {
        return true;
      }
    } else if (imgs.some((img) => !img.complete || img.naturalWidth === 0)) {
      return true;
    }
  }

  // Also wait briefly if a freshly inserted blob: image hasn't decoded yet
  const blobImgs = queryAllDeep<HTMLImageElement>(container, 'img').filter((img) => {
    const s = (img.currentSrc || img.getAttribute('src') || '').trim();
    return s.startsWith('blob:') && isContentImage(img);
  });
  if (blobImgs.some((img) => !img.complete || img.naturalWidth === 0)) {
    return true;
  }

  return false;
}

/**
 * Last-resort live DOM pixel lookup for a revoked `blob:` URL requested via `FOLIO_FETCH_MEDIA`.
 */
export function captureLiveImageBySrc(targetUrl: string): string {
  if (typeof document === 'undefined' || !document.body || !targetUrl) return '';
  const imgs = queryAllDeep<HTMLImageElement>(document.body, 'img');
  for (const img of imgs) {
    const cur = (img.currentSrc || '').trim();
    const attr = (img.getAttribute('src') || '').trim();
    if (cur === targetUrl || attr === targetUrl) {
      const persisted = img.getAttribute('data-folio-persisted-src')?.trim();
      if (persisted) return persisted;
      const drawn = drawImageElementToDataUrl(img);
      if (drawn) {
        img.setAttribute('data-folio-persisted-src', drawn);
        return drawn;
      }
    }
  }
  return '';
}

/**
 * Full multi-layer recovery for a `blob:` URL requested via `FOLIO_FETCH_MEDIA`:
 * 1. MAIN-world `URL.createObjectURL` cache (immune to revocation)
 * 2. Direct `fetch(blobUrl)`
 * 3. Live DOM `<canvas>` capture from matching `<img>`
 */
export async function recoverBlobMediaDataUrl(
  targetUrl: string
): Promise<{ dataUrl: string; mimeType: string } | null> {
  if (!targetUrl.startsWith('blob:')) return null;

  const fromMain = await fetchBlobDataUrlFromMainWorld(targetUrl);
  if (fromMain?.dataUrl) {
    return {
      dataUrl: fromMain.dataUrl,
      mimeType: fromMain.mimeType || 'image/png',
    };
  }

  if (typeof fetch === 'function' && typeof FileReader === 'function') {
    try {
      const res = await fetch(targetUrl);
      if (res.ok) {
        const blob = await res.blob();
        const dataUrl = await blobToDataUrl(blob);
        if (dataUrl.startsWith('data:')) {
          return {
            dataUrl,
            mimeType: blob.type || 'application/octet-stream',
          };
        }
      }
    } catch {
      // Fall through to live DOM pixel capture
    }
  }

  const canvasDataUrl = captureLiveImageBySrc(targetUrl);
  if (canvasDataUrl) {
    const mimeMatch = /^data:([^;]+);/i.exec(canvasDataUrl);
    return {
      dataUrl: canvasDataUrl,
      mimeType: mimeMatch?.[1] || 'image/webp',
    };
  }

  return null;
}

function imgToMarkdown(img: HTMLImageElement): string {
  if (!isContentImage(img)) return '';
  const src = resolveImageSrc(img);
  if (!src) return '';
  let alt = (img.getAttribute('alt') || 'Bild')
    .replace(/[\[\]\r\n]/g, ' ')
    .replace(/^[\s,;:–—-]+/, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (/^ai generated$/i.test(alt)) alt = 'KI-generiertes Bild';
  return `\n\n![${alt || 'Bild'}](${src})\n\n`;
}

export function extractYouTubeVideoId(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl, 'https://www.youtube.com');
    const host = parsed.hostname.replace(/^www\./i, '').toLowerCase();
    if (host === 'youtu.be') {
      const id = parsed.pathname.split('/').filter(Boolean)[0] ?? '';
      return /^[a-zA-Z0-9_-]{6,20}$/.test(id) ? id : null;
    }
    if (host === 'youtube.com' || host === 'm.youtube.com' || host === 'youtube-nocookie.com') {
      const v = parsed.searchParams.get('v');
      if (v && /^[a-zA-Z0-9_-]{6,20}$/.test(v)) return v;
      const match = parsed.pathname.match(/^\/(?:embed|shorts|live|v)\/([a-zA-Z0-9_-]{6,20})/);
      if (match) return match[1];
    }
  } catch {
    // Ignore malformed URLs
  }
  return null;
}

function videoToMarkdown(video: HTMLVideoElement): string {
  const sourceEl = video.querySelector<HTMLSourceElement>('source[src]');
  const src = (
    video.currentSrc ||
    video.getAttribute('src') ||
    sourceEl?.getAttribute('src') ||
    ''
  ).trim();
  if (!src) return '';
  const poster = (video.getAttribute('poster') || '').trim() || undefined;
  const loop = video.hasAttribute('loop') || Boolean(video.loop);
  const muted = video.hasAttribute('muted') || Boolean(video.muted);
  const isAiGenerated = Boolean(
    video.closest('generated-video, [data-test-id*="generated-video"], [class*="generated-video"]') ||
      /googleusercontent\.com|usercontent\.google\.com/i.test(src)
  );
  const title = (
    video.getAttribute('aria-label') ||
    video.getAttribute('title') ||
    (loop && muted ? 'Animiertes GIF' : isAiGenerated ? 'KI-generiertes Video' : 'Video')
  ).trim();
  return `\n\n\`\`\`folio-video\n${JSON.stringify({
    src,
    poster,
    title,
    loop,
    muted,
    isAiGenerated,
  })}\n\`\`\`\n\n`;
}

function audioToMarkdown(audio: HTMLAudioElement): string {
  const sourceEl = audio.querySelector<HTMLSourceElement>('source[src]');
  const src = (
    audio.currentSrc ||
    audio.getAttribute('src') ||
    sourceEl?.getAttribute('src') ||
    ''
  ).trim();
  if (!src) return '';
  const title = (audio.getAttribute('aria-label') || audio.getAttribute('title') || 'Audio').trim();
  return `\n\n\`\`\`folio-audio\n${JSON.stringify({ src, title })}\n\`\`\`\n\n`;
}

function youtubeElementToMarkdown(el: Element): string {
  const iframe = el.tagName.toLowerCase() === 'iframe' ? el : el.querySelector('iframe[src]');
  const anchor = el.tagName.toLowerCase() === 'a' ? el : el.querySelector('a[href]');
  const rawUrl = (iframe?.getAttribute('src') || anchor?.getAttribute('href') || '').trim();
  const videoId = rawUrl ? extractYouTubeVideoId(rawUrl) : null;
  if (!videoId) return '';

  const titleEl = el.querySelector('[class*="title"], h1, h2, h3, h4, .video-title');
  const channelEl = el.querySelector('[class*="channel"], [class*="author"], .channel-name');
  const title = (
    titleEl?.textContent ||
    anchor?.getAttribute('title') ||
    anchor?.getAttribute('aria-label') ||
    iframe?.getAttribute('title') ||
    'YouTube-Video'
  )
    .replace(/\s+/g, ' ')
    .trim();
  const channel = (channelEl?.textContent || '').replace(/\s+/g, ' ').trim() || undefined;
  const watchUrl = `https://www.youtube.com/watch?v=${videoId}`;

  return `\n\n\`\`\`folio-youtube\n${JSON.stringify({
    videoId,
    title,
    channel,
    url: watchUrl,
  })}\n\`\`\`\n\n`;
}

function escapeMdTitle(str: string): string {
  return str.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\s+/g, ' ').trim();
}

interface ScrapedSourceMeta {
  href: string;
  label: string;
  title: string;
  snippet: string;
}

const DOMAIN_TEXT_RE = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i;

const UI_BUTTON_NOISE_RE =
  /^(copy|kopieren|share|teilen|more|mehr|more options|weitere optionen|weitere optionen anzeigen|listen|anhören|vorlesen|good response|bad response|gute antwort|schlechte antwort|regenerate|wiederholen|nochmal|show drafts|entwürfe|entwürfe anzeigen|modify|bearbeiten|export|exportieren|code|quellcode|preview|vorschau|open|öffnen|view|anzeigen|run|ausführen|thoughts|gedanken|show thinking|gedanken anzeigen|sources|quellen|feedback|close|schließen|cancel|abbrechen|stop|stopp|download|herunterladen|fullscreen|vollbild)$/i;

/**
 * Decodes real external `https://...` URLs embedded inside Gemini's `jslog` attribute
 * (e.g., `BardVeMetadataKey:<base64>` on `source-inline-chip` citation buttons).
 */
export function extractUrlFromJslog(el: Element): string {
  const candidates: string[] = [];
  const own = el.getAttribute('jslog');
  if (own) candidates.push(own);
  const parentJslog = el.parentElement?.getAttribute('jslog');
  if (parentJslog) candidates.push(parentJslog);

  const urlRe = /https?:\/\/[^\s"'<>\\)\]]+/i;
  for (const raw of candidates) {
    // 1. Direct URL in raw jslog
    const directMatch = raw.match(urlRe);
    if (directMatch) return directMatch[0];

    // 2. Base64-encoded BardVeMetadataKey payload
    const b64Match = raw.match(/BardVeMetadataKey:([A-Za-z0-9+/_=-]{12,})/);
    if (b64Match) {
      try {
        const normalized = b64Match[1].replace(/-/g, '+').replace(/_/g, '/');
        const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
        const decoded =
          typeof atob === 'function'
            ? atob(padded)
            : Buffer.from(padded, 'base64').toString('utf8');
        const urlMatch = decoded.match(urlRe);
        if (urlMatch) {
          return urlMatch[0].replace(/[",\\]+$/, '');
        }
      } catch {
        // Ignore non-base64 metadata keys
      }
    }
  }
  return '';
}

function normalizeSourceKey(str: string): string {
  return str
    .toLowerCase()
    .replace(/^www\./, '')
    .replace(/[^a-z0-9äöüß.]+/g, '')
    .trim();
}

/**
 * Collects all `<a href="http...">` sources anywhere inside a `model-response` container
 * (including footnotes, source lists, or shadow roots) so citation pills rendered as
 * `<button>`s can be matched to their real URLs, titles, and snippets.
 */
function collectResponseSources(container: Element): ScrapedSourceMeta[] {
  const sources: ScrapedSourceMeta[] = [];
  const seenHrefs = new Set<string>();

  const scan = (root: ParentNode) => {
    const anchors = root.querySelectorAll<HTMLAnchorElement>('a[href]');
    for (const a of Array.from(anchors)) {
      const rawHref = a.getAttribute('href') || '';
      if (!/^https?:\/\//i.test(rawHref) || seenHrefs.has(rawHref)) continue;
      seenHrefs.add(rawHref);

      const label = (a.textContent ?? '').replace(/\s+/g, ' ').trim();
      const title = (
        a.getAttribute('title') ||
        a.getAttribute('aria-label') ||
        a.getAttribute('data-title') ||
        label
      ).trim();
      const snippet = (
        a.getAttribute('data-snippet') ||
        a.getAttribute('data-description') ||
        ''
      ).trim();

      sources.push({ href: rawHref, label, title, snippet });
    }

    // Also scan open shadow roots inside custom elements
    const allEls = root.querySelectorAll('*');
    for (const el of Array.from(allEls)) {
      if (el.shadowRoot) {
        scan(el.shadowRoot);
      }
    }
  };

  scan(container);
  return sources;
}

function matchSourceForLabel(
  label: string,
  sources: ScrapedSourceMeta[]
): ScrapedSourceMeta | null {
  const key = normalizeSourceKey(label);
  if (!key || key.length < 3) return null;

  for (const s of sources) {
    try {
      const host = new URL(s.href).hostname.replace(/^www\./i, '').toLowerCase();
      const hostStem = host.split('.')[0] ?? '';
      if (
        host === key ||
        normalizeSourceKey(s.label) === key ||
        (hostStem.length >= 3 && hostStem === key) ||
        (key.length >= 4 && (host.includes(key) || (hostStem.length >= 4 && key.includes(hostStem))))
      ) {
        return s;
      }
    } catch {
      // Ignore malformed URLs
    }
  }
  return null;
}

/**
 * Precisely identifies Gemini's real web citation elements (`<source-inline-chip>`,
 * `.source-inline-chip-container`, `<sources-carousel-inline>`, `<source-footnote>`,
 * `button.multiple-button[aria-haspopup="dialog"]` with `.source-title`),
 * strictly distinguishing them from prompt suggestion chips (`↪ Yes`) and normal links.
 */
export function isCitationElement(el: Element): boolean {
  const tag = el.tagName.toLowerCase();
  const cls = (el.className || '').toString().toLowerCase();

  if (
    tag === 'source-inline-chip' ||
    tag === 'sources-carousel-inline' ||
    tag === 'source-footnote' ||
    tag === 'inline-source-chip' ||
    tag === 'inline-source-card' ||
    tag === 'response-citation' ||
    cls.includes('source-inline-chip') ||
    cls.includes('source-chip') ||
    cls.includes('luminous-sources') ||
    cls.includes('grounding')
  ) {
    return true;
  }

  // Gemini Luminous inline citation pill button: `<button class="button multiple-button" aria-haspopup="dialog">`
  if (
    tag === 'button' &&
    el.getAttribute('aria-haspopup') === 'dialog' &&
    (cls.includes('multiple-button') || Boolean(el.querySelector('.source-title, .source-label-container')))
  ) {
    return true;
  }

  return Boolean(
    el.closest(
      'source-footnote, sources-carousel-inline, inline-source-chip, source-inline-chip, inline-source-card, response-citation, .source-inline-chip-container, [class*="source-chip"], [class*="source-inline-chip"], [class*="grounding"], [data-test-id*="source-chip"]'
    )
  );
}

/**
 * Extracts raw LaTeX source from Gemini's KaTeX DOM nodes (`data-math` / `data-latex` / `data-tex`
 * attributes or `<annotation encoding="application/x-tex">`, piercing open Shadow DOMs),
 * preventing duplicated visual + TeX scraping.
 */
export function extractMathTex(el: Element): string {
  const readDirectAttr = (node: Element): string => {
    for (const attr of ['data-math', 'data-latex', 'data-tex']) {
      const val = node.getAttribute(attr)?.trim();
      if (val) return stripOuterMathDelimiters(val);
    }
    return '';
  };

  const direct = readDirectAttr(el);
  if (direct) return direct;

  const searchRoot = (root: ParentNode): string => {
    const attrCarrier = root.querySelector('[data-math], [data-latex], [data-tex]');
    if (attrCarrier) {
      const val = readDirectAttr(attrCarrier);
      if (val) return val;
    }

    const annotation = root.querySelector(
      'annotation[encoding="application/x-tex"], annotation'
    );
    const annText = annotation?.textContent?.trim();
    if (annText) return stripOuterMathDelimiters(annText);

    const all = root.querySelectorAll('*');
    for (const child of Array.from(all)) {
      if (child.shadowRoot) {
        const fromShadow = searchRoot(child.shadowRoot);
        if (fromShadow) return fromShadow;
      }
    }

    return '';
  };

  if ((el as HTMLElement).shadowRoot) {
    const fromOwnShadow = searchRoot((el as HTMLElement).shadowRoot!);
    if (fromOwnShadow) return fromOwnShadow;
  }

  return searchRoot(el);
}

function extractFallbackVisualMath(el: Element): string {
  const katexHtml =
    el.querySelector('.katex-html') ??
    (el as HTMLElement).shadowRoot?.querySelector('.katex-html') ??
    null;
  if (katexHtml) {
    return (katexHtml.textContent ?? '').replace(/\s+/g, ' ').trim();
  }
  const clone = el.cloneNode(true) as Element;
  clone.querySelectorAll('annotation, annotation-xml').forEach((n) => n.remove());
  return (clone.textContent ?? '').replace(/\s+/g, ' ').trim();
}

function hasSuggestionArrowIcon(el: Element): boolean {
  const icons = el.querySelectorAll('mat-icon, .mat-icon, .google-symbols');
  for (const icon of Array.from(icons)) {
    const iconName = (
      icon.getAttribute('fonticon') ??
      icon.getAttribute('data-mat-icon-name') ??
      icon.textContent ??
      ''
    )
      .trim()
      .toLowerCase();
    if (
      iconName === 'subdirectory_arrow_right' ||
      iconName === 'turn_right' ||
      iconName === 'reply' ||
      iconName === 'arrow_forward' ||
      iconName === 'prompt_suggestion'
    ) {
      return true;
    }
  }
  return false;
}

function isUiToolbarButton(el: HTMLElement, btnText: string): boolean {
  if (!btnText || UI_BUTTON_NOISE_RE.test(btnText)) return true;
  const aria = (el.getAttribute('aria-label') ?? '').replace(/\s+/g, ' ').trim();
  if (aria && UI_BUTTON_NOISE_RE.test(aria)) return true;
  if (
    el.closest(
      'message-actions, .actions-container-v2, .response-container-footer, pre, code, code-block, .code-block-decoration, model-thoughts, .thought-container, [class*="thought"], .feedback-buttons, regenerate-button, immersive-entry-chip, [data-test-id*="immersive"], [class*="immersive-entry"], [class*="artifact-chip"], [class*="canvas-card"], mini-app, web-preview, code-immersive-panel, immersive-panel'
    )
  ) {
    return true;
  }
  return false;
}

function isSuggestionChipButton(el: HTMLElement, btnText: string): boolean {
  if (!btnText || btnText.length > 160 || isUiToolbarButton(el, btnText)) {
    return false;
  }
  if (isCitationElement(el) || DOMAIN_TEXT_RE.test(btnText)) {
    return false;
  }

  if (hasSuggestionArrowIcon(el)) {
    return true;
  }

  const tag = el.tagName.toLowerCase();
  const cls = (el.className || '').toString().toLowerCase();
  if (
    cls.includes('suggestion') ||
    cls.includes('follow-up') ||
    cls.includes('followup') ||
    cls.includes('deep-dive') ||
    cls.includes('quick-reply') ||
    cls.includes('prompt-chip') ||
    cls.includes('suggested-prompt') ||
    cls.includes('action-chip') ||
    tag.includes('suggestion') ||
    Boolean(
      el.closest(
        '.deep-dive-suggestions-container, [class*="suggestion"], [class*="follow-up"], [class*="followup"], [class*="deep-dive"], [class*="prompt-chip"], [class*="quick-reply"], [data-test-id*="suggestion"], [data-test-id*="follow-up"], response-suggestions, suggested-prompts, follow-up-suggestions, related-prompts, mat-chip-set, .mat-mdc-chip-set'
      )
    )
  ) {
    return true;
  }

  // Fallback: any non-citation, non-toolbar <button> without an external URL inside the response
  const hasDirectUrl = Boolean(
    el.getAttribute('data-href') || el.getAttribute('data-url') || el.getAttribute('href')
  );
  if (!hasDirectUrl) {
    return true;
  }

  return false;
}

function extractSuggestionChipPrompt(el: HTMLElement, label: string): string {
  const candidates = [
    el.getAttribute('data-prompt'),
    el.getAttribute('data-query'),
    el.getAttribute('data-suggestion-text'),
    el.getAttribute('data-suggestion'),
    el.getAttribute('aria-label'),
    el.getAttribute('title'),
  ];
  for (const raw of candidates) {
    const cleaned = (raw ?? '').replace(/\s+/g, ' ').trim();
    if (!cleaned) continue;
    // Strip generic action prefixes like "Send suggested prompt: Yes" -> "Yes"
    const stripped = cleaned
      .replace(
        /^(send|senden|abschicken|ask|frag|vorschlag|vorgeschlagener prompt|suggested prompt|suggestion|follow[- ]?up|prompt)\s*[:–—-]\s*/i,
        ''
      )
      .trim();
    if (
      /^(send|senden|abschicken|vorschlag|vorgeschlag|suggestion|follow[- ]?up|prompt)\b/i.test(
        stripped
      ) &&
      stripped.length < label.length + 24
    ) {
      continue;
    }
    if (stripped) return stripped;
  }
  return label;
}

function buildSuggestionChipMarkdown(label: string, promptText: string): string {
  const safeLabel = label.replace(/[\[\]]/g, '').trim();
  const encoded = encodeURIComponent(promptText.trim() || safeLabel);
  return `\n\n[${safeLabel}](#folio-prompt:${encoded})\n\n`;
}

function buildPillMarkdown(label: string, href: string, title = '', snippet = ''): string {
  const mdTitleParts: string[] = ['__pill__'];
  if (title || snippet) {
    mdTitleParts.push(title);
    if (snippet) mdTitleParts.push(snippet);
  }
  const encodedTitle = ` "${escapeMdTitle(mdTitleParts.join('|||'))}"`;
  const safeLabel = label.replace(/[\[\]]/g, '').trim();
  return ` [${safeLabel}](${href}${encodedTitle})`;
}

function formatAnchorToMarkdown(anchor: HTMLAnchorElement, labelOverride?: string): string {
  const rawHref = anchor.getAttribute('href') || '';
  if (!rawHref || rawHref.startsWith('#') || rawHref.startsWith('javascript:')) {
    return (labelOverride ?? anchor.textContent ?? '').trim();
  }

  let resolvedHref = rawHref;
  try {
    resolvedHref = new URL(rawHref, window.location.href).href;
  } catch {
    // Keep rawHref
  }

  let label = (labelOverride ?? anchor.textContent ?? '').replace(/\s+/g, ' ').trim();
  if (!label) {
    try {
      label = new URL(resolvedHref).hostname.replace(/^www\./i, '');
    } catch {
      label = 'Quelle';
    }
  }

  const isPill = isCitationElement(anchor) || DOMAIN_TEXT_RE.test(label);
  const metaTitle = (
    anchor.getAttribute('title') ||
    anchor.getAttribute('aria-label') ||
    anchor.getAttribute('data-title') ||
    ''
  ).trim();
  const metaSnippet = (
    anchor.getAttribute('data-snippet') ||
    anchor.getAttribute('data-description') ||
    ''
  ).trim();

  if (isPill) {
    return buildPillMarkdown(label, resolvedHref, metaTitle, metaSnippet);
  }

  const mdTitleParts: string[] = [];
  if (metaTitle || metaSnippet) {
    mdTitleParts.push(metaTitle);
    if (metaSnippet) mdTitleParts.push(metaSnippet);
  }
  const encodedTitle =
    mdTitleParts.length > 0 ? ` "${escapeMdTitle(mdTitleParts.join('|||'))}"` : '';
  const safeLabel = label.replace(/[\[\]]/g, '');
  return `[${safeLabel}](${resolvedHref}${encodedTitle})`;
}

const SUPERSCRIPT_MAP: Record<string, string> = {
  '0': '⁰',
  '1': '¹',
  '2': '²',
  '3': '³',
  '4': '⁴',
  '5': '⁵',
  '6': '⁶',
  '7': '⁷',
  '8': '⁸',
  '9': '⁹',
  '+': '⁺',
  '-': '⁻',
  '=': '⁼',
  '(': '⁽',
  ')': '⁾',
  n: 'ⁿ',
  i: 'ⁱ',
};

const SUBSCRIPT_MAP: Record<string, string> = {
  '0': '₀',
  '1': '₁',
  '2': '₂',
  '3': '₃',
  '4': '₄',
  '5': '₅',
  '6': '₆',
  '7': '₇',
  '8': '₈',
  '9': '₉',
  '+': '₊',
  '-': '₋',
  '=': '₌',
  '(': '₍',
  ')': '₎',
};

function toMappedScript(text: string, map: Record<string, string>, fallbackPrefix: string): string {
  const trimmed = text.trim();
  if (!trimmed) return '';
  if (Array.from(trimmed).every((ch) => ch in map)) {
    return Array.from(trimmed)
      .map((ch) => map[ch])
      .join('');
  }
  return `${fallbackPrefix}${trimmed}`;
}

function indentListItemBody(body: string, indent: string): string {
  return body
    .trim()
    .replace(/\n{3,}/g, '\n\n')
    .split('\n')
    .map((line, idx) => (idx === 0 || line === '' ? line : `${indent}${line}`))
    .join('\n');
}

const MINI_APP_SELECTOR =
  'mini-app, .mini-app-container, web-preview, genui-sandbox, code-immersive-panel, immersive-panel, immersive-artifact, immersive-editor, extended-response-panel, canvas-panel, artifact-card, dynamic-view, generative-ui, [class*="artifact-card"], [class*="immersive-panel"], [class*="code-immersive"], [data-test-id*="mini-app"], [data-test-id*="immersive-panel"], [data-test-id*="code-immersive"]';

const CANVAS_PANEL_SELECTOR =
  'code-immersive-panel, immersive-panel, immersive-artifact, immersive-editor, extended-response-panel, canvas-panel, web-preview, mini-app, genui-sandbox, dynamic-view, generative-ui, [data-test-id*="immersive-panel"], [data-test-id*="code-immersive"], [class*="immersive-panel"], [class*="code-immersive"]';

function isInsideFolioUi(el: Element | null): boolean {
  if (!el) return false;
  return Boolean(
    el.closest('#folio-chat-overlay-container, #folio-native-portal-layer, #folio-chat-gemini-toggle-btn')
  );
}

function isPreviewContentIframe(frame: HTMLIFrameElement): boolean {
  if (isInsideFolioUi(frame)) return false;
  const srcdoc = (frame.getAttribute('srcdoc') ?? '').trim();
  if (srcdoc.length >= 60) return true;
  const src = (frame.getAttribute('src') ?? '').trim();
  if (!src) return false;
  if (/^blob:|^data:text\/html/i.test(src)) return true;
  if (!/^https?:\/\//i.test(src)) return false;
  if (extractYouTubeVideoId(src)) return false;
  // Exclude Google auth, telemetry, recaptcha, and internal service frames
  if (
    /accounts\.google\.com|recaptcha|ogs\.google\.com|contacts\.google\.com|notifications\.google\.com|play\.google\.com|clients\d\.google\.com|doubleclick\.net/i.test(
      src
    )
  ) {
    return false;
  }
  return true;
}

function isMiniAppElement(el: Element): boolean {
  if (isInsideFolioUi(el)) return false;
  const tag = el.tagName.toLowerCase();
  const cls = (el.className || '').toString().toLowerCase();
  const testId = (el.getAttribute('data-test-id') ?? '').toLowerCase();
  if (
    tag === 'mini-app' ||
    tag === 'web-preview' ||
    tag === 'genui-sandbox' ||
    tag === 'code-immersive-panel' ||
    tag === 'immersive-panel' ||
    tag === 'immersive-artifact' ||
    tag === 'immersive-editor' ||
    tag === 'extended-response-panel' ||
    tag === 'canvas-panel' ||
    tag === 'artifact-card' ||
    tag === 'dynamic-view' ||
    tag === 'generative-ui' ||
    el.classList.contains('mini-app-container') ||
    cls.includes('artifact-card') ||
    cls.includes('immersive-panel') ||
    cls.includes('code-immersive') ||
    testId.includes('mini-app') ||
    testId.includes('immersive-panel') ||
    testId.includes('code-immersive')
  ) {
    return true;
  }

  // Future-proof fallback: any standalone content <iframe> rendered directly inside a Gemini response
  if (tag === 'iframe') {
    return isPreviewContentIframe(el as HTMLIFrameElement);
  }
  return false;
}

function queryAllDeep<T extends Element = Element>(root: ParentNode | null | undefined, selector: string): T[] {
  const results: T[] = [];
  if (!root) return results;
  const visit = (node: ParentNode) => {
    try {
      for (const found of Array.from(node.querySelectorAll<T>(selector))) {
        results.push(found);
      }
      for (const child of Array.from(node.querySelectorAll('*'))) {
        if (child.shadowRoot) {
          visit(child.shadowRoot);
        }
      }
    } catch {
      // Ignore invalid selectors or transient detached/null DOM nodes
    }
  };
  const rootShadow = (root as { shadowRoot?: ShadowRoot | null }).shadowRoot;
  if (rootShadow) {
    visit(rootShadow);
  }
  visit(root);
  return results;
}

function extractMiniAppTitle(el: Element): string {
  const titleSelectors = [
    '.mini-app-title',
    '.artifact-title',
    '.header-title',
    '.title-text',
    '.immersive-title',
    '[data-test-id*="title"]',
    '.main-text',
  ];
  for (const sel of titleSelectors) {
    const found = queryAllDeep(el, sel)[0];
    const text = (found?.textContent ?? '').replace(/\s+/g, ' ').trim();
    if (text && text.length <= 120) {
      return text;
    }
  }
  const header = queryAllDeep(el, '.mini-app-header, .immersive-header, header')[0];
  if (header) {
    const heading = queryAllDeep(header, 'h1, h2, h3, [class*="title"]')[0];
    const headingText = (heading?.textContent ?? '').replace(/\s+/g, ' ').trim();
    if (headingText && headingText.length <= 120) {
      return headingText;
    }
  }
  const aria = (el.getAttribute('aria-label') ?? '').replace(/\s+/g, ' ').trim();
  if (aria && aria.length <= 120) return aria;
  return 'Interaktive Visualisierung';
}

function looksLikeMiniAppHtml(code: string): boolean {
  const trimmed = code.trim();
  return (
    trimmed.length >= 60 &&
    (/<!doctype\s+html/i.test(trimmed) ||
      /<html[\s>]/i.test(trimmed) ||
      (/<(canvas|svg|script|style|div)\b/i.test(trimmed) && /<\/(script|style|svg|div|body|html)>/i.test(trimmed)))
  );
}

/**
 * Extracts code lines from CodeMirror 6 (`.cm-content` / `.cm-line`) or Monaco (`.view-line`)
 * preserving `\n` line breaks so `//` comments never swallow subsequent JS lines.
 */
function readEditorLines(container: Element): string[] {
  const cmLines = Array.from(container.querySelectorAll('.cm-line'));
  if (cmLines.length > 0) {
    return cmLines.map((line) => (line.textContent ?? '').replace(/\u00a0/g, ' '));
  }
  const monacoLines = Array.from(container.querySelectorAll('.view-line'));
  if (monacoLines.length > 0) {
    return monacoLines.map((line) => (line.textContent ?? '').replace(/\u00a0/g, ' '));
  }
  return [];
}

/**
 * Merges consecutive viewport line slices from a virtualized editor (CodeMirror 6 / Monaco)
 * by finding the largest suffix/prefix overlap between accumulated lines and the next slice.
 */
export function mergeEditorLineSlices(slices: string[][]): string {
  let merged: string[] = [];
  for (const slice of slices) {
    if (slice.length === 0) continue;
    if (merged.length === 0) {
      merged = [...slice];
      continue;
    }
    const maxOverlap = Math.min(merged.length, slice.length);
    let bestOverlap = 0;
    for (let overlap = maxOverlap; overlap >= 1; overlap--) {
      let matches = true;
      for (let i = 0; i < overlap; i++) {
        if (merged[merged.length - overlap + i] !== slice[i]) {
          matches = false;
          break;
        }
      }
      if (matches) {
        bestOverlap = overlap;
        break;
      }
    }
    merged.push(...slice.slice(bestOverlap));
  }
  return merged.join('\n').trim();
}

export interface ScfCapturedHtmlEntry {
  scfOrigin: string;
  hostname: string;
  html: string;
  title?: string;
  source?: string;
  capturedAt: number;
}

const MAX_CAPTURED_SCF_ENTRIES = 60;
const capturedScfHtmlByOrigin = new Map<string, ScfCapturedHtmlEntry>();
const capturedScfHtmlByHostname = new Map<string, ScfCapturedHtmlEntry>();

/**
 * Normalizes an `https://*.scf.usercontent.goog/...`, `blob:https://*.scf.usercontent.goog/<uuid>`,
 * or synthetic `srcdoc:...` key to its deterministic `{ origin, hostname }` correlation key.
 */
export function normalizeScfOriginKey(rawUrl: string): { origin: string; hostname: string } | null {
  const trimmed = (rawUrl ?? '').trim();
  if (!trimmed) return null;
  if (/^srcdoc:/i.test(trimmed)) {
    const normalized = trimmed.toLowerCase();
    return { origin: normalized, hostname: normalized };
  }
  try {
    const cleaned = trimmed.replace(/^blob:/i, '');
    const parsed = new URL(cleaned);
    if (!/^https?:$/i.test(parsed.protocol)) return null;
    const origin = parsed.origin.toLowerCase();
    const hostname = parsed.hostname.toLowerCase();
    if (!origin || !hostname) return null;
    return { origin, hostname };
  } catch {
    return null;
  }
}

export function getCapturedScfHtmlForUrl(rawUrl: string): ScfCapturedHtmlEntry | null {
  const key = normalizeScfOriginKey(rawUrl);
  if (!key) return null;
  return (
    capturedScfHtmlByOrigin.get(key.origin) ??
    capturedScfHtmlByHostname.get(key.hostname) ??
    null
  );
}

const GENERIC_MINI_APP_TITLES = new Set([
  '',
  'interaktive visualisierung',
  'interaktive canvas-app',
  'interactive visualization',
  'gemini-preview',
]);

function extractScfEntryHeading(entry: ScfCapturedHtmlEntry): string {
  const explicit = (entry.title ?? '').trim().toLowerCase();
  if (explicit && !GENERIC_MINI_APP_TITLES.has(explicit)) return explicit;
  const match =
    entry.html.match(/<title[^>]*>([^<]{1,140})<\/title>/i) ||
    entry.html.match(/<h1[^>]*>([^<]{1,140})<\/h1>/i) ||
    entry.html.match(/<h2[^>]*>([^<]{1,140})<\/h2>/i);
  const heading = (match?.[1] ?? '').trim().toLowerCase();
  return heading && !GENERIC_MINI_APP_TITLES.has(heading) ? heading : '';
}

/**
 * Fallback lookup against `capturedScfHtmlByOrigin` when an inline mini-app wrapper
 * does not yet expose a matching `https://*.scf.usercontent.goog` iframe `src`.
 * Matches by `titleHint` first, or falls back to a single unclaimed entry ONLY when
 * there is a single unhydrated app and unambiguous match (never cross-contaminating).
 */
export function findCapturedScfHtmlFallback(options: {
  titleHint?: string;
  unhydratedAppCount: number;
  alreadyClaimedHtmls?: Set<string>;
}): ScfCapturedHtmlEntry | null {
  if (capturedScfHtmlByOrigin.size === 0) return null;

  const entries = Array.from(capturedScfHtmlByOrigin.values());
  const available = options.alreadyClaimedHtmls
    ? entries.filter((e) => !options.alreadyClaimedHtmls!.has(e.html))
    : entries;
  if (available.length === 0) return null;

  const hint = (options.titleHint ?? '').trim().toLowerCase();
  const hasSpecificHint = Boolean(hint && hint.length >= 3 && !GENERIC_MINI_APP_TITLES.has(hint));

  if (hasSpecificHint) {
    for (let i = available.length - 1; i >= 0; i--) {
      const entry = available[i];
      const entryTitle = extractScfEntryHeading(entry);
      if (entryTitle && (entryTitle.includes(hint) || hint.includes(entryTitle))) {
        return entry;
      }
    }
  }

  if (options.unhydratedAppCount === 1 && available.length === 1) {
    const onlyEntry = available[0];
    if (hasSpecificHint) {
      const entryTitle = extractScfEntryHeading(onlyEntry);
      if (entryTitle && !entryTitle.includes(hint) && !hint.includes(entryTitle)) {
        return null;
      }
    }
    return onlyEntry;
  }

  return null;
}

export function clearCapturedScfHtmlCache(): void {
  capturedScfHtmlByOrigin.clear();
  capturedScfHtmlByHostname.clear();
}

/**
 * Registers HTML captured from an `*.scf.usercontent.goog` / `*.usercontent.goog` iframe
 * and immediately stamps any matching `<web-preview>` / `<mini-app>` / `<iframe>` in the live DOM
 * with `data-folio-extracted-code` so subsequent scrapes emit standalone `folio-app` blocks.
 */
export function registerCapturedScfHtml(input: {
  scfOrigin: string;
  frameUrl?: string;
  html: string;
  title?: string;
  source?: string;
}): boolean {
  const html = (input.html ?? '').trim();
  if (!html || !looksLikeMiniAppHtml(html)) return false;

  const key =
    normalizeScfOriginKey(input.scfOrigin) ??
    (input.frameUrl ? normalizeScfOriginKey(input.frameUrl) : null);
  if (!key) return false;

  const existing = capturedScfHtmlByOrigin.get(key.origin);
  const isUpgrade =
    !existing ||
    existing.html !== html ||
    (existing.source === 'scf-dom-fallback' && input.source !== 'scf-dom-fallback');

  const entry: ScfCapturedHtmlEntry = {
    scfOrigin: key.origin,
    hostname: key.hostname,
    html,
    title: input.title?.trim() || existing?.title,
    source: input.source || existing?.source,
    capturedAt: Date.now(),
  };

  if (capturedScfHtmlByOrigin.has(key.origin)) {
    capturedScfHtmlByOrigin.delete(key.origin);
  } else if (capturedScfHtmlByOrigin.size >= MAX_CAPTURED_SCF_ENTRIES) {
    const oldest = capturedScfHtmlByOrigin.keys().next().value;
    if (oldest) {
      const oldestEntry = capturedScfHtmlByOrigin.get(oldest);
      capturedScfHtmlByOrigin.delete(oldest);
      if (oldestEntry && capturedScfHtmlByHostname.get(oldestEntry.hostname) === oldestEntry) {
        capturedScfHtmlByHostname.delete(oldestEntry.hostname);
      }
    }
  }
  capturedScfHtmlByOrigin.set(key.origin, entry);
  capturedScfHtmlByHostname.set(key.hostname, entry);

  let stampedAny = false;
  if (typeof document !== 'undefined' && document.body) {
    const apps = collectTopLevelMiniApps(document.body);
    for (const app of apps) {
      const appSrc = extractMiniAppIframeSrc(app) || extractMiniAppBlobSrc(app);
      const appKey = appSrc ? normalizeScfOriginKey(appSrc) : null;
      if (appKey && (appKey.origin === key.origin || appKey.hostname === key.hostname)) {
        const prev = app.getAttribute('data-folio-extracted-code')?.trim();
        if (prev !== html) {
          app.setAttribute('data-folio-extracted-code', html);
          if (entry.title && !app.getAttribute('data-folio-captured-title')) {
            app.setAttribute('data-folio-captured-title', entry.title);
          }
          stampedAny = true;
        }
      }
    }

    // Fallback: if no app exposed a matching SCF iframe src yet, stamp unambiguous unhydrated inline app(s)
    if (!stampedAny && apps.length > 0) {
      const claimedHtmls = new Set<string>();
      const unhydratedApps: HTMLElement[] = [];
      for (const app of apps) {
        const prev = app.getAttribute('data-folio-extracted-code')?.trim();
        if (prev && (isCompleteStandaloneMiniAppHtml(prev) || isLikelyJsxOrFrameworkSource(prev))) {
          claimedHtmls.add(prev);
          continue;
        }
        const appSrc = extractMiniAppIframeSrc(app) || extractMiniAppBlobSrc(app);
        const appKey = appSrc ? normalizeScfOriginKey(appSrc) : null;
        if (appKey && appKey.origin !== key.origin && appKey.hostname !== key.hostname) {
          continue;
        }
        unhydratedApps.push(app);
      }
      for (const app of unhydratedApps) {
        const fallbackHit = findCapturedScfHtmlFallback({
          titleHint: extractMiniAppTitle(app),
          unhydratedAppCount: unhydratedApps.length,
          alreadyClaimedHtmls: claimedHtmls,
        });
        if (fallbackHit && fallbackHit.html === html) {
          app.setAttribute('data-folio-extracted-code', html);
          if (entry.title && !app.getAttribute('data-folio-captured-title')) {
            app.setAttribute('data-folio-captured-title', entry.title);
          }
          claimedHtmls.add(html);
          stampedAny = true;
        }
      }
    }
  }

  return isUpgrade || stampedAny;
}

function extractMiniAppHtmlFromElement(el: Element): string {
  const cached = el.getAttribute('data-folio-extracted-code')?.trim();
  if (cached && (looksLikeMiniAppHtml(cached) || isLikelyJsxOrFrameworkSource(cached))) {
    return cached;
  }

  // Deterministic 1-to-1 lookup from SCF subframe capture map (by unique scf.usercontent.goog origin)
  const scfCandidateUrl = extractMiniAppIframeSrc(el) || extractMiniAppBlobSrc(el);
  if (scfCandidateUrl) {
    const scfHit = getCapturedScfHtmlForUrl(scfCandidateUrl);
    if (scfHit?.html) {
      try {
        el.setAttribute('data-folio-extracted-code', scfHit.html);
      } catch {
        // Ignore read-only elements
      }
      return scfHit.html;
    }
  }

  for (const attr of ['srcdoc', 'data-code', 'data-html', 'data-srcdoc']) {
    const val = el.getAttribute(attr)?.trim();
    if (val && looksLikeMiniAppHtml(val)) {
      return val;
    }
  }

  const iframes =
    el.tagName.toLowerCase() === 'iframe'
      ? [el as HTMLIFrameElement]
      : queryAllDeep<HTMLIFrameElement>(el, 'iframe');
  for (const frame of iframes) {
    const srcdoc = frame.getAttribute('srcdoc')?.trim();
    if (srcdoc && looksLikeMiniAppHtml(srcdoc)) {
      return srcdoc;
    }
    const src = (frame.getAttribute('src') ?? '').trim();
    if (/^data:text\/html/i.test(src)) {
      try {
        const commaIdx = src.indexOf(',');
        if (commaIdx !== -1) {
          const meta = src.slice(0, commaIdx);
          const payload = src.slice(commaIdx + 1);
          const decoded = /;base64/i.test(meta)
            ? typeof atob === 'function'
              ? (() => {
                  const bin = atob(payload);
                  if (typeof TextDecoder === 'function') {
                    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
                    return new TextDecoder('utf-8').decode(bytes);
                  }
                  return bin;
                })()
              : Buffer.from(payload, 'base64').toString('utf8')
            : decodeURIComponent(payload);
          if (looksLikeMiniAppHtml(decoded)) return decoded;
        }
      } catch {
        // Ignore malformed data URL
      }
    }
    try {
      const docHtml = frame.contentDocument?.documentElement?.outerHTML?.trim() ?? '';
      if (docHtml && docHtml.length > 140 && looksLikeMiniAppHtml(docHtml)) {
        return `<!DOCTYPE html>\n${docHtml}`;
      }
    } catch {
      // Cross-origin iframe — handled via blob fetch, src, or Code-tab hydration
    }
  }

  // Prefer complete <pre><code> or <textarea> first (non-virtualized full source)
  const directCodeContainers = queryAllDeep<HTMLElement>(
    el,
    'pre code, code, pre, textarea[readonly], textarea'
  );
  for (const container of directCodeContainers) {
    const rawVal =
      container.tagName.toLowerCase() === 'textarea' && 'value' in container
        ? String((container as HTMLTextAreaElement).value)
        : container.textContent ?? '';
    const text = rawVal.trim();
    if (looksLikeMiniAppHtml(text) || isLikelyJsxOrFrameworkSource(text)) {
      return text;
    }
  }

  // CodeMirror 6 / Monaco line-preserving read (only return synchronously if complete!)
  const editorContainers = queryAllDeep<HTMLElement>(el, '.cm-content, .view-lines');
  for (const editor of editorContainers) {
    const lines = readEditorLines(editor);
    const joined = lines.join('\n').trim();
    if (
      (looksLikeMiniAppHtml(joined) && isCompleteStandaloneMiniAppHtml(joined)) ||
      isLikelyJsxOrFrameworkSource(joined)
    ) {
      return joined;
    }
  }

  return '';
}

function findEditorScroller(app: Element, editor: HTMLElement): HTMLElement | null {
  const direct = queryAllDeep<HTMLElement>(
    app,
    '.cm-scroller, .monaco-scrollable-element'
  )[0];
  if (direct && direct.scrollHeight > direct.clientHeight + 24) {
    return direct;
  }
  let curr: HTMLElement | null = editor.parentElement;
  for (let depth = 0; depth < 8 && curr && curr !== document.body; depth++) {
    if (curr.scrollHeight > curr.clientHeight + 24) {
      return curr;
    }
    curr = curr.parentElement;
  }
  return direct ?? null;
}

function extractMiniAppBlobSrc(el: Element): string {
  const iframes =
    el.tagName.toLowerCase() === 'iframe'
      ? [el as HTMLIFrameElement]
      : queryAllDeep<HTMLIFrameElement>(el, 'iframe');
  for (const frame of iframes) {
    const src = (frame.getAttribute('src') ?? '').trim();
    if (src.startsWith('blob:')) return src;
  }
  return '';
}

/**
 * Reads full HTML from a CodeMirror 6 / Monaco editor inside `app`, scrolling step-by-step
 * if the editor virtualizes lines so large interactive web apps are never truncated.
 */
async function extractFullVirtualizedEditorHtml(app: Element): Promise<string> {
  const editor = queryAllDeep<HTMLElement>(app, '.cm-content, .view-lines')[0];
  if (!editor) return '';
  const scroller = findEditorScroller(app, editor);

  const initialLines = readEditorLines(editor);
  const initialJoined = initialLines.join('\n').trim();
  if (
    !scroller ||
    scroller.scrollHeight <= scroller.clientHeight + 24 ||
    /<\/html>\s*$/i.test(initialJoined)
  ) {
    return looksLikeMiniAppHtml(initialJoined) || isLikelyJsxOrFrameworkSource(initialJoined)
      ? initialJoined
      : '';
  }

  const prevScrollTop = scroller.scrollTop;
  const slices: string[][] = [];
  const step = Math.max(120, Math.floor(scroller.clientHeight * 0.6));
  const maxSteps = 120;

  try {
    scroller.scrollTop = 0;
    await sleep(60);
    for (let i = 0; i < maxSteps; i++) {
      const lines = readEditorLines(editor);
      if (lines.length > 0) slices.push(lines);
      const atBottom = scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 4;
      if (atBottom) break;
      const before = scroller.scrollTop;
      scroller.scrollTop = Math.min(scroller.scrollHeight, before + step);
      await sleep(45);
      if (scroller.scrollTop === before) break;
    }
  } finally {
    scroller.scrollTop = prevScrollTop;
  }

  const stitched = mergeEditorLineSlices(slices);
  return looksLikeMiniAppHtml(stitched) || isLikelyJsxOrFrameworkSource(stitched) ? stitched : '';
}

function extractMiniAppIframeSrc(el: Element): string {
  const cached = el.getAttribute('data-folio-frame-url')?.trim();
  if (cached && /^https?:\/\//i.test(cached)) {
    return cached;
  }
  const iframes =
    el.tagName.toLowerCase() === 'iframe'
      ? [el as HTMLIFrameElement]
      : queryAllDeep<HTMLIFrameElement>(el, 'iframe');
  for (const frame of iframes) {
    const src = (frame.getAttribute('src') ?? '').trim();
    if (/^https?:\/\//i.test(src)) {
      return src;
    }
  }
  return '';
}

function isLikelyJsxOrFrameworkSource(code: string): boolean {
  const trimmed = code.trim();
  if (/<!doctype\s+html/i.test(trimmed) || /<html[\s>]/i.test(trimmed)) return false;
  return (
    /\bimport\s+[\s\S]{1,120}\s+from\s+['"](react|lucide-react|recharts|framer-motion|three|@)/i.test(
      trimmed
    ) || /\bexport\s+default\s+(function|class|const)\b/.test(trimmed)
  );
}

function isCompleteStandaloneMiniAppHtml(code: string): boolean {
  const trimmed = code.trim();
  if (!looksLikeMiniAppHtml(trimmed)) return false;
  if (isLikelyJsxOrFrameworkSource(trimmed)) return false;
  // If it starts with <!doctype or <html, require a closing </html> so truncated editor slices never override a live frameUrl!
  if (/<!doctype\s+html|<html[\s>]/i.test(trimmed)) {
    return /<\/html>\s*$/i.test(trimmed);
  }
  return true;
}

function hasActiveGeneratingSpinner(el: Element): boolean {
  return (
    queryAllDeep(
      el,
      '.opt-in-luminous-spinner, .opt-in-luminous-container, mat-progress-spinner, mat-progress-bar, [role="progressbar"], .loading, .shimmer, .generating'
    ).length > 0
  );
}

function hasMountedPreviewIframe(el: Element): boolean {
  const iframes =
    el.tagName.toLowerCase() === 'iframe'
      ? [el as HTMLIFrameElement]
      : queryAllDeep<HTMLIFrameElement>(el, 'iframe');
  return iframes.some((frame) => {
    if (isInsideFolioUi(frame)) return false;
    if (isPreviewContentIframe(frame)) return true;
    const src = (frame.getAttribute('src') ?? '').trim().toLowerCase();
    const srcdoc = (frame.getAttribute('srcdoc') ?? '').trim();
    return (
      srcdoc.length > 0 ||
      src === 'about:srcdoc' ||
      src.startsWith('blob:') ||
      /scf\.usercontent\.goog/i.test(src)
    );
  });
}

function isControlDisabled(el: Element): boolean {
  return (
    el.hasAttribute('disabled') ||
    (el.getAttribute('aria-disabled') ?? '').toLowerCase() === 'true'
  );
}

function hasInteractivePreviewControls(el: Element): boolean {
  const { codeBtn, previewBtn } = findCodeAndPreviewButtons(el);
  if ((codeBtn && !isControlDisabled(codeBtn)) || (previewBtn && !isControlDisabled(previewBtn))) {
    return true;
  }
  const controls = queryAllDeep<HTMLElement>(
    el,
    'button, [role="button"], [role="tab"], [role="radio"], mat-button-toggle, gem-button'
  ).filter((b) => !isInsideFolioUi(b) && !isControlDisabled(b));
  return controls.some((b) => {
    const txt = getCleanControlText(b);
    const aria = (b.getAttribute('aria-label') ?? '').toLowerCase();
    const title = (b.getAttribute('title') ?? '').toLowerCase();
    const combined = `${txt} ${aria} ${title}`;
    return /\b(code|quellcode|vorschau|preview|exportieren|export|vollbild|fullscreen|full screen|teilen|share)\b/i.test(
      combined
    );
  });
}

export function isMiniAppGenerating(el: Element): boolean {
  if (extractMiniAppHtmlFromElement(el) || extractMiniAppIframeSrc(el) || extractMiniAppBlobSrc(el)) {
    return false;
  }
  if (hasActiveGeneratingSpinner(el)) {
    return true;
  }
  // If interactive preview UI controls (Code/Vorschau/Exportieren/Vollbild) or any preview <iframe>
  // are already mounted, do NOT classify as "still generating" just because light DOM text is short.
  if (hasMountedPreviewIframe(el) || hasInteractivePreviewControls(el)) {
    return false;
  }
  // Empty/initializing <mini-app> or <web-preview> shell with no iframe, controls, or code yet
  const tag = el.tagName.toLowerCase();
  if (tag === 'mini-app' || tag === 'web-preview' || tag === 'genui-sandbox') {
    const text = (el.textContent ?? '').toLowerCase();
    if (
      text.length < 180 ||
      /generiert|generating|strukturiert|structuring|loading|wird erstellt|erstellt/.test(text)
    ) {
      return true;
    }
  }
  return false;
}

export function hasGeneratingMiniApp(container: Element): boolean {
  const apps = queryAllDeep(container, MINI_APP_SELECTOR);
  return apps.some((app) => isMiniAppGenerating(app));
}

function serializeMiniAppToMarkdown(el: Element): string {
  const title = extractMiniAppTitle(el).replace(/[\r\n]+/g, ' ').trim();
  const html = extractMiniAppHtmlFromElement(el);
  const iframeSrc = extractMiniAppIframeSrc(el);

  // If we have complete standalone HTML, emit `folio-app` (AND preserve `frameUrl` when available so
  // users can seamlessly toggle between local Sandbox and Gemini Live Portal!)
  if (html && (isCompleteStandaloneMiniAppHtml(html) || !iframeSrc)) {
    const safeTitle = title.replace(/-->/g, '—');
    const frameMeta = iframeSrc
      ? `\n<!-- folio-frame-url: ${iframeSrc.replace(/-->/g, '')} -->`
      : '';
    return `\n\n\`\`\`folio-app\n<!-- folio-title: ${safeTitle} -->${frameMeta}\n${html}\n\`\`\`\n\n`;
  }

  // If preview runs via Gemini's live iframe (e.g. compiled React/JSX Canvas app or cross-origin preview),
  // emit `folio-app-frame` and attach any extracted source code so the Code/Export tab still works!
  if (iframeSrc) {
    const payload: { title: string; src: string; code?: string } = { title, src: iframeSrc };
    if (html) payload.code = html;
    return `\n\n\`\`\`folio-app-frame\n${JSON.stringify(payload)}\n\`\`\`\n\n`;
  }

  if (isMiniAppGenerating(el) || Boolean(extractMiniAppBlobSrc(el)) || isMiniAppElement(el)) {
    const mainText = (queryAllDeep(el, '.main-text')[0]?.textContent ?? '').replace(/\s+/g, ' ').trim();
    const secondaryText = (queryAllDeep(el, '.secondary-text')[0]?.textContent ?? '')
      .replace(/\s+/g, ' ')
      .trim();
    const payload: { title: string; subtitle: string; canvasTitle?: string } = {
      title: mainText || title || 'Interaktives visuelles Element wird geladen…',
      subtitle:
        secondaryText || 'Interaktive Anwendung wird aus Gemini synchronisiert…',
    };
    const normalizedTitle = title.toLowerCase();
    if (title && !GENERIC_MINI_APP_TITLES.has(normalizedTitle)) {
      payload.canvasTitle = title;
    }
    return `\n\n\`\`\`folio-app-loading\n${JSON.stringify(payload)}\n\`\`\`\n\n`;
  }

  return '';
}

function hasCodeIcon(el: Element): boolean {
  const icons = Array.from(el.querySelectorAll('mat-icon, .mat-icon, .google-symbols'));
  return icons.some((icon) => {
    const name = (
      icon.getAttribute('fonticon') ??
      icon.getAttribute('data-mat-icon-name') ??
      icon.textContent ??
      ''
    )
      .trim()
      .toLowerCase();
    return (
      name === 'code' ||
      name === 'code_blocks' ||
      name === 'data_object' ||
      name === 'terminal' ||
      name === 'integration_instructions'
    );
  });
}

function hasPreviewIcon(el: Element): boolean {
  const icons = Array.from(el.querySelectorAll('mat-icon, .mat-icon, .google-symbols'));
  return icons.some((icon) => {
    const name = (
      icon.getAttribute('fonticon') ??
      icon.getAttribute('data-mat-icon-name') ??
      icon.textContent ??
      ''
    )
      .trim()
      .toLowerCase();
    return name === 'visibility' || name === 'preview' || name === 'play_arrow' || name === 'web';
  });
}

const PANEL_CLIMB_STOP_TAGS = new Set([
  'model-response',
  'conversation-container',
  'chat-window',
  'chat-app',
  'bard-sidenav-container',
  'mat-sidenav-container',
  'main',
  'body',
  'html',
]);

/**
 * Finds all open Gemini Canvas / Interactive Web App panels anywhere in `document.body`
 * (piercing Shadow DOM and excluding FolioChat's own overlay/portal nodes).
 * Uses both explicit tag/class selectors AND a universal content-based fallback (preview
 * `<iframe>` or CodeMirror/Monaco editor outside `<model-response>`) so Google renaming
 * Angular custom elements never breaks detection.
 */
export function findOpenCanvasPanelsInDocument(excludeEl?: Element): HTMLElement[] {
  if (typeof document === 'undefined' || !document.body) return [];

  const candidates: HTMLElement[] = [];
  const addCandidate = (el: HTMLElement | null) => {
    if (!el || isInsideFolioUi(el)) return;
    if (excludeEl && (el === excludeEl || excludeEl.contains(el))) return;
    if (!candidates.includes(el)) candidates.push(el);
  };

  // 1. Known Canvas / Mini-App panel elements (piercing Shadow DOM)
  const explicitPanels = queryAllDeep<HTMLElement>(document.body, CANVAS_PANEL_SELECTOR);
  for (const panel of explicitPanels) {
    // Only include external panels when excludeEl is provided (or all panels when scanning globally)
    if (excludeEl && panel.closest('model-response') && panel.closest('model-response') !== excludeEl) {
      continue;
    }
    addCandidate(panel);
  }

  // 2. Universal fallback: any preview content <iframe> or CodeMirror/Monaco editor sitting in a side panel
  //    outside <model-response> (catches renamed Angular tags like <extended-response-panel>, <side-panel>, etc.)
  const climbToPanelRoot = (leaf: HTMLElement): HTMLElement => {
    let best: HTMLElement = leaf;
    let curr: HTMLElement | null = leaf.parentElement;
    for (let depth = 0; depth < 8 && curr; depth++) {
      const tag = curr.tagName.toLowerCase();
      if (PANEL_CLIMB_STOP_TAGS.has(tag) || isInsideFolioUi(curr)) break;
      if (curr.querySelector('chat-window, conversation-container, model-response')) break;
      const { codeBtn, previewBtn } = findCodeAndPreviewButtons(curr);
      if (codeBtn || previewBtn) {
        best = curr;
        break;
      }
      if (
        tag.includes('-') &&
        (tag.includes('panel') ||
          tag.includes('immersive') ||
          tag.includes('canvas') ||
          tag.includes('preview') ||
          tag.includes('artifact') ||
          tag.includes('editor') ||
          tag.includes('app'))
      ) {
        best = curr;
      }
      curr = curr.parentElement;
    }
    return best;
  };

  const iframes = queryAllDeep<HTMLIFrameElement>(document.body, 'iframe').filter(
    (f) =>
      isPreviewContentIframe(f) &&
      !f.closest('model-response') &&
      !candidates.some((c) => c.contains(f))
  );
  for (const frame of iframes) {
    addCandidate(climbToPanelRoot(frame));
  }

  const editors = queryAllDeep<HTMLElement>(
    document.body,
    '.cm-editor, .cm-content, code-editor, .monaco-editor'
  ).filter(
    (ed) =>
      !isInsideFolioUi(ed) &&
      !ed.closest('model-response') &&
      !ed.closest('input-area-v2, rich-textarea') &&
      !candidates.some((c) => c.contains(ed))
  );
  for (const ed of editors) {
    addCandidate(climbToPanelRoot(ed));
  }

  // Deduplicate to outermost panels only
  return candidates.filter(
    (panel) => !candidates.some((other) => other !== panel && other.contains(panel))
  );
}

export function hasGeneratingMiniAppInDocument(): boolean {
  if (typeof document === 'undefined' || !document.body) return false;
  const panels = findOpenCanvasPanelsInDocument();
  return panels.some((p) => isMiniAppGenerating(p));
}

function isContainedInDeep(ancestor: Node, node: Node | null): boolean {
  let curr: Node | null = node;
  while (curr) {
    if (curr === ancestor) return true;
    if (curr.parentNode) {
      curr = curr.parentNode;
    } else {
      const root = curr.getRootNode?.();
      const host = root && 'host' in root ? (root as ShadowRoot).host : null;
      if (host && host !== curr) {
        curr = host;
      } else {
        break;
      }
    }
  }
  return false;
}

function getParentElementCrossingShadow(el: Element): Element | null {
  if (el.parentElement) return el.parentElement;
  const root = el.getRootNode?.();
  const host = root && 'host' in root ? (root as ShadowRoot).host : null;
  if (host && host !== el) {
    return host;
  }
  return null;
}

function collectTopLevelMiniApps(container: Element): HTMLElement[] {
  const rawApps = queryAllDeep<HTMLElement>(container, MINI_APP_SELECTOR).filter(
    (el) => !isInsideFolioUi(el)
  );
  if (isMiniAppElement(container) && !isInsideFolioUi(container)) {
    rawApps.unshift(container as HTMLElement);
  }
  // Also include standalone content iframes not already covered by rawApps
  const iframes = queryAllDeep<HTMLIFrameElement>(container, 'iframe').filter((f) => {
    if (!isMiniAppElement(f)) return false;
    return !rawApps.some((app) => isContainedInDeep(app, f));
  });
  const extraPanels =
    typeof document !== 'undefined' && container === document.body
      ? findOpenCanvasPanelsInDocument()
      : [];
  const combined: HTMLElement[] = [];
  for (const el of [...rawApps, ...extraPanels, ...iframes]) {
    if (!isInsideFolioUi(el) && !combined.includes(el)) {
      combined.push(el);
    }
  }
  return combined.filter(
    (app) => !combined.some((other) => other !== app && isContainedInDeep(other, app))
  );
}

/**
 * Returns true if the current Gemini page has any completed mini-app / interactive iframe
 * whose complete HTML code has not yet been extracted onto `data-folio-extracted-code`.
 */
export function hasUnhydratedMiniAppInDocument(): boolean {
  if (typeof document === 'undefined' || !document.body) return false;
  const apps = collectTopLevelMiniApps(document.body);
  return apps.some((app) => {
    if (isMiniAppGenerating(app)) return false;
    const attempts = Number(app.getAttribute('data-folio-hydration-attempts') ?? '0');
    if (attempts >= 5) return false;
    const existingHtml = extractMiniAppHtmlFromElement(app);
    return !(
      existingHtml &&
      (isCompleteStandaloneMiniAppHtml(existingHtml) ||
        isLikelyJsxOrFrameworkSource(existingHtml))
    );
  });
}

const MINI_APP_SCOPE_STOP_TAGS = new Set([
  'model-response',
  'conversation-container',
  'chat-window',
  'main',
  'body',
  'html',
]);

function findCodeAndPreviewButtons(scope: Element): {
  codeBtn: HTMLElement | undefined;
  previewBtn: HTMLElement | undefined;
} {
  const buttons = queryAllDeep<HTMLElement>(
    scope,
    'button, [role="tab"], [role="radio"], mat-button-toggle, gem-button, [data-test-id*="code"], [data-test-id*="preview"]'
  ).filter((b) => !isInsideFolioUi(b));

  const codeBtn = buttons.find((b) => {
    const txt = getCleanControlText(b);
    const aria = (b.getAttribute('aria-label') ?? '').toLowerCase();
    const title = (b.getAttribute('title') ?? '').toLowerCase();
    const testId = (b.getAttribute('data-test-id') ?? '').toLowerCase();
    return (
      txt === 'code' ||
      txt === 'quellcode' ||
      txt === 'code anzeigen' ||
      txt === 'show code' ||
      txt === 'view code' ||
      txt === 'code-ansicht' ||
      aria === 'code' ||
      aria === 'quellcode' ||
      aria.includes('show code') ||
      aria.includes('code anzeigen') ||
      aria.includes('quellcode') ||
      aria.includes('view code') ||
      aria.includes('switch to code') ||
      aria.includes('zum code wechseln') ||
      title === 'code' ||
      title === 'quellcode' ||
      testId.includes('code-tab') ||
      testId.includes('show-code') ||
      testId.includes('code-toggle') ||
      testId.includes('view-code') ||
      (hasCodeIcon(b) && (txt === '' || txt === 'code' || txt === 'quellcode'))
    );
  });

  const previewBtn = buttons.find((b) => {
    if (b === codeBtn) return false;
    const txt = getCleanControlText(b);
    const aria = (b.getAttribute('aria-label') ?? '').toLowerCase();
    const title = (b.getAttribute('title') ?? '').toLowerCase();
    const testId = (b.getAttribute('data-test-id') ?? '').toLowerCase();
    return (
      txt === 'preview' ||
      txt === 'vorschau' ||
      txt === 'vorschau anzeigen' ||
      txt === 'show preview' ||
      txt === 'run' ||
      txt === 'ausführen' ||
      aria === 'preview' ||
      aria === 'vorschau' ||
      aria.includes('show preview') ||
      aria.includes('vorschau anzeigen') ||
      aria.includes('switch to preview') ||
      aria.includes('zur vorschau wechseln') ||
      title === 'preview' ||
      title === 'vorschau' ||
      testId.includes('preview-tab') ||
      testId.includes('show-preview') ||
      (hasPreviewIcon(b) && (txt === '' || txt === 'preview' || txt === 'vorschau'))
    );
  });

  return { codeBtn, previewBtn };
}

/**
 * Walks up from `app` (at most 10 levels, crossing ShadowRoot boundaries while staying strictly
 * within a single card/panel wrapper and stopping before `<model-response>` or any ancestor
 * enclosing multiple mini-apps) to find where Gemini mounts the `[Code | Preview]` segmented toggle.
 */
export function findMiniAppControlScope(app: HTMLElement, allTopApps: HTMLElement[]): Element {
  let curr: Element | null = app;
  for (let depth = 0; depth <= 10 && curr; depth++) {
    if (depth > 0) {
      const tag = curr.tagName.toLowerCase();
      if (MINI_APP_SCOPE_STOP_TAGS.has(tag) || isInsideFolioUi(curr)) break;
      const containsOtherApp = allTopApps.some(
        (other) => other !== app && isContainedInDeep(curr!, other)
      );
      if (containsOtherApp) break;
    }
    const { codeBtn } = findCodeAndPreviewButtons(curr);
    if (codeBtn) return curr;
    curr = getParentElementCrossingShadow(curr);
  }
  return app;
}

async function extractCodeFromScopeOrPanels(searchScope: Element): Promise<string> {
  // 1. MAIN-world direct CodeMirror 6 / Monaco / Angular __ngContext__ read (100% complete & zero scroll truncation!)
  const fromMainWorld = await extractEditorCodeFromMainWorld(searchScope);
  if (fromMainWorld && (looksLikeMiniAppHtml(fromMainWorld) || isLikelyJsxOrFrameworkSource(fromMainWorld))) {
    return fromMainWorld;
  }

  const fromScope =
    (await extractFullVirtualizedEditorHtml(searchScope)) ||
    extractMiniAppHtmlFromElement(searchScope);
  if (fromScope) return fromScope;

  if (typeof document !== 'undefined' && document.body) {
    const openPanels = findOpenCanvasPanelsInDocument();
    for (const panel of openPanels) {
      const fromPanelMain = await extractEditorCodeFromMainWorld(panel);
      if (
        fromPanelMain &&
        (looksLikeMiniAppHtml(fromPanelMain) || isLikelyJsxOrFrameworkSource(fromPanelMain))
      ) {
        return fromPanelMain;
      }
      const fromPanel =
        (await extractFullVirtualizedEditorHtml(panel)) ||
        extractMiniAppHtmlFromElement(panel);
      if (fromPanel) return fromPanel;
    }
  }
  return '';
}

/**
 * For completed Gemini `<mini-app>` / Canvas cards whose Preview runs inside a cross-origin
 * or `blob:` iframe, extracts the complete HTML/CSS/JS source:
 * 1. Captures and preserves any live `https://` `frameUrl` on `data-folio-frame-url` BEFORE tab toggles
 * 2. Reads same-origin `blob:` iframe HTML via MAIN-world Blob cache or direct `fetch()`
 * 3. Reads complete CodeMirror 6 / Monaco / Angular `__ngContext__` via MAIN-world API (even in Preview mode!)
 * 4. Reads complete HTML intercepted from `MessagePort.postMessage` / `iframe.srcdoc`
 * 5. Falls back to switching the card's `Code` tab, extracting full code, and restoring `Preview`.
 */
export async function hydrateMiniAppCodesInTurn(
  container: Element,
  options?: { force?: boolean }
): Promise<boolean> {
  const topApps = collectTopLevelMiniApps(container);
  let hydratedAny = false;

  const claimedScfHtmls = new Set<string>();
  let unhydratedAppCount = 0;
  for (const app of topApps) {
    const existing = app.getAttribute('data-folio-extracted-code')?.trim();
    if (
      existing &&
      (isCompleteStandaloneMiniAppHtml(existing) || isLikelyJsxOrFrameworkSource(existing))
    ) {
      claimedScfHtmls.add(existing);
    } else {
      unhydratedAppCount += 1;
    }
  }

  for (const app of topApps) {
    if (hasActiveGeneratingSpinner(app)) continue;
    if (!options?.force && isMiniAppGenerating(app)) continue;

    if (options?.force) {
      app.removeAttribute('data-folio-hydration-attempts');
    }

    // Preserve live preview frameUrl BEFORE switching tabs (Code tab temporarily unmounts preview iframe!)
    const liveFrameSrc = extractMiniAppIframeSrc(app);
    if (liveFrameSrc && !app.getAttribute('data-folio-frame-url')) {
      app.setAttribute('data-folio-frame-url', liveFrameSrc);
    }

    const alreadyCached = app.getAttribute('data-folio-extracted-code')?.trim();
    if (
      alreadyCached &&
      (isCompleteStandaloneMiniAppHtml(alreadyCached) ||
        isLikelyJsxOrFrameworkSource(alreadyCached))
    ) {
      continue;
    }

    // Strategy 0: Deterministic lookup from MV3 `scf.usercontent.goog` subframe capture cache,
    // with title-hint / single-unclaimed-entry fallback ONLY when the wrapper does not expose a known origin.
    const blobSrc = extractMiniAppBlobSrc(app);
    const candidateScfUrl = liveFrameSrc || blobSrc;
    const scfDirect = getCapturedScfHtmlForUrl(candidateScfUrl);
    const hasKnownOrigin = Boolean(normalizeScfOriginKey(candidateScfUrl));
    const scfCaptured =
      scfDirect ??
      (!hasKnownOrigin
        ? findCapturedScfHtmlFallback({
            titleHint: extractMiniAppTitle(app),
            unhydratedAppCount,
            alreadyClaimedHtmls: claimedScfHtmls,
          })
        : null);
    if (scfCaptured?.html && looksLikeMiniAppHtml(scfCaptured.html)) {
      app.setAttribute('data-folio-extracted-code', scfCaptured.html);
      if (scfCaptured.title && !app.getAttribute('data-folio-captured-title')) {
        app.setAttribute('data-folio-captured-title', scfCaptured.title);
      }
      claimedScfHtmls.add(scfCaptured.html);
      unhydratedAppCount = Math.max(0, unhydratedAppCount - 1);
      hydratedAny = true;
      continue;
    }

    // Strategy 1: Same-origin `blob:` iframe URL — read via MAIN-world Blob cache or direct fetch()!
    if (blobSrc) {
      const fromMainText = await fetchBlobTextFromMainWorld(blobSrc);
      if (fromMainText && looksLikeMiniAppHtml(fromMainText)) {
        app.setAttribute('data-folio-extracted-code', fromMainText);
        hydratedAny = true;
        continue;
      }
      if (typeof fetch === 'function') {
        try {
          const res = await fetch(blobSrc);
          const blobHtml = (await res.text()).trim();
          if (looksLikeMiniAppHtml(blobHtml)) {
            app.setAttribute('data-folio-extracted-code', blobHtml);
            hydratedAny = true;
            continue;
          }
        } catch {
          // Fall through to editor extraction
        }
      }
    }

    const searchScope = findMiniAppControlScope(app, topApps);

    // Strategy 2: Direct MAIN-world CodeMirror 6 / Monaco / Angular `__ngContext__` extraction
    // (works instantaneously even in Preview mode without toggling tabs!)
    const directMainCode =
      (await extractEditorCodeFromMainWorld(app)) ||
      (searchScope !== app ? await extractEditorCodeFromMainWorld(searchScope) : '');
    if (
      directMainCode &&
      (isCompleteStandaloneMiniAppHtml(directMainCode) ||
        isLikelyJsxOrFrameworkSource(directMainCode))
    ) {
      app.setAttribute('data-folio-extracted-code', directMainCode);
      hydratedAny = true;
      continue;
    }

    // Strategy 2b: Complete HTML intercepted via MAIN-world MessagePort.postMessage / iframe.srcdoc
    const appTitle = extractMiniAppTitle(app);
    const capturedHtml = await getCapturedHtmlFromMainWorld(appTitle);
    if (capturedHtml && isCompleteStandaloneMiniAppHtml(capturedHtml)) {
      app.setAttribute('data-folio-extracted-code', capturedHtml);
      hydratedAny = true;
      continue;
    }

    const existingHtml = extractMiniAppHtmlFromElement(app);
    if (
      existingHtml &&
      (isCompleteStandaloneMiniAppHtml(existingHtml) ||
        isLikelyJsxOrFrameworkSource(existingHtml))
    ) {
      continue;
    }

    const attempts = Number(app.getAttribute('data-folio-hydration-attempts') ?? '0');
    if (attempts >= 5) continue;
    app.setAttribute('data-folio-hydration-attempts', String(attempts + 1));

    const { codeBtn, previewBtn } = findCodeAndPreviewButtons(searchScope);

    if (!codeBtn) continue;

    try {
      const clickTarget = codeBtn.querySelector<HTMLElement>('button') ?? codeBtn;
      clickTarget.click();
      const deadline = Date.now() + 2800;
      let extracted = '';
      while (Date.now() < deadline) {
        await sleep(110);
        extracted = await extractCodeFromScopeOrPanels(searchScope);
        if (extracted) break;
      }
      if (extracted) {
        app.setAttribute('data-folio-extracted-code', extracted);
        hydratedAny = true;
      }
    } finally {
      const livePreviewBtn =
        previewBtn && previewBtn.isConnected
          ? previewBtn
          : findCodeAndPreviewButtons(searchScope).previewBtn;
      if (livePreviewBtn) {
        const previewTarget = livePreviewBtn.querySelector<HTMLElement>('button') ?? livePreviewBtn;
        previewTarget.click();
        await sleep(80);
      }
    }
  }

  return hydratedAny;
}

/**
 * Hydrates an already-open Gemini Canvas panel OR clicks a historical `<immersive-entry-chip>`
 * to open it, then extracts its complete HTML/code so Folio renders it immediately.
 * Never clicks `<immersive-entry-chip>` if a matching Canvas panel is already open (avoids toggling it closed!).
 */
export async function openCanvasEntryChip(titleHint?: string): Promise<boolean> {
  if (typeof document === 'undefined' || !document.body) return false;

  const normalizedHint = (titleHint ?? '').trim().toLowerCase();

  // 1. If a Canvas panel is ALREADY open in Gemini right now, hydrate it directly without toggling!
  const alreadyOpenPanels = findOpenCanvasPanelsInDocument();
  if (alreadyOpenPanels.length > 0) {
    const matchingOpen = normalizedHint
      ? alreadyOpenPanels.find((p) => {
          const title = extractMiniAppTitle(p).toLowerCase();
          return (
            title.includes(normalizedHint) ||
            normalizedHint.includes(title) ||
            (p.textContent ?? '').toLowerCase().includes(normalizedHint)
          );
        })
      : alreadyOpenPanels[0];

    const targetPanel = normalizedHint ? matchingOpen : alreadyOpenPanels[0];
    if (targetPanel) {
      const hydratedOpen = await hydrateMiniAppCodesInTurn(targetPanel, { force: true });
      if (hydratedOpen || extractMiniAppHtmlFromElement(targetPanel) || extractMiniAppIframeSrc(targetPanel)) {
        return true;
      }
    }
  }

  // 1b. If an inline interactive preview already exists in the document (e.g. inside <model-response>),
  // hydrate it directly (SCF cache / MAIN-world / Code tab) rather than blindly clicking a chip button.
  const inlineApps = collectTopLevelMiniApps(document.body).filter(
    (app) => !alreadyOpenPanels.includes(app)
  );
  if (inlineApps.length > 0) {
    const matchingInline = normalizedHint
      ? inlineApps.find((app) => {
          const title = extractMiniAppTitle(app).toLowerCase();
          const capturedTitle = (app.getAttribute('data-folio-captured-title') ?? '').toLowerCase();
          return (
            (title &&
              !GENERIC_MINI_APP_TITLES.has(title) &&
              (title.includes(normalizedHint) || normalizedHint.includes(title))) ||
            (capturedTitle &&
              (capturedTitle.includes(normalizedHint) || normalizedHint.includes(capturedTitle))) ||
            (app.textContent ?? '').toLowerCase().includes(normalizedHint)
          );
        })
      : inlineApps[inlineApps.length - 1];

    const targetInline = normalizedHint ? matchingInline : inlineApps[inlineApps.length - 1];
    if (targetInline) {
      const hydratedInline = await hydrateMiniAppCodesInTurn(targetInline, { force: true });
      if (
        hydratedInline ||
        extractMiniAppHtmlFromElement(targetInline) ||
        extractMiniAppIframeSrc(targetInline)
      ) {
        return true;
      }
    }
  }

  // 2. Otherwise locate the matching <immersive-entry-chip> and open it
  const chips = queryAllDeep<HTMLElement>(
    document.body,
    'immersive-entry-chip, [data-test-id*="immersive-entry"], [class*="immersive-entry-chip"]'
  ).filter((c) => !isInsideFolioUi(c));

  if (chips.length === 0) {
    return hydrateMiniAppCodesInDocument({ force: true });
  }

  const matchedChip =
    (normalizedHint
      ? chips.find((chip) => (chip.textContent ?? '').toLowerCase().includes(normalizedHint))
      : null) ?? chips[chips.length - 1];

  // Try extracting directly from the chip's Angular __ngContext__ first (instant, zero DOM side-effects!)
  const chipMainCode = await extractEditorCodeFromMainWorld(matchedChip);
  if (
    chipMainCode &&
    (isCompleteStandaloneMiniAppHtml(chipMainCode) ||
      isLikelyJsxOrFrameworkSource(chipMainCode))
  ) {
    matchedChip.setAttribute('data-folio-extracted-code', chipMainCode);
    return true;
  }

  const clickTarget =
    matchedChip.querySelector<HTMLElement>('button, [role="button"]') ?? matchedChip;
  clickTarget.click();

  // Wait up to 4s for Gemini's Canvas panel to mount and finish loading
  const deadline = Date.now() + 4000;
  while (Date.now() < deadline) {
    const panels = findOpenCanvasPanelsInDocument();
    if (panels.length > 0) {
      await sleep(320);
      await hydrateMiniAppCodesInDocument({ force: true });
      return true;
    }
    await sleep(130);
  }
  return false;
}

export async function hydrateMiniAppCodesInDocument(options?: {
  force?: boolean;
}): Promise<boolean> {
  if (typeof document === 'undefined' || !document.body) return false;
  return hydrateMiniAppCodesInTurn(document.body, options);
}

function makeSafeCodeFence(content: string): string {
  let maxRun = 0;
  const matches = content.match(/`{3,}/g);
  if (matches) {
    for (const m of matches) {
      if (m.length > maxRun) maxRun = m.length;
    }
  }
  return '`'.repeat(Math.max(3, maxRun + 1));
}

/**
 * Converts a Gemini rendered response DOM element into clean Markdown,
 * preserving headings, images, links/citation pills, fenced code blocks, lists, quotes, bold/italic, tables, math, follow-up chips, and interactive mini-apps.
 */
export function elementToMarkdown(root: Element, sources: ScrapedSourceMeta[] = []): string {
  const walk = (node: Node): string => {
    if (node.nodeType === Node.TEXT_NODE) {
      return node.textContent ?? '';
    }
    if (node.nodeType !== Node.ELEMENT_NODE) {
      return '';
    }

    const el = node as HTMLElement;
    const tag = el.tagName.toLowerCase();

    // 0a. YouTube cards / embeds (`<youtube-video>`, YouTube `<iframe src*="youtube">`)
    if (
      tag === 'youtube-video' ||
      (tag === 'iframe' && Boolean(extractYouTubeVideoId(el.getAttribute('src') ?? '')))
    ) {
      const ytMd = youtubeElementToMarkdown(el);
      if (ytMd) return ytMd;
    }

    // 0b. HTML5 <video> (AI-generated Veo videos, web videos, video-loop GIFs) & <audio>
    if (tag === 'video' || tag === 'generated-video') {
      const vid = tag === 'video' ? (el as HTMLVideoElement) : el.querySelector<HTMLVideoElement>('video');
      if (vid) {
        const vidMd = videoToMarkdown(vid);
        if (vidMd) return vidMd;
      }
    }
    if (tag === 'audio') {
      const audMd = audioToMarkdown(el as HTMLAudioElement);
      if (audMd) return audMd;
    }

    // 0c. Gemini Interactive Web App / Mini-App Visualization (`<mini-app>`, `<web-preview>`, `<genui-sandbox>`)
    if (isMiniAppElement(el)) {
      return serializeMiniAppToMarkdown(el);
    }

    // 0c2. Gemini Canvas entry chip (`<immersive-entry-chip>` — e.g. "Po-Shen Loh Methode Interaktiv" + "Preview" button)
    // Never scrape its internal Preview/Open button as a fake follow-up prompt chip!
    if (
      tag === 'immersive-entry-chip' ||
      (el.getAttribute('data-test-id') ?? '').toLowerCase().includes('immersive-entry') ||
      (el.className || '').toString().toLowerCase().includes('immersive-entry-chip')
    ) {
      return '';
    }

    // 0b. Gemini Luminous `<follow-up>` block (bold follow-up question + right-aligned `↪ Yes` / `↪ Ja` prompt chips)
    if (tag === 'follow-up' || el.classList.contains('follow-up-container')) {
      const parts: string[] = [];
      const textEl = el.querySelector('.follow-up-text');
      if (textEl) {
        const questionMd = walk(textEl).trim();
        if (questionMd) {
          const alreadyBold = /^\*\*[\s\S]+\*\*$/.test(questionMd);
          parts.push(alreadyBold ? questionMd : `**${questionMd}**`);
        }
      }
      const chipButtons = Array.from(
        el.querySelectorAll<HTMLElement>('.follow-up-button, button')
      );
      const chipLinks: string[] = [];
      for (const btn of chipButtons) {
        const clone = btn.cloneNode(true) as HTMLElement;
        clone
          .querySelectorAll('mat-icon, .mat-icon, .google-symbols, svg, .cdk-visually-hidden')
          .forEach((n) => n.remove());
        const label = (clone.textContent ?? '').replace(/\s+/g, ' ').trim();
        if (!label || isUiToolbarButton(btn, label)) continue;
        const prompt = extractSuggestionChipPrompt(btn, label);
        const safeLabel = label.replace(/[\[\]]/g, '').trim();
        const encoded = encodeURIComponent(prompt.trim() || safeLabel);
        const linkMd = `[${safeLabel}](#folio-prompt:${encoded})`;
        if (!chipLinks.includes(linkMd)) {
          chipLinks.push(linkMd);
        }
      }
      if (chipLinks.length > 0) {
        parts.push(chipLinks.join(' '));
      }
      return parts.length > 0 ? `\n\n${parts.join('\n\n')}\n\n` : '';
    }

    const hasMathAttr =
      el.hasAttribute('data-math') ||
      el.hasAttribute('data-latex') ||
      el.hasAttribute('data-tex');

    // 1. Gemini KaTeX Display / Block Math — extract exact TeX once (never duplicate MathML + HTML!)
    const isBlockMath =
      tag === 'math-block' ||
      el.classList.contains('math-block') ||
      el.classList.contains('katex-display') ||
      (tag === 'math' && el.getAttribute('display') === 'block') ||
      (hasMathAttr &&
        (tag === 'div' ||
          tag === 'p' ||
          Boolean(el.querySelector('.katex-display, math[display="block"]'))));

    if (isBlockMath) {
      const tex = extractMathTex(el);
      if (tex) {
        return `\n\n$$\n${tex}\n$$\n\n`;
      }
      const fallback = extractFallbackVisualMath(el);
      return fallback ? `\n\n${fallback}\n\n` : '';
    }

    // 2. Gemini KaTeX Inline Math — extract exact TeX once
    const isInlineMath =
      tag === 'math-inline' ||
      el.classList.contains('math-inline') ||
      el.classList.contains('katex') ||
      tag === 'math' ||
      hasMathAttr;

    if (isInlineMath) {
      const tex = extractMathTex(el);
      if (tex) {
        const singleLine = tex.replace(/\s*\r?\n\s*/g, ' ').trim();
        return singleLine ? `$${singleLine}$` : '';
      }
      return extractFallbackVisualMath(el);
    }

    // Never walk into internal KaTeX visual/MathML or raw annotation subtrees directly
    if (
      el.classList.contains('katex-html') ||
      el.classList.contains('katex-mathml') ||
      tag === 'annotation' ||
      tag === 'annotation-xml'
    ) {
      return '';
    }

    if (tag === 'img') {
      return imgToMarkdown(el as HTMLImageElement);
    }

    // Gemini wraps zoomable images, inline source citation pills, OR follow-up prompt suggestion chips inside <button>
    if (tag === 'button') {
      const nestedImgs = Array.from(el.querySelectorAll('img')).filter(isContentImage);
      if (nestedImgs.length > 0) {
        return nestedImgs.map(imgToMarkdown).join('');
      }
      const nestedAnchors = Array.from(el.querySelectorAll<HTMLAnchorElement>('a[href]'));
      if (nestedAnchors.length > 0) {
        return nestedAnchors.map((a) => formatAnchorToMarkdown(a)).join('');
      }

      // Extract clean visible label (excluding material icon ligature text like "subdirectory_arrow_right")
      const clone = el.cloneNode(true) as HTMLElement;
      clone.querySelectorAll('mat-icon, .mat-icon, .google-symbols, svg, .cdk-visually-hidden').forEach((n) => n.remove());
      const btnText = (clone.textContent ?? '').replace(/\s+/g, ' ').trim();
      if (!btnText || isUiToolbarButton(el, btnText)) {
        return '';
      }

      // 1. Follow-up prompt suggestion chip with explicit arrow icon (`↪ Yes`) ALWAYS wins over citation heuristics
      if (!isCitationElement(el) && hasSuggestionArrowIcon(el)) {
        const promptToSend = extractSuggestionChipPrompt(el, btnText);
        return buildSuggestionChipMarkdown(btnText, promptToSend);
      }

      const directUrl =
        el.getAttribute('data-href') ||
        el.getAttribute('data-url') ||
        el.getAttribute('href') ||
        '';
      const isCit = isCitationElement(el);
      const jslogUrl = isCit ? extractUrlFromJslog(el) : '';
      const matched = isCit || DOMAIN_TEXT_RE.test(btnText) ? matchSourceForLabel(btnText, sources) : null;

      // 2. True web citation pill (ONLY genuine Gemini citation DOM, explicit external URL, or literal domain)
      const isTrueCitation =
        btnText.length >= 2 &&
        btnText.length <= 48 &&
        (isCit || DOMAIN_TEXT_RE.test(btnText) || /^https?:\/\//i.test(directUrl));

      if (isTrueCitation) {
        const resolvedUrl =
          (/^https?:\/\//i.test(directUrl) ? directUrl : '') ||
          jslogUrl ||
          matched?.href ||
          (DOMAIN_TEXT_RE.test(btnText) ? `https://${btnText}` : '');

        if (resolvedUrl) {
          // For multi-source pills like "arXiv + 2", prefer clean `.source-title` label if available
          const sourceTitleEl = el.querySelector('.source-title');
          const cleanPillLabel = (sourceTitleEl?.textContent ?? btnText).replace(/\s+/g, ' ').trim() || btnText;
          const metaTitle =
            matched?.title ||
            el.getAttribute('title') ||
            cleanPillLabel;
          const metaSnippet = matched?.snippet || '';
          return buildPillMarkdown(cleanPillLabel, resolvedUrl, metaTitle, metaSnippet);
        }
        return '';
      }

      // 3. Follow-up prompt suggestion chip from Gemini (e.g. "↪ Yes", "Mehr erklären", etc.)
      if (isSuggestionChipButton(el, btnText)) {
        const promptToSend = extractSuggestionChipPrompt(el, btnText);
        return buildSuggestionChipMarkdown(btnText, promptToSend);
      }

      return '';
    }

    // Skip Gemini UI chrome inside responses (toolbars, icons, hidden a11y labels)
    if (
      tag === 'svg' ||
      tag === 'mat-icon' ||
      tag === 'script' ||
      tag === 'style' ||
      el.classList.contains('cdk-visually-hidden') ||
      el.classList.contains('code-block-decoration') ||
      el.getAttribute('aria-hidden') === 'true'
    ) {
      return '';
    }

    // Code block container (<pre> or Gemini's <code-block>)
    if (tag === 'code-block') {
      const preEl = el.querySelector('pre');
      const codeEl = el.querySelector('code');
      const rawCode = (codeEl ? codeEl.textContent : preEl?.textContent ?? el.textContent) ?? '';
      let lang = '';
      if (codeEl) {
        const m = (codeEl.className || '').match(/language-([a-zA-Z0-9_+-]+)/);
        if (m) lang = m[1];
      }
      if (!lang) {
        const decoration = el.querySelector('.code-block-decoration, [class*="header"]');
        const headerLangEl = decoration?.querySelector('span, .language') ?? decoration;
        const headerLang = (headerLangEl?.textContent ?? '').trim().toLowerCase();
        if (headerLang && /^[a-z0-9_+#.-]{1,20}$/.test(headerLang) && headerLang !== 'code') {
          lang = headerLang;
        }
      }
      const body = rawCode.replace(/\n$/, '');
      const fence = makeSafeCodeFence(body);
      return `\n\n${fence}${lang}\n${body}\n${fence}\n\n`;
    }

    if (tag === 'pre') {
      const codeEl = el.querySelector('code');
      const rawCode = (codeEl ? codeEl.textContent : el.textContent) ?? '';
      let lang = '';
      if (codeEl) {
        const cls = codeEl.className || '';
        const m = cls.match(/language-([a-zA-Z0-9_+-]+)/);
        if (m) lang = m[1];
      }
      const body = rawCode.replace(/\n$/, '');
      const fence = makeSafeCodeFence(body);
      return `\n\n${fence}${lang}\n${body}\n${fence}\n\n`;
    }

    if (tag === 'code') {
      const text = el.textContent ?? '';
      if (!text) return '';
      return `\`${text}\``;
    }

    if (tag === 'br') {
      return '  \n';
    }

    if (tag === 'hr') {
      return '\n\n---\n\n';
    }

    const childSourceNodes =
      el.childNodes.length > 0
        ? Array.from(el.childNodes)
        : el.shadowRoot
          ? Array.from(el.shadowRoot.childNodes)
          : [];
    const childrenText = childSourceNodes.map(walk).join('');

    switch (tag) {
      case 'h1':
        return `\n\n# ${childrenText.trim()}\n\n`;
      case 'h2':
        return `\n\n## ${childrenText.trim()}\n\n`;
      case 'h3':
        return `\n\n### ${childrenText.trim()}\n\n`;
      case 'h4':
        return `\n\n#### ${childrenText.trim()}\n\n`;
      case 'p': {
        const trimmed = childrenText.trim();
        return trimmed ? `\n\n${trimmed}\n\n` : '';
      }
      case 'sup':
        return toMappedScript(childrenText, SUPERSCRIPT_MAP, '^');
      case 'sub':
        return toMappedScript(childrenText, SUBSCRIPT_MAP, '_');
      case 'strong':
      case 'b': {
        const t = childrenText.trim();
        if (!t) return '';
        const lead = /^\s/.test(childrenText) ? ' ' : '';
        const trail = /\s$/.test(childrenText) ? ' ' : '';
        return `${lead}**${t}**${trail}`;
      }
      case 'em':
      case 'i': {
        const t = childrenText.trim();
        if (!t) return '';
        const lead = /^\s/.test(childrenText) ? ' ' : '';
        const trail = /\s$/.test(childrenText) ? ' ' : '';
        return `${lead}*${t}*${trail}`;
      }
      case 'a': {
        return formatAnchorToMarkdown(el as HTMLAnchorElement, childrenText);
      }
      case 'blockquote': {
        const lines = childrenText
          .trim()
          .split('\n')
          .map((l) => `> ${l}`)
          .join('\n');
        return `\n\n${lines}\n\n`;
      }
      case 'ul': {
        const items = Array.from(el.children)
          .filter((c) => c.tagName.toLowerCase() === 'li')
          .map((li) => `- ${indentListItemBody(walk(li), '  ')}`)
          .join('\n');
        return `\n\n${items}\n\n`;
      }
      case 'ol': {
        const items = Array.from(el.children)
          .filter((c) => c.tagName.toLowerCase() === 'li')
          .map((li, idx) => `${idx + 1}. ${indentListItemBody(walk(li), '   ')}`)
          .join('\n');
        return `\n\n${items}\n\n`;
      }
      case 'li':
        return childrenText;
      case 'table': {
        const rows = Array.from(el.querySelectorAll('tr'));
        if (rows.length === 0) return childrenText;
        const mdRows = rows.map((tr) => {
          const cells = Array.from(tr.querySelectorAll('th, td')).map((cell) =>
            walk(cell).trim().replace(/\s+/g, ' ').replace(/\|/g, '\\|')
          );
          return `| ${cells.join(' | ')} |`;
        });
        if (mdRows.length >= 1) {
          const colCount = rows[0].querySelectorAll('th, td').length || 1;
          const sep = `| ${Array(colCount).fill('---').join(' | ')} |`;
          mdRows.splice(1, 0, sep);
        }
        return `\n\n${mdRows.join('\n')}\n\n`;
      }
      case 'figcaption': {
        const t = childrenText.trim();
        return t ? `\n*${t}*\n\n` : '';
      }
      case 'figure': {
        return `\n\n${childrenText.trim()}\n\n`;
      }
      default:
        return childrenText;
    }
  };

  return walk(root)
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Finds all user query elements and model response elements currently rendered in Gemini.
 */
function findTurnElements(): Array<{ role: 'user' | 'model'; el: Element }> {
  // Gemini renders turns inside conversation-container / user-query / model-response custom elements
  const userSelectors = [
    'user-query',
    '[data-test-id="user-query"]',
    '.user-query-container',
  ];
  const modelSelectors = [
    'model-response',
    '[data-test-id="model-response"]',
    '.model-response-container',
  ];

  const combinedSelector = [...userSelectors, ...modelSelectors].join(', ');
  const rawNodes = Array.from(document.querySelectorAll(combinedSelector));

  // Filter out nested duplicates (keep outermost turn container)
  const topLevel = rawNodes.filter(
    (node) => !rawNodes.some((other) => other !== node && other.contains(node))
  );

  const turns: Array<{ role: 'user' | 'model'; el: Element }> = [];
  for (const el of topLevel) {
    const isUser = userSelectors.some((sel) => el.matches(sel));
    turns.push({ role: isUser ? 'user' : 'model', el });
  }
  return turns;
}

export function extractTextFromTurn(
  role: 'user' | 'model',
  el: Element,
  options?: { isLatestModelTurn?: boolean }
): string {
  if (role === 'user') {
    const queryText =
      el.querySelector('.query-text') ??
      el.querySelector('[data-test-id="query-text"]') ??
      el.querySelector('p') ??
      el;

    // Strip screen-reader prefixes (".cdk-visually-hidden" like "You said") & duplicate lines
    const queryClone = queryText.cloneNode(true) as Element;
    queryClone
      .querySelectorAll('.cdk-visually-hidden, [class*="visually-hidden"], .sr-only, button, mat-icon, svg')
      .forEach((n) => n.remove());

    const lineNodes = Array.from(queryClone.querySelectorAll('.query-text-line'));
    let text =
      lineNodes.length > 0
        ? lineNodes
            .map((n) => (n.textContent ?? '').trim())
            .filter(Boolean)
            .join('\n')
        : (queryClone.textContent ?? '').trim();

    text = text
      .replace(/^(?:you said|du hast gesagt)\s*[:–—-]?\s*/i, '')
      .trim();

    // Guard against Gemini duplicating the exact same prompt twice inside nested elements
    if (text.length >= 6) {
      const words = text.split(/\s+/);
      if (words.length >= 2 && words.length % 2 === 0) {
        const half = words.length / 2;
        const firstHalf = words.slice(0, half).join(' ');
        const secondHalf = words.slice(half).join(' ');
        if (firstHalf === secondHalf) {
          text = firstHalf;
        }
      }
    }

    // Preserve uploaded images & uploaded videos in this turn
    const imgs = Array.from(el.querySelectorAll('img'))
      .filter(isContentImage)
      .map(imgToMarkdown)
      .filter(Boolean);
    const vids = Array.from(el.querySelectorAll<HTMLVideoElement>('video'))
      .map(videoToMarkdown)
      .filter(Boolean);
    const mediaPrefix = [...imgs, ...vids].join('\n').trim();

    if (mediaPrefix) {
      return `${mediaPrefix}\n\n${text}`.trim();
    }
    return text;
  }

  const mdRoot =
    el.querySelector('.markdown-main-panel') ??
    el.querySelector('.markdown') ??
    el.querySelector('message-content') ??
    el;

  const responseSources = collectResponseSources(el);
  let md = elementToMarkdown(mdRoot, responseSources) || (mdRoot.textContent ?? '').trim();

  // Extract Gemini Thinking / Reasoning block (`<model-thoughts>`) if present
  const thoughtsHost = el.querySelector(
    'model-thoughts, [data-test-id="model-thoughts"], .model-thoughts'
  );
  if (thoughtsHost && !mdRoot.contains(thoughtsHost)) {
    const thoughtsBody =
      thoughtsHost.querySelector('.thoughts-content, .markdown, message-content, .thought-content') ??
      thoughtsHost;
    const thoughtsClone = thoughtsBody.cloneNode(true) as Element;
    thoughtsClone
      .querySelectorAll('button, mat-icon, .mat-icon, .google-symbols, svg, .cdk-visually-hidden, .thoughts-header')
      .forEach((n) => n.remove());
    const thoughtsText = (thoughtsClone.textContent ?? '')
      .replace(/^(?:gedanken(?:prozess)? anzeigen|show thinking|thinking|gedanken)\s*/i, '')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    if (thoughtsText.length >= 16) {
      const fence = makeSafeCodeFence(thoughtsText);
      const thoughtsBlock = `${fence}folio-thoughts\n${thoughtsText}\n${fence}`;
      md = md ? `${thoughtsBlock}\n\n${md}` : thoughtsBlock;
    }
  }

  // Catch any inline interactive mini-apps / preview iframes in light DOM or Shadow DOM inside <model-response>
  // (unified with `collectTopLevelMiniApps` so extraction matches hydration 1-to-1)
  const turnApps = collectTopLevelMiniApps(el).filter(
    (app) => !(mdRoot !== el && mdRoot.contains(app))
  );
  if (turnApps.length > 0) {
    const appMd = turnApps
      .map(serializeMiniAppToMarkdown)
      .map((s) => s.trim())
      .filter((snippet) => snippet && !md.includes(snippet))
      .join('\n\n')
      .trim();
    if (appMd) {
      md = md ? `${appMd}\n\n${md}` : appMd;
    }
  }

  // Catch any images, videos, audio, or prompt chips rendered outside .markdown-main-panel
  if (mdRoot !== el) {
    // 3. Extra generated images, videos, YouTube embeds, and audio rendered outside .markdown-main-panel
    const extraImgs = Array.from(el.querySelectorAll('img')).filter(
      (img) => !mdRoot.contains(img) && isContentImage(img)
    );
    if (extraImgs.length > 0) {
      const extraMd = extraImgs
        .map(imgToMarkdown)
        .filter((snippet) => snippet && !md.includes(snippet.trim()))
        .join('\n')
        .trim();
      if (extraMd) {
        md = md ? `${md}\n\n${extraMd}` : extraMd;
      }
    }

    const extraVideos = Array.from(el.querySelectorAll<HTMLVideoElement>('video')).filter(
      (vid) => !mdRoot.contains(vid)
    );
    if (extraVideos.length > 0) {
      const extraVidMd = extraVideos
        .map(videoToMarkdown)
        .filter((snippet) => snippet && !md.includes(snippet.trim()))
        .join('\n')
        .trim();
      if (extraVidMd) {
        md = md ? `${md}\n\n${extraVidMd}` : extraVidMd;
      }
    }

    const extraYt = Array.from(el.querySelectorAll('youtube-video')).filter(
      (yt) => !mdRoot.contains(yt)
    );
    if (extraYt.length > 0) {
      const extraYtMd = extraYt
        .map(youtubeElementToMarkdown)
        .filter((snippet) => snippet && !md.includes(snippet.trim()))
        .join('\n')
        .trim();
      if (extraYtMd) {
        md = md ? `${md}\n\n${extraYtMd}` : extraYtMd;
      }
    }

    const extraAudio = Array.from(el.querySelectorAll<HTMLAudioElement>('audio')).filter(
      (aud) => !mdRoot.contains(aud)
    );
    if (extraAudio.length > 0) {
      const extraAudMd = extraAudio
        .map(audioToMarkdown)
        .filter((snippet) => snippet && !md.includes(snippet.trim()))
        .join('\n')
        .trim();
      if (extraAudMd) {
        md = md ? `${md}\n\n${extraAudMd}` : extraAudMd;
      }
    }

    // 4. Gemini follow-up prompt suggestion chips rendered right below .markdown-main-panel
    // (e.g., "↪ Yes" pill above message-actions, or inside `.deep-dive-suggestions-container`)
    const candidateButtons = Array.from(el.querySelectorAll<HTMLElement>('button')).filter(
      (btn) => !mdRoot.contains(btn) && isVisible(btn) && !isCitationElement(btn)
    );
    if (options?.isLatestModelTurn && typeof document !== 'undefined') {
      const deepDiveBtns = Array.from(
        document.querySelectorAll<HTMLElement>('.deep-dive-suggestions-container button')
      ).filter((btn) => isVisible(btn) && !isCitationElement(btn));
      for (const btn of deepDiveBtns) {
        if (!candidateButtons.includes(btn)) {
          candidateButtons.push(btn);
        }
      }
    }

    const extraChips: string[] = [];
    for (const btn of candidateButtons) {
      const clone = btn.cloneNode(true) as HTMLElement;
      clone.querySelectorAll('mat-icon, .mat-icon, .google-symbols, svg, .cdk-visually-hidden').forEach((n) => n.remove());
      const label = (clone.textContent ?? '').replace(/\s+/g, ' ').trim();
      if (!label || label.length > 160 || isUiToolbarButton(btn, label)) continue;
      if (!isSuggestionChipButton(btn, label)) continue;
      const prompt = extractSuggestionChipPrompt(btn, label);
      const chipMd = buildSuggestionChipMarkdown(label, prompt).trim();
      if (!md.includes(chipMd) && !extraChips.includes(chipMd)) {
        extraChips.push(chipMd);
      }
    }
    if (extraChips.length > 0) {
      md = md ? `${md}\n\n${extraChips.join('\n\n')}` : extraChips.join('\n\n');
    }
  }

  // Open Gemini Canvas side panel associated with this turn (works even when mdRoot === el!)
  const entryChip = el.querySelector(
    'immersive-entry-chip, [data-test-id*="immersive-entry"], [class*="immersive-entry-chip"]'
  );
  if (entryChip && !md.includes('```folio-app')) {
    const chipCachedHtml = entryChip.getAttribute('data-folio-extracted-code')?.trim();
    if (chipCachedHtml && isCompleteStandaloneMiniAppHtml(chipCachedHtml)) {
      const chipClone = entryChip.cloneNode(true) as Element;
      chipClone.querySelectorAll('button, mat-icon, .mat-icon, svg').forEach((n) => n.remove());
      const chipTitle =
        ((chipClone.textContent ?? '').replace(/\s+/g, ' ').trim() || 'Interaktive Canvas-App').replace(
          /-->/g,
          '—'
        );
      const chipAppMd = `\`\`\`folio-app\n<!-- folio-title: ${chipTitle} -->\n${chipCachedHtml}\n\`\`\``;
      md = md ? `${chipAppMd}\n\n${md}` : chipAppMd;
    }
  }

  if (
    typeof document !== 'undefined' &&
    !md.includes('```folio-app') &&
    (options?.isLatestModelTurn ||
      Boolean(entryChip || el.querySelector('[data-test-id*="immersive"]')))
  ) {
    const openPanels = findOpenCanvasPanelsInDocument(el);
    for (const panel of openPanels) {
      const panelMd = serializeMiniAppToMarkdown(panel).trim();
      if (panelMd && !md.includes(panelMd)) {
        md = md ? `${panelMd}\n\n${md}` : panelMd;
        break;
      }
    }
  }

  // Historical Canvas entry chip whose panel isn't open yet -> emit clickable loadable Canvas card
  if (entryChip && !md.includes('```folio-app')) {
    const chipClone = entryChip.cloneNode(true) as Element;
    chipClone.querySelectorAll('button, mat-icon, .mat-icon, svg').forEach((n) => n.remove());
    const chipTitle =
      (chipClone.textContent ?? '').replace(/\s+/g, ' ').trim() || 'Interaktive Canvas-App';
    const canvasCard = `\`\`\`folio-app-loading\n${JSON.stringify({
      title: chipTitle,
      subtitle: 'Klicke „Vorschau laden“, um diese interaktive Gemini-Canvas-App direkt hier zu öffnen.',
      canvasTitle: chipTitle,
    })}\n\`\`\``;
    md = md ? `${md}\n\n${canvasCard}` : canvasCard;
  }

  return md;
}

export function getGeminiChatTitle(): string {
  // Try active sidebar item first
  const activeSidebar = document.querySelector(
    'a.selected .conversation-title, [aria-current="page"] .conversation-title, .conversation.selected'
  );
  if (activeSidebar?.textContent?.trim()) {
    return activeSidebar.textContent.trim();
  }

  // Fall back to document.title
  const rawTitle = (document.title || '')
    .replace(/\s*[-–|]\s*Google Gemini$/i, '')
    .replace(/\s*[-–|]\s*Gemini$/i, '')
    .trim();

  if (rawTitle && rawTitle.toLowerCase() !== 'gemini' && rawTitle.toLowerCase() !== 'google gemini') {
    return rawTitle;
  }

  return 'Gemini Chat';
}

export function scrapeCurrentGeminiChat(): ScrapedGeminiChat {
  const chatUrl = window.location.href;
  const chatId = extractGeminiChatId(chatUrl);
  const turns = findTurnElements();

  const lastModelIdx = (() => {
    for (let i = turns.length - 1; i >= 0; i--) {
      if (turns[i].role === 'model') return i;
    }
    return -1;
  })();

  const messages: ScrapedGeminiMessage[] = [];
  for (let i = 0; i < turns.length; i++) {
    const turn = turns[i];
    const content = extractTextFromTurn(turn.role, turn.el, {
      isLatestModelTurn: i === lastModelIdx,
    });
    if (!content) continue;
    messages.push({ role: turn.role, content });
  }

  let title = getGeminiChatTitle();
  if (title === 'Gemini Chat' && messages.length > 0) {
    const firstUser = messages.find((m) => m.role === 'user');
    if (firstUser) {
      title = firstUser.content.slice(0, 48).trim() + (firstUser.content.length > 48 ? '…' : '');
    }
  }

  return {
    chatId,
    chatUrl,
    title,
    messages,
    scrapedAt: Date.now(),
  };
}

export function getModelResponseCount(): number {
  return findTurnElements().filter((t) => t.role === 'model').length;
}

/**
 * Locates Gemini's "New chat" button and clicks it to start a fresh native Gemini chat
 * (SPA navigation without reloading the page).
 *
 * Strictly verifies that the URL no longer has a chatId AND no old turns remain.
 * Returns `false` if SPA navigation did not reset the chat so the caller can fall back
 * to direct navigation to `/app`.
 */
export async function clickNewGeminiChat(): Promise<boolean> {
  const selectors = [
    '[data-test-id="new-chat-button"] a',
    '[data-test-id="new-chat-button"] button',
    '[data-test-id="new-chat-button"]',
    'side-nav-action-button[data-test-id="new-chat-button"] button',
    'a[aria-label*="New chat" i]',
    'a[aria-label*="Neuer Chat" i]',
    'button[aria-label*="New chat" i]',
    'button[aria-label*="Neuer Chat" i]',
    'a[href="/app"]',
    'a[href$="/app"]',
  ];

  // Prefer visible, enabled buttons first
  let target: HTMLElement | null = null;
  for (const sel of selectors) {
    const matches = Array.from(document.querySelectorAll(sel));
    const visibleMatch = matches.find(
      (el) =>
        isVisible(el) &&
        !(el as HTMLButtonElement).disabled &&
        el.getAttribute('aria-disabled') !== 'true'
    );
    if (visibleMatch instanceof HTMLElement) {
      target = visibleMatch;
      break;
    }
  }

  if (!target) {
    return false;
  }

  target.click();

  // Wait up to 2.2s and STRICTLY verify that Gemini actually cleared the old chat
  const deadline = Date.now() + 2200;
  while (Date.now() < deadline) {
    const currentId = extractGeminiChatId(window.location.href);
    const turns = findTurnElements();
    if (!currentId && turns.length === 0) {
      await sleep(180);
      return true;
    }
    await sleep(100);
  }

  // Did NOT switch to a fresh chat! Return false so caller navigates to fresh /app.
  return false;
}

/**
 * Navigates to an existing Gemini chat via its sidebar link (SPA, no page reload).
 * Returns `{ navigated: true }` if already on that chat or SPA click succeeded.
 * Returns `{ navigated: false, requiresReload: true }` if the chat is not currently in the sidebar DOM.
 */
export async function navigateToGeminiChatSPA(
  chatId: string
): Promise<{ navigated: boolean; requiresReload: boolean }> {
  if (extractGeminiChatId(window.location.href) === chatId) {
    return { navigated: true, requiresReload: false };
  }

  // Search sidebar for a link or Angular conversation item matching chatId
  const link = querySidebarChatElement(chatId);

  if (!link) {
    return { navigated: false, requiresReload: true };
  }

  link.click();

  // Wait up to 4.5s for URL and messages to load
  const deadline = Date.now() + 4500;
  while (Date.now() < deadline) {
    if (extractGeminiChatId(window.location.href) === chatId) {
      // Give Angular a moment to hydrate the conversation DOM
      await sleep(350);
      return { navigated: true, requiresReload: false };
    }
    await sleep(100);
  }

  return { navigated: false, requiresReload: true };
}

/**
 * Finds Gemini's prompt editor element.
 */
export function findGeminiInput(): HTMLElement | null {
  const selectors = [
    'rich-textarea .ql-editor[contenteditable="true"]',
    'rich-textarea div[contenteditable="true"]',
    'div[contenteditable="true"][role="textbox"]',
    'div.ql-editor[contenteditable="true"]',
    'textarea[aria-label*="prompt" i]',
    'textarea[aria-label*="Gemini" i]',
    'textarea',
  ];

  for (const sel of selectors) {
    const el = document.querySelector(sel);
    if (isVisible(el)) {
      return el;
    }
  }
  return null;
}

/**
 * Finds Gemini's Send button.
 */
export function findGeminiSendButton(): HTMLButtonElement | null {
  const selectors = [
    'button.send-button',
    'button[aria-label*="Send" i]',
    'button[aria-label*="Senden" i]',
    'button[data-test-id="send-button"]',
    '.send-button-container button',
  ];

  for (const sel of selectors) {
    const el = document.querySelector(sel);
    if (el instanceof HTMLButtonElement && isVisible(el)) {
      return el;
    }
  }
  return null;
}

/**
 * Finds Gemini's Stop Generation button (present while Gemini is actively streaming).
 */
export function findGeminiStopButton(): HTMLButtonElement | null {
  const selectors = [
    'gem-icon-button.stop button',
    'button[aria-label*="Stop" i]',
    'button[aria-label*="Anhalten" i]',
    'button[aria-label*="Stopp" i]',
    'button[data-test-id="stop-button"]',
    'button.stop-button',
  ];

  for (const sel of selectors) {
    const el = document.querySelector(sel);
    if (el instanceof HTMLButtonElement && isVisible(el)) {
      return el;
    }
  }

  // Locale-independent fallback: button housing a `stop` Material icon inside the composer
  const stopIcons = Array.from(
    document.querySelectorAll('mat-icon[fonticon="stop"], mat-icon[data-mat-icon-name="stop"]')
  );
  for (const icon of stopIcons) {
    const btn = icon.closest('button');
    if (btn instanceof HTMLButtonElement && isVisible(btn)) {
      return btn;
    }
  }
  return null;
}

export function clickStopGeminiGeneration(): boolean {
  const btn = findGeminiStopButton();
  if (btn) {
    btn.click();
    return true;
  }
  return false;
}

function dataUrlToFile(att: GeminiPromptAttachment): File | null {
  try {
    const commaIdx = att.dataUrl.indexOf(',');
    if (commaIdx === -1) return null;
    const header = att.dataUrl.slice(0, commaIdx);
    const base64 = att.dataUrl.slice(commaIdx + 1);
    const mimeMatch = /data:([^;]+);base64/i.exec(header);
    const mimeType = att.mimeType || mimeMatch?.[1] || 'application/octet-stream';
    const binary = window.atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new File([bytes], att.name || 'file', { type: mimeType });
  } catch {
    return null;
  }
}

function countGeminiAttachmentPreviews(): number {
  const inputRoot =
    document.querySelector('input-area-v2, .input-area-container, .input-area') ?? document;
  return inputRoot.querySelectorAll(
    'uploader-file-preview, file-preview, [data-test-id*="file-preview"], .file-preview-container, uploader-file-preview-container img, .preview-image'
  ).length;
}

function findHiddenFileInput(root: Document | ShadowRoot = document): HTMLInputElement | null {
  const direct = root.querySelector<HTMLInputElement>('input[type="file"]');
  if (direct) return direct;
  const all = Array.from(root.querySelectorAll('*'));
  for (const el of all) {
    if (el.shadowRoot) {
      const nested = findHiddenFileInput(el.shadowRoot);
      if (nested) return nested;
    }
  }
  return null;
}

/**
 * Attaches files/images from Folio Chat directly into Gemini's native composer
 * via synthetic Paste / Drop / FileInput injection (zero OS dialog interruption)
 * and waits for Gemini to finish processing the upload.
 */
async function attachFilesToGemini(
  input: HTMLElement,
  attachments: GeminiPromptAttachment[]
): Promise<boolean> {
  const files = attachments
    .map(dataUrlToFile)
    .filter((f): f is File => Boolean(f));
  if (files.length === 0) return false;

  const dt = new DataTransfer();
  for (const file of files) {
    dt.items.add(file);
  }

  const beforeCount = countGeminiAttachmentPreviews();
  input.focus();

  // Strategy 1: Synthetic Paste event (Gemini's native clipboard image/file handler)
  try {
    const pasteEvent = new ClipboardEvent('paste', {
      bubbles: true,
      cancelable: true,
      clipboardData: dt,
    });
    input.dispatchEvent(pasteEvent);
  } catch {
    // Some browsers disallow constructing ClipboardEvent with custom clipboardData
  }

  await sleep(380);
  if (countGeminiAttachmentPreviews() <= beforeCount) {
    // Strategy 2: Synthetic Drag-and-Drop directly onto Gemini's dropzone / input container
    const dropTarget =
      document.querySelector<HTMLElement>(
        'xap-dropzone, uploader, input-area-v2, .input-area-container, rich-textarea'
      ) ?? input;
    try {
      for (const evtName of ['dragenter', 'dragover', 'drop'] as const) {
        const dragEvt = new DragEvent(evtName, {
          bubbles: true,
          cancelable: true,
          dataTransfer: dt,
        });
        dropTarget.dispatchEvent(dragEvt);
      }
    } catch {
      // Ignore if DragEvent constructor fails
    }
    await sleep(450);
  }

  if (countGeminiAttachmentPreviews() <= beforeCount) {
    // Strategy 3: Direct assignment to existing <input type="file"> (including open Shadow DOMs)
    const fileInput = findHiddenFileInput();
    if (fileInput) {
      try {
        fileInput.files = dt.files;
        fileInput.dispatchEvent(new Event('change', { bubbles: true }));
        fileInput.dispatchEvent(new Event('input', { bubbles: true }));
        await sleep(450);
      } catch {
        // Ignore
      }
    }
  }

  // Wait up to 8.5s for Gemini's upload progress spinners/bars to settle
  const uploadDeadline = Date.now() + 8500;
  while (Date.now() < uploadDeadline) {
    const inputRoot =
      document.querySelector('input-area-v2, .input-area-container, .input-area') ?? document;
    const uploading = inputRoot.querySelector(
      'mat-progress-spinner, mat-progress-bar, [role="progressbar"], .uploading'
    );
    if (!uploading || !isVisible(uploading)) {
      await sleep(220);
      break;
    }
    await sleep(160);
  }

  return countGeminiAttachmentPreviews() > beforeCount;
}

function writeTextIntoGeminiEditor(input: HTMLElement, text: string): void {
  input.focus();
  if (input instanceof HTMLTextAreaElement) {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
    if (setter) {
      setter.call(input, text);
    } else {
      input.value = text;
    }
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    return;
  }

  // Contenteditable / Quill editor used by Gemini (both main composer and inline Edit box)
  // Avoid innerHTML assignment because gemini.google.com enforces Trusted Types (TrustedHTML).
  input.replaceChildren();
  const lines = text.split('\n');
  for (const line of lines) {
    const p = document.createElement('p');
    if (line.length === 0) {
      p.appendChild(document.createElement('br'));
    } else {
      p.textContent = line;
    }
    input.appendChild(p);
  }
  input.dispatchEvent(
    new InputEvent('input', {
      bubbles: true,
      cancelable: true,
      inputType: 'insertText',
      data: text,
    })
  );
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

function hasRefreshIcon(el: Element): boolean {
  const icons = Array.from(el.querySelectorAll('mat-icon, .mat-icon, .google-symbols'));
  return icons.some((icon) => {
    const name = (
      icon.getAttribute('fonticon') ??
      icon.getAttribute('data-mat-icon-name') ??
      icon.textContent ??
      ''
    )
      .trim()
      .toLowerCase();
    return name === 'refresh' || name === 'redo' || name === 'replay' || name === 'autorenew';
  });
}

function hasEditIcon(el: Element): boolean {
  const icons = Array.from(el.querySelectorAll('mat-icon, .mat-icon, .google-symbols'));
  return icons.some((icon) => {
    const name = (
      icon.getAttribute('fonticon') ??
      icon.getAttribute('data-mat-icon-name') ??
      icon.textContent ??
      ''
    )
      .trim()
      .toLowerCase();
    return name === 'edit' || name === 'mode_edit';
  });
}

/**
 * Finds Gemini's native Redo / Regenerate (`Wiederholen`) button inside a `model-response` turn.
 */
export function findRegenerateButtonOnTurn(turnEl: Element): HTMLElement | null {
  const selectors = [
    'regenerate-button [data-test-id="regenerate-button"] button',
    'regenerate-button button',
    '[data-test-id="regenerate-button"] button',
    '[data-test-id="regenerate-button"]',
    'button[aria-label*="Wiederholen" i]',
    'button[aria-label*="Nochmal" i]',
    'button[aria-label*="Regenerate" i]',
    'button[aria-label*="Try again" i]',
    'button[aria-label*="Redo" i]',
  ];
  for (const sel of selectors) {
    const found = turnEl.querySelector<HTMLElement>(sel);
    if (found) {
      return found.tagName.toLowerCase() === 'button'
        ? found
        : (found.querySelector<HTMLElement>('button') ?? found);
    }
  }

  const actionButtons = Array.from(turnEl.querySelectorAll<HTMLElement>('message-actions button, button'));
  for (const btn of actionButtons) {
    if (hasRefreshIcon(btn)) return btn;
  }
  return null;
}

function hasMaterialIcon(el: Element, names: string[]): boolean {
  const set = new Set(names);
  const icons = Array.from(el.querySelectorAll('mat-icon, .mat-icon, .google-symbols'));
  return icons.some((icon) => {
    const name = (
      icon.getAttribute('fonticon') ??
      icon.getAttribute('data-mat-icon-name') ??
      icon.textContent ??
      ''
    )
      .trim()
      .toLowerCase();
    return set.has(name);
  });
}

/**
 * Finds Gemini's native Modify Response (`Antwort anpassen` / `tune` icon) button on a turn.
 */
export function findModifyResponseButtonOnTurn(turnEl: Element): HTMLElement | null {
  const selectors = [
    'modify-response-button button',
    '[data-test-id="modify-response-button"] button',
    '[data-test-id="modify-response-button"]',
    'button[aria-label*="Antwort anpassen" i]',
    'button[aria-label*="Modify response" i]',
    'button[aria-label*="Anpassen" i]',
  ];
  for (const sel of selectors) {
    const found = turnEl.querySelector<HTMLElement>(sel);
    if (found) {
      return found.tagName.toLowerCase() === 'button'
        ? found
        : (found.querySelector<HTMLElement>('button') ?? found);
    }
  }
  const btns = Array.from(turnEl.querySelectorAll<HTMLElement>('message-actions button, button'));
  for (const btn of btns) {
    if (hasMaterialIcon(btn, ['tune'])) return btn;
  }
  return null;
}

/**
 * Finds the requested option (`refresh` = Wiederholen, `longer` = Länger, `shorter` = Kürzer,
 * `simpler` = Einfacher, `casual` = Lockerer, `professional` = Professioneller)
 * inside Gemini's opened `<regenerate-button>` or `<modify-response-button>` popover menu.
 */
export function findRegenerateMenuOption(
  root: ParentNode = document,
  mode: RegenerateMode = 'refresh'
): HTMLElement | null {
  const isMenuContainer =
    'tagName' in root &&
    ((root as Element).tagName.toLowerCase() === 'gem-menu' ||
      (root as Element).getAttribute?.('role') === 'menu');
  const selector = isMenuContainer
    ? 'gem-menu-item, [role="menuitem"], .mat-mdc-menu-item'
    : 'gem-menu-item[data-test-id="regenerate-option"], [data-test-id="regenerate-option"], gem-menu[data-visible="true"] [role="menuitem"], .cdk-overlay-container [role="menuitem"], .cdk-overlay-container .mat-mdc-menu-item, [role="menu"] [role="menuitem"]';
  const items = Array.from(root.querySelectorAll<HTMLElement>(selector));

  const iconTargets: string[] =
    mode === 'longer'
      ? ['expand', 'unfold_more', 'subject', 'format_align_justify']
      : mode === 'shorter'
        ? ['compress', 'unfold_less', 'short_text']
        : mode === 'simpler'
          ? ['auto_fix_high', 'lightbulb', 'school', 'format_list_bulleted']
          : mode === 'casual'
            ? ['mood', 'sentiment_satisfied', 'chat_bubble_outline']
            : mode === 'professional'
              ? ['work', 'work_outline', 'business_center']
              : ['refresh', 'redo', 'replay', 'autorenew'];

  for (const item of items) {
    if (hasMaterialIcon(item, iconTargets)) {
      return item;
    }
  }

  const labelRe =
    mode === 'longer'
      ? /^(länger|longer|ausführlicher|more detailed)$/i
      : mode === 'shorter'
        ? /^(kürzer|shorter|knapper|more concise)$/i
        : mode === 'simpler'
          ? /^(einfacher|simpler|verständlicher|easier)$/i
          : mode === 'casual'
            ? /^(lockerer|more casual|casual|informeller|umgangssprachlicher)$/i
            : mode === 'professional'
              ? /^(professioneller|more professional|professional|formeller)$/i
              : /^(wiederholen|nochmal|nochmal versuchen|try again|redo|regenerate)$/i;

  for (const item of items) {
    const txt = getCleanControlText(item);
    if (labelRe.test(txt)) {
      return item;
    }
  }
  return null;
}

export function findRegenerateRefreshMenuOption(root: ParentNode = document): HTMLElement | null {
  return findRegenerateMenuOption(root, 'refresh');
}

/**
 * Clicks Gemini's native Thumbs Up ("Gute Antwort" / "Good response") or Thumbs Down
 * ("Schlechte Antwort" / "Bad response") button on the target model turn.
 */
export function clickGeminiFeedbackOnTurn(
  modelTurnIndex: number,
  feedback: 'good' | 'bad'
): boolean {
  const models = findTurnElements().filter((t) => t.role === 'model');
  if (models.length === 0) return false;
  const resolvedIdx =
    modelTurnIndex >= 0 && modelTurnIndex < models.length ? modelTurnIndex : models.length - 1;
  const targetEl = models[resolvedIdx].el;
  if (targetEl instanceof HTMLElement) {
    dispatchHoverEvents(targetEl);
  }

  const selectors =
    feedback === 'good'
      ? [
          'button[aria-label*="Good response" i]',
          'button[aria-label*="Gute Antwort" i]',
          '[data-test-id="thumb-up-button"] button',
        ]
      : [
          'button[aria-label*="Bad response" i]',
          'button[aria-label*="Schlechte Antwort" i]',
          '[data-test-id="thumb-down-button"] button',
        ];

  for (const sel of selectors) {
    const btn = targetEl.querySelector<HTMLElement>(sel);
    if (btn) {
      btn.click();
      return true;
    }
  }

  const iconTargets =
    feedback === 'good' ? ['thumb_up', 'thumb_up_off_alt'] : ['thumb_down', 'thumb_down_off_alt'];
  const buttons = Array.from(targetEl.querySelectorAll<HTMLElement>('message-actions button, button'));
  for (const btn of buttons) {
    if (hasMaterialIcon(btn, iconTargets)) {
      btn.click();
      return true;
    }
  }
  return false;
}

/**
 * Finds Gemini's native Edit Prompt (`Bearbeiten`) button inside a `user-query` turn.
 */
export function findEditButtonOnUserTurn(userTurnEl: Element): HTMLElement | null {
  const selectors = [
    '[data-test-id="prompt-edit-button"] button',
    '[data-test-id="prompt-edit-button"]',
    'button[aria-label*="Bearbeiten" i]',
    'button[aria-label*="Edit" i]',
  ];
  for (const sel of selectors) {
    const found = userTurnEl.querySelector<HTMLElement>(sel);
    if (found) {
      return found.tagName.toLowerCase() === 'button'
        ? found
        : (found.querySelector<HTMLElement>('button') ?? found);
    }
  }
  const btns = Array.from(userTurnEl.querySelectorAll<HTMLElement>('button'));
  for (const btn of btns) {
    if (hasEditIcon(btn)) return btn;
  }
  return null;
}

/**
 * Clicks Gemini's native `<follow-up>` prompt suggestion button (`↪ Ja` / `↪ Yes`)
 * if one matching `promptText` is currently visible in the chat.
 */
export function clickGeminiFollowUpChip(promptText: string): boolean {
  const target = promptText.replace(/\s+/g, ' ').trim().toLowerCase();
  if (!target) return false;

  const buttons = Array.from(
    document.querySelectorAll<HTMLElement>(
      'follow-up button.follow-up-button, .follow-up-container button, .deep-dive-suggestions-container button'
    )
  ).filter((btn) => isVisible(btn));

  for (const btn of buttons) {
    const label = getCleanControlText(btn);
    const extractedPrompt = extractSuggestionChipPrompt(btn, label).trim().toLowerCase();
    if (label === target || extractedPrompt === target) {
      btn.click();
      return true;
    }
  }
  return false;
}

/**
 * Executes Gemini's native Redo / Regenerate (`Wiederholen`) button on the target model turn,
 * handling both Gemini's inline popover menu (`Wiederholen` / `Try again` with `refresh` icon)
 * and direct one-click regeneration without sending a duplicate prompt!
 */
export async function clickGeminiRegenerateTurn(
  modelTurnIndex: number,
  mode: RegenerateMode = 'refresh'
): Promise<{
  ok: boolean;
  targetModelIndex: number;
  previousText: string;
  method?: 'regenerate-menu' | 'regenerate-direct';
  reason?: string;
}> {
  const models = findTurnElements().filter((t) => t.role === 'model');
  if (models.length === 0) {
    return { ok: false, targetModelIndex: -1, previousText: '', reason: 'no_model_turns' };
  }

  const resolvedIdx =
    modelTurnIndex >= 0 && modelTurnIndex < models.length ? modelTurnIndex : models.length - 1;
  const targetEl = models[resolvedIdx].el;
  if (targetEl instanceof HTMLElement) {
    dispatchHoverEvents(targetEl);
  }
  const previousText = extractTextFromTurn('model', targetEl, {
    isLatestModelTurn: resolvedIdx === models.length - 1,
  });

  const isStyleModify = mode === 'simpler' || mode === 'casual' || mode === 'professional';
  const primaryBtn = isStyleModify
    ? findModifyResponseButtonOnTurn(targetEl) ?? findRegenerateButtonOnTurn(targetEl)
    : findRegenerateButtonOnTurn(targetEl) ?? findModifyResponseButtonOnTurn(targetEl);

  if (!primaryBtn) {
    return {
      ok: false,
      targetModelIndex: resolvedIdx,
      previousText,
      reason: 'no_regenerate_button',
    };
  }

  const tryOpenAndPick = async (triggerBtn: HTMLElement): Promise<'regenerate-menu' | 'regenerate-direct' | null> => {
    const host = triggerBtn.closest('regenerate-button, modify-response-button') ?? targetEl;
    triggerBtn.click();

    const deadline = Date.now() + 900;
    while (Date.now() < deadline) {
      await sleep(70);

      const menuOption =
        findRegenerateMenuOption(host, mode) ??
        findRegenerateMenuOption(document, mode);
      if (menuOption) {
        const clickTarget = menuOption.querySelector<HTMLElement>('button') ?? menuOption;
        clickTarget.click();
        return 'regenerate-menu';
      }

      if (mode === 'refresh' && findGeminiStopButton()) {
        return 'regenerate-direct';
      }
    }
    return null;
  };

  const firstMethod = await tryOpenAndPick(primaryBtn);
  if (firstMethod) {
    return {
      ok: true,
      targetModelIndex: resolvedIdx,
      previousText,
      method: firstMethod,
    };
  }

  // If Regenerate menu didn't contain longer/shorter/simpler/casual/professional, try the separate Modify button!
  if (mode !== 'refresh') {
    closeGeminiOverlayMenu();
    await sleep(90);
    const secondaryBtn = isStyleModify
      ? findRegenerateButtonOnTurn(targetEl)
      : findModifyResponseButtonOnTurn(targetEl);
    if (secondaryBtn && secondaryBtn !== primaryBtn) {
      const secondMethod = await tryOpenAndPick(secondaryBtn);
      if (secondMethod) {
        return {
          ok: true,
          targetModelIndex: resolvedIdx,
          previousText,
          method: secondMethod,
        };
      }
    }
  }

  return {
    ok: false,
    targetModelIndex: resolvedIdx,
    previousText,
    reason: 'regenerate_menu_not_found',
  };
}

/**
 * Executes Gemini's native Edit Prompt (`Bearbeiten` → edit `.ql-editor` → `Aktualisieren`)
 * on a `user-query` turn in-place so the prompt is updated and re-generated without creating
 * a duplicate turn in Gemini!
 */
export async function editAndUpdateGeminiPromptTurn(
  userTurnIndex: number,
  newPromptText: string,
  options?: { allowNoopRetryNudge?: boolean }
): Promise<{
  ok: boolean;
  targetModelIndex: number;
  previousText: string;
  reason?: string;
}> {
  const turns = findTurnElements();
  const users = turns.filter((t) => t.role === 'user');
  const models = turns.filter((t) => t.role === 'model');

  if (users.length === 0) {
    return { ok: false, targetModelIndex: -1, previousText: '', reason: 'no_user_turns' };
  }

  const resolvedUserIdx =
    userTurnIndex >= 0 && userTurnIndex < users.length ? userTurnIndex : users.length - 1;
  const userEl = users[resolvedUserIdx].el;
  const pairedModelIdx = Math.min(resolvedUserIdx, Math.max(0, models.length - 1));
  const previousText =
    models[pairedModelIdx]
      ? extractTextFromTurn('model', models[pairedModelIdx].el, {
          isLatestModelTurn: pairedModelIdx === models.length - 1,
        })
      : '';

  if (userEl instanceof HTMLElement) {
    dispatchHoverEvents(userEl);
  }
  let editBtn = findEditButtonOnUserTurn(userEl);
  if (!editBtn) {
    await sleep(120);
    if (userEl instanceof HTMLElement) dispatchHoverEvents(userEl);
    editBtn = findEditButtonOnUserTurn(userEl);
  }
  if (!editBtn) {
    return {
      ok: false,
      targetModelIndex: pairedModelIdx,
      previousText,
      reason: 'no_edit_button',
    };
  }

  editBtn.click();

  // Wait up to 1.2s for Gemini's inline .edit-container editor to mount
  let editor: HTMLElement | null = null;
  const editorDeadline = Date.now() + 1200;
  while (Date.now() < editorDeadline) {
    editor =
      userEl.querySelector<HTMLElement>(
        '.edit-container .ql-editor[contenteditable="true"], .edit-container [contenteditable="true"], .edit-container textarea, rich-textarea.edit-rich-textarea .ql-editor'
      ) ?? null;
    if (editor) break;
    await sleep(70);
  }

  if (!editor) {
    return {
      ok: false,
      targetModelIndex: pairedModelIdx,
      previousText,
      reason: 'edit_editor_not_found',
    };
  }

  const findUpdateButton = (): HTMLButtonElement | null => {
    const direct = userEl.querySelector<HTMLButtonElement>(
      'gem-button.update-button button, .update-button button'
    );
    if (direct) return direct;
    const areaBtns = Array.from(
      userEl.querySelectorAll<HTMLButtonElement>('.edit-button-area button, .edit-container button')
    );
    return (
      areaBtns.find((b) => {
        const txt = getCleanControlText(b);
        return /^(aktualisieren|update|send|senden|save|speichern)$/i.test(txt);
      }) ?? null
    );
  };

  const findCancelButton = (): HTMLButtonElement | null => {
    const direct = userEl.querySelector<HTMLButtonElement>(
      'gem-button.cancel-button button, .cancel-button button'
    );
    if (direct) return direct;
    const areaBtns = Array.from(
      userEl.querySelectorAll<HTMLButtonElement>('.edit-button-area button, .edit-container button')
    );
    return (
      areaBtns.find((b) => {
        const txt = getCleanControlText(b);
        return /^(abbrechen|cancel)$/i.test(txt);
      }) ?? null
    );
  };

  const isBtnEnabled = (btn: HTMLButtonElement | null): btn is HTMLButtonElement =>
    Boolean(btn && !btn.disabled && btn.getAttribute('aria-disabled') !== 'true');

  writeTextIntoGeminiEditor(editor, newPromptText);
  await sleep(180);

  let updateBtn = findUpdateButton();
  const enableDeadline = Date.now() + 700;
  while (!isBtnEnabled(updateBtn) && Date.now() < enableDeadline) {
    await sleep(70);
    updateBtn = findUpdateButton();
  }

  // For retrying a stopped response where <regenerate-button> doesn't exist in Gemini,
  // if Update stays disabled because text is identical, nudge minimally with a trailing space.
  if (!isBtnEnabled(updateBtn) && options?.allowNoopRetryNudge) {
    const nudged = newPromptText.endsWith(' ') ? newPromptText.trimEnd() : `${newPromptText} `;
    writeTextIntoGeminiEditor(editor, nudged);
    await sleep(220);
    updateBtn = findUpdateButton();
  }

  if (isBtnEnabled(updateBtn)) {
    updateBtn.click();
    return {
      ok: true,
      targetModelIndex: pairedModelIdx,
      previousText,
    };
  }

  // Cleanly close edit mode so Gemini is never left with an open edit box
  findCancelButton()?.click();
  await sleep(100);
  return {
    ok: false,
    targetModelIndex: pairedModelIdx,
    previousText,
    reason: 'update_button_disabled',
  };
}

/**
 * Inserts `promptText` (and optional `attachments`) into Gemini's rich text input and clicks Send.
 */
export async function typeAndSendGeminiPrompt(
  promptText: string,
  attachments?: GeminiPromptAttachment[]
): Promise<{ ok: boolean; error?: string }> {
  // Wait up to 4s for input to be ready
  let input: HTMLElement | null = null;
  const inputDeadline = Date.now() + 4000;
  while (Date.now() < inputDeadline) {
    input = findGeminiInput();
    if (input) break;
    await sleep(100);
  }

  if (!input) {
    return {
      ok: false,
      error: 'Gemini-Eingabefeld wurde nicht gefunden. Stelle sicher, dass du in Gemini eingeloggt bist.',
    };
  }

  // Attach any files/images BEFORE typing text so Gemini processes them cleanly
  if (attachments && attachments.length > 0) {
    const attached = await attachFilesToGemini(input, attachments);
    if (!attached && !promptText.trim()) {
      return {
        ok: false,
        error: 'Dateianhang konnte nicht in Gemini eingefügt werden.',
      };
    }
  }

  input.focus();

  if (promptText.length > 0) {
    writeTextIntoGeminiEditor(input, promptText);
  }

  // Wait briefly for Angular to enable the Send button
  await sleep(220);

  let sendBtn: HTMLButtonElement | null = null;
  const btnDeadline = Date.now() + 4000;
  while (Date.now() < btnDeadline) {
    sendBtn = findGeminiSendButton();
    if (sendBtn && !sendBtn.disabled && sendBtn.getAttribute('aria-disabled') !== 'true') {
      break;
    }
    await sleep(80);
  }

  if (sendBtn && !sendBtn.disabled && sendBtn.getAttribute('aria-disabled') !== 'true') {
    sendBtn.click();
    return { ok: true };
  }

  // Fallback: press Enter inside the editor
  input.dispatchEvent(
    new KeyboardEvent('keydown', {
      key: 'Enter',
      code: 'Enter',
      keyCode: 13,
      which: 13,
      bubbles: true,
      cancelable: true,
    })
  );
  return { ok: true };
}

export interface ResponseObserverCallbacks {
  onStatus: (status: 'thinking' | 'streaming') => void;
  onChunk: (markdownText: string, geminiChatId: string | null) => void;
  onDone: (finalText: string, geminiChatId: string | null, geminiChatUrl: string) => void;
  onError: (error: string, partialText?: string) => void;
  onBeforeFinalHydrate?: () => Promise<void>;
}

export interface ObserveGeminiOptions {
  /**
   * When regenerating or editing an existing turn in-place, the number of `model-response`
   * nodes in Gemini stays constant instead of incrementing. Watch `targetModelIndex` until
   * generation starts (Stop button appears or text changes from `previousText`).
   */
  inPlace?: {
    targetModelIndex: number;
    previousText: string;
  };
}

/**
 * Observes Gemini's DOM after a prompt is sent, regenerated, or edited in-place,
 * streaming Markdown chunks live and resolving with the final response + Gemini chat ID.
 */
export function observeGeminiResponse(
  previousModelCount: number,
  callbacks: ResponseObserverCallbacks,
  options?: ObserveGeminiOptions
): () => void {
  const inPlace = options?.inPlace;
  let stopped = false;
  let cancelled = false;
  let lastText = '';
  let lastChangeAt = Date.now();
  let sawStreaming = false;
  let sawStopButton = false;
  let sawGeneratingMiniApp = false;
  let sawInPlaceChange = !inPlace;
  const startedAt = Date.now();

  callbacks.onStatus('thinking');

  const getLatestResponseEl = (): Element | null => {
    const models = findTurnElements().filter((t) => t.role === 'model');
    if (inPlace) {
      if (models.length === 0) return null;
      const idx =
        inPlace.targetModelIndex >= 0 && inPlace.targetModelIndex < models.length
          ? inPlace.targetModelIndex
          : models.length - 1;
      return models[idx].el;
    }
    if (models.length <= previousModelCount) return null;
    return models[models.length - 1].el;
  };

  const hasFinishedActions = (el: Element): boolean => {
    // Gemini renders copy/thumbs/share buttons once the response finishes
    const actionBtn = el.querySelector(
      'button[aria-label*="Copy" i], button[aria-label*="Kopieren" i], button[aria-label*="Good response" i], button[aria-label*="Gute Antwort" i], message-actions button'
    );
    return Boolean(actionBtn && isVisible(actionBtn));
  };

  const finish = async (initialFinalText: string, latestEl: Element | null) => {
    if (stopped || cancelled) return;
    stopped = true;
    clearInterval(timer);

    let finalText = initialFinalText;
    // Hydrate completed <mini-app> / external Canvas side panels AND persist any short-lived blob: AI images/GIFs
    if (latestEl && !cancelled) {
      try {
        if (callbacks.onBeforeFinalHydrate) {
          await callbacks.onBeforeFinalHydrate();
        }
        if (cancelled) return;
        await Promise.all([
          hydrateMiniAppCodesInDocument({ force: true }),
          hydrateBlobMediaInTurn(latestEl),
        ]);
        if (cancelled) return;
        const liveEl = latestEl.isConnected ? latestEl : getLatestResponseEl();
        if (liveEl) {
          const refreshed = extractTextFromTurn('model', liveEl, { isLatestModelTurn: true });
          if (refreshed) finalText = refreshed;
        }
      } catch {
        // Keep initialFinalText if hydration fails
      }
    }

    if (cancelled) return;

    // Wait briefly if this was a brand-new chat and Gemini hasn't pushed /app/<id> to the URL yet
    let chatId = extractGeminiChatId(window.location.href);
    if (!chatId) {
      const idDeadline = Date.now() + 3000;
      while (!chatId && !cancelled && Date.now() < idDeadline) {
        await sleep(150);
        chatId = extractGeminiChatId(window.location.href);
      }
    }

    if (cancelled) return;

    try {
      callbacks.onDone(finalText, chatId, window.location.href);
    } catch {
      // Ignore callback errors during stream finalization
    }
  };

  const timer = window.setInterval(() => {
    try {
      if (stopped) return;

      const elapsed = Date.now() - startedAt;
      const stopBtn = findGeminiStopButton();
      if (stopBtn) {
        sawStopButton = true;
        if (inPlace) {
          sawInPlaceChange = true;
        }
      }

      const latestEl = getLatestResponseEl();
      if (latestEl) {
        const miniAppGenerating =
          hasGeneratingMiniApp(latestEl) || hasGeneratingMiniAppInDocument();
        const mediaGenerating = hasGeneratingMedia(latestEl);
        if (miniAppGenerating || mediaGenerating) {
          sawGeneratingMiniApp = true;
          if (inPlace) sawInPlaceChange = true;
        }

        const currentText = extractTextFromTurn('model', latestEl, { isLatestModelTurn: true });

        if (inPlace && !sawInPlaceChange) {
          // Wait until Gemini either clears/replaces the stale response text or shows the Stop button
          if (currentText !== inPlace.previousText) {
            sawInPlaceChange = true;
          } else {
            // Still showing the previous response before regeneration starts
            if (elapsed > 25_000) {
              stopped = true;
              clearInterval(timer);
              callbacks.onError('Gemini hat die Antwort nicht neu generiert. Bitte erneut versuchen.');
            }
            return;
          }
        }

        if (currentText && currentText !== lastText) {
          // In in-place mode, ignore the exact stale text if Stop button briefly appeared before Gemini cleared the old turn
          if (inPlace && !sawStreaming && stopBtn && currentText === inPlace.previousText) {
            return;
          }
          if (!sawStreaming) {
            sawStreaming = true;
            callbacks.onStatus('streaming');
          }
          lastText = currentText;
          lastChangeAt = Date.now();
          callbacks.onChunk(currentText, extractGeminiChatId(window.location.href));
        }

        const stableMs = Date.now() - lastChangeAt;
        const doneViaStopGone = sawStopButton && !stopBtn && sawStreaming && stableMs >= 450;
        const doneViaActions = sawStreaming && !stopBtn && hasFinishedActions(latestEl) && stableMs >= 500;
        const doneViaQuiet = sawStreaming && !stopBtn && stableMs >= 2200;

        // Never finish prematurely while Gemini is still generating an interactive <mini-app> or AI image/video
        if (!miniAppGenerating && !mediaGenerating && (doneViaStopGone || doneViaActions || doneViaQuiet)) {
          void finish(lastText, latestEl).catch(() => {});
          return;
        }
      }

      // Hard timeout safety (2.5 min standard, 3.5 min if an interactive mini-app is generating)
      const hardTimeoutMs = sawGeneratingMiniApp ? 210_000 : 150_000;
      if (elapsed > hardTimeoutMs) {
        stopped = true;
        clearInterval(timer);
        if (lastText) {
          callbacks.onDone(lastText, extractGeminiChatId(window.location.href), window.location.href);
        } else {
          callbacks.onError('Zeitüberschreitung beim Warten auf eine Antwort von Gemini.');
        }
      }
    } catch {
      // Ignore transient DOM or invalidated context errors while polling Gemini response
    }
  }, 140);

  return () => {
    cancelled = true;
    if (stopped) return;
    stopped = true;
    clearInterval(timer);
  };
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizeBareChatId(chatId: string): string {
  return chatId.trim().replace(/^c_/, '');
}

/**
 * Checks whether an attribute string (like `jslog`, `href`, or `data-conversation-id`)
 * contains an exact match for `bareId` or `c_<bareId>` (without matching prefix substrings).
 */
export function attrMatchesGeminiChatId(raw: string | null | undefined, chatId: string): boolean {
  if (!raw) return false;
  const bareId = normalizeBareChatId(chatId);
  if (!bareId) return false;
  const re = new RegExp(`(?:^|[^a-zA-Z0-9_-])(?:c_)?${escapeRegExp(bareId)}(?:$|[^a-zA-Z0-9_-])`);
  return re.test(raw);
}

/**
 * Extracts clean visible label text from a button/menu item, stripping icon ligature names
 * (such as `delete`, `more_vert`, `edit`) inside `<mat-icon>` / `.google-symbols`.
 */
function getCleanControlText(el: Element): string {
  const clone = el.cloneNode(true) as Element;
  clone
    .querySelectorAll('mat-icon, .mat-icon, .google-symbols, svg, .cdk-visually-hidden')
    .forEach((n) => n.remove());
  return (clone.textContent ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
}

function hasDeleteIcon(el: Element): boolean {
  const icons = el.querySelectorAll('mat-icon, .mat-icon, .google-symbols');
  for (const icon of Array.from(icons)) {
    const name = (
      icon.getAttribute('fonticon') ??
      icon.getAttribute('data-mat-icon-name') ??
      icon.textContent ??
      ''
    )
      .trim()
      .toLowerCase();
    if (name === 'delete' || name === 'delete_outline' || name === 'delete_forever') {
      return true;
    }
  }
  return false;
}

const SIDEBAR_CONVERSATION_SELECTOR =
  '[data-test-id="conversation"], [data-test-id="conversation-item"], a[href*="/app/"]';

/**
 * Finds the DOM element representing `chatId` inside Gemini's sidebar, supporting:
 * - Classic `<a href="/app/<id>">` / `<a href="/u/1/app/<id>">` links
 * - `[data-conversation-id="<id>"]` / `c_<id>` attributes
 * - Modern Angular `<div data-test-id="conversation" jslog="...c_<id>...">` items (no href!)
 */
export function querySidebarChatElement(
  chatId: string,
  root: ParentNode = document
): HTMLElement | null {
  const bareId = normalizeBareChatId(chatId);
  if (!bareId) return null;

  // 1. Direct <a href="/app/<id>"> matches
  const anchors = Array.from(root.querySelectorAll<HTMLElement>('a[href*="/app/"]'));
  for (const a of anchors) {
    const href = a.getAttribute('href') ?? '';
    if (extractGeminiChatId(href) === bareId || attrMatchesGeminiChatId(href, bareId)) {
      return a;
    }
  }

  // 2. Explicit data-conversation-id attribute
  const convIdEls = Array.from(root.querySelectorAll<HTMLElement>('[data-conversation-id]'));
  for (const el of convIdEls) {
    const val = el.getAttribute('data-conversation-id') ?? '';
    if (normalizeBareChatId(val) === bareId) {
      return el;
    }
  }

  // 3. Modern Gemini Angular sidebar items (`data-test-id="conversation"` with `jslog` carrying `c_<id>`)
  const convItems = Array.from(
    root.querySelectorAll<HTMLElement>(
      '[data-test-id="conversation"], [data-test-id="conversation-item"], .conversation'
    )
  );
  for (const item of convItems) {
    if (
      attrMatchesGeminiChatId(item.getAttribute('jslog'), bareId) ||
      attrMatchesGeminiChatId(item.getAttribute('href'), bareId) ||
      attrMatchesGeminiChatId(item.getAttribute('data-conversation-id'), bareId)
    ) {
      return item;
    }
    const nested = item.querySelector<HTMLElement>('[jslog], a[href]');
    if (
      nested &&
      (attrMatchesGeminiChatId(nested.getAttribute('jslog'), bareId) ||
        attrMatchesGeminiChatId(nested.getAttribute('href'), bareId))
    ) {
      return item;
    }
  }

  // 4. Fallback: any `[jslog]` inside sidebar containers carrying `c_<id>`
  const sidebarRoot =
    root.querySelector<HTMLElement>(
      'bard-sidenav, side-navigation-content, conversations-list, .sidenav-with-history-container, nav'
    ) ?? root;
  const jslogEls = Array.from(sidebarRoot.querySelectorAll<HTMLElement>('[jslog]'));
  for (const el of jslogEls) {
    const jslog = el.getAttribute('jslog') ?? '';
    if (jslog.includes(`c_${bareId}`) && attrMatchesGeminiChatId(jslog, bareId)) {
      const conv = el.closest<HTMLElement>(
        '[data-test-id="conversation"], [data-test-id="conversation-item"], a, [role="button"], .conversation'
      );
      return conv ?? el;
    }
  }

  return null;
}

/**
 * Ensures Gemini's left navigation sidebar is expanded so chat items can be located.
 */
async function ensureGeminiSidebarOpen(): Promise<void> {
  const hasVisibleSidebarItem = () =>
    Array.from(document.querySelectorAll<HTMLElement>(SIDEBAR_CONVERSATION_SELECTOR)).some((el) =>
      isVisible(el)
    );

  if (hasVisibleSidebarItem()) return;

  const menuBtnSelectors = [
    'button[data-test-id="side-nav-menu-button"]',
    '[data-test-id="side-nav-menu-button"] button',
    'button[aria-label*="Main menu" i]',
    'button[aria-label*="Hauptmenü" i]',
    'button[aria-label*="Expand menu" i]',
    'button[aria-label*="Menü erweitern" i]',
    'button[aria-label*="Menü" i]',
    'button[aria-label*="Menu" i]',
  ];
  for (const sel of menuBtnSelectors) {
    const btn = document.querySelector(sel);
    if (btn instanceof HTMLElement && isVisible(btn)) {
      btn.click();
      // Wait up to 2s for sidebar items to render & become visible
      const deadline = Date.now() + 2000;
      while (Date.now() < deadline) {
        if (hasVisibleSidebarItem()) {
          await sleep(150);
          return;
        }
        await sleep(100);
      }
      return;
    }
  }
}

function findSidebarScroller(): HTMLElement | null {
  const direct = document.querySelector<HTMLElement>(
    'conversations-list, infinite-scroller, [data-test-id="all-conversations"], bard-sidenav-content, .sidenav-with-history-container, .overflow-container'
  );
  if (direct && direct.scrollHeight > direct.clientHeight + 8) {
    return direct;
  }

  const firstItem = document.querySelector<HTMLElement>(SIDEBAR_CONVERSATION_SELECTOR);
  let curr = firstItem?.parentElement ?? null;
  while (curr && curr !== document.body) {
    const style = window.getComputedStyle(curr);
    if (
      (style.overflowY === 'auto' || style.overflowY === 'scroll') &&
      curr.scrollHeight > curr.clientHeight + 8
    ) {
      return curr;
    }
    curr = curr.parentElement;
  }
  return direct;
}

/**
 * Finds the sidebar chat item element for a given Gemini `chatId`.
 * Automatically clicks "Show more" / "Mehr anzeigen" and scrolls the sidebar list if needed.
 */
async function findSidebarChatLink(chatId: string): Promise<HTMLElement | null> {
  let link = querySidebarChatElement(chatId);
  if (link) return link;

  for (let attempt = 0; attempt < 6; attempt++) {
    let progressed = false;

    // 1. Try clicking "Show more" / "Mehr anzeigen" inside sidebar
    const sidebarScope =
      document.querySelector<HTMLElement>(
        'bard-sidenav, side-navigation-content, conversations-list, nav'
      ) ?? document;
    const buttons = Array.from(sidebarScope.querySelectorAll<HTMLElement>('button, a'));
    const showMoreBtn = buttons.find((b) => {
      if (!isVisible(b)) return false;
      const text = getCleanControlText(b);
      return (
        text === 'show more' ||
        text === 'mehr anzeigen' ||
        text === 'weitere anzeigen' ||
        text === 'mehr' ||
        text === 'more'
      );
    });
    if (showMoreBtn) {
      showMoreBtn.click();
      progressed = true;
    }

    // 2. Scroll the sidebar list downward to trigger lazy-loading of older chats
    const scroller = findSidebarScroller();
    if (scroller) {
      const prevTop = scroller.scrollTop;
      const nextTop = Math.min(scroller.scrollHeight, prevTop + Math.max(480, scroller.clientHeight));
      if (nextTop > prevTop) {
        scroller.scrollTop = nextTop;
        scroller.dispatchEvent(new Event('scroll', { bubbles: true }));
        progressed = true;
      }
    }

    await sleep(420);
    link = querySidebarChatElement(chatId);
    if (link) return link;
    if (!progressed && attempt >= 1) break;
  }

  return null;
}

const ACTIONS_BTN_SELECTORS = [
  'button[data-test-id="actions-menu-button"]',
  '[data-test-id="actions-menu-button"] button',
  'button.conversation-actions-menu-button',
  '.conversation-actions-container button',
  'button[aria-haspopup="menu"]',
  'button[aria-label*="More" i]',
  'button[aria-label*="Mehr" i]',
  'button[aria-label*="Option" i]',
  'button[aria-label*="Aktion" i]',
  'button[aria-label*="Menü" i]',
  'button[aria-label*="Menu" i]',
];

/**
 * Walks up from `link` ONLY while the ancestor wraps at most ONE conversation item,
 * guaranteeing we never climb into a parent list container and click another chat's menu button.
 */
function findSingleConversationRow(link: HTMLElement): HTMLElement {
  let row: HTMLElement = link;
  let curr: HTMLElement | null = link.parentElement;

  for (let depth = 0; depth < 5 && curr && curr !== document.body; depth++) {
    const convCount = curr.querySelectorAll(SIDEBAR_CONVERSATION_SELECTOR).length;
    if (convCount > 1) {
      break;
    }
    row = curr;
    // Stop once we reach a container that already holds the actions menu button
    if (
      curr.classList.contains('conversation-items-container') ||
      curr.querySelector('button[data-test-id="actions-menu-button"], .conversation-actions-container')
    ) {
      break;
    }
    curr = curr.parentElement;
  }

  return row;
}

function queryActionsButtonForRow(row: HTMLElement, link: HTMLElement): HTMLElement | null {
  const searchContainers: HTMLElement[] = [row];

  // In some Gemini layouts, `.conversation-actions-container` is the immediate next sibling of `link` / `row`
  const nextSib = row.nextElementSibling as HTMLElement | null;
  if (
    nextSib &&
    nextSib.querySelectorAll(SIDEBAR_CONVERSATION_SELECTOR).length === 0 &&
    (nextSib.classList.contains('conversation-actions-container') ||
      nextSib.querySelector('button[data-test-id="actions-menu-button"], button[aria-haspopup="menu"]'))
  ) {
    searchContainers.push(nextSib);
  }

  for (const container of searchContainers) {
    for (const sel of ACTIONS_BTN_SELECTORS) {
      const candidate = container.querySelector<HTMLElement>(sel);
      if (candidate && candidate !== link && !candidate.contains(link)) {
        return candidate;
      }
    }
  }

  // Fallback: any button inside this single-chat row that isn't the chat link itself
  for (const container of searchContainers) {
    const fallback = Array.from(container.querySelectorAll<HTMLElement>('button')).find(
      (b) => b !== link && !b.contains(link)
    );
    if (fallback) return fallback;
  }

  return null;
}

function dispatchHoverEvents(el: HTMLElement | null): void {
  if (!el) return;
  const opts = { bubbles: true, cancelable: true };
  el.dispatchEvent(new PointerEvent('pointerenter', opts));
  el.dispatchEvent(new PointerEvent('pointerover', opts));
  el.dispatchEvent(new MouseEvent('mouseenter', opts));
  el.dispatchEvent(new MouseEvent('mouseover', opts));
  el.dispatchEvent(new MouseEvent('mousemove', opts));
}

function findVisibleOverlayDeleteMenuItem(): HTMLElement | null {
  const overlayRoots = Array.from(
    document.querySelectorAll<HTMLElement>(
      '.cdk-overlay-container [role="menu"], .cdk-overlay-container .mat-mdc-menu-panel, .cdk-overlay-container .cdk-overlay-pane, [role="menu"]'
    )
  ).filter((root) => {
    const rect = root.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  });

  for (const root of overlayRoots) {
    // 1. Exact data-test-id inside the active menu overlay
    const byTestId = root.querySelector<HTMLElement>('[data-test-id="delete-button"]');
    if (byTestId) {
      const rect = byTestId.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) return byTestId;
    }

    // 2. Menu item by clean text, aria-label, or delete icon
    const items = Array.from(
      root.querySelectorAll<HTMLElement>('[role="menuitem"], .mat-mdc-menu-item, button')
    );
    const match = items.find((el) => {
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return false;
      const txt = getCleanControlText(el);
      const aria = (el.getAttribute('aria-label') ?? '').trim().toLowerCase();
      if (
        txt === 'delete' ||
        txt === 'löschen' ||
        txt === 'chat löschen' ||
        txt === 'delete chat' ||
        txt === 'entfernen' ||
        aria === 'delete' ||
        aria === 'löschen' ||
        aria.includes('delete') ||
        aria.includes('löschen')
      ) {
        return true;
      }
      return hasDeleteIcon(el);
    });
    if (match) return match;
  }

  return null;
}

function findVisibleConfirmDialog(): HTMLElement | null {
  const dialogs = Array.from(
    document.querySelectorAll<HTMLElement>(
      'mat-dialog-container, [role="dialog"], [role="alertdialog"], .cdk-overlay-container .mdc-dialog, .cdk-overlay-container confirmation-dialog, .cdk-overlay-container message-dialog'
    )
  );
  for (let i = dialogs.length - 1; i >= 0; i--) {
    const d = dialogs[i];
    const rect = d.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      return d;
    }
  }
  return null;
}

/**
 * Deletes a single native Gemini chat by its `chatId` via Gemini's sidebar UI:
 * 1. Ensure sidebar is open & locate exact row (supports both href and modern jslog items)
 * 2. Hover row -> click THIS row's 3-dots actions menu button
 * 3. Click "Delete" / "Löschen" inside the active CDK overlay menu
 * 4. Confirm in the modal dialog and wait until dialog closes + row is removed from DOM
 */
export async function deleteGeminiChatById(chatId: string): Promise<boolean> {
  await ensureGeminiSidebarOpen();

  const link = await findSidebarChatLink(chatId);
  if (!link) return false;

  try {
    link.scrollIntoView({ block: 'center', behavior: 'instant' as ScrollBehavior });
  } catch {
    link.scrollIntoView({ block: 'center' });
  }
  await sleep(90);

  const row = findSingleConversationRow(link);
  dispatchHoverEvents(row);
  dispatchHoverEvents(link);

  // Poll briefly in case Angular lazily mounts the actions button on hover
  let menuBtn: HTMLElement | null = null;
  const menuBtnDeadline = Date.now() + 700;
  while (Date.now() < menuBtnDeadline) {
    menuBtn = queryActionsButtonForRow(row, link);
    if (menuBtn) break;
    dispatchHoverEvents(row);
    await sleep(80);
  }

  if (!menuBtn) return false;

  // Trigger click on the 3-dots actions button
  menuBtn.click();

  // Wait up to 2s for the overlay menu to open and find the "Delete" / "Löschen" item
  let deleteMenuItem: HTMLElement | null = null;
  let retriedMenuClick = false;
  const menuDeadline = Date.now() + 2000;
  while (Date.now() < menuDeadline) {
    deleteMenuItem = findVisibleOverlayDeleteMenuItem();
    if (deleteMenuItem) break;

    // If first click didn't open menu after 450ms, retry full mouse sequence
    if (!retriedMenuClick && Date.now() > menuDeadline - 1550) {
      retriedMenuClick = true;
      dispatchHoverEvents(row);
      menuBtn.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
      menuBtn.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }));
      menuBtn.click();
    }
    await sleep(80);
  }

  if (!deleteMenuItem) {
    closeGeminiOverlayMenu();
    await sleep(120);
    return false;
  }

  deleteMenuItem.click();

  // Wait up to 2.5s for confirmation dialog and click confirm ("Delete" / "Löschen")
  let confirmBtn: HTMLElement | null = null;
  const dialogDeadline = Date.now() + 2500;
  while (Date.now() < dialogDeadline) {
    const dialog = findVisibleConfirmDialog();
    if (dialog) {
      confirmBtn =
        dialog.querySelector<HTMLElement>('[data-test-id="confirm-button"]') ??
        Array.from(dialog.querySelectorAll<HTMLElement>('button')).find((b) => {
          const rect = b.getBoundingClientRect();
          if (rect.width === 0 || rect.height === 0) return false;
          const txt = getCleanControlText(b);
          const aria = (b.getAttribute('aria-label') ?? '').trim().toLowerCase();
          return (
            txt === 'delete' ||
            txt === 'löschen' ||
            txt === 'confirm' ||
            txt === 'bestätigen' ||
            txt === 'entfernen' ||
            aria === 'delete' ||
            aria === 'löschen' ||
            aria === 'confirm'
          );
        }) ??
        null;
      if (confirmBtn) break;
    }
    // Some Gemini builds may delete immediately without a confirmation dialog
    if (!link.isConnected || !querySidebarChatElement(chatId)) {
      await sleep(200);
      return true;
    }
    await sleep(80);
  }

  if (confirmBtn) {
    confirmBtn.click();

    // Wait up to 3.5s until BOTH confirmation dialog closes AND row is removed from DOM
    const settleDeadline = Date.now() + 3500;
    while (Date.now() < settleDeadline) {
      const dialogGone = !findVisibleConfirmDialog();
      const itemGone = !link.isConnected || !querySidebarChatElement(chatId);
      if (dialogGone && itemGone) {
        await sleep(220);
        return true;
      }
      await sleep(100);
    }

    await sleep(220);
    return !link.isConnected || !querySidebarChatElement(chatId);
  }

  // Dialog never appeared — verify whether item was actually removed
  const removedWithoutDialog = !link.isConnected || !querySidebarChatElement(chatId);
  if (!removedWithoutDialog) {
    closeGeminiOverlayMenu();
    await sleep(120);
  }
  return removedWithoutDialog;
}

/**
 * Deletes multiple native Gemini chats sequentially in the background.
 * Deletes non-active branch chats FIRST and the currently open chat LAST so deleting
 * the active chat doesn't disrupt Gemini's sidebar mid-batch, and retries transient misses once.
 */
export async function deleteGeminiChatsSequentially(
  chatIds: string[],
  onProgress?: (deletedCount: number, totalCount: number) => void
): Promise<number> {
  const uniqueIds = Array.from(
    new Set(chatIds.map(normalizeBareChatId).filter(Boolean))
  );
  if (uniqueIds.length === 0) return 0;

  // Put currently active chat at the end so deleting branches doesn't navigate away mid-loop
  const activeId = extractGeminiChatId(window.location.href);
  const orderedIds = activeId
    ? [...uniqueIds.filter((id) => id !== activeId), ...uniqueIds.filter((id) => id === activeId)]
    : uniqueIds;

  let deleted = 0;
  const failedFirstPass: string[] = [];

  for (const chatId of orderedIds) {
    try {
      const ok = await deleteGeminiChatById(chatId);
      if (ok) {
        deleted++;
      } else {
        failedFirstPass.push(chatId);
      }
    } catch {
      failedFirstPass.push(chatId);
    }
    onProgress?.(deleted, orderedIds.length);
  }

  // One retry pass for any chat that was temporarily obscured while sidebar re-rendered
  if (failedFirstPass.length > 0) {
    await sleep(500);
    for (const chatId of failedFirstPass) {
      try {
        const ok = await deleteGeminiChatById(chatId);
        if (ok) {
          deleted++;
          onProgress?.(deleted, orderedIds.length);
        }
      } catch {
        // Skip remaining unrecoverable failures
      }
    }
  }

  return deleted;
}

/**
 * Finds Gemini's native speech-to-text / dictation Microphone button.
 */
export function findGeminiMicButton(): HTMLButtonElement | null {
  const selectors = [
    'speech-dictation-mic-button button',
    'button.speech_dictation_mic_button',
    'button[data-test-id*="mic" i]',
    'button[aria-label*="Mikrofon" i]',
    'button[aria-label*="Microphone" i]',
    'button[aria-label*="Diktieren" i]',
    'button[aria-label*="Dictate" i]',
    'button[aria-label*="Spracheingabe" i]',
    'button[aria-label*="Use microphone" i]',
    'button[aria-label*="Stop dictation" i]',
    'button[aria-label*="Diktieren beenden" i]',
  ];

  for (const sel of selectors) {
    const matches = Array.from(document.querySelectorAll(sel));
    const found = matches.find((el) => el instanceof HTMLButtonElement && isVisible(el));
    if (found instanceof HTMLButtonElement) {
      return found;
    }
  }

  // Fallback: inspect buttons inside Gemini's input area for a Material "mic" icon
  const inputArea = document.querySelector('input-area-v2, .input-area-container, .input-area');
  if (inputArea) {
    const buttons = Array.from(inputArea.querySelectorAll('button'));
    for (const btn of buttons) {
      if (!isVisible(btn)) continue;
      const icon = btn.querySelector('mat-icon, .mat-icon, .google-symbols');
      const iconName = (
        icon?.getAttribute('fonticon') ??
        icon?.getAttribute('data-mat-icon-name') ??
        icon?.textContent ??
        ''
      )
        .trim()
        .toLowerCase();
      if (iconName === 'mic' || iconName === 'mic_none' || iconName === 'keyboard_voice') {
        return btn;
      }
    }
  }

  return null;
}

const GEMINI_INPUT_PLACEHOLDERS = new Set([
  'frag gemini',
  'ask gemini',
  'enter a prompt here',
  'prompt hier eingeben',
  'gib hier einen prompt ein',
]);

function findGeminiInputAny(): HTMLElement | null {
  const visible = findGeminiInput();
  if (visible) return visible;
  const fallbackSelectors = [
    'rich-textarea .ql-editor[contenteditable="true"]',
    'rich-textarea [contenteditable="true"]',
    'div[contenteditable="true"][role="textbox"]',
    'div.ql-editor[contenteditable="true"]',
    'textarea',
  ];
  for (const sel of fallbackSelectors) {
    const el = document.querySelector<HTMLElement>(sel);
    if (el) return el;
  }
  return null;
}

function readGeminiInputText(): string {
  const input = findGeminiInputAny();
  if (!input) return '';
  if (input.classList.contains('ql-blank')) {
    const rawCheck = (input.textContent ?? '').replace(/[\u200B\u00A0]/g, '').trim();
    if (!rawCheck) return '';
  }
  let text = '';
  if (input instanceof HTMLTextAreaElement || input instanceof HTMLInputElement) {
    text = input.value;
  } else {
    text = (input.innerText || input.textContent || '');
  }
  const cleaned = text.replace(/\u200B/g, '').trim();
  if (!cleaned || GEMINI_INPUT_PLACEHOLDERS.has(cleaned.toLowerCase())) {
    return '';
  }
  return cleaned;
}

function clearGeminiInput(): void {
  const input = findGeminiInputAny();
  if (!input) return;
  if (input instanceof HTMLTextAreaElement || input instanceof HTMLInputElement) {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
    if (setter && input instanceof HTMLTextAreaElement) {
      setter.call(input, '');
    } else {
      input.value = '';
    }
    input.dispatchEvent(new Event('input', { bubbles: true }));
  } else {
    const p = document.createElement('p');
    p.appendChild(document.createElement('br'));
    input.replaceChildren(p);
    input.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'deleteContentBackward' }));
  }
}

function isGeminiMicButtonActive(btn: HTMLButtonElement | null): boolean {
  if (!btn) return false;
  if (btn.getAttribute('aria-pressed') === 'true') return true;
  const label = (btn.getAttribute('aria-label') ?? '').toLowerCase();
  if (
    label.includes('stop') ||
    label.includes('beenden') ||
    label.includes('anhalten') ||
    label.includes('listening') ||
    label.includes('hört zu')
  ) {
    return true;
  }
  const cls = `${btn.className} ${btn.parentElement?.className ?? ''}`.toLowerCase();
  if (cls.includes('listening') || cls.includes('recording') || cls.includes('active-mic')) {
    return true;
  }
  return false;
}

interface DictationSession {
  timerId: number;
  settleTimerId: number | null;
  observer: MutationObserver | null;
  lastText: string;
  stopping: boolean;
  onState: (active: boolean, error?: string) => void;
  onText: (text: string) => void;
}

let activeDictationSession: DictationSession | null = null;

function finalizeDictationSession(session: DictationSession): void {
  window.clearInterval(session.timerId);
  if (session.settleTimerId !== null) {
    window.clearInterval(session.settleTimerId);
    session.settleTimerId = null;
  }
  session.observer?.disconnect();
  session.observer = null;

  // One final read before clearing Gemini's background input
  const finalText = readGeminiInputText();
  if (finalText && finalText !== session.lastText) {
    session.lastText = finalText;
    session.onText(finalText);
  }

  // Clear Gemini's background input so dictated text doesn't stay behind there
  if (finalText) {
    clearGeminiInput();
  }

  if (activeDictationSession === session) {
    activeDictationSession = null;
  }
}

/**
 * Stops an active Gemini native dictation session, waits briefly for Gemini to commit
 * the final recognized sentence into its input, streams it to Folio Chat, and cleans up.
 */
export function stopGeminiDictation(clickMicIfActive = true): void {
  const session = activeDictationSession;
  if (!session || session.stopping) return;
  session.stopping = true;

  window.clearInterval(session.timerId);

  if (clickMicIfActive) {
    const btn = findGeminiMicButton();
    if (btn && isGeminiMicButtonActive(btn)) {
      btn.click();
    }
  }

  // Immediately update button state in Folio UI
  session.onState(false);

  // Gemini often commits the final speech-to-text transcript 200ms–1400ms AFTER
  // dictation stops. Keep watching for up to 1800ms so we never miss the final text!
  const stopStartedAt = Date.now();
  let lastChangeAt = Date.now();

  const checkFinal = () => {
    try {
      const currentText = readGeminiInputText();
      if (currentText && currentText !== session.lastText) {
        session.lastText = currentText;
        lastChangeAt = Date.now();
        session.onText(currentText);
      }

      const elapsed = Date.now() - stopStartedAt;
      const stableMs = Date.now() - lastChangeAt;
      if ((session.lastText && stableMs >= 450) || elapsed >= 1800) {
        finalizeDictationSession(session);
      }
    } catch {
      finalizeDictationSession(session);
    }
  };

  checkFinal();
  if (activeDictationSession === session) {
    session.settleTimerId = window.setInterval(checkFinal, 100);
  }
}

/**
 * Starts Gemini's native dictation by clicking Gemini's microphone button
 * and streaming live recognized text from Gemini's composer back to Folio Chat.
 */
export function startGeminiDictation(callbacks: {
  onState: (active: boolean, error?: string) => void;
  onText: (text: string) => void;
}): boolean {
  if (activeDictationSession) {
    finalizeDictationSession(activeDictationSession);
  }

  const micBtn = findGeminiMicButton();
  if (!micBtn) {
    callbacks.onState(
      false,
      'Gemini Mikrofon-Button wurde nicht gefunden. Öffne zuerst einen Gemini-Chat.'
    );
    return false;
  }

  // Clear Gemini's hidden input so only freshly dictated text is streamed
  clearGeminiInput();

  // Trigger Gemini's native dictation button
  micBtn.click();
  callbacks.onState(true);

  const startedAt = Date.now();
  let sawActiveState = false;

  const session: DictationSession = {
    timerId: 0,
    settleTimerId: null,
    observer: null,
    lastText: '',
    stopping: false,
    onState: callbacks.onState,
    onText: callbacks.onText,
  };

  const syncText = () => {
    const currentText = readGeminiInputText();
    if (currentText && currentText !== session.lastText) {
      session.lastText = currentText;
      callbacks.onText(currentText);
    }
  };

  // Attach MutationObserver directly to Gemini's input container for instant live streaming
  const inputContainer =
    document.querySelector('rich-textarea, input-area-v2, .input-area-container') ??
    findGeminiInputAny();
  if (inputContainer) {
    const observer = new MutationObserver(() => {
      try {
        syncText();
      } catch {
        // Ignore transient DOM or callback errors during dictation
      }
    });
    observer.observe(inputContainer, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    session.observer = observer;
  }

  session.timerId = window.setInterval(() => {
    try {
      if (activeDictationSession !== session || session.stopping) return;

      syncText();

      const currentBtn = findGeminiMicButton();
      const isActive = isGeminiMicButtonActive(currentBtn);
      if (isActive) {
        sawActiveState = true;
      } else if (sawActiveState && Date.now() - startedAt > 1400) {
        // Gemini auto-stopped dictation after silence -> capture final committed text!
        stopGeminiDictation(false);
      }
    } catch {
      // Ignore transient DOM or callback errors during dictation polling
    }
  }, 100);

  activeDictationSession = session;
  return true;
}

/* ============================================================================
 * 1:1 NATIVE GEMINI CONTROLS (TTS/Vorlesen, Double-Check, Export Docs/Gmail,
 * Model Switcher, Composer Tools, Sidebar Rename & Pin)
 * ========================================================================== */

function findMoreMenuButtonOnTurn(turnEl: Element): HTMLElement | null {
  const selectors = [
    '[data-test-id="more-menu-button"] button',
    '[data-test-id="more-menu-button"]',
    'button[aria-label*="More" i]',
    'button[aria-label*="Weitere Optionen" i]',
    'button[aria-label*="Mehr" i]',
  ];
  for (const sel of selectors) {
    const btn = turnEl.querySelector<HTMLElement>(sel);
    if (btn) return btn.tagName.toLowerCase() === 'button' ? btn : (btn.querySelector<HTMLElement>('button') ?? btn);
  }
  const btns = Array.from(turnEl.querySelectorAll<HTMLElement>('message-actions button, button'));
  return btns.find((b) => hasMaterialIcon(b, ['more_vert', 'more_horiz'])) ?? null;
}

function findShareMenuButtonOnTurn(turnEl: Element): HTMLElement | null {
  const selectors = [
    '[data-test-id="share-and-export-button"] button',
    '[data-test-id="share-and-export-button"]',
    'button[aria-label*="Share" i]',
    'button[aria-label*="Teilen" i]',
    'button[aria-label*="Export" i]',
  ];
  for (const sel of selectors) {
    const btn = turnEl.querySelector<HTMLElement>(sel);
    if (btn) return btn.tagName.toLowerCase() === 'button' ? btn : (btn.querySelector<HTMLElement>('button') ?? btn);
  }
  const btns = Array.from(turnEl.querySelectorAll<HTMLElement>('message-actions button, button'));
  return btns.find((b) => hasMaterialIcon(b, ['share', 'ios_share'])) ?? null;
}

function findOverlayMenuItemMatching(
  matcher: (cleanText: string, aria: string, el: HTMLElement) => boolean
): HTMLElement | null {
  const items = Array.from(
    document.querySelectorAll<HTMLElement>(
      '.cdk-overlay-container [role="menuitem"], .cdk-overlay-container [role="menuitemcheckbox"], .cdk-overlay-container [role="menuitemradio"], .cdk-overlay-container .mat-mdc-menu-item, .cdk-overlay-container button, gem-menu[data-visible="true"] [role="menuitem"], [role="menu"] [role="menuitem"]'
    )
  );
  for (const item of items) {
    if (isInsideFolioUi(item)) continue;
    if (typeof item.getBoundingClientRect === 'function') {
      const rect = item.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) continue;
    }
    const txt = getCleanControlText(item);
    const aria = (item.getAttribute('aria-label') ?? '').trim().toLowerCase();
    if (matcher(txt, aria, item)) return item;
  }
  return null;
}

/**
 * Clicks Gemini's native Listen / Vorlesen (Text-to-Speech) button on the target model turn.
 * Works whether the button sits directly in `message-actions` or inside the `⋮` More menu.
 */
export async function clickGeminiTtsOnTurn(
  modelTurnIndex: number
): Promise<{ ok: boolean; playing: boolean; error?: string }> {
  const models = findTurnElements().filter((t) => t.role === 'model');
  if (models.length === 0) {
    return { ok: false, playing: false, error: 'Keine Gemini-Antwort gefunden.' };
  }
  const resolvedIdx =
    modelTurnIndex >= 0 && modelTurnIndex < models.length ? modelTurnIndex : models.length - 1;
  const targetEl = models[resolvedIdx].el;
  if (typeof HTMLElement !== 'undefined' && targetEl instanceof HTMLElement) {
    dispatchHoverEvents(targetEl);
  }

  const findDirectTts = (): HTMLElement | null => {
    const selectors = [
      'tts-control button',
      '[data-test-id*="tts" i] button',
      'button[aria-label*="Listen" i]',
      'button[aria-label*="Anhören" i]',
      'button[aria-label*="Vorlesen" i]',
      'button[aria-label*="Pause" i]',
      'button[aria-label*="Stop listening" i]',
      'button[aria-label*="Wiedergabe" i]',
    ];
    for (const sel of selectors) {
      const btn = targetEl.querySelector<HTMLElement>(sel);
      if (btn) return btn;
    }
    const btns = Array.from(targetEl.querySelectorAll<HTMLElement>('message-actions button, button'));
    return (
      btns.find((b) => hasMaterialIcon(b, ['volume_up', 'pause', 'stop_circle', 'hearing'])) ?? null
    );
  };

  let ttsBtn = findDirectTts();
  if (ttsBtn) {
    const wasPlaying =
      ttsBtn.getAttribute('aria-pressed') === 'true' ||
      hasMaterialIcon(ttsBtn, ['pause', 'stop', 'stop_circle']) ||
      /pause|stop|anhalten|beenden/i.test(ttsBtn.getAttribute('aria-label') ?? '');
    ttsBtn.click();
    return { ok: true, playing: !wasPlaying };
  }

  // Fallback: open the turn's `⋮` More menu and click Listen / Vorlesen / Anhören
  const moreBtn = findMoreMenuButtonOnTurn(targetEl);
  if (moreBtn) {
    moreBtn.click();
    const deadline = Date.now() + 900;
    while (Date.now() < deadline) {
      const item = findOverlayMenuItemMatching(
        (txt, aria, el) =>
          hasMaterialIcon(el, ['volume_up', 'pause', 'stop_circle']) ||
          /^(listen|anhören|vorlesen|pause|stop)$/i.test(txt) ||
          /listen|anhören|vorlesen/i.test(aria)
      );
      if (item) {
        const wasPlaying = hasMaterialIcon(item, ['pause', 'stop', 'stop_circle']);
        item.click();
        return { ok: true, playing: !wasPlaying };
      }
      await sleep(70);
    }
    closeGeminiOverlayMenu();
  }

  return { ok: false, playing: false, error: 'Vorlesen-Button in Gemini nicht gefunden.' };
}

/**
 * Triggers Gemini's native secondary response actions:
 * - `double_check`: Google fact-check ("Antwort überprüfen" / "Double-check response")
 * - `export_docs`: "In Google Docs exportieren" / "Export to Docs"
 * - `draft_gmail`: "Entwurf in Gmail" / "Draft in Gmail"
 */
export async function triggerGeminiResponseActionOnTurn(
  modelTurnIndex: number,
  action: GeminiResponseAction
): Promise<{ ok: boolean; message: string }> {
  const models = findTurnElements().filter((t) => t.role === 'model');
  if (models.length === 0) {
    return { ok: false, message: 'Keine Gemini-Antwort im aktuellen Chat gefunden.' };
  }
  const resolvedIdx =
    modelTurnIndex >= 0 && modelTurnIndex < models.length ? modelTurnIndex : models.length - 1;
  const targetEl = models[resolvedIdx].el;
  if (typeof HTMLElement !== 'undefined' && targetEl instanceof HTMLElement) {
    dispatchHoverEvents(targetEl);
  }

  if (action === 'double_check') {
    const directSelectors = [
      '[data-test-id*="double-check" i] button',
      '[data-test-id*="fact-check" i] button',
      'button[aria-label*="Double-check" i]',
      'button[aria-label*="Antwort überprüfen" i]',
      'button[aria-label*="Überprüfen" i]',
      'button[aria-label*="Verify" i]',
    ];
    for (const sel of directSelectors) {
      const btn = targetEl.querySelector<HTMLElement>(sel);
      if (btn) {
        btn.click();
        return { ok: true, message: 'Antwort wird mit Google überprüft…' };
      }
    }
    const btns = Array.from(targetEl.querySelectorAll<HTMLElement>('message-actions button, button'));
    const googleBtn = btns.find((b) => hasMaterialIcon(b, ['google', 'fact_check', 'verified']));
    if (googleBtn) {
      googleBtn.click();
      return { ok: true, message: 'Antwort wird mit Google überprüft…' };
    }
    // Check inside More menu
    const moreBtn = findMoreMenuButtonOnTurn(targetEl);
    if (moreBtn) {
      moreBtn.click();
      const deadline = Date.now() + 900;
      while (Date.now() < deadline) {
        const item = findOverlayMenuItemMatching(
          (txt, aria, el) =>
            hasMaterialIcon(el, ['google', 'fact_check', 'verified']) ||
            /überprüfen|double-check|verify|fact/i.test(txt) ||
            /überprüfen|double-check/i.test(aria)
        );
        if (item) {
          item.click();
          return { ok: true, message: 'Antwort wird mit Google überprüft…' };
        }
        await sleep(70);
      }
      closeGeminiOverlayMenu();
    }
    return { ok: false, message: '„Antwort überprüfen“ ist für diese Nachricht in Gemini nicht verfügbar.' };
  }

  // Export to Docs / Draft in Gmail: open Share & Export menu (or More menu fallback)
  const isDocs = action === 'export_docs';
  const matchExportItem = (txt: string, aria: string, el: HTMLElement): boolean => {
    if (isDocs) {
      return (
        hasMaterialIcon(el, ['docs', 'description', 'article']) ||
        /google docs|in docs|export to docs/i.test(txt) ||
        /google docs|export to docs/i.test(aria)
      );
    }
    return (
      hasMaterialIcon(el, ['mail', 'gmail', 'drafts']) ||
      /gmail|entwurf in gmail|draft in gmail/i.test(txt) ||
      /gmail/i.test(aria)
    );
  };

  const triggerButtons = [
    findShareMenuButtonOnTurn(targetEl),
    findMoreMenuButtonOnTurn(targetEl),
  ].filter((b): b is HTMLElement => Boolean(b));

  for (const menuTrigger of triggerButtons) {
    menuTrigger.click();
    const deadline = Date.now() + 1000;
    while (Date.now() < deadline) {
      const item = findOverlayMenuItemMatching(matchExportItem);
      if (item) {
        item.click();
        return {
          ok: true,
          message: isDocs ? 'Export nach Google Docs gestartet' : 'Entwurf in Gmail wird erstellt…',
        };
      }
      await sleep(70);
    }
    closeGeminiOverlayMenu();
    await sleep(80);
  }

  return {
    ok: false,
    message: isDocs
      ? 'Google-Docs-Export in Gemini nicht verfügbar.'
      : 'Gmail-Entwurf in Gemini nicht verfügbar.',
  };
}

function closeGeminiOverlayMenu(): void {
  const backdrop = document.querySelector<HTMLElement>(
    '.cdk-overlay-backdrop-showing, .cdk-overlay-backdrop'
  );
  if (backdrop) {
    backdrop.click();
    return;
  }
  const target = document.querySelector<HTMLElement>('.cdk-overlay-container') ?? document.body;
  if (target && typeof target.dispatchEvent === 'function' && typeof KeyboardEvent === 'function') {
    target.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true })
    );
  }
}

function findGeminiModelSwitcherButton(): HTMLElement | null {
  const selectors = [
    'bard-mode-switcher button',
    '[data-test-id="bard-mode-menu-button"]',
    '[data-test-id="bard-mode-menu-button"] button',
    'button.input-area-switch',
    'button.gds-mode-switch-button',
    'button.logo-pill-btn',
    'button[aria-label*="Modell" i]',
    'button[aria-label*="Model" i]',
    'button[aria-label*="Modus" i]',
    'button[aria-label*="Mode" i]',
  ];
  for (const sel of selectors) {
    const matches = Array.from(document.querySelectorAll<HTMLElement>(sel));
    const found = matches.find((el) => !isInsideFolioUi(el) && isVisible(el));
    if (found) return found;
  }

  // Fallback for newer Gemini layouts where the model picker sits inside the composer or header
  const candidateBtns = Array.from(
    document.querySelectorAll<HTMLElement>(
      'input-area-v2 button[aria-haspopup], header button[aria-haspopup], .input-area-container button'
    )
  );
  for (const btn of candidateBtns) {
    if (isInsideFolioUi(btn) || !isVisible(btn)) continue;
    const txt = getCleanControlText(btn);
    if (
      txt.length >= 2 &&
      txt.length <= 36 &&
      /\b(fast|schnell|thinking|pro|flash|ultra|gemini\s*\d|2\.5|3\.0|deep\s*think|hydrogen|neon|carbon|auto)\b/i.test(txt)
    ) {
      return btn;
    }
  }
  return null;
}

let cachedGeminiModels: GeminiModelOption[] = [];
let cachedGeminiThinkingLevels: GeminiThinkingLevelOption[] = [];
let cachedGeminiTools: GeminiToolOption[] = [];

/** Resets cached model/tool discovery lists (primarily for deterministic testing). */
export function resetCachedGeminiUiState(): void {
  cachedGeminiModels = [];
  cachedGeminiThinkingLevels = [];
  cachedGeminiTools = [];
}

const TOOL_NOISE_RE =
  /^(close|schließen|cancel|abbrechen|tools|werkzeuge|more|mehr|send|senden|stop|stopp|add|hinzufügen|upload|hochladen|upload files|dateien hochladen|more uploads|weitere uploads|mikrofon|microphone|plus|\+|fast|schnell|thinking|pro|flash|hydrogen|neon|carbon|auto)$/i;

const THINKING_LEVEL_TRIGGER_RE =
  /^(thinking\s*level|denkstufe|denktiefe|reasoning\s*level)/i;

/**
 * Finds Gemini's composer "Tools" / "Werkzeuge" drawer trigger button when tools are
 * collapsed into a drawer menu rather than rendered as inline chips.
 */
export function findGeminiToolsDrawerButton(
  inputArea?: ParentNode | null
): HTMLElement | null {
  const root =
    inputArea ??
    (typeof document !== 'undefined'
      ? document.querySelector('input-area-v2, .input-area-container, .input-area, toolbox-drawer') ??
        document
      : null);
  if (!root) return null;

  const buttons = Array.from(
    root.querySelectorAll<HTMLElement>(
      'toolbox-drawer button, [data-test-id*="toolbox" i] button, [data-test-id*="tools" i] button, button.toolbox-drawer-button, uploader button, [data-test-id*="upload" i] button, button'
    )
  );
  const seen = new Set<HTMLElement>();
  let unifiedPlusFallback: HTMLElement | null = null;
  for (const b of buttons) {
    if (seen.has(b)) continue;
    seen.add(b);
    if (isInsideFolioUi(b) || !isVisible(b)) continue;
    const txt = getCleanControlText(b);
    const aria = (b.getAttribute('aria-label') ?? '').toLowerCase();
    const cls = (b.className || '').toString().toLowerCase();
    if (
      txt === 'tools' ||
      txt === 'werkzeuge' ||
      aria === 'tools' ||
      aria === 'werkzeuge' ||
      aria.includes('tools') ||
      aria.includes('werkzeuge') ||
      cls.includes('toolbox-drawer-button') ||
      hasMaterialIcon(b, ['page_info', 'tune', 'build'])
    ) {
      return b;
    }
    if (
      !unifiedPlusFallback &&
      (hasMaterialIcon(b, ['add', 'add_2', 'add_circle']) ||
        aria.includes('open upload') ||
        aria.includes('add files') ||
        aria.includes('dateien hinzufügen') ||
        aria.includes('hochladen') ||
        cls.includes('upload-card-button') ||
        cls.includes('uploader-button'))
    ) {
      unifiedPlusFallback = b;
    }
  }
  return unifiedPlusFallback;
}

function isToolButtonActive(el: HTMLElement): boolean {
  const cls = `${el.className || ''} ${el.parentElement?.className || ''}`.toLowerCase();
  return (
    el.getAttribute('aria-pressed') === 'true' ||
    el.getAttribute('aria-selected') === 'true' ||
    el.getAttribute('aria-checked') === 'true' ||
    cls.includes('selected') ||
    cls.includes('is-selected') ||
    cls.includes('active') ||
    hasMaterialIcon(el, ['check', 'check_circle', 'done', 'close'])
  );
}

function queryVisibleOverlayToolItems(): Array<{ el: HTMLElement; option: GeminiToolOption }> {
  const rawItems = Array.from(
    document.querySelectorAll<HTMLElement>(
      '.cdk-overlay-container [role="menuitem"], .cdk-overlay-container [role="menuitemcheckbox"], .cdk-overlay-container [role="menuitemradio"], .cdk-overlay-container .mat-mdc-menu-item, .cdk-overlay-container toolbox-drawer-item button, .cdk-overlay-container button'
    )
  );
  const results: Array<{ el: HTMLElement; option: GeminiToolOption }> = [];
  const seenIds = new Set<string>();

  for (const el of rawItems) {
    if (isInsideFolioUi(el)) continue;
    if (typeof el.getBoundingClientRect === 'function') {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
    }
    const clone = el.cloneNode(true) as Element;
    clone
      .querySelectorAll(
        'mat-icon, .mat-icon, .google-symbols, svg, .cdk-visually-hidden, .description, .subtitle, .gds-body-s, .gds-body-m, [class*="desc"]'
      )
      .forEach((n) => n.remove());
    const labelEl = clone.querySelector<HTMLElement>(
      '.toolbox-drawer-item-label, .gds-label-l, .mdc-list-item__primary-text, .mat-mdc-menu-item-text, .label, .title'
    );
    const label = ((labelEl ?? clone).textContent ?? '').replace(/\s+/g, ' ').trim();
    if (!label || label.length < 3 || label.length > 40) continue;
    const key = label.toLowerCase();
    if (TOOL_NOISE_RE.test(key) || seenIds.has(key)) continue;
    seenIds.add(key);

    results.push({
      el,
      option: {
        id: key,
        label,
        active: isToolButtonActive(el),
      },
    });
  }
  return results;
}

/**
 * Scrapes Gemini's currently active model name and available composer tools
 * (Canvas, Deep Research, Bild erstellen / Create image, Guided Learning, etc.).
 */
export function scrapeGeminiUiState(): GeminiUiState {
  const switcherBtn = findGeminiModelSwitcherButton();
  const activeModelLabel = switcherBtn
    ? getCleanControlText(switcherBtn)
        .replace(/^(gemini\s*)/i, (m) => m)
        .replace(/\b(expand_more|keyboard_arrow_down|arrow_drop_down)\b/gi, '')
        .trim()
    : '';
  // Preserve original casing for display
  const rawModelLabel = (() => {
    if (!switcherBtn) return '';
    const clone = switcherBtn.cloneNode(true) as Element;
    clone
      .querySelectorAll('mat-icon, .mat-icon, .google-symbols, svg, .cdk-visually-hidden')
      .forEach((n) => n.remove());
    return (clone.textContent ?? '').replace(/\s+/g, ' ').trim();
  })();

  const models: GeminiModelOption[] =
    cachedGeminiModels.length > 0
      ? cachedGeminiModels.map((m) => ({
          ...m,
          active:
            Boolean(activeModelLabel) &&
            (m.label.toLowerCase() === activeModelLabel.toLowerCase() ||
              activeModelLabel.toLowerCase().includes(m.label.toLowerCase())),
        }))
      : rawModelLabel
        ? [{ id: rawModelLabel.toLowerCase(), label: rawModelLabel, active: true }]
        : [];

  // Scrape native Gemini composer tool buttons (Deep Research, Canvas, Create Image, Video, Guided Learning)
  const tools: GeminiToolOption[] = [];
  const seenToolKeys = new Set<string>();
  const inputArea = document.querySelector(
    'input-area-v2, .input-area-container, .input-area, toolbox-drawer'
  );
  const toolsDrawerBtn = findGeminiToolsDrawerButton(inputArea);

  if (inputArea) {
    const toolCandidates = Array.from(
      inputArea.querySelectorAll<HTMLElement>(
        'toolbox-drawer-item button, [data-test-id*="tool" i] button, [data-test-id*="toolbox" i] button, button.toolbox-drawer-item-button, button[class*="tool-chip"], button[class*="mode-chip"], .toolbox-drawer-button-container button, .input-buttons-wrapper-bottom button'
      )
    );
    for (const btn of toolCandidates) {
      if (isInsideFolioUi(btn) || !isVisible(btn)) continue;
      if (btn === switcherBtn || switcherBtn?.contains(btn)) continue;
      if (btn === toolsDrawerBtn || toolsDrawerBtn?.contains(btn)) continue;
      const clone = btn.cloneNode(true) as Element;
      clone
        .querySelectorAll('mat-icon, .mat-icon, .google-symbols, svg, .cdk-visually-hidden')
        .forEach((n) => n.remove());
      const label = (clone.textContent ?? '').replace(/\s+/g, ' ').trim();
      if (!label || label.length < 3 || label.length > 36) continue;
      const lower = label.toLowerCase();
      if (TOOL_NOISE_RE.test(lower)) continue;
      if (seenToolKeys.has(lower)) continue;
      seenToolKeys.add(lower);

      const active = isToolButtonActive(btn);
      tools.push({ id: lower, label, active });

      // Keep cached drawer tool active state synchronized with live inline chips
      const cachedIdx = cachedGeminiTools.findIndex((t) => t.id === lower);
      if (cachedIdx !== -1) {
        cachedGeminiTools[cachedIdx] = { ...cachedGeminiTools[cachedIdx], active };
      }
    }
  }

  // Merge any previously discovered Tools-drawer options preserving their tracked active state
  for (const cached of cachedGeminiTools) {
    if (!seenToolKeys.has(cached.id)) {
      seenToolKeys.add(cached.id);
      tools.push({ ...cached });
    }
  }

  const activeThinking = cachedGeminiThinkingLevels.find((t) => t.active);

  return {
    activeModelLabel: rawModelLabel || activeModelLabel || 'Gemini',
    models,
    thinkingLevels:
      cachedGeminiThinkingLevels.length > 0 ? cachedGeminiThinkingLevels.map((t) => ({ ...t })) : undefined,
    activeThinkingLevelLabel: activeThinking?.label,
    tools,
    hasToolsDrawer: Boolean(toolsDrawerBtn),
  };
}

function queryVisibleModelMenuItems(): HTMLElement[] {
  return Array.from(
    document.querySelectorAll<HTMLElement>(
      '.cdk-overlay-container [role="menuitem"], .cdk-overlay-container [role="menuitemradio"], .cdk-overlay-container [role="option"], .cdk-overlay-container .bard-mode-list-button, .cdk-overlay-container .mat-mdc-menu-item, .cdk-overlay-container .gds-mode-switch-menu button, .cdk-overlay-container .cdk-overlay-pane button'
    )
  ).filter((el) => {
    if (isInsideFolioUi(el)) return false;
    if (typeof el.getBoundingClientRect === 'function') {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) return false;
    }
    const txt = getCleanControlText(el);
    return txt.length >= 2 && !/^(close|schließen|cancel|abbrechen|upgrade)$/i.test(txt);
  });
}

function parseOverlayMenuEntry(item: HTMLElement): {
  label: string;
  description?: string;
  active: boolean;
  locked: boolean;
} | null {
  const titleEl =
    item.querySelector<HTMLElement>(
      '.mode-title, .gds-title-m, .gds-label-l, .title, [class*="title"], strong'
    ) ?? item;
  const descEl = item.querySelector<HTMLElement>(
    '.mode-desc, .gds-body-s, .gds-body-m, .subtitle, .description, [class*="desc"]'
  );
  const clone = titleEl.cloneNode(true) as Element;
  clone
    .querySelectorAll('mat-icon, .mat-icon, .google-symbols, svg, .cdk-visually-hidden')
    .forEach((n) => n.remove());
  if (titleEl === item && descEl) {
    const descText = (descEl.textContent ?? '').trim();
    if (descText) {
      clone
        .querySelectorAll('.mode-desc, .gds-body-s, .gds-body-m, .subtitle, .description, [class*="desc"]')
        .forEach((n) => n.remove());
    }
  }
  const label = (clone.textContent ?? '').replace(/\s+/g, ' ').trim();
  if (!label || label.length > 60) return null;

  const description = (descEl?.textContent ?? '').replace(/\s+/g, ' ').trim() || undefined;
  const itemClass =
    typeof item.className === 'string' ? item.className : (item.getAttribute('class') ?? '');
  const active =
    item.getAttribute('aria-checked') === 'true' ||
    item.getAttribute('aria-selected') === 'true' ||
    hasMaterialIcon(item, ['check', 'check_circle', 'done']) ||
    itemClass.toLowerCase().includes('selected');
  const locked =
    item.hasAttribute('disabled') ||
    item.getAttribute('aria-disabled') === 'true' ||
    hasMaterialIcon(item, ['lock', 'lock_outline']);

  return { label, description, active, locked };
}

/**
 * Opens Gemini's native `<bard-mode-switcher>` menu once to discover all available models
 * AND any nested "Thinking level" submenu (Low / Medium / High), or selects `targetModelLabel`
 * / `targetThinkingLevelLabel` by clicking the exact native Gemini button.
 */
export async function syncOrSelectGeminiModel(
  targetModelLabel?: string,
  targetThinkingLevelLabel?: string
): Promise<GeminiUiState> {
  const switcherBtn = findGeminiModelSwitcherButton();
  if (!switcherBtn) {
    return scrapeGeminiUiState();
  }

  switcherBtn.click();
  let foundItems: HTMLElement[] = [];
  const deadline = Date.now() + 1100;
  while (Date.now() < deadline) {
    const items = queryVisibleModelMenuItems();
    if (items.length > 0) {
      foundItems = items;
      break;
    }
    await sleep(70);
  }

  if (foundItems.length > 0) {
    const parsed: GeminiModelOption[] = [];
    const seen = new Set<string>();
    let targetItem: HTMLElement | null = null;
    let thinkingLevelTrigger: HTMLElement | null = null;
    const normTarget = (targetModelLabel ?? '').trim().toLowerCase();
    const normThinkingTarget = (targetThinkingLevelLabel ?? '').trim().toLowerCase();

    for (const item of foundItems) {
      const entry = parseOverlayMenuEntry(item);
      if (!entry) continue;
      const key = entry.label.toLowerCase();

      if (THINKING_LEVEL_TRIGGER_RE.test(key)) {
        thinkingLevelTrigger = item;
        continue;
      }

      if (seen.has(key)) continue;
      seen.add(key);

      parsed.push({
        id: key,
        label: entry.label,
        description: entry.description,
        active: entry.active,
        locked: entry.locked || undefined,
      });

      const descLower = (entry.description ?? '').toLowerCase();
      if (
        normTarget &&
        !entry.locked &&
        (key === normTarget ||
          key.includes(normTarget) ||
          normTarget.includes(key) ||
          (descLower && (descLower === normTarget || descLower.includes(normTarget))))
      ) {
        targetItem = item;
      }
    }

    if (parsed.length > 0) {
      cachedGeminiModels = parsed;
    }

    // Discover or select inside nested "Thinking level" submenu (Low / Medium / High)
    if (!thinkingLevelTrigger) {
      cachedGeminiThinkingLevels = [];
    }
    if (thinkingLevelTrigger && (!normTarget || normThinkingTarget)) {
      const parentSet = new Set(foundItems);
      thinkingLevelTrigger.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
      thinkingLevelTrigger.click();

      let subItems: HTMLElement[] = [];
      const subDeadline = Date.now() + 700;
      while (Date.now() < subDeadline) {
        const allNow = queryVisibleModelMenuItems();
        const fresh = allNow.filter((el) => !parentSet.has(el));
        if (fresh.length > 0) {
          subItems = fresh;
          break;
        }
        await sleep(60);
      }

      if (subItems.length > 0) {
        const parsedLevels: GeminiThinkingLevelOption[] = [];
        const seenLevels = new Set<string>();
        let targetLevelEl: HTMLElement | null = null;

        for (const sub of subItems) {
          const entry = parseOverlayMenuEntry(sub);
          if (!entry) continue;
          const key = entry.label.toLowerCase();
          if (seenLevels.has(key)) continue;
          seenLevels.add(key);

          parsedLevels.push({
            id: key,
            label: entry.label,
            description: entry.description,
            active: entry.active,
          });

          if (
            normThinkingTarget &&
            (key === normThinkingTarget ||
              key.includes(normThinkingTarget) ||
              normThinkingTarget.includes(key))
          ) {
            targetLevelEl = sub;
          }
        }

        if (parsedLevels.length > 0) {
          cachedGeminiThinkingLevels = parsedLevels;
        }

        if (targetLevelEl) {
          cachedGeminiThinkingLevels = cachedGeminiThinkingLevels.map((lvl) => ({
            ...lvl,
            active:
              lvl.id === normThinkingTarget ||
              lvl.id.includes(normThinkingTarget) ||
              normThinkingTarget.includes(lvl.id),
          }));
          targetLevelEl.click();
          await sleep(180);
          return scrapeGeminiUiState();
        }
      }
    }

    if (targetItem) {
      targetItem.click();
      await sleep(180);
    } else {
      // Close menu cleanly without changing selection (never closes FolioChat overlay!)
      closeGeminiOverlayMenu();
      await sleep(90);
    }
  } else {
    closeGeminiOverlayMenu();
  }

  return scrapeGeminiUiState();
}

/**
 * Opens Gemini's native composer "Tools" / "Werkzeuge" drawer menu once to discover
 * all visible tool items and their active states, caches them, and closes the drawer cleanly.
 */
export async function discoverGeminiToolsFromDrawer(): Promise<GeminiUiState> {
  const toolsDrawerBtn = findGeminiToolsDrawerButton();
  if (!toolsDrawerBtn) {
    return scrapeGeminiUiState();
  }

  toolsDrawerBtn.click();
  const deadline = Date.now() + 900;
  while (Date.now() < deadline) {
    const overlayItems = queryVisibleOverlayToolItems();
    if (overlayItems.length > 0) {
      cachedGeminiTools = overlayItems.map((entry) => entry.option);
      break;
    }
    await sleep(70);
  }

  closeGeminiOverlayMenu();
  await sleep(90);
  return scrapeGeminiUiState();
}

/**
 * Toggles a native Gemini composer tool (e.g. "Canvas", "Deep Research", "Bild erstellen")
 * by clicking either the inline tool chip or opening Gemini's Tools drawer and clicking the item.
 */
export async function toggleGeminiToolByLabel(toolLabel: string): Promise<GeminiUiState> {
  const norm = toolLabel.trim().toLowerCase();
  if (!norm) return scrapeGeminiUiState();

  const inputArea =
    document.querySelector('input-area-v2, .input-area-container, .input-area, toolbox-drawer') ??
    document;

  const findMatchingBtn = (root: ParentNode): HTMLElement | null => {
    const btns = Array.from(
      root.querySelectorAll<HTMLElement>('button, [role="menuitem"], [role="menuitemcheckbox"]')
    );
    for (const btn of btns) {
      if (isInsideFolioUi(btn)) continue;
      if (typeof btn.getBoundingClientRect === 'function') {
        const r = btn.getBoundingClientRect();
        if (r.width === 0 && r.height === 0) continue;
      }
      const txt = getCleanControlText(btn);
      const aria = (btn.getAttribute('aria-label') ?? '').toLowerCase();
      if (txt === norm || txt.includes(norm) || aria.includes(norm)) {
        return btn;
      }
    }
    return null;
  };

  // 1. Direct visible tool chip inside composer
  const direct = findMatchingBtn(inputArea);
  if (direct) {
    const wasActive = isToolButtonActive(direct);
    direct.click();
    // Sync cached drawer state immediately in case clicking an active chip removes it from inputArea
    cachedGeminiTools = cachedGeminiTools.map((t) =>
      t.id === norm || t.id.includes(norm) || norm.includes(t.id)
        ? { ...t, active: !wasActive }
        : t
    );
    await sleep(150);
    return scrapeGeminiUiState();
  }

  // 2. Open Gemini's "Tools" / "Werkzeuge" drawer button if present
  const toolsDrawerBtn = findGeminiToolsDrawerButton(inputArea);

  if (toolsDrawerBtn) {
    toolsDrawerBtn.click();
    const deadline = Date.now() + 900;
    while (Date.now() < deadline) {
      const overlayItems = queryVisibleOverlayToolItems();
      if (overlayItems.length > 0) {
        cachedGeminiTools = overlayItems.map((entry) => entry.option);
      }

      const matchedEntry = overlayItems.find(
        ({ option, el }) =>
          option.id === norm ||
          option.id.includes(norm) ||
          norm.includes(option.id) ||
          (el.getAttribute('aria-label') ?? '').toLowerCase().includes(norm)
      );
      const item =
        matchedEntry?.el ??
        findOverlayMenuItemMatching(
          (txt, aria) => txt === norm || txt.includes(norm) || aria.includes(norm)
        );
      if (item) {
        const wasActive = matchedEntry ? matchedEntry.option.active : isToolButtonActive(item);
        const nextActive = !wasActive;
        const isRadio = item.getAttribute('role') === 'menuitemradio';
        const matchedId = matchedEntry?.option.id ?? norm;
        cachedGeminiTools = cachedGeminiTools.map((t) =>
          t.id === matchedId || t.id.includes(norm) || norm.includes(t.id)
            ? { ...t, active: nextActive }
            : isRadio && nextActive
              ? { ...t, active: false }
              : t
        );
        item.click();
        await sleep(160);
        return scrapeGeminiUiState();
      }
      await sleep(70);
    }
    closeGeminiOverlayMenu();
  }

  return scrapeGeminiUiState();
}

/**
 * Helper: opens the 3-dots sidebar actions menu for `chatId` and returns `{ link, row }` if open.
 */
async function openSidebarActionsMenuForChat(
  chatId: string
): Promise<{ link: HTMLElement; row: HTMLElement } | null> {
  await ensureGeminiSidebarOpen();
  const link = await findSidebarChatLink(chatId);
  if (!link) return null;

  try {
    link.scrollIntoView({ block: 'center', behavior: 'instant' as ScrollBehavior });
  } catch {
    link.scrollIntoView({ block: 'center' });
  }
  await sleep(90);

  const row = findSingleConversationRow(link);
  dispatchHoverEvents(row);
  dispatchHoverEvents(link);

  let menuBtn: HTMLElement | null = null;
  const deadline = Date.now() + 700;
  while (Date.now() < deadline) {
    menuBtn = queryActionsButtonForRow(row, link);
    if (menuBtn) break;
    dispatchHoverEvents(row);
    await sleep(80);
  }
  if (!menuBtn) return null;

  menuBtn.click();
  await sleep(180);
  return { link, row };
}

/**
 * Renames a native Gemini chat in Gemini's sidebar to match FolioChat.
 */
export async function renameGeminiChatById(chatId: string, newTitle: string): Promise<boolean> {
  const trimmed = newTitle.trim();
  if (!chatId || !trimmed) return false;

  const opened = await openSidebarActionsMenuForChat(chatId);
  if (!opened) return false;

  let renameItem: HTMLElement | null = null;
  const menuDeadline = Date.now() + 1400;
  while (Date.now() < menuDeadline) {
    renameItem = findOverlayMenuItemMatching(
      (txt, aria, el) =>
        el.getAttribute('data-test-id') === 'rename-button' ||
        hasEditIcon(el) ||
        /^(rename|umbenennen)$/i.test(txt) ||
        /rename|umbenennen/i.test(aria)
    );
    if (renameItem) break;
    await sleep(80);
  }

  if (!renameItem) {
    closeGeminiOverlayMenu();
    return false;
  }

  renameItem.click();

  // Wait for Gemini's rename dialog input
  const dialogDeadline = Date.now() + 1800;
  while (Date.now() < dialogDeadline) {
    const dialog = findVisibleConfirmDialog();
    const input = dialog?.querySelector<HTMLInputElement>('input[type="text"], input:not([type="hidden"])');
    if (dialog && input) {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      if (setter) setter.call(input, trimmed);
      else input.value = trimmed;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      await sleep(120);

      const confirmBtn =
        dialog.querySelector<HTMLElement>('[data-test-id="confirm-button"]') ??
        Array.from(dialog.querySelectorAll<HTMLElement>('button')).find((b) =>
          /^(rename|umbenennen|save|speichern|ok|confirm|bestätigen)$/i.test(getCleanControlText(b))
        ) ??
        null;
      if (confirmBtn) {
        confirmBtn.click();
        await sleep(180);
        return true;
      }
    }
    await sleep(80);
  }

  closeGeminiOverlayMenu();
  return false;
}

/**
 * Pins or unpins a native Gemini chat in Gemini's sidebar.
 */
export async function pinGeminiChatById(chatId: string): Promise<boolean> {
  if (!chatId) return false;
  const opened = await openSidebarActionsMenuForChat(chatId);
  if (!opened) return false;

  const menuDeadline = Date.now() + 1400;
  while (Date.now() < menuDeadline) {
    const pinItem = findOverlayMenuItemMatching(
      (txt, aria, el) =>
        el.getAttribute('data-test-id') === 'pin-button' ||
        hasMaterialIcon(el, ['push_pin', 'keep', 'keep_off']) ||
        /^(pin|unpin|anpinnen|lösen|nicht mehr anpinnen)$/i.test(txt) ||
        /pin|anpinnen/i.test(aria)
    );
    if (pinItem) {
      pinItem.click();
      await sleep(180);
      return true;
    }
    await sleep(80);
  }

  closeGeminiOverlayMenu();
  return false;
}

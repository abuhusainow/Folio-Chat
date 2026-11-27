import type { Conversation } from '../types/chat';
import { DEFAULT_DRIVE_SYNC_STATE } from '../types/sync';
import {
  buildGeminiBaseAppUrl,
  buildGeminiChatUrl,
  collectLinkedGeminiChatIds,
  extractGeminiChatId,
} from '../utils/geminiSync';
import { computePortalClipInset, computePortalGeometry } from '../utils/portalGeometry';
import {
  formatShortcut,
  getDefaultShortcuts,
  isWindowsPlatform,
  matchesShortcut,
  normalizeShortcuts,
  type ShortcutMap,
} from '../utils/shortcuts';
import { getChromeApi, storageGet, storageRemove, storageSet } from './chromeApi';
import {
  captureLiveImageBySrc,
  clearCapturedHtmlInMainWorld,
  clearCapturedScfHtmlCache,
  clickGeminiFeedbackOnTurn,
  clickGeminiFollowUpChip,
  clickGeminiRegenerateTurn,
  clickGeminiTtsOnTurn,
  clickNewGeminiChat,
  clickStopGeminiGeneration,
  deleteGeminiChatsSequentially,
  discoverGeminiToolsFromDrawer,
  editAndUpdateGeminiPromptTurn,
  getModelResponseCount,
  hasUnhydratedBlobMediaInDocument,
  hasUnhydratedMiniAppInDocument,
  hydrateBlobMediaInDocument,
  hydrateMiniAppCodesInDocument,
  navigateToGeminiChatSPA,
  observeGeminiResponse,
  openCanvasEntryChip,
  pinGeminiChatById,
  recoverBlobMediaDataUrl,
  registerCapturedScfHtml,
  renameGeminiChatById,
  scrapeCurrentGeminiChat,
  scrapeGeminiUiState,
  startGeminiDictation,
  stopGeminiDictation,
  syncOrSelectGeminiModel,
  toggleGeminiToolByLabel,
  triggerGeminiResponseActionOnTurn,
  typeAndSendGeminiPrompt,
} from './geminiDom';
import {
  CHROME_STORAGE_KEYS,
  type BackgroundDriveSyncBroadcast,
  type BackgroundDriveSyncRequest,
  type BackgroundDriveSyncResponse,
  type ContentToFolioMessage,
  type EditGeminiPromptPayload,
  type FolioToContentMessage,
  type PendingGeminiAction,
  type RegenerateGeminiResponsePayload,
  type SendPromptToGeminiPayload,
} from './types';

const BUTTON_ID = 'folio-chat-gemini-toggle-btn';
const OVERLAY_ID = 'folio-chat-overlay-container';
const IFRAME_ID = 'folio-chat-overlay-iframe';
const ELEVATED_IFRAME_CLASS = 'folio-elevated-portal-iframe';
const ELEVATED_FULLSCREEN_CLASS = 'folio-elevated-portal-fullscreen';
const ELEVATED_ANCESTOR_CLASS = 'folio-elevated-portal-ancestor';

let overlayOpen = false;
let iframeReady = false;
let pendingMessagesForIframe: ContentToFolioMessage[] = [];
let cancelActiveObserver: (() => void) | null = null;
let activeStreamSeq = 0;
let isHydratingMiniApps = false;
let cachedConversations: Conversation[] = [];
let deleteQueueChain: Promise<void> = Promise.resolve();

function cancelCurrentStream(): number {
  activeStreamSeq += 1;
  if (cancelActiveObserver) {
    const cancel = cancelActiveObserver;
    cancelActiveObserver = null;
    cancel();
  }
  return activeStreamSeq;
}

interface SavedIframeInlineStyle {
  left: string;
  top: string;
  width: string;
  height: string;
  clipPath: string;
}

interface ElevatedPortalEntry {
  iframeEl: HTMLIFrameElement;
  ancestors: HTMLElement[];
  savedStyle: SavedIframeInlineStyle;
  frameUrl: string;
  active: boolean;
}

const elevatedPortals = new Map<string, ElevatedPortalEntry>();
const elevatedAncestorRefCounts = new WeakMap<HTMLElement, number>();

function isScfBootstrapUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host.endsWith('.scf.usercontent.goog') || host.endsWith('.usercontent.goog');
  } catch {
    return false;
  }
}

function normalizeUrlOrigin(url: string): string {
  try {
    return new URL(url).origin.toLowerCase();
  } catch {
    return '';
  }
}

function collectLiveGeminiIframes(): HTMLIFrameElement[] {
  const results: HTMLIFrameElement[] = [];
  const overlayContainer = document.getElementById(OVERLAY_ID);
  const visited = new Set<Node>();

  const walk = (root: ParentNode) => {
    if (visited.has(root)) return;
    visited.add(root);
    const children = root instanceof Document ? [root.documentElement] : Array.from(root.children);
    for (const child of children) {
      if (!child || child === overlayContainer) continue;
      if (child.tagName === 'IFRAME' && child.id !== IFRAME_ID) {
        results.push(child as HTMLIFrameElement);
      }
      const shadow = (child as HTMLElement).shadowRoot;
      if (shadow) walk(shadow);
      if (child.children.length > 0) walk(child);
    }
  };

  walk(document);
  return results;
}

function findLiveGeminiIframeForUrl(
  frameUrl: string,
  portalId: string
): HTMLIFrameElement | null {
  const targetOrigin = normalizeUrlOrigin(frameUrl);
  const inUseByOther = new Set<HTMLIFrameElement>();
  for (const [id, entry] of elevatedPortals) {
    if (id !== portalId && entry.active) {
      inUseByOther.add(entry.iframeEl);
    }
  }

  const iframes = collectLiveGeminiIframes();
  // 1. Exact src match
  for (const frame of iframes) {
    if (inUseByOther.has(frame)) continue;
    const rawSrc = (frame.getAttribute('src') ?? '').trim();
    if (rawSrc === frameUrl || frame.src === frameUrl) {
      return frame;
    }
  }
  // 2. Same unique scf.usercontent.goog / usercontent.goog origin match
  if (targetOrigin && isScfBootstrapUrl(frameUrl)) {
    for (const frame of iframes) {
      if (inUseByOther.has(frame)) continue;
      const rawSrc = (frame.getAttribute('src') ?? '').trim();
      if (rawSrc && normalizeUrlOrigin(rawSrc) === targetOrigin) {
        return frame;
      }
    }
  }
  // 3. Ancestor stamped with data-folio-frame-url
  for (const frame of iframes) {
    if (inUseByOther.has(frame)) continue;
    const taggedHost = frame.closest?.('[data-folio-frame-url]');
    const taggedUrl = taggedHost?.getAttribute('data-folio-frame-url')?.trim();
    if (
      taggedUrl &&
      (taggedUrl === frameUrl ||
        (targetOrigin && normalizeUrlOrigin(taggedUrl) === targetOrigin))
    ) {
      return frame;
    }
  }
  return null;
}

function releaseElevatedEntry(entry: ElevatedPortalEntry): void {
  if (!entry.active) return;
  entry.active = false;
  entry.iframeEl.classList.remove(ELEVATED_IFRAME_CLASS, ELEVATED_FULLSCREEN_CLASS);
  entry.iframeEl.style.left = entry.savedStyle.left;
  entry.iframeEl.style.top = entry.savedStyle.top;
  entry.iframeEl.style.width = entry.savedStyle.width;
  entry.iframeEl.style.height = entry.savedStyle.height;
  entry.iframeEl.style.clipPath = entry.savedStyle.clipPath;

  for (const anc of entry.ancestors) {
    const nextCount = (elevatedAncestorRefCounts.get(anc) ?? 1) - 1;
    if (nextCount <= 0) {
      elevatedAncestorRefCounts.delete(anc);
      anc.classList.remove(ELEVATED_ANCESTOR_CLASS);
    } else {
      elevatedAncestorRefCounts.set(anc, nextCount);
    }
  }
  entry.ancestors = [];
}

function releaseAllElevatedPortals(): void {
  for (const entry of elevatedPortals.values()) {
    releaseElevatedEntry(entry);
  }
}

function notifyPortalStatus(portalId: string, attached: boolean): void {
  const iframe = getIframe();
  if (!iframe?.contentWindow || !iframeReady || !extensionOrigin) return;
  try {
    iframe.contentWindow.postMessage(
      {
        source: 'folio-portal-host',
        type: 'FOLIO_PORTAL_STATUS',
        portalId,
        attached,
      },
      extensionOrigin
    );
  } catch {
    // Ignore detached iframe or invalidated target origin
  }
}

function updatePortalLayerVisibility(): void {
  if (!overlayOpen) {
    releaseAllElevatedPortals();
  }
}

function syncNativePortal(
  msg: Extract<FolioToContentMessage, { type: 'FOLIO_PORTAL_SYNC' }>
): void {
  if (!/^https?:\/\//i.test(msg.frameUrl)) {
    notifyPortalStatus(msg.portalId, false);
    return;
  }

  const overlayIframe = getIframe();
  const overlayRect = overlayIframe?.getBoundingClientRect();
  const overlayOffset = overlayRect
    ? { left: overlayRect.left, top: overlayRect.top }
    : { left: 0, top: 0 };

  const geom = computePortalGeometry(
    msg.rect,
    msg.clipRect,
    { width: window.innerWidth, height: window.innerHeight },
    overlayOffset
  );

  for (const [id, entry] of elevatedPortals) {
    if (!entry.iframeEl.isConnected) {
      releaseElevatedEntry(entry);
      elevatedPortals.delete(id);
    }
  }

  const existing = elevatedPortals.get(msg.portalId);
  if (!overlayOpen || !geom.visible) {
    if (existing) {
      releaseElevatedEntry(existing);
    }
    return;
  }

  // Locate Gemini's REAL live <web-preview> iframe (NEVER spawn a blank clone iframe!)
  let targetIframe: HTMLIFrameElement | null =
    existing && existing.iframeEl.isConnected && existing.frameUrl === msg.frameUrl
      ? existing.iframeEl
      : null;

  if (!targetIframe) {
    if (existing) {
      releaseElevatedEntry(existing);
      elevatedPortals.delete(msg.portalId);
    }
    targetIframe = findLiveGeminiIframeForUrl(msg.frameUrl, msg.portalId);
  }

  if (!targetIframe || !targetIframe.isConnected) {
    notifyPortalStatus(msg.portalId, false);
    return;
  }

  let entry = elevatedPortals.get(msg.portalId);
  if (!entry || entry.iframeEl !== targetIframe) {
    entry = {
      iframeEl: targetIframe,
      ancestors: [],
      savedStyle: {
        left: targetIframe.style.left,
        top: targetIframe.style.top,
        width: targetIframe.style.width,
        height: targetIframe.style.height,
        clipPath: targetIframe.style.clipPath,
      },
      frameUrl: msg.frameUrl,
      active: false,
    };
    elevatedPortals.set(msg.portalId, entry);
  }

  if (!entry.active) {
    entry.savedStyle = {
      left: targetIframe.style.left,
      top: targetIframe.style.top,
      width: targetIframe.style.width,
      height: targetIframe.style.height,
      clipPath: targetIframe.style.clipPath,
    };
    const ancestors: HTMLElement[] = [];
    let curr: Node | null = targetIframe.parentNode;
    while (curr && curr !== document.documentElement && curr !== document) {
      if (curr instanceof HTMLElement) {
        ancestors.push(curr);
        const count = elevatedAncestorRefCounts.get(curr) ?? 0;
        elevatedAncestorRefCounts.set(curr, count + 1);
        curr.classList.add(ELEVATED_ANCESTOR_CLASS);
      }
      curr =
        curr.parentNode ??
        (curr instanceof ShadowRoot ? curr.host : null);
    }
    entry.ancestors = ancestors;
    entry.active = true;
    targetIframe.classList.add(ELEVATED_IFRAME_CLASS);
  }

  const placement = computePortalClipInset(geom);
  targetIframe.classList.toggle(ELEVATED_FULLSCREEN_CLASS, Boolean(msg.fullscreen));
  targetIframe.style.left = `${placement.absLeft}px`;
  targetIframe.style.top = `${placement.absTop}px`;
  targetIframe.style.width = `${geom.iframeWidth}px`;
  targetIframe.style.height = `${geom.iframeHeight}px`;
  targetIframe.style.clipPath = `inset(${placement.clipInset.top}px ${placement.clipInset.right}px ${placement.clipInset.bottom}px ${placement.clipInset.left}px)`;

  notifyPortalStatus(msg.portalId, true);
}

const GOOGLE_AUTH_MEDIA_URL_RE =
  /^https?:\/\/([^/]+\.)?(googleusercontent\.com|usercontent\.google\.com|usercontent\.goog|ggpht\.com|google\.com|gstatic\.com)\//i;
const MEDIA_RESYNC_COOLDOWN_MS = 3000;
const lastMediaResyncByChat = new Map<string, number>();
const inflightMediaNavResyncByChat = new Map<string, Promise<void>>();

async function triggerMediaResyncForChat(
  targetGeminiChatId: string | null | undefined,
  forceRefresh: boolean
): Promise<boolean> {
  const currentId = extractGeminiChatId(window.location.href);

  // 1. Already viewing the target Gemini chat -> deduplicated live DOM resync
  if (targetGeminiChatId && currentId === targetGeminiChatId) {
    const now = Date.now();
    const last = lastMediaResyncByChat.get(targetGeminiChatId) ?? 0;
    if (forceRefresh || now - last >= MEDIA_RESYNC_COOLDOWN_MS) {
      lastMediaResyncByChat.set(targetGeminiChatId, now);
      syncScrapedChatWithMiniAppHydration(true);
    }
    return true;
  }

  // 2. Explicit "Neu laden" on a different Gemini chat -> SPA-navigate, wait for images, resync
  if (
    forceRefresh &&
    targetGeminiChatId &&
    currentId !== targetGeminiChatId &&
    !cancelActiveObserver
  ) {
    let inflight = inflightMediaNavResyncByChat.get(targetGeminiChatId);
    if (!inflight) {
      inflight = (async () => {
        try {
          await navigateToGeminiChatSPA(targetGeminiChatId);
          await new Promise((r) => setTimeout(r, 500));
          lastMediaResyncByChat.set(targetGeminiChatId, Date.now());
          syncScrapedChatWithMiniAppHydration(true);
        } finally {
          inflightMediaNavResyncByChat.delete(targetGeminiChatId);
        }
      })();
      inflightMediaNavResyncByChat.set(targetGeminiChatId, inflight);
    }
    await inflight;
    return true;
  }

  return false;
}

function removeNativePortal(portalId: string): void {
  const entry = elevatedPortals.get(portalId);
  if (!entry) return;
  releaseElevatedEntry(entry);
  elevatedPortals.delete(portalId);
}

const chromeApi = getChromeApi();
function isExtensionContextValid(): boolean {
  try {
    return Boolean(getChromeApi()?.runtime?.id);
  } catch {
    return false;
  }
}
function safeGetExtensionUrl(path: string): string {
  try {
    return chromeApi?.runtime?.getURL?.(path) ?? '';
  } catch {
    return '';
  }
}
const extensionOrigin = (() => {
  const url = safeGetExtensionUrl('index.html');
  try {
    const origin = new URL(url).origin;
    return origin && origin !== 'null' ? origin : '';
  } catch {
    return '';
  }
})();

function getIframe(): HTMLIFrameElement | null {
  return document.getElementById(IFRAME_ID) as HTMLIFrameElement | null;
}

const MAX_PENDING_IFRAME_MESSAGES = 50;

function enqueuePendingMessage(msg: ContentToFolioMessage): void {
  const isCoalesceable =
    msg.type === 'GEMINI_CONTEXT_SYNC' ||
    msg.type === 'GEMINI_UI_STATE' ||
    (msg.type === 'DRIVE_SYNC_STATE_UPDATED' && !msg.requestId);

  if (isCoalesceable) {
    const existingIdx = pendingMessagesForIframe.findIndex((queued) =>
      msg.type === 'DRIVE_SYNC_STATE_UPDATED'
        ? queued.type === 'DRIVE_SYNC_STATE_UPDATED' && !queued.requestId
        : queued.type === msg.type
    );
    if (existingIdx !== -1) {
      pendingMessagesForIframe[existingIdx] = msg;
      return;
    }
  }

  if (pendingMessagesForIframe.length >= MAX_PENDING_IFRAME_MESSAGES) {
    pendingMessagesForIframe.shift();
  }
  pendingMessagesForIframe.push(msg);
}

function sendToFolioUI(msg: ContentToFolioMessage): void {
  if (!extensionOrigin) return;
  const iframe = getIframe();
  if (!iframe?.contentWindow || !iframeReady) {
    enqueuePendingMessage(msg);
    return;
  }
  try {
    iframe.contentWindow.postMessage(msg, extensionOrigin);
  } catch {
    // Ignore detached iframe, DataCloneError, or invalidated target origin
  }
}

function flushPendingMessages(): void {
  if (!extensionOrigin) return;
  const iframe = getIframe();
  if (!iframe?.contentWindow || !iframeReady) return;
  const queued = pendingMessagesForIframe;
  pendingMessagesForIframe = [];
  for (const msg of queued) {
    try {
      iframe.contentWindow.postMessage(msg, extensionOrigin);
    } catch {
      // Ignore detached iframe or invalidated target origin
    }
  }
}

function ensureOverlayMounted(): HTMLDivElement | null {
  let container = document.getElementById(OVERLAY_ID) as HTMLDivElement | null;
  if (container) return container;

  const iframeUrl = safeGetExtensionUrl('index.html?extension=1');
  if (!iframeUrl || iframeUrl.startsWith('chrome-extension://invalid/')) {
    return null;
  }
  if (!document.documentElement) return null;

  container = document.createElement('div');
  container.id = OVERLAY_ID;
  container.className = 'folio-overlay-hidden';

  const iframe = document.createElement('iframe');
  iframe.id = IFRAME_ID;
  iframe.className = 'folio-overlay-iframe';
  iframe.src = iframeUrl;
  iframe.allow = 'clipboard-read; clipboard-write';
  iframe.setAttribute('title', 'Folio Chat Workspace');

  container.appendChild(iframe);
  document.documentElement.appendChild(container);
  return container;
}

function requestScfFrameCapture(timeoutMs = 700): Promise<number> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (count: number) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      resolve(count);
    };
    const timer = window.setTimeout(() => finish(0), timeoutMs);
    try {
      if (!chromeApi?.runtime?.sendMessage) {
        finish(0);
        return;
      }
      chromeApi.runtime.sendMessage(
        { type: 'FOLIO_REQUEST_SCF_CAPTURE' },
        (rawResp: unknown) => {
          try {
            void chromeApi?.runtime?.lastError;
          } catch {
            // Extension context invalidated
          }
          const resp = rawResp as { ok?: boolean; capturedCount?: number } | undefined;
          finish(typeof resp?.capturedCount === 'number' ? resp.capturedCount : 0);
        }
      );
    } catch {
      finish(0);
    }
  });
}

let scfSyncDebounceTimer: number | null = null;
function scheduleScfCapturedSync(): void {
  if (scfSyncDebounceTimer !== null) return;
  scfSyncDebounceTimer = window.setTimeout(() => {
    try {
      scfSyncDebounceTimer = null;
      if (!cancelActiveObserver) {
        syncScrapedChatWithMiniAppHydration(false);
      }
    } catch {
      // Ignore transient DOM or invalidated extension context errors
    }
  }, 120);
}

function syncScrapedChatWithMiniAppHydration(force = false): void {
  let scraped: ReturnType<typeof scrapeCurrentGeminiChat>;
  try {
    resetScfCacheIfChatChanged();
    scraped = scrapeCurrentGeminiChat();
    sendToFolioUI({
      source: 'folio-content',
      type: 'GEMINI_CONTEXT_SYNC',
      chat: scraped,
    });
  } catch {
    return;
  }

  // Asynchronously capture SCF subframes (awaiting background executeScript when forced),
  // extract HTML source from cross-origin <mini-app> / Canvas panels, AND persist blob: AI images/GIFs
  if (isHydratingMiniApps) return;
  const startChatId = scraped.chatId;
  isHydratingMiniApps = true;
  void (async () => {
    try {
      if (force) {
        const capturedCount = await requestScfFrameCapture(700);
        if (capturedCount > 0) {
          await new Promise((r) => window.setTimeout(r, 40));
        }
      }
      if (cancelActiveObserver) return;
      const [hydratedApps, hydratedBlobs] = await Promise.all([
        hydrateMiniAppCodesInDocument({ force }),
        hydrateBlobMediaInDocument(),
      ]);
      if (cancelActiveObserver) return;
      const refreshed = scrapeCurrentGeminiChat();
      if (
        !refreshed.chatId ||
        (startChatId && refreshed.chatId !== startChatId) ||
        refreshed.messages.length === 0
      ) {
        return;
      }
      const upgradedApp = refreshed.messages.some(
        (m, i) => m.content !== scraped.messages[i]?.content
      );
      if (hydratedApps || hydratedBlobs || upgradedApp) {
        sendToFolioUI({
          source: 'folio-content',
          type: 'GEMINI_CONTEXT_SYNC',
          chat: refreshed,
        });
      }
    } catch {
      // Ignore transient DOM or invalidated extension context errors during async hydration
    } finally {
      isHydratingMiniApps = false;
    }
  })();
}

function setOverlayOpen(nextOpen: boolean, syncAfterOpen = true): void {
  overlayOpen = nextOpen;
  const container = ensureOverlayMounted();
  if (!container) {
    overlayOpen = false;
    return;
  }
  const btn = document.getElementById(BUTTON_ID);

  if (nextOpen) {
    container.classList.remove('folio-overlay-hidden');
    container.classList.add('folio-overlay-visible');
    btn?.classList.add('folio-btn-active');
    updatePortalLayerVisibility();
    sendToFolioUI({
      source: 'folio-content',
      type: 'GEMINI_UI_STATE',
      state: scrapeGeminiUiState(),
    });
    if (syncAfterOpen) {
      syncScrapedChatWithMiniAppHydration(true);
    }
  } else {
    container.classList.remove('folio-overlay-visible');
    container.classList.add('folio-overlay-hidden');
    btn?.classList.remove('folio-btn-active');
    updatePortalLayerVisibility();
  }
}

function createFolioButton(): HTMLButtonElement {
  const btn = document.createElement('button');
  btn.id = BUTTON_ID;
  btn.type = 'button';
  btn.className = 'folio-gemini-toggle-btn';
  btn.setAttribute('aria-label', 'Folio Chat öffnen');
  btn.title = 'Folio Chat öffnen';

  const svgNs = 'http://www.w3.org/2000/svg';
  const iconSpan = document.createElement('span');
  iconSpan.className = 'folio-btn-icon';
  iconSpan.setAttribute('aria-hidden', 'true');

  const svg = document.createElementNS(svgNs, 'svg');
  svg.setAttribute('width', '18');
  svg.setAttribute('height', '18');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.9');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');

  const line = document.createElementNS(svgNs, 'line');
  line.setAttribute('x1', '6');
  line.setAttribute('y1', '3');
  line.setAttribute('x2', '6');
  line.setAttribute('y2', '15');

  const circle1 = document.createElementNS(svgNs, 'circle');
  circle1.setAttribute('cx', '18');
  circle1.setAttribute('cy', '6');
  circle1.setAttribute('r', '3');

  const circle2 = document.createElementNS(svgNs, 'circle');
  circle2.setAttribute('cx', '6');
  circle2.setAttribute('cy', '18');
  circle2.setAttribute('r', '3');

  const path = document.createElementNS(svgNs, 'path');
  path.setAttribute('d', 'M18 9a9 9 0 0 1-9 9');

  svg.append(line, circle1, circle2, path);
  iconSpan.appendChild(svg);

  const labelSpan = document.createElement('span');
  labelSpan.className = 'folio-btn-label';
  labelSpan.textContent = 'Folio Chat';

  btn.append(iconSpan, labelSpan);

  btn.addEventListener('click', (e) => {
    try {
      e.preventDefault();
      e.stopPropagation();
      setOverlayOpen(!overlayOpen, true);
    } catch {
      // Ignore transient DOM or invalidated context errors
    }
  });

  return btn;
}

let sidenavResizeObserver: ResizeObserver | null = null;

function syncSidenavCollapsedState(btn: HTMLElement): void {
  if (!btn.classList.contains('folio-btn-sidenav')) {
    btn.classList.remove('folio-nav-collapsed');
    return;
  }
  const bardSidenav = btn.closest('bard-sidenav');
  const historyContainer = btn.closest('.sidenav-with-history-container');
  const hasCollapsedClass = Boolean(
    bardSidenav?.classList.contains('collapsed') ||
      historyContainer?.classList.contains('collapsed')
  );
  const sidenav =
    bardSidenav ||
    btn.closest('side-navigation-content, mat-sidenav, nav') ||
    btn.parentElement;
  const width = sidenav ? sidenav.getBoundingClientRect().width : 0;
  // Gemini's collapsed icon rail is 52px wide; expanded sidebar is 288px
  const isCollapsed = hasCollapsedClass || (width > 0 && width < 140);
  btn.classList.toggle('folio-nav-collapsed', isCollapsed);
}

function findGeminiSidenavAnchor(): Element | null {
  const selectors = [
    'gem-nav-list-item[data-test-id="new-chat-button"]',
    'side-nav-action-button[data-test-id="new-chat-button"]',
    '[data-test-id="new-chat-button"]',
  ];
  for (const sel of selectors) {
    const el = document.querySelector(sel);
    if (el && el.parentElement) {
      return el;
    }
  }
  return null;
}

/**
 * Updates the tooltip on the injected Gemini menu button (no count badge).
 */
function updateButtonTrackingBadge(): void {
  try {
    const btn = document.getElementById(BUTTON_ID);
    if (!btn) return;

    const shortcutLabel = formatShortcut(activeShortcuts.toggleOverlay, contentIsWindows);
    const currentChatId = extractGeminiChatId(window.location.href);
    const matchedConv = currentChatId
      ? cachedConversations.find(
          (conv) =>
            Boolean(conv && typeof conv === 'object' && conv.nodes) &&
            collectLinkedGeminiChatIds(conv).includes(currentChatId)
        )
      : undefined;

    if (matchedConv) {
      btn.title = `Folio Chat öffnen (${shortcutLabel}) — „${matchedConv.title}“`;
    } else {
      btn.title = `Folio Chat öffnen (${shortcutLabel})`;
    }
  } catch {
    // Ignore transient DOM or malformed storage entries
  }
}

/**
 * Mounts the "Folio Chat" toggle button inside Gemini's left navigation menu
 * (adapting automatically to expanded menu vs collapsed icon rail).
 */
function ensureToggleButtonMounted(): void {
  const existing = document.getElementById(BUTTON_ID) as HTMLButtonElement | null;
  const anchor = findGeminiSidenavAnchor();

  if (existing) {
    // If previously mounted as fallback floating button and the sidebar is now available, migrate into sidebar
    if (existing.classList.contains('folio-btn-floating') && anchor?.parentElement) {
      existing.classList.remove('folio-btn-floating');
      existing.classList.add('folio-btn-sidenav');
      anchor.parentElement.insertBefore(existing, anchor.nextSibling);
      attachSidenavObserver(existing);
    }
    syncSidenavCollapsedState(existing);
    updateButtonTrackingBadge();
    return;
  }

  const btn = createFolioButton();

  if (anchor && anchor.parentElement) {
    btn.classList.add('folio-btn-sidenav');
    anchor.parentElement.insertBefore(btn, anchor.nextSibling);
    attachSidenavObserver(btn);
    syncSidenavCollapsedState(btn);
  } else {
    btn.classList.add('folio-btn-floating');
    document.documentElement.appendChild(btn);
  }

  updateButtonTrackingBadge();
}

function attachSidenavObserver(btn: HTMLElement): void {
  sidenavResizeObserver?.disconnect();
  sidenavResizeObserver = null;
  if (typeof ResizeObserver === 'undefined') return;
  const target =
    btn.closest('bard-sidenav, side-navigation-content, mat-sidenav, nav') ||
    btn.parentElement;
  if (!target) return;
  sidenavResizeObserver = new ResizeObserver(() => {
    try {
      if (!isExtensionContextValid()) {
        sidenavResizeObserver?.disconnect();
        sidenavResizeObserver = null;
        return;
      }
      const liveBtn = document.getElementById(BUTTON_ID);
      if (liveBtn) syncSidenavCollapsedState(liveBtn);
    } catch {
      // Ignore transient DOM or invalidated context errors
    }
  });
  sidenavResizeObserver.observe(target);
}

async function loadCachedConversations(): Promise<void> {
  try {
    const stored = await storageGet<Conversation[]>(CHROME_STORAGE_KEYS.CONVERSATIONS);
    if (Array.isArray(stored)) {
      cachedConversations = stored;
      updateButtonTrackingBadge();
    }
  } catch {
    // Ignore storage errors if extension context is invalidated
  }
}

function startObservingGeminiReply(
  requestId: string,
  previousModelCount: number,
  streamSeq: number,
  inPlace?: { targetModelIndex: number; previousText: string }
): void {
  if (streamSeq !== activeStreamSeq) return;
  let ownCancel: (() => void) | null = null;
  ownCancel = observeGeminiResponse(
    previousModelCount,
    {
      onStatus: (status) => {
        if (streamSeq !== activeStreamSeq) return;
        sendToFolioUI({
          source: 'folio-content',
          type: 'GEMINI_STREAM_STATUS',
          requestId,
          status,
        });
      },
      onChunk: (text, geminiChatId) => {
        if (streamSeq !== activeStreamSeq) return;
        sendToFolioUI({
          source: 'folio-content',
          type: 'GEMINI_STREAM_CHUNK',
          requestId,
          text,
          geminiChatId,
        });
      },
      onBeforeFinalHydrate: async () => {
        if (streamSeq !== activeStreamSeq) return;
        const capturedCount = await requestScfFrameCapture(700);
        if (capturedCount > 0 && streamSeq === activeStreamSeq) {
          await new Promise((r) => window.setTimeout(r, 40));
        }
      },
      onDone: (finalText, geminiChatId, geminiChatUrl) => {
        if (streamSeq !== activeStreamSeq) return;
        if (cancelActiveObserver === ownCancel) {
          cancelActiveObserver = null;
        }
        sendToFolioUI({
          source: 'folio-content',
          type: 'GEMINI_STREAM_DONE',
          requestId,
          finalText,
          geminiChatId,
          geminiChatUrl,
        });
        // If Gemini's Canvas / interactive web app or AI media finishes hydrating shortly after text completes,
        // automatically pull the completed app/media into FolioChat with zero user clicks needed.
        if (
          finalText.includes('```folio-app-loading') ||
          finalText.includes('```folio-app-frame') ||
          hasUnhydratedMiniAppInDocument() ||
          hasUnhydratedBlobMediaInDocument()
        ) {
          const doneChatId = geminiChatId;
          for (const delayMs of [1200, 3400]) {
            window.setTimeout(() => {
              try {
                if (
                  streamSeq === activeStreamSeq &&
                  !cancelActiveObserver &&
                  overlayOpen &&
                  (!doneChatId || extractGeminiChatId(window.location.href) === doneChatId)
                ) {
                  syncScrapedChatWithMiniAppHydration(true);
                }
              } catch {
                // Ignore transient DOM or invalidated context errors
              }
            }, delayMs);
          }
        }
      },
      onError: (error, partialText) => {
        if (streamSeq !== activeStreamSeq) return;
        if (cancelActiveObserver === ownCancel) {
          cancelActiveObserver = null;
        }
        sendToFolioUI({
          source: 'folio-content',
          type: 'GEMINI_STREAM_ERROR',
          requestId,
          error,
          partialText,
          geminiChatId: extractGeminiChatId(window.location.href),
        });
      },
    },
    inPlace ? { inPlace } : undefined
  );
  cancelActiveObserver = ownCancel;
}

async function executeSendPrompt(payload: SendPromptToGeminiPayload): Promise<void> {
  // Cancel any previous observer or in-flight send
  const seq = cancelCurrentStream();

  try {
    if (payload.isNewBranch) {
      sendToFolioUI({
        source: 'folio-content',
        type: 'GEMINI_STREAM_STATUS',
        requestId: payload.requestId,
        status: 'creating_branch',
      });

      const currentChatId = extractGeminiChatId(window.location.href);
      const currentTurns = getModelResponseCount();
      if (currentChatId || currentTurns > 0) {
        const started = await clickNewGeminiChat();
        if (seq !== activeStreamSeq) return;
        const stillInOldChat =
          Boolean(extractGeminiChatId(window.location.href)) || getModelResponseCount() > 0;

        if (!started || stillInOldChat) {
          // Hard fallback: persist pending action and navigate directly to a fresh /app chat
          const pending: PendingGeminiAction = { kind: 'send', payload, createdAt: Date.now() };
          await storageSet(CHROME_STORAGE_KEYS.PENDING_ACTION, pending);
          if (seq !== activeStreamSeq) return;
          window.location.href = buildGeminiBaseAppUrl(window.location.href);
          return;
        }
      }
    } else if (payload.targetGeminiChatId) {
      const currentChatId = extractGeminiChatId(window.location.href);
      if (currentChatId !== payload.targetGeminiChatId) {
        sendToFolioUI({
          source: 'folio-content',
          type: 'GEMINI_STREAM_STATUS',
          requestId: payload.requestId,
          status: 'navigating',
        });

        const navResult = await navigateToGeminiChatSPA(payload.targetGeminiChatId);
        if (seq !== activeStreamSeq) return;
        if (!navResult.navigated && navResult.requiresReload) {
          // Persist pending action and navigate directly to /app/<chatId>
          const pending: PendingGeminiAction = { kind: 'send', payload, createdAt: Date.now() };
          await storageSet(CHROME_STORAGE_KEYS.PENDING_ACTION, pending);
          if (seq !== activeStreamSeq) return;
          window.location.href = buildGeminiChatUrl(
            payload.targetGeminiChatId,
            window.location.href
          );
          return;
        }
      }
    }

    if (seq !== activeStreamSeq) return;
    sendToFolioUI({
      source: 'folio-content',
      type: 'GEMINI_STREAM_STATUS',
      requestId: payload.requestId,
      status: 'sending',
    });

    const previousModelCount = getModelResponseCount();
    const clickedNativeChip =
      Boolean(payload.preferNativeFollowUpChip) &&
      (!payload.attachments || payload.attachments.length === 0) &&
      clickGeminiFollowUpChip(payload.promptText);

    if (!clickedNativeChip) {
      const sendResult = await typeAndSendGeminiPrompt(payload.promptText, payload.attachments);
      if (seq !== activeStreamSeq) return;

      if (!sendResult.ok) {
        sendToFolioUI({
          source: 'folio-content',
          type: 'GEMINI_STREAM_ERROR',
          requestId: payload.requestId,
          error: sendResult.error ?? 'Nachricht konnte nicht an Gemini gesendet werden.',
        });
        return;
      }
    }

    startObservingGeminiReply(payload.requestId, previousModelCount, seq);
  } catch (err) {
    if (seq !== activeStreamSeq) return;
    sendToFolioUI({
      source: 'folio-content',
      type: 'GEMINI_STREAM_ERROR',
      requestId: payload.requestId,
      error:
        err instanceof Error
          ? err.message
          : 'Unerwarteter Fehler bei der Kommunikation mit Gemini.',
    });
  }
}

/**
 * Regenerates an existing Gemini response using Gemini's native UI controls:
 * 1. Native `<regenerate-button>` → "Wiederholen" / "Try again" (`refresh` icon)
 * 2. Native `<user-query>` Edit & Update (`prompt-edit-button` → `update-button`) for stopped/earlier turns
 * 3. Only falls back to sending a new prompt if the turn does not exist in Gemini yet.
 */
async function executeRegenerateResponse(payload: RegenerateGeminiResponsePayload): Promise<void> {
  const seq = cancelCurrentStream();

  try {
    if (payload.targetGeminiChatId) {
      const currentChatId = extractGeminiChatId(window.location.href);
      if (currentChatId !== payload.targetGeminiChatId) {
        sendToFolioUI({
          source: 'folio-content',
          type: 'GEMINI_STREAM_STATUS',
          requestId: payload.requestId,
          status: 'navigating',
        });

        const navResult = await navigateToGeminiChatSPA(payload.targetGeminiChatId);
        if (seq !== activeStreamSeq) return;
        if (!navResult.navigated && navResult.requiresReload) {
          const pending: PendingGeminiAction = {
            kind: 'regenerate',
            payload,
            createdAt: Date.now(),
          };
          await storageSet(CHROME_STORAGE_KEYS.PENDING_ACTION, pending);
          if (seq !== activeStreamSeq) return;
          window.location.href = buildGeminiChatUrl(
            payload.targetGeminiChatId,
            window.location.href
          );
          return;
        }
      }
    }

    if (seq !== activeStreamSeq) return;
    sendToFolioUI({
      source: 'folio-content',
      type: 'GEMINI_STREAM_STATUS',
      requestId: payload.requestId,
      status: 'sending',
    });

    const previousModelCount = getModelResponseCount();

    // 1. Primary path: click Gemini's native Redo / Regenerate ("Wiederholen" / "Länger" / "Kürzer") button
    if (payload.targetGeminiChatId || previousModelCount > 0) {
      const regenRes = await clickGeminiRegenerateTurn(payload.modelTurnIndex, payload.mode ?? 'refresh');
      if (seq !== activeStreamSeq) return;
      if (regenRes.ok) {
        startObservingGeminiReply(payload.requestId, previousModelCount, seq, {
          targetModelIndex: regenRes.targetModelIndex,
          previousText: regenRes.previousText,
        });
        return;
      }

      // 2. Secondary native path (e.g. stopped/interrupted response where Gemini hides <regenerate-button>):
      //    use Gemini's native Edit & Update button on the paired <user-query> in-place!
      const editRetryRes = await editAndUpdateGeminiPromptTurn(
        payload.userTurnIndex,
        payload.fallbackPromptText,
        { allowNoopRetryNudge: true }
      );
      if (seq !== activeStreamSeq) return;
      if (editRetryRes.ok) {
        startObservingGeminiReply(payload.requestId, previousModelCount, seq, {
          targetModelIndex: editRetryRes.targetModelIndex,
          previousText: editRetryRes.previousText,
        });
        return;
      }
    }

    // 3. Last-resort fallback only if the turn/chat wasn't present in Gemini at all
    const sendResult = await typeAndSendGeminiPrompt(payload.fallbackPromptText);
    if (seq !== activeStreamSeq) return;
    if (!sendResult.ok) {
      sendToFolioUI({
        source: 'folio-content',
        type: 'GEMINI_STREAM_ERROR',
        requestId: payload.requestId,
        error: sendResult.error ?? 'Antwort konnte nicht erneut generiert werden.',
      });
      return;
    }

    startObservingGeminiReply(payload.requestId, previousModelCount, seq);
  } catch (err) {
    if (seq !== activeStreamSeq) return;
    sendToFolioUI({
      source: 'folio-content',
      type: 'GEMINI_STREAM_ERROR',
      requestId: payload.requestId,
      error:
        err instanceof Error
          ? err.message
          : 'Unerwarteter Fehler beim Wiederholen der Gemini-Antwort.',
    });
  }
}

/**
 * Edits an existing user prompt IN-PLACE using Gemini's native Edit (`Bearbeiten`) & Update (`Aktualisieren`)
 * controls so no duplicate user turn is created in Gemini.
 */
async function executeEditPrompt(payload: EditGeminiPromptPayload): Promise<void> {
  const seq = cancelCurrentStream();

  try {
    if (payload.targetGeminiChatId) {
      const currentChatId = extractGeminiChatId(window.location.href);
      if (currentChatId !== payload.targetGeminiChatId) {
        sendToFolioUI({
          source: 'folio-content',
          type: 'GEMINI_STREAM_STATUS',
          requestId: payload.requestId,
          status: 'navigating',
        });

        const navResult = await navigateToGeminiChatSPA(payload.targetGeminiChatId);
        if (seq !== activeStreamSeq) return;
        if (!navResult.navigated && navResult.requiresReload) {
          const pending: PendingGeminiAction = {
            kind: 'edit',
            payload,
            createdAt: Date.now(),
          };
          await storageSet(CHROME_STORAGE_KEYS.PENDING_ACTION, pending);
          if (seq !== activeStreamSeq) return;
          window.location.href = buildGeminiChatUrl(
            payload.targetGeminiChatId,
            window.location.href
          );
          return;
        }
      }
    }

    if (seq !== activeStreamSeq) return;
    sendToFolioUI({
      source: 'folio-content',
      type: 'GEMINI_STREAM_STATUS',
      requestId: payload.requestId,
      status: 'sending',
    });

    const previousModelCount = getModelResponseCount();

    if (payload.targetGeminiChatId || previousModelCount > 0) {
      const editRes = await editAndUpdateGeminiPromptTurn(
        payload.userTurnIndex,
        payload.newPromptText
      );
      if (seq !== activeStreamSeq) return;
      if (editRes.ok) {
        startObservingGeminiReply(payload.requestId, previousModelCount, seq, {
          targetModelIndex: editRes.targetModelIndex,
          previousText: editRes.previousText,
        });
        return;
      }
    }

    if (seq !== activeStreamSeq) return;
    // Fallback if this chat/turn wasn't persisted in Gemini yet
    await executeSendPrompt({
      requestId: payload.requestId,
      targetGeminiChatId: payload.targetGeminiChatId,
      isNewBranch: !payload.targetGeminiChatId,
      promptText: payload.fallbackPromptText,
      convId: payload.convId,
      userNodeId: payload.userNodeId,
      assistantNodeId: payload.assistantNodeId,
    });
  } catch (err) {
    if (seq !== activeStreamSeq) return;
    sendToFolioUI({
      source: 'folio-content',
      type: 'GEMINI_STREAM_ERROR',
      requestId: payload.requestId,
      error:
        err instanceof Error
          ? err.message
          : 'Unerwarteter Fehler beim Bearbeiten des Prompts in Gemini.',
    });
  }
}

function forwardDriveSyncToBackground(
  request: BackgroundDriveSyncRequest,
  requestId?: string
): void {
  try {
    const sendMessage = chromeApi?.runtime?.sendMessage;
    if (!sendMessage) {
      sendToFolioUI({
        source: 'folio-content',
        type: 'DRIVE_SYNC_STATE_UPDATED',
        requestId,
        state: {
          ...DEFAULT_DRIVE_SYNC_STATE,
          status: 'error',
          lastError: 'Background-Service nicht verfügbar.',
        },
      });
      return;
    }

    sendMessage.call(chromeApi.runtime, request, (rawResp: unknown) => {
      try {
        let lastErr: string | undefined;
        try {
          lastErr = chromeApi?.runtime?.lastError?.message;
        } catch {
          lastErr = 'Extension context invalidated';
        }
        const resp = rawResp as BackgroundDriveSyncResponse | undefined;
        if (lastErr || !resp || !resp.state) {
          sendToFolioUI({
            source: 'folio-content',
            type: 'DRIVE_SYNC_STATE_UPDATED',
            requestId,
            state: {
              ...DEFAULT_DRIVE_SYNC_STATE,
              status: 'error',
              lastError:
                lastErr ||
                resp?.error ||
                'Google Drive Sync konnte den Background-Service nicht erreichen.',
            },
          });
          return;
        }
        sendToFolioUI({
          source: 'folio-content',
          type: 'DRIVE_SYNC_STATE_UPDATED',
          requestId,
          state: resp.state,
          result: resp.result,
          conversations: resp.conversations,
          tombstones: resp.tombstones,
        });
      } catch {
        // Ignore invalidated extension context errors in sendMessage callback
      }
    });
  } catch (err) {
    sendToFolioUI({
      source: 'folio-content',
      type: 'DRIVE_SYNC_STATE_UPDATED',
      requestId,
      state: {
        ...DEFAULT_DRIVE_SYNC_STATE,
        status: 'error',
        lastError:
          err instanceof Error
            ? err.message
            : 'Google Drive Sync Anfrage fehlgeschlagen.',
      },
    });
  }
}

async function handleFolioMessage(msg: FolioToContentMessage): Promise<void> {
  try {
  switch (msg.type) {
    case 'FOLIO_READY': {
      iframeReady = true;
      flushPendingMessages();
      sendToFolioUI({
        source: 'folio-content',
        type: 'GEMINI_UI_STATE',
        state: scrapeGeminiUiState(),
      });
      const scraped = scrapeCurrentGeminiChat();
      if (scraped.chatId && scraped.messages.length > 0) {
        syncScrapedChatWithMiniAppHydration(true);
      } else {
        sendToFolioUI({
          source: 'folio-content',
          type: 'GEMINI_CONTEXT_SYNC',
          chat: scraped,
        });
        // If Gemini is on a chat URL whose Angular DOM is still hydrating turns, re-scrape once shortly after
        if (scraped.chatId && scraped.messages.length === 0) {
          window.setTimeout(() => {
            try {
              syncScrapedChatWithMiniAppHydration(true);
            } catch {
              // Ignore transient DOM or invalidated context errors
            }
          }, 900);
        }
      }
      break;
    }

    case 'FOLIO_CLOSE_OVERLAY': {
      stopGeminiDictation(true);
      setOverlayOpen(false, false);
      break;
    }

    case 'FOLIO_REQUEST_SYNC': {
      syncScrapedChatWithMiniAppHydration(true);
      break;
    }

    case 'FOLIO_SEND_PROMPT': {
      stopGeminiDictation(true);
      await executeSendPrompt(msg.payload);
      break;
    }

    case 'FOLIO_REGENERATE_RESPONSE': {
      stopGeminiDictation(true);
      await executeRegenerateResponse(msg.payload);
      break;
    }

    case 'FOLIO_EDIT_PROMPT': {
      stopGeminiDictation(true);
      await executeEditPrompt(msg.payload);
      break;
    }

    case 'FOLIO_TOGGLE_DICTATION': {
      if (msg.active) {
        startGeminiDictation({
          onState: (active, error) => {
            sendToFolioUI({
              source: 'folio-content',
              type: 'GEMINI_DICTATION_STATE',
              active,
              error,
            });
          },
          onText: (text) => {
            sendToFolioUI({
              source: 'folio-content',
              type: 'GEMINI_DICTATION_TEXT',
              text,
            });
          },
        });
      } else {
        stopGeminiDictation(true);
      }
      break;
    }

    case 'FOLIO_STOP_GENERATION': {
      cancelCurrentStream();
      clickStopGeminiGeneration();
      // Report current Gemini chatId right away so retrying this stopped turn stays in-place
      let chatId = extractGeminiChatId(window.location.href);
      if (!chatId) {
        const deadline = Date.now() + 1200;
        while (!chatId && Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 120));
          chatId = extractGeminiChatId(window.location.href);
        }
      }
      sendToFolioUI({
        source: 'folio-content',
        type: 'GEMINI_STREAM_STOPPED',
        requestId: msg.requestId,
        geminiChatId: chatId,
        geminiChatUrl: window.location.href,
      });
      break;
    }

    case 'FOLIO_OPEN_GEMINI_CHAT': {
      const nav = await navigateToGeminiChatSPA(msg.chatId);
      if (msg.closeOverlay) {
        setOverlayOpen(false, false);
      }
      if (!nav.navigated && nav.requiresReload) {
        window.location.href = buildGeminiChatUrl(msg.chatId, window.location.href);
      }
      break;
    }

    case 'FOLIO_NEW_GEMINI_CHAT': {
      await clickNewGeminiChat();
      sendToFolioUI({
        source: 'folio-content',
        type: 'GEMINI_UI_STATE',
        state: scrapeGeminiUiState(),
      });
      break;
    }

    case 'FOLIO_REQUEST_UI_STATE': {
      const uiState = await syncOrSelectGeminiModel();
      sendToFolioUI({
        source: 'folio-content',
        type: 'GEMINI_UI_STATE',
        state: uiState,
      });
      if (overlayOpen) getIframe()?.focus();
      break;
    }

    case 'FOLIO_REQUEST_TOOLS': {
      const uiState = await discoverGeminiToolsFromDrawer();
      sendToFolioUI({
        source: 'folio-content',
        type: 'GEMINI_UI_STATE',
        state: uiState,
      });
      if (overlayOpen) getIframe()?.focus();
      break;
    }

    case 'FOLIO_SELECT_MODEL': {
      const uiState = await syncOrSelectGeminiModel(msg.modelLabel);
      sendToFolioUI({
        source: 'folio-content',
        type: 'GEMINI_UI_STATE',
        state: uiState,
      });
      sendToFolioUI({
        source: 'folio-content',
        type: 'GEMINI_ACTION_STATUS',
        ok: true,
        message: `Modell: ${uiState.activeModelLabel}`,
      });
      if (overlayOpen) getIframe()?.focus();
      break;
    }

    case 'FOLIO_SELECT_THINKING_LEVEL': {
      const uiState = await syncOrSelectGeminiModel(undefined, msg.thinkingLevelLabel);
      sendToFolioUI({
        source: 'folio-content',
        type: 'GEMINI_UI_STATE',
        state: uiState,
      });
      sendToFolioUI({
        source: 'folio-content',
        type: 'GEMINI_ACTION_STATUS',
        ok: true,
        message: `Thinking level: ${uiState.activeThinkingLevelLabel || msg.thinkingLevelLabel}`,
      });
      if (overlayOpen) getIframe()?.focus();
      break;
    }

    case 'FOLIO_TOGGLE_TOOL': {
      const uiState = await toggleGeminiToolByLabel(msg.toolLabel);
      sendToFolioUI({
        source: 'folio-content',
        type: 'GEMINI_UI_STATE',
        state: uiState,
      });
      if (overlayOpen) getIframe()?.focus();
      break;
    }

    case 'FOLIO_TOGGLE_TTS': {
      if (msg.targetGeminiChatId) {
        const currentId = extractGeminiChatId(window.location.href);
        if (currentId !== msg.targetGeminiChatId) {
          const nav = await navigateToGeminiChatSPA(msg.targetGeminiChatId);
          if (!nav.navigated) {
            sendToFolioUI({
              source: 'folio-content',
              type: 'GEMINI_TTS_STATE',
              nodeId: msg.nodeId,
              playing: false,
              error: 'Chat konnte in Gemini nicht geöffnet werden.',
            });
            break;
          }
        }
      }
      const res = await clickGeminiTtsOnTurn(msg.modelTurnIndex);
      sendToFolioUI({
        source: 'folio-content',
        type: 'GEMINI_TTS_STATE',
        nodeId: msg.nodeId,
        playing: res.playing,
        error: res.error,
      });
      break;
    }

    case 'FOLIO_RESPONSE_ACTION': {
      if (msg.targetGeminiChatId) {
        const currentId = extractGeminiChatId(window.location.href);
        if (currentId !== msg.targetGeminiChatId) {
          const nav = await navigateToGeminiChatSPA(msg.targetGeminiChatId);
          if (!nav.navigated) {
            sendToFolioUI({
              source: 'folio-content',
              type: 'GEMINI_ACTION_STATUS',
              ok: false,
              message: 'Chat konnte in Gemini nicht geöffnet werden.',
            });
            break;
          }
        }
      }
      const res = await triggerGeminiResponseActionOnTurn(msg.modelTurnIndex, msg.action);
      sendToFolioUI({
        source: 'folio-content',
        type: 'GEMINI_ACTION_STATUS',
        ok: res.ok,
        message: res.message,
      });
      if (res.ok && msg.action === 'double_check') {
        window.setTimeout(() => {
          try {
            syncScrapedChatWithMiniAppHydration();
          } catch {
            // Ignore transient DOM or invalidated context errors
          }
        }, 3500);
      }
      break;
    }

    case 'FOLIO_HYDRATE_CANVAS': {
      if (msg.targetGeminiChatId) {
        const currentId = extractGeminiChatId(window.location.href);
        if (currentId !== msg.targetGeminiChatId) {
          const nav = await navigateToGeminiChatSPA(msg.targetGeminiChatId);
          if (!nav.navigated) {
            sendToFolioUI({
              source: 'folio-content',
              type: 'GEMINI_ACTION_STATUS',
              ok: false,
              message: 'Chat konnte in Gemini nicht geöffnet werden.',
            });
            break;
          }
        }
      }
      const capturedCount = await requestScfFrameCapture(700);
      if (capturedCount > 0) {
        await new Promise((r) => window.setTimeout(r, 40));
      }
      const opened = await openCanvasEntryChip(msg.title);
      syncScrapedChatWithMiniAppHydration(true);
      if (!opened) {
        sendToFolioUI({
          source: 'folio-content',
          type: 'GEMINI_ACTION_STATUS',
          ok: false,
          message: 'Interaktive Vorschau wird synchronisiert…',
        });
      }
      if (overlayOpen) getIframe()?.focus();
      break;
    }

    case 'FOLIO_RENAME_GEMINI_CHAT': {
      const ok = await renameGeminiChatById(msg.chatId, msg.newTitle);
      sendToFolioUI({
        source: 'folio-content',
        type: 'GEMINI_ACTION_STATUS',
        ok,
        message: ok
          ? 'Chat-Titel mit Gemini synchronisiert'
          : 'Chat-Titel lokal geändert (Gemini-Sidebar nicht erreicht)',
      });
      break;
    }

    case 'FOLIO_PIN_GEMINI_CHAT': {
      const ok = await pinGeminiChatById(msg.chatId);
      sendToFolioUI({
        source: 'folio-content',
        type: 'GEMINI_ACTION_STATUS',
        ok,
        message: ok ? 'Pin-Status mit Gemini synchronisiert' : 'Pin-Status lokal aktualisiert',
      });
      break;
    }

    case 'FOLIO_FEEDBACK_RESPONSE': {
      if (msg.targetGeminiChatId) {
        const currentId = extractGeminiChatId(window.location.href);
        if (currentId !== msg.targetGeminiChatId) {
          const nav = await navigateToGeminiChatSPA(msg.targetGeminiChatId);
          if (!nav.navigated) break;
        }
      }
      clickGeminiFeedbackOnTurn(msg.modelTurnIndex, msg.feedback);
      break;
    }

    case 'FOLIO_PORTAL_SYNC': {
      syncNativePortal(msg);
      break;
    }

    case 'FOLIO_PORTAL_REMOVE': {
      removeNativePortal(msg.portalId);
      break;
    }

    case 'DRIVE_SYNC_CONNECT': {
      forwardDriveSyncToBackground(
        { type: 'DRIVE_SYNC_CONNECT', customClientId: msg.customClientId },
        msg.requestId
      );
      break;
    }

    case 'DRIVE_SYNC_DISCONNECT': {
      forwardDriveSyncToBackground({ type: 'DRIVE_SYNC_DISCONNECT' }, msg.requestId);
      break;
    }

    case 'DRIVE_SYNC_NOW': {
      forwardDriveSyncToBackground(
        { type: 'DRIVE_SYNC_NOW', interactive: msg.interactive },
        msg.requestId
      );
      break;
    }

    case 'DRIVE_SYNC_GET_STATUS': {
      forwardDriveSyncToBackground({ type: 'DRIVE_SYNC_GET_STATUS' }, msg.requestId);
      break;
    }

    case 'FOLIO_FETCH_MEDIA': {
      const { requestId, url } = msg;
      try {
        // 1. Same-origin `blob:` URLs -> MAIN-world Blob cache (immune to revocation!), direct fetch, or canvas capture!
        if (url.startsWith('blob:')) {
          const recovered = await recoverBlobMediaDataUrl(url);
          if (recovered) {
            sendToFolioUI({
              source: 'folio-content',
              type: 'GEMINI_MEDIA_RESULT',
              requestId,
              url,
              dataUrl: recovered.dataUrl,
              mimeType: recovered.mimeType,
            });
            break;
          }

          // Dead blob: URL from a previous browser session -> navigate/re-hydrate the backing Gemini chat!
          if (msg.targetGeminiChatId) {
            const currentId = extractGeminiChatId(window.location.href);
            if (currentId !== msg.targetGeminiChatId) {
              const nav = await navigateToGeminiChatSPA(msg.targetGeminiChatId);
              if (!nav.navigated) {
                sendToFolioUI({
                  source: 'folio-content',
                  type: 'GEMINI_MEDIA_RESULT',
                  requestId,
                  url,
                  error: 'Temporäre Blob-URL abgelaufen — Chat konnte in Gemini nicht geöffnet werden.',
                });
                break;
              }
            }
          }
          const hydrated = await hydrateBlobMediaInDocument();
          if (hydrated) {
            syncScrapedChatWithMiniAppHydration();
          }
          sendToFolioUI({
            source: 'folio-content',
            type: 'GEMINI_MEDIA_RESULT',
            requestId,
            url,
            resyncTriggered: hydrated || undefined,
            error: hydrated
              ? 'Bild neu synchronisiert.'
              : 'Temporäre Blob-URL abgelaufen — bitte Chat neu synchronisieren.',
          });
          break;
        }

        // 2. External / Google-authenticated URLs (lh3.googleusercontent.com, etc.) -> MV3 background worker
        if (chromeApi?.runtime?.sendMessage) {
          chromeApi.runtime.sendMessage(
            { type: 'FOLIO_FETCH_MEDIA', url },
            (rawResp: unknown) => {
              try {
                let runtimeErr: string | undefined;
                try {
                  runtimeErr = chromeApi?.runtime?.lastError?.message;
                } catch {
                  runtimeErr = 'Extension context invalidated';
                }
                const resp = runtimeErr
                  ? undefined
                  : (rawResp as
                      | { ok?: boolean; dataUrl?: string; mimeType?: string; error?: string; status?: number }
                      | undefined);
                if (resp?.ok && resp.dataUrl) {
                  sendToFolioUI({
                    source: 'folio-content',
                    type: 'GEMINI_MEDIA_RESULT',
                    requestId,
                    url,
                    dataUrl: resp.dataUrl,
                    mimeType: resp.mimeType,
                    status: resp.status,
                  });
                } else {
                  // Fallback: try capturing live pixels if this exact image is already decoded in Gemini DOM
                  const fallbackCanvas = captureLiveImageBySrc(url);
                  if (fallbackCanvas) {
                    const mimeMatch = /^data:([^;]+);/i.exec(fallbackCanvas);
                    sendToFolioUI({
                      source: 'folio-content',
                      type: 'GEMINI_MEDIA_RESULT',
                      requestId,
                      url,
                      dataUrl: fallbackCanvas,
                      mimeType: mimeMatch?.[1] || 'image/webp',
                    });
                  } else if (GOOGLE_AUTH_MEDIA_URL_RE.test(url)) {
                    // Self-heal expired signed Google URLs by re-syncing fresh URLs from live Gemini DOM
                    void triggerMediaResyncForChat(
                      msg.targetGeminiChatId,
                      Boolean(msg.forceRefresh)
                    )
                      .then((resyncTriggered) => {
                        sendToFolioUI({
                          source: 'folio-content',
                          type: 'GEMINI_MEDIA_RESULT',
                          requestId,
                          url,
                          status: resp?.status,
                          resyncTriggered: resyncTriggered || undefined,
                          error: resyncTriggered
                            ? 'Bild-URL wird aus Gemini aktualisiert…'
                            : resp?.error || 'Medienabruf über Erweiterung fehlgeschlagen.',
                        });
                      })
                      .catch(() => {
                        sendToFolioUI({
                          source: 'folio-content',
                          type: 'GEMINI_MEDIA_RESULT',
                          requestId,
                          url,
                          status: resp?.status,
                          error: resp?.error || 'Medienabruf über Erweiterung fehlgeschlagen.',
                        });
                      });
                  } else {
                    sendToFolioUI({
                      source: 'folio-content',
                      type: 'GEMINI_MEDIA_RESULT',
                      requestId,
                      url,
                      status: resp?.status,
                      error: resp?.error || 'Medienabruf über Erweiterung fehlgeschlagen.',
                    });
                  }
                }
              } catch {
                // Ignore transient DOM or invalidated extension context errors in media callback
              }
            }
          );
          break;
        }

        sendToFolioUI({
          source: 'folio-content',
          type: 'GEMINI_MEDIA_RESULT',
          requestId,
          url,
          error: 'Background-Service nicht verfügbar.',
        });
      } catch (err) {
        sendToFolioUI({
          source: 'folio-content',
          type: 'GEMINI_MEDIA_RESULT',
          requestId,
          url,
          error: err instanceof Error ? err.message : 'Medienabruf fehlgeschlagen.',
        });
      }
      break;
    }

    case 'FOLIO_DELETE_GEMINI_CHATS': {
      const uniqueIds = Array.from(new Set(msg.chatIds.filter(Boolean)));
      const totalCount = uniqueIds.length;
      if (totalCount === 0) break;

      // Serialize deletions so rapid consecutive deletes never collide on Gemini's single sidebar/dialog
      deleteQueueChain = deleteQueueChain
        .then(async () => {
          sendToFolioUI({
            source: 'folio-content',
            type: 'GEMINI_DELETE_STATUS',
            deletedCount: 0,
            totalCount,
            done: false,
          });
          const deletedCount = await deleteGeminiChatsSequentially(
            uniqueIds,
            (doneSoFar, total) => {
              sendToFolioUI({
                source: 'folio-content',
                type: 'GEMINI_DELETE_STATUS',
                deletedCount: doneSoFar,
                totalCount: total,
                done: false,
              });
            }
          );
          sendToFolioUI({
            source: 'folio-content',
            type: 'GEMINI_DELETE_STATUS',
            deletedCount,
            totalCount,
            done: true,
          });
        })
        .catch(() => {
          sendToFolioUI({
            source: 'folio-content',
            type: 'GEMINI_DELETE_STATUS',
            deletedCount: 0,
            totalCount,
            done: true,
          });
        });
      await deleteQueueChain;
      break;
    }
  }
  } catch {
    // Ignore transient DOM or invalidated extension context errors while handling Folio messages
  }
}

// Listen for messages from the Folio Chat iframe
window.addEventListener('message', (event) => {
  try {
    if (!extensionOrigin || event.origin !== extensionOrigin) return;
    const iframe = getIframe();
    if (!iframe?.contentWindow || event.source !== iframe.contentWindow) return;
    const data = event.data as Partial<FolioToContentMessage> | null;
    if (!data || typeof data !== 'object' || data.source !== 'folio-ui') return;
    void handleFolioMessage(data as FolioToContentMessage).catch(() => {});
  } catch {
    // Ignore malformed messages or invalidated context
  }
});

// Listen for toolbar icon toggle, SCF HTML captures, and Drive Sync broadcasts from background service worker
try {
  chromeApi?.runtime?.onMessage?.addListener((rawMsg, _sender, sendResponse) => {
    try {
      const msg = rawMsg as
        | {
            type?: string;
            scfOrigin?: string;
            frameUrl?: string;
            html?: string;
            title?: string;
            source?: string;
          }
        | BackgroundDriveSyncBroadcast
        | null;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'FOLIO_TOGGLE_OVERLAY') {
        setOverlayOpen(!overlayOpen, true);
        return;
      }
      if (
        msg.type === 'FOLIO_SCF_HTML_CAPTURED' &&
        typeof msg.html === 'string' &&
        typeof msg.scfOrigin === 'string'
      ) {
        const updated = registerCapturedScfHtml({
          scfOrigin: msg.scfOrigin,
          frameUrl: typeof msg.frameUrl === 'string' ? msg.frameUrl : undefined,
          html: msg.html,
          title: typeof msg.title === 'string' ? msg.title : undefined,
          source: typeof msg.source === 'string' ? msg.source : undefined,
        });
        if (updated) {
          scheduleScfCapturedSync();
        }
        try {
          sendResponse?.({ ok: true });
        } catch {
          // Ignore closed channel
        }
        return false;
      }
      if (msg.type === 'DRIVE_SYNC_STATE_UPDATED' && 'state' in msg && msg.state) {
        sendToFolioUI({
          source: 'folio-content',
          type: 'DRIVE_SYNC_STATE_UPDATED',
          state: msg.state,
          result: msg.result,
          conversations: msg.conversations,
          tombstones: msg.tombstones,
        });
      }
    } catch {
      // Ignore transient DOM or invalidated context errors in runtime message handler
    }
  });
} catch {
  // Ignore listener registration errors if extension context is invalidated
}

const contentIsWindows = isWindowsPlatform();
let activeShortcuts: ShortcutMap = getDefaultShortcuts(contentIsWindows);

void storageGet<unknown>(CHROME_STORAGE_KEYS.SHORTCUTS)
  .then((stored) => {
    try {
      if (stored && typeof stored === 'object') {
        activeShortcuts = normalizeShortcuts(stored, contentIsWindows);
        updateButtonTrackingBadge();
      }
    } catch {
      // Ignore malformed shortcuts
    }
  })
  .catch(() => {});

// React to conversation & shortcut updates in chrome.storage.local
try {
  chromeApi?.storage?.onChanged?.addListener((changes, areaName) => {
    try {
      if (areaName !== 'local') return;
      const convChange = changes[CHROME_STORAGE_KEYS.CONVERSATIONS];
      if (convChange && Array.isArray(convChange.newValue)) {
        cachedConversations = convChange.newValue as Conversation[];
        updateButtonTrackingBadge();
      }
      const shortcutChange = changes[CHROME_STORAGE_KEYS.SHORTCUTS];
      if (shortcutChange && shortcutChange.newValue && typeof shortcutChange.newValue === 'object') {
        activeShortcuts = normalizeShortcuts(shortcutChange.newValue, contentIsWindows);
        updateButtonTrackingBadge();
      }
    } catch {
      // Ignore storage listener errors if extension context is invalidated
    }
  });
} catch {
  // Ignore listener registration errors if extension context is invalidated
}

// Keyboard shortcut toggles Folio Chat overlay (ignore synthetic events from native DOM actions!)
window.addEventListener('keydown', (e) => {
  try {
    if (!e.isTrusted) return;
    if (matchesShortcut(e, activeShortcuts.toggleOverlay)) {
      e.preventDefault();
      setOverlayOpen(!overlayOpen, true);
    }
  } catch {
    // Ignore transient errors during shortcut handling
  }
});

// Watch for SPA URL changes, DOM re-renders & late-completing <mini-app> / Canvas artifacts inside Gemini
let lastKnownHref = window.location.href;
let lastKnownChatId = extractGeminiChatId(window.location.href);
let miniAppSyncTimer: number | null = null;

function resetScfCacheIfChatChanged(): void {
  const nextChatId = extractGeminiChatId(window.location.href);
  if (nextChatId !== lastKnownChatId) {
    lastKnownChatId = nextChatId;
    clearCapturedScfHtmlCache();
    clearCapturedHtmlInMainWorld();
    releaseAllElevatedPortals();
    elevatedPortals.clear();
  }
}

function scheduleLateMiniAppSync(): void {
  if (cancelActiveObserver || isHydratingMiniApps || !iframeReady) return;
  if (miniAppSyncTimer !== null) return;

  miniAppSyncTimer = window.setTimeout(() => {
    try {
      miniAppSyncTimer = null;
      if (cancelActiveObserver || isHydratingMiniApps || !iframeReady) return;
      resetScfCacheIfChatChanged();
      if (!hasUnhydratedMiniAppInDocument() && !hasUnhydratedBlobMediaInDocument()) return;

      const startChatId = extractGeminiChatId(window.location.href);
      isHydratingMiniApps = true;
      void (async () => {
        try {
          if (hasUnhydratedMiniAppInDocument()) {
            const capturedCount = await requestScfFrameCapture(700);
            if (capturedCount > 0) {
              await new Promise((r) => window.setTimeout(r, 40));
            }
          }
          if (cancelActiveObserver) return;
          const [hydratedApps, hydratedBlobs] = await Promise.all([
            hydrateMiniAppCodesInDocument({ force: false }),
            hydrateBlobMediaInDocument(),
          ]);
          if (cancelActiveObserver) return;
          const refreshed = scrapeCurrentGeminiChat();
          if (
            refreshed.chatId &&
            (!startChatId || refreshed.chatId === startChatId) &&
            refreshed.messages.length > 0 &&
            (hydratedApps ||
              hydratedBlobs ||
              refreshed.messages.some((m) => m.content.includes('```folio-app')))
          ) {
            sendToFolioUI({
              source: 'folio-content',
              type: 'GEMINI_CONTEXT_SYNC',
              chat: refreshed,
            });
          }
        } catch {
          // Ignore transient DOM / invalidated extension context errors during late hydration
        } finally {
          isHydratingMiniApps = false;
        }
      })();
    } catch {
      isHydratingMiniApps = false;
    }
  }, 1100);
}

const domObserver = new MutationObserver(() => {
  try {
    if (!isExtensionContextValid()) {
      domObserver.disconnect();
      sidenavResizeObserver?.disconnect();
      sidenavResizeObserver = null;
      return;
    }
    const existingBtn = document.getElementById(BUTTON_ID);
    if (!existingBtn || existingBtn.classList.contains('folio-btn-floating')) {
      ensureToggleButtonMounted();
    }
    if (window.location.href !== lastKnownHref) {
      lastKnownHref = window.location.href;
      resetScfCacheIfChatChanged();
      updateButtonTrackingBadge();
    }
    if (overlayOpen && !cancelActiveObserver) {
      scheduleLateMiniAppSync();
    }
  } catch {
    // Ignore transient DOM or invalidated context errors in MutationObserver
  }
});

async function checkAndResumePendingAction(): Promise<void> {
  try {
    const pending = await storageGet<PendingGeminiAction>(CHROME_STORAGE_KEYS.PENDING_ACTION);
    if (!pending || typeof pending !== 'object' || !pending.payload) return;

    // Always clear so we never loop infinitely
    await storageRemove(CHROME_STORAGE_KEYS.PENDING_ACTION);

    // Ignore stale actions older than 45s
    if (Date.now() - pending.createdAt > 45_000) return;

    // Re-open Folio overlay and tell the newly loaded iframe which stream to resume
    setOverlayOpen(true, false);
    sendToFolioUI({
      source: 'folio-content',
      type: 'GEMINI_RESUME_STREAM',
      requestId: pending.payload.requestId,
      convId: pending.payload.convId,
      userNodeId: pending.payload.userNodeId,
      assistantNodeId: pending.payload.assistantNodeId,
    });

    // Wait up to 4s for iframe to signal FOLIO_READY & Gemini to hydrate
    const readyDeadline = Date.now() + 4000;
    while (!iframeReady && Date.now() < readyDeadline) {
      await new Promise((r) => setTimeout(r, 100));
    }
    await new Promise((r) => setTimeout(r, 600));

    if (pending.kind === 'regenerate') {
      await executeRegenerateResponse({
        ...pending.payload,
        targetGeminiChatId: extractGeminiChatId(window.location.href) ?? pending.payload.targetGeminiChatId,
      });
    } else if (pending.kind === 'edit') {
      await executeEditPrompt({
        ...pending.payload,
        targetGeminiChatId: extractGeminiChatId(window.location.href) ?? pending.payload.targetGeminiChatId,
      });
    } else {
      await executeSendPrompt({
        ...pending.payload,
        // We already navigated to the target page (/app or /app/<chatId>)
        isNewBranch: false,
        targetGeminiChatId: extractGeminiChatId(window.location.href),
      });
    }
  } catch {
    // Ignore storage or invalidated extension context errors while resuming pending action
  }
}

function init(): void {
  try {
    if (!isExtensionContextValid()) return;
    ensureToggleButtonMounted();
    void loadCachedConversations().catch(() => {});
    void checkAndResumePendingAction().catch(() => {});

    if (document.documentElement) {
      domObserver.observe(document.documentElement, {
        childList: true,
        subtree: true,
      });
    }
  } catch {
    // Ignore initialization errors on detached documents or invalidated contexts
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init, { once: true });
} else {
  init();
}

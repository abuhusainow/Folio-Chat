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
let cachedConversations: Conversation[] = [];
let deleteQueueChain: Promise<void> = Promise.resolve();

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
  if (!iframe?.contentWindow || !iframeReady) return;
  iframe.contentWindow.postMessage(
    {
      source: 'folio-portal-host',
      type: 'FOLIO_PORTAL_STATUS',
      portalId,
      attached,
    },
    extensionOrigin || '*'
  );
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
const extensionOrigin = (() => {
  const url = chromeApi?.runtime?.getURL?.('index.html') ?? '';
  try {
    return new URL(url).origin;
  } catch {
    return '';
  }
})();

function getIframe(): HTMLIFrameElement | null {
  return document.getElementById(IFRAME_ID) as HTMLIFrameElement | null;
}

function sendToFolioUI(msg: ContentToFolioMessage): void {
  const iframe = getIframe();
  if (!iframe?.contentWindow || !iframeReady) {
    pendingMessagesForIframe.push(msg);
    return;
  }
  iframe.contentWindow.postMessage(msg, extensionOrigin || '*');
}

function flushPendingMessages(): void {
  const iframe = getIframe();
  if (!iframe?.contentWindow || !iframeReady) return;
  const queued = pendingMessagesForIframe;
  pendingMessagesForIframe = [];
  for (const msg of queued) {
    iframe.contentWindow.postMessage(msg, extensionOrigin || '*');
  }
}

function ensureOverlayMounted(): HTMLDivElement {
  let container = document.getElementById(OVERLAY_ID) as HTMLDivElement | null;
  if (container) return container;

  container = document.createElement('div');
  container.id = OVERLAY_ID;
  container.className = 'folio-overlay-hidden';

  const iframe = document.createElement('iframe');
  iframe.id = IFRAME_ID;
  iframe.className = 'folio-overlay-iframe';
  iframe.src = chromeApi?.runtime?.getURL?.('index.html?extension=1') ?? '';
  iframe.allow = 'clipboard-read; clipboard-write';
  iframe.setAttribute('title', 'Folio Chat Workspace');

  container.appendChild(iframe);
  document.documentElement.appendChild(container);
  return container;
}

function requestScfFrameCapture(): void {
  try {
    chromeApi?.runtime?.sendMessage?.({ type: 'FOLIO_REQUEST_SCF_CAPTURE' }, () => {
      void chromeApi?.runtime?.lastError;
    });
  } catch {
    // Ignore extension context errors
  }
}

let scfSyncDebounceTimer: number | null = null;
function scheduleScfCapturedSync(): void {
  if (scfSyncDebounceTimer !== null) return;
  scfSyncDebounceTimer = window.setTimeout(() => {
    scfSyncDebounceTimer = null;
    if (!cancelActiveObserver) {
      syncScrapedChatWithMiniAppHydration(false);
    }
  }, 120);
}

function syncScrapedChatWithMiniAppHydration(force = false): void {
  if (force) {
    requestScfFrameCapture();
  }
  const scraped = scrapeCurrentGeminiChat();
  sendToFolioUI({
    source: 'folio-content',
    type: 'GEMINI_CONTEXT_SYNC',
    chat: scraped,
  });

  // Asynchronously extract HTML source from cross-origin <mini-app> / Canvas panels AND persist blob: AI images/GIFs
  void Promise.all([hydrateMiniAppCodesInDocument({ force }), hydrateBlobMediaInDocument()]).then(
    ([hydratedApps, hydratedBlobs]) => {
      const refreshed = scrapeCurrentGeminiChat();
      if (!refreshed.chatId || refreshed.messages.length === 0) return;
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
    }
  );
}

function setOverlayOpen(nextOpen: boolean, syncAfterOpen = true): void {
  overlayOpen = nextOpen;
  const container = ensureOverlayMounted();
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

  btn.innerHTML = `
    <span class="folio-btn-icon" aria-hidden="true">
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
        <line x1="6" y1="3" x2="6" y2="15"></line>
        <circle cx="18" cy="6" r="3"></circle>
        <circle cx="6" cy="18" r="3"></circle>
        <path d="M18 9a9 9 0 0 1-9 9"></path>
      </svg>
    </span>
    <span class="folio-btn-label">Folio Chat</span>
  `;

  btn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    setOverlayOpen(!overlayOpen, true);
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
  const btn = document.getElementById(BUTTON_ID);
  if (!btn) return;

  const shortcutLabel = formatShortcut(activeShortcuts.toggleOverlay, contentIsWindows);
  const currentChatId = extractGeminiChatId(window.location.href);
  const matchedConv = currentChatId
    ? cachedConversations.find((conv) =>
        collectLinkedGeminiChatIds(conv).includes(currentChatId)
      )
    : undefined;

  if (matchedConv) {
    btn.title = `Folio Chat öffnen (${shortcutLabel}) — „${matchedConv.title}“`;
  } else {
    btn.title = `Folio Chat öffnen (${shortcutLabel})`;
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
    const liveBtn = document.getElementById(BUTTON_ID);
    if (liveBtn) syncSidenavCollapsedState(liveBtn);
  });
  sidenavResizeObserver.observe(target);
}

async function loadCachedConversations(): Promise<void> {
  const stored = await storageGet<Conversation[]>(CHROME_STORAGE_KEYS.CONVERSATIONS);
  if (Array.isArray(stored)) {
    cachedConversations = stored;
    updateButtonTrackingBadge();
  }
}

function startObservingGeminiReply(
  requestId: string,
  previousModelCount: number,
  inPlace?: { targetModelIndex: number; previousText: string }
): void {
  cancelActiveObserver = observeGeminiResponse(
    previousModelCount,
    {
      onStatus: (status) => {
        sendToFolioUI({
          source: 'folio-content',
          type: 'GEMINI_STREAM_STATUS',
          requestId,
          status,
        });
      },
      onChunk: (text, geminiChatId) => {
        sendToFolioUI({
          source: 'folio-content',
          type: 'GEMINI_STREAM_CHUNK',
          requestId,
          text,
          geminiChatId,
        });
      },
      onDone: (finalText, geminiChatId, geminiChatUrl) => {
        cancelActiveObserver = null;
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
          for (const delayMs of [1200, 3400]) {
            window.setTimeout(() => {
              if (!cancelActiveObserver && overlayOpen) {
                syncScrapedChatWithMiniAppHydration(true);
              }
            }, delayMs);
          }
        }
      },
      onError: (error, partialText) => {
        cancelActiveObserver = null;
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
}

async function executeSendPrompt(payload: SendPromptToGeminiPayload): Promise<void> {
  // Cancel any previous observer
  if (cancelActiveObserver) {
    cancelActiveObserver();
    cancelActiveObserver = null;
  }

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
        const stillInOldChat =
          Boolean(extractGeminiChatId(window.location.href)) || getModelResponseCount() > 0;

        if (!started || stillInOldChat) {
          // Hard fallback: persist pending action and navigate directly to a fresh /app chat
          const pending: PendingGeminiAction = { kind: 'send', payload, createdAt: Date.now() };
          await storageSet(CHROME_STORAGE_KEYS.PENDING_ACTION, pending);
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
        if (!navResult.navigated && navResult.requiresReload) {
          // Persist pending action and navigate directly to /app/<chatId>
          const pending: PendingGeminiAction = { kind: 'send', payload, createdAt: Date.now() };
          await storageSet(CHROME_STORAGE_KEYS.PENDING_ACTION, pending);
          window.location.href = buildGeminiChatUrl(
            payload.targetGeminiChatId,
            window.location.href
          );
          return;
        }
      }
    }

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

    startObservingGeminiReply(payload.requestId, previousModelCount);
  } catch (err) {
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
  if (cancelActiveObserver) {
    cancelActiveObserver();
    cancelActiveObserver = null;
  }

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
        if (!navResult.navigated && navResult.requiresReload) {
          const pending: PendingGeminiAction = {
            kind: 'regenerate',
            payload,
            createdAt: Date.now(),
          };
          await storageSet(CHROME_STORAGE_KEYS.PENDING_ACTION, pending);
          window.location.href = buildGeminiChatUrl(
            payload.targetGeminiChatId,
            window.location.href
          );
          return;
        }
      }
    }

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
      if (regenRes.ok) {
        startObservingGeminiReply(payload.requestId, previousModelCount, {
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
      if (editRetryRes.ok) {
        startObservingGeminiReply(payload.requestId, previousModelCount, {
          targetModelIndex: editRetryRes.targetModelIndex,
          previousText: editRetryRes.previousText,
        });
        return;
      }
    }

    // 3. Last-resort fallback only if the turn/chat wasn't present in Gemini at all
    const sendResult = await typeAndSendGeminiPrompt(payload.fallbackPromptText);
    if (!sendResult.ok) {
      sendToFolioUI({
        source: 'folio-content',
        type: 'GEMINI_STREAM_ERROR',
        requestId: payload.requestId,
        error: sendResult.error ?? 'Antwort konnte nicht erneut generiert werden.',
      });
      return;
    }

    startObservingGeminiReply(payload.requestId, previousModelCount);
  } catch (err) {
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
  if (cancelActiveObserver) {
    cancelActiveObserver();
    cancelActiveObserver = null;
  }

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
        if (!navResult.navigated && navResult.requiresReload) {
          const pending: PendingGeminiAction = {
            kind: 'edit',
            payload,
            createdAt: Date.now(),
          };
          await storageSet(CHROME_STORAGE_KEYS.PENDING_ACTION, pending);
          window.location.href = buildGeminiChatUrl(
            payload.targetGeminiChatId,
            window.location.href
          );
          return;
        }
      }
    }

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
      if (editRes.ok) {
        startObservingGeminiReply(payload.requestId, previousModelCount, {
          targetModelIndex: editRes.targetModelIndex,
          previousText: editRes.previousText,
        });
        return;
      }
    }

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
  if (!chromeApi?.runtime?.sendMessage) {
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

  try {
    chromeApi.runtime.sendMessage(request, (rawResp: unknown) => {
      const lastErr = chromeApi.runtime?.lastError?.message;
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
      sendToFolioUI({
        source: 'folio-content',
        type: 'GEMINI_CONTEXT_SYNC',
        chat: scraped,
      });
      // If Gemini is on a chat URL whose Angular DOM is still hydrating turns, re-scrape once shortly after
      if (scraped.chatId && scraped.messages.length === 0) {
        window.setTimeout(() => {
          syncScrapedChatWithMiniAppHydration(true);
        }, 900);
      } else if (scraped.chatId) {
        syncScrapedChatWithMiniAppHydration(true);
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
      if (cancelActiveObserver) {
        cancelActiveObserver();
        cancelActiveObserver = null;
      }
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
          await navigateToGeminiChatSPA(msg.targetGeminiChatId);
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
          await navigateToGeminiChatSPA(msg.targetGeminiChatId);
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
          syncScrapedChatWithMiniAppHydration();
        }, 3500);
      }
      break;
    }

    case 'FOLIO_HYDRATE_CANVAS': {
      if (msg.targetGeminiChatId) {
        const currentId = extractGeminiChatId(window.location.href);
        if (currentId !== msg.targetGeminiChatId) {
          await navigateToGeminiChatSPA(msg.targetGeminiChatId);
        }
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
          await navigateToGeminiChatSPA(msg.targetGeminiChatId);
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
              await navigateToGeminiChatSPA(msg.targetGeminiChatId);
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
              const resp = rawResp as
                | { ok?: boolean; dataUrl?: string; mimeType?: string; error?: string; status?: number }
                | undefined;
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
                  ).then((resyncTriggered) => {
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
}

// Listen for messages from the Folio Chat iframe
window.addEventListener('message', (event) => {
  if (extensionOrigin && event.origin !== extensionOrigin) return;
  const data = event.data as Partial<FolioToContentMessage> | null;
  if (!data || typeof data !== 'object' || data.source !== 'folio-ui') return;
  void handleFolioMessage(data as FolioToContentMessage);
});

// Listen for toolbar icon toggle, SCF HTML captures, and Drive Sync broadcasts from background service worker
chromeApi?.runtime?.onMessage?.addListener((rawMsg, _sender, sendResponse) => {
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
    sendResponse?.({ ok: true });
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
});

const contentIsWindows = isWindowsPlatform();
let activeShortcuts: ShortcutMap = getDefaultShortcuts(contentIsWindows);

void storageGet<unknown>(CHROME_STORAGE_KEYS.SHORTCUTS).then((stored) => {
  if (stored && typeof stored === 'object') {
    activeShortcuts = normalizeShortcuts(stored, contentIsWindows);
    updateButtonTrackingBadge();
  }
});

// React to conversation & shortcut updates in chrome.storage.local
chromeApi?.storage?.onChanged?.addListener((changes, areaName) => {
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
});

// Keyboard shortcut toggles Folio Chat overlay (ignore synthetic events from native DOM actions!)
window.addEventListener('keydown', (e) => {
  if (!e.isTrusted) return;
  if (matchesShortcut(e, activeShortcuts.toggleOverlay)) {
    e.preventDefault();
    setOverlayOpen(!overlayOpen, true);
  }
});

// Watch for SPA URL changes, DOM re-renders & late-completing <mini-app> / Canvas artifacts inside Gemini
let lastKnownHref = window.location.href;
let miniAppSyncTimer: number | null = null;
let isHydratingMiniApps = false;

function scheduleLateMiniAppSync(): void {
  if (cancelActiveObserver || isHydratingMiniApps || !iframeReady) return;
  if (!hasUnhydratedMiniAppInDocument() && !hasUnhydratedBlobMediaInDocument()) return;
  if (miniAppSyncTimer !== null) return;

  miniAppSyncTimer = window.setTimeout(() => {
    miniAppSyncTimer = null;
    if (cancelActiveObserver || isHydratingMiniApps || !iframeReady) return;
    if (!hasUnhydratedMiniAppInDocument() && !hasUnhydratedBlobMediaInDocument()) return;

    isHydratingMiniApps = true;
    void Promise.all([hydrateMiniAppCodesInDocument(), hydrateBlobMediaInDocument()])
      .then(([hydratedApps, hydratedBlobs]) => {
        const refreshed = scrapeCurrentGeminiChat();
        if (
          refreshed.chatId &&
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
      })
      .finally(() => {
        isHydratingMiniApps = false;
      });
  }, 1100);
}

const domObserver = new MutationObserver(() => {
  const existingBtn = document.getElementById(BUTTON_ID);
  if (!existingBtn || existingBtn.classList.contains('folio-btn-floating')) {
    ensureToggleButtonMounted();
  }
  if (window.location.href !== lastKnownHref) {
    lastKnownHref = window.location.href;
    updateButtonTrackingBadge();
  }
  if (overlayOpen && !cancelActiveObserver) {
    scheduleLateMiniAppSync();
  }
});

async function checkAndResumePendingAction(): Promise<void> {
  const pending = await storageGet<PendingGeminiAction>(CHROME_STORAGE_KEYS.PENDING_ACTION);
  if (!pending) return;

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
}

function init(): void {
  ensureToggleButtonMounted();
  void loadCachedConversations();
  void checkAndResumePendingAction();

  domObserver.observe(document.documentElement, {
    childList: true,
    subtree: true,
  });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init, { once: true });
} else {
  init();
}

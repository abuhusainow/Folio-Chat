import type { Conversation } from '../types/chat';
import {
  DEFAULT_DRIVE_SYNC_STATE,
  type ConversationTombstones,
  type DriveSyncState,
  type DriveSyncSummary,
} from '../types/sync';
import {
  DriveAuthError,
  fetchGoogleUserProfile,
  mergeConversations,
  syncWithGoogleDrive,
} from '../utils/driveSync';
import {
  getChromeApi,
  getDriveAuthToken,
  getManifestOAuthClientId,
  isPlaceholderOAuthClientId,
  launchDriveWebAuthFlow,
  removeDriveAuthToken,
  storageGet,
  storageSet,
} from './chromeApi';
import {
  CHROME_STORAGE_KEYS,
  type BackgroundDriveSyncBroadcast,
  type BackgroundDriveSyncRequest,
  type BackgroundDriveSyncResponse,
} from './types';

const chromeApi = getChromeApi();
const MAX_MEDIA_BYTES = 25 * 1024 * 1024; // 25 MB safety limit (covers AI images, GIFs, Veo clips)
const AUTO_SYNC_DEBOUNCE_MS = 2500;
const STORAGE_ECHO_SUPPRESS_MS = 2000;

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

function guessMimeFromUrl(url: string, contentType: string | null): string {
  const cleaned = (contentType ?? '').split(';')[0].trim().toLowerCase();
  if (cleaned && cleaned !== 'application/octet-stream') return cleaned;
  const lower = url.toLowerCase();
  if (/\.gif(\?|#|$)/.test(lower)) return 'image/gif';
  if (/\.webp(\?|#|$)/.test(lower)) return 'image/webp';
  if (/\.png(\?|#|$)/.test(lower)) return 'image/png';
  if (/\.jpe?g(\?|#|$)/.test(lower)) return 'image/jpeg';
  if (/\.mp4(\?|#|$)/.test(lower)) return 'video/mp4';
  if (/\.webm(\?|#|$)/.test(lower)) return 'video/webm';
  if (/\.mp3(\?|#|$)/.test(lower)) return 'audio/mpeg';
  if (/\.wav(\?|#|$)/.test(lower)) return 'audio/wav';
  return 'application/octet-stream';
}

function sniffMimeFromBytes(buffer: ArrayBuffer): string | null {
  const b = new Uint8Array(buffer.slice(0, 16));
  if (b.length >= 4 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) {
    return 'image/png';
  }
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) {
    return 'image/jpeg';
  }
  if (b.length >= 4 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) {
    return 'image/gif';
  }
  if (
    b.length >= 12 &&
    b[0] === 0x52 &&
    b[1] === 0x49 &&
    b[2] === 0x46 &&
    b[3] === 0x46 &&
    b[8] === 0x57 &&
    b[9] === 0x45 &&
    b[10] === 0x42 &&
    b[11] === 0x50
  ) {
    return 'image/webp';
  }
  return null;
}

async function fetchMediaAsDataUrl(
  url: string
): Promise<
  | { ok: true; dataUrl: string; mimeType: string; status: number }
  | { ok: false; error: string; status?: number }
> {
  if (!/^https?:\/\//i.test(url)) {
    return { ok: false, error: 'Ungültige Medien-URL' };
  }

  let response: Response | null = null;
  let lastStatus: number | undefined;
  // Try with Google session cookies first (required for authenticated lh3.googleusercontent.com/gg/* AI images/GIFs/videos)
  for (const credentials of ['include', 'omit'] as const) {
    try {
      const res = await fetch(url, { credentials, redirect: 'follow' });
      lastStatus = res.status;
      const ct = (res.headers.get('content-type') ?? '').toLowerCase();
      // Reject HTTP 200 Google Sign-In / interstitial HTML pages masquerading as media!
      if (res.ok && !ct.includes('text/html') && !ct.includes('application/xhtml')) {
        response = res;
        break;
      }
      if (res.ok && (ct.includes('text/html') || ct.includes('application/xhtml'))) {
        // Interstitial / login redirect masquerading as HTTP 200 HTML -> signal auth/expired status
        lastStatus = 403;
      }
    } catch {
      // Try next credentials mode
    }
  }

  if (!response) {
    return { ok: false, error: 'Medium konnte nicht geladen werden.', status: lastStatus };
  }

  const contentLength = Number(response.headers.get('content-length') ?? '0');
  if (contentLength > MAX_MEDIA_BYTES) {
    return { ok: false, error: 'Medium überschreitet das 25-MB-Limit.', status: response.status };
  }

  const buffer = await response.arrayBuffer();
  if (buffer.byteLength === 0) {
    return { ok: false, error: 'Leere Medienantwort.', status: response.status };
  }
  if (buffer.byteLength > MAX_MEDIA_BYTES) {
    return { ok: false, error: 'Medium überschreitet das 25-MB-Limit.', status: response.status };
  }

  const sniffed = sniffMimeFromBytes(buffer);
  const mimeType = sniffed ?? guessMimeFromUrl(url, response.headers.get('content-type'));
  const base64 = arrayBufferToBase64(buffer);
  return {
    ok: true,
    dataUrl: `data:${mimeType};base64,${base64}`,
    mimeType,
    status: response.status,
  };
}

// ============================================================================
// Google Drive appDataFolder Sync Orchestration (MV3 Background Service Worker)
// ============================================================================

interface CachedWebAuthToken {
  token: string;
  clientId: string;
  expiresAt: number;
}

interface AcquiredToken {
  token: string;
  mode: 'chrome' | 'web';
}

let cachedWebAuthToken: CachedWebAuthToken | null = null;
let lastChromeAuthToken: string | null = null;
let syncInFlight: Promise<BackgroundDriveSyncResponse> | null = null;
let queuedSyncRequested = false;
let autoSyncTimer: ReturnType<typeof setTimeout> | null = null;
let disconnectGeneration = 0;
let isApplyingRemoteWrite = false;
let suppressStorageEventsUntil = 0;
let lastAppliedFingerprint: string | null = null;

function buildDataFingerprint(
  conversations: Conversation[],
  tombstones: ConversationTombstones
): string {
  const convSummary = conversations
    .map((c) => [
      c.id,
      c.updatedAt,
      c.title,
      Boolean(c.pinned),
      c.activeNodeId,
      Object.keys(c.nodes || {}).length,
      c.notes?.blocks?.length ?? 0,
      c.notes?.highlights?.length ?? 0,
    ])
    .sort((a, b) => String(a[0]).localeCompare(String(b[0])));
  const tombSummary = Object.entries(tombstones).sort(([a], [b]) => a.localeCompare(b));
  return JSON.stringify({ c: convSummary, t: tombSummary });
}

function normalizeTombstones(raw: unknown): ConversationTombstones {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const result: ConversationTombstones = {};
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof key === 'string' && typeof val === 'number' && Number.isFinite(val)) {
      result[key] = val;
    }
  }
  return result;
}

async function loadSyncState(): Promise<DriveSyncState> {
  const stored = await storageGet<DriveSyncState>(CHROME_STORAGE_KEYS.DRIVE_SYNC_STATE);
  const merged: DriveSyncState = {
    ...DEFAULT_DRIVE_SYNC_STATE,
    ...(stored && typeof stored === 'object' ? stored : {}),
  };
  // Recover cleanly if MV3 service worker was terminated mid-sync
  if (merged.status === 'syncing' && !syncInFlight) {
    merged.status = merged.connectedEmail ? 'idle' : 'disconnected';
  }
  return merged;
}

async function saveSyncState(state: DriveSyncState): Promise<void> {
  await storageSet(CHROME_STORAGE_KEYS.DRIVE_SYNC_STATE, state);
}

function broadcastDriveSyncUpdate(
  payload: Omit<BackgroundDriveSyncBroadcast, 'type'>
): void {
  const tabsApi = chromeApi?.tabs;
  if (!tabsApi?.query || !tabsApi?.sendMessage) return;
  const message: BackgroundDriveSyncBroadcast = {
    type: 'DRIVE_SYNC_STATE_UPDATED',
    ...payload,
  };
  try {
    tabsApi.query({ url: ['https://gemini.google.com/*'] }, (tabs) => {
      // Consume runtime.lastError if any
      void chromeApi?.runtime?.lastError;
      if (!Array.isArray(tabs)) return;
      for (const tab of tabs) {
        if (typeof tab.id === 'number') {
          try {
            tabsApi.sendMessage!(tab.id, message, () => {
              void chromeApi?.runtime?.lastError;
            });
          } catch {
            // Ignore tabs without active content script
          }
        }
      }
    });
  } catch {
    // Ignore broadcast failures
  }
}

function isGetAuthTokenUnsupportedError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /not supported|unsupported|not available|not implemented|browser does not support/i.test(
    msg
  );
}

async function acquireDriveAccessToken(options: {
  interactive: boolean;
  customClientId?: string;
  forceRefresh?: boolean;
}): Promise<AcquiredToken> {
  const customClientId = options.customClientId?.trim();

  // 1. Explicit custom OAuth Client ID -> launchWebAuthFlow (works on Chrome, Brave, Arc, Edge)
  if (customClientId) {
    if (isPlaceholderOAuthClientId(customClientId)) {
      throw new Error(
        'Ungültige OAuth Client-ID. Bitte eine echte Google Cloud OAuth Client-ID eingeben (siehe DRIVE_SYNC_SETUP.md).'
      );
    }
    if (
      !options.forceRefresh &&
      cachedWebAuthToken &&
      cachedWebAuthToken.clientId === customClientId &&
      Date.now() < cachedWebAuthToken.expiresAt
    ) {
      return { token: cachedWebAuthToken.token, mode: 'web' };
    }
    const { token, expiresInSec } = await launchDriveWebAuthFlow(
      customClientId,
      options.interactive
    );
    const ttlMs = Math.max(60, (expiresInSec ?? 3600) - 90) * 1000;
    cachedWebAuthToken = {
      token,
      clientId: customClientId,
      expiresAt: Date.now() + ttlMs,
    };
    return { token, mode: 'web' };
  }

  // 2. Default manifest.json OAuth Client ID -> prefer chrome.identity.getAuthToken, fall back to launchWebAuthFlow
  const manifestClientId = getManifestOAuthClientId();
  if (isPlaceholderOAuthClientId(manifestClientId)) {
    throw new Error(
      'Keine Google OAuth Client-ID konfiguriert. Bitte trage deine Client-ID in public/manifest.json oder unter „Erweitert“ ein (siehe DRIVE_SYNC_SETUP.md).'
    );
  }

  if (chromeApi?.identity?.getAuthToken) {
    try {
      const token = await getDriveAuthToken(options.interactive);
      lastChromeAuthToken = token;
      return { token, mode: 'chrome' };
    } catch (err) {
      if (!isGetAuthTokenUnsupportedError(err)) {
        throw err;
      }
      // Fall through to launchWebAuthFlow on Brave/Arc/Edge/Chromium forks
    }
  }

  if (
    !options.forceRefresh &&
    cachedWebAuthToken &&
    cachedWebAuthToken.clientId === manifestClientId &&
    Date.now() < cachedWebAuthToken.expiresAt
  ) {
    return { token: cachedWebAuthToken.token, mode: 'web' };
  }

  const { token, expiresInSec } = await launchDriveWebAuthFlow(
    manifestClientId!,
    options.interactive
  );
  const ttlMs = Math.max(60, (expiresInSec ?? 3600) - 90) * 1000;
  cachedWebAuthToken = {
    token,
    clientId: manifestClientId!,
    expiresAt: Date.now() + ttlMs,
  };
  return { token, mode: 'web' };
}

async function invalidateAcquiredToken(acquired: AcquiredToken): Promise<void> {
  if (acquired.mode === 'chrome') {
    await removeDriveAuthToken(acquired.token);
    if (lastChromeAuthToken === acquired.token) {
      lastChromeAuthToken = null;
    }
  } else {
    if (cachedWebAuthToken?.token === acquired.token) {
      cachedWebAuthToken = null;
    }
  }
}

async function withDriveAuthRetry<T>(
  options: { interactive: boolean; customClientId?: string },
  fn: (accessToken: string) => Promise<T>
): Promise<T> {
  const first = await acquireDriveAccessToken({
    interactive: options.interactive,
    customClientId: options.customClientId,
    forceRefresh: false,
  });

  try {
    return await fn(first.token);
  } catch (err) {
    if (!(err instanceof DriveAuthError)) {
      throw err;
    }

    // 401 Unauthorized: invalidate cached token and retry ONCE silently
    await invalidateAcquiredToken(first);
    try {
      const refreshed = await acquireDriveAccessToken({
        interactive: false,
        customClientId: options.customClientId,
        forceRefresh: true,
      });
      return await fn(refreshed.token);
    } catch (retryErr) {
      if (retryErr instanceof DriveAuthError) {
        throw new Error(
          'Google-Sitzung abgelaufen (401). Bitte erneut mit Google verbinden.'
        );
      }
      throw new Error(
        retryErr instanceof Error
          ? `Google-Token abgelaufen: ${retryErr.message}`
          : 'Google-Sitzung abgelaufen. Bitte erneut mit Google verbinden.'
      );
    }
  }
}

function formatSyncError(err: unknown): string {
  if (err instanceof Error && err.message) {
    return err.message;
  }
  return 'Google Drive Sync fehlgeschlagen.';
}

async function executeDriveSyncInternal(options: {
  interactive: boolean;
  connectMode?: boolean;
  customClientIdOverride?: string;
}): Promise<BackgroundDriveSyncResponse> {
  const myGeneration = disconnectGeneration;
  const prevState = await loadSyncState();

  const effectiveCustomClientId =
    options.connectMode && options.customClientIdOverride !== undefined
      ? options.customClientIdOverride.trim() || undefined
      : prevState.customClientId;

  if (!options.connectMode && prevState.status === 'disconnected') {
    return {
      ok: false,
      state: prevState,
      error: 'Nicht mit Google Drive verbunden.',
    };
  }

  const syncingState: DriveSyncState = {
    ...prevState,
    status: 'syncing',
    lastError: undefined,
    customClientId: effectiveCustomClientId,
  };
  await saveSyncState(syncingState);
  broadcastDriveSyncUpdate({ state: syncingState });

  try {
    let connectedEmail = prevState.connectedEmail;
    let connectedDisplayName = prevState.connectedDisplayName;

    let initialFingerprint = '';
    const { result, profile } = await withDriveAuthRetry(
      {
        interactive: options.interactive,
        customClientId: effectiveCustomClientId,
      },
      async (accessToken) => {
        const fetchedProfile =
          options.connectMode || !connectedEmail
            ? await fetchGoogleUserProfile(accessToken)
            : null;

        const [rawConversations, rawTombstones] = await Promise.all([
          storageGet<Conversation[]>(CHROME_STORAGE_KEYS.CONVERSATIONS),
          storageGet<ConversationTombstones>(CHROME_STORAGE_KEYS.CONVERSATION_TOMBSTONES),
        ]);
        const localConversations = Array.isArray(rawConversations) ? rawConversations : [];
        const localTombstones = normalizeTombstones(rawTombstones);
        initialFingerprint = buildDataFingerprint(localConversations, localTombstones);

        const syncRes = await syncWithGoogleDrive({
          accessToken,
          localConversations,
          localTombstones,
        });

        return { result: syncRes, profile: fetchedProfile };
      }
    );

    // If user disconnected while sync was in-flight, do not overwrite disconnected state
    if (disconnectGeneration !== myGeneration) {
      const currentState = await loadSyncState();
      return { ok: false, state: currentState, error: 'Verbindung wurde getrennt.' };
    }

    if (profile) {
      connectedEmail = profile.emailAddress || connectedEmail;
      connectedDisplayName = profile.displayName || connectedDisplayName;
    }

    // Re-read current local storage right before applying so concurrent local edits are never lost
    const [latestRawConvs, latestRawTombs] = await Promise.all([
      storageGet<Conversation[]>(CHROME_STORAGE_KEYS.CONVERSATIONS),
      storageGet<ConversationTombstones>(CHROME_STORAGE_KEYS.CONVERSATION_TOMBSTONES),
    ]);
    const latestConvs = Array.isArray(latestRawConvs) ? latestRawConvs : [];
    const latestTombs = normalizeTombstones(latestRawTombs);

    const beforeFingerprint = buildDataFingerprint(latestConvs, latestTombs);
    let finalConversations = result.conversations;
    let finalTombstones = result.tombstones;

    if (beforeFingerprint !== initialFingerprint) {
      // Local storage changed while network sync was in-flight: merge losslessly and queue follow-up upload
      const mergedTombs: ConversationTombstones = { ...result.tombstones };
      for (const [id, ts] of Object.entries(latestTombs)) {
        mergedTombs[id] = Math.max(mergedTombs[id] ?? 0, ts);
      }
      const syncedById = new Map(result.conversations.map((c) => [c.id, c]));
      const latestById = new Map(latestConvs.map((c) => [c.id, c]));
      const allIds = new Set([...syncedById.keys(), ...latestById.keys()]);
      const mergedConvs: Conversation[] = [];
      for (const id of allIds) {
        const synced = syncedById.get(id);
        const latest = latestById.get(id);
        const candidate =
          synced && latest ? mergeConversations(latest, synced) : (latest ?? synced)!;
        const deletedAt = mergedTombs[id];
        if (deletedAt !== undefined && candidate.updatedAt <= deletedAt) {
          continue;
        }
        mergedConvs.push(candidate);
      }
      mergedConvs.sort((a, b) => b.updatedAt - a.updatedAt);
      finalConversations = mergedConvs;
      finalTombstones = mergedTombs;
      queuedSyncRequested = true;
    }

    const afterFingerprint = buildDataFingerprint(finalConversations, finalTombstones);
    const localDataChanged =
      beforeFingerprint !== afterFingerprint || result.downloaded > 0 || result.deleted > 0;

    if (localDataChanged) {
      isApplyingRemoteWrite = true;
      lastAppliedFingerprint = afterFingerprint;
      suppressStorageEventsUntil = Date.now() + STORAGE_ECHO_SUPPRESS_MS;
      try {
        await Promise.all([
          storageSet(CHROME_STORAGE_KEYS.CONVERSATIONS, finalConversations),
          storageSet(CHROME_STORAGE_KEYS.CONVERSATION_TOMBSTONES, finalTombstones),
        ]);
      } finally {
        isApplyingRemoteWrite = false;
      }
    }

    const summary: DriveSyncSummary = {
      uploaded: result.uploaded,
      downloaded: result.downloaded,
      deleted: result.deleted,
      syncedAt: result.syncedAt,
    };

    const nextState: DriveSyncState = {
      status: 'idle',
      connectedEmail,
      connectedDisplayName,
      lastSyncedAt: result.syncedAt,
      lastError: undefined,
      pendingChanges: false,
      customClientId: effectiveCustomClientId,
    };

    await saveSyncState(nextState);
    broadcastDriveSyncUpdate({
      state: nextState,
      result: summary,
      conversations: localDataChanged ? finalConversations : undefined,
      tombstones: localDataChanged ? finalTombstones : undefined,
    });

    return {
      ok: true,
      state: nextState,
      result: summary,
      conversations: localDataChanged ? finalConversations : undefined,
      tombstones: localDataChanged ? finalTombstones : undefined,
    };
  } catch (err) {
    if (disconnectGeneration !== myGeneration) {
      const currentState = await loadSyncState();
      return { ok: false, state: currentState, error: 'Verbindung wurde getrennt.' };
    }

    const errorMessage = formatSyncError(err);
    const wasConnected = Boolean(prevState.connectedEmail && prevState.status !== 'disconnected');
    const errorState: DriveSyncState = {
      ...prevState,
      status: wasConnected ? 'error' : 'disconnected',
      lastError: errorMessage,
      customClientId: effectiveCustomClientId,
    };
    await saveSyncState(errorState);
    broadcastDriveSyncUpdate({ state: errorState });

    return {
      ok: false,
      state: errorState,
      error: errorMessage,
    };
  }
}

function runDriveSync(options: {
  interactive: boolean;
  connectMode?: boolean;
  customClientIdOverride?: string;
}): Promise<BackgroundDriveSyncResponse> {
  if (syncInFlight) {
    // Queue a single follow-up sync when the active one finishes
    queuedSyncRequested = true;
    return syncInFlight;
  }

  const myGeneration = disconnectGeneration;
  const promise = executeDriveSyncInternal(options).finally(() => {
    syncInFlight = null;
    if (queuedSyncRequested && disconnectGeneration === myGeneration) {
      queuedSyncRequested = false;
      void runDriveSync({ interactive: false });
    }
  });

  syncInFlight = promise;
  return promise;
}

async function handleDriveSyncDisconnect(): Promise<BackgroundDriveSyncResponse> {
  disconnectGeneration += 1;
  queuedSyncRequested = false;
  if (autoSyncTimer !== null) {
    clearTimeout(autoSyncTimer);
    autoSyncTimer = null;
  }

  const prevState = await loadSyncState();
  if (lastChromeAuthToken) {
    const tokenToRemove = lastChromeAuthToken;
    lastChromeAuthToken = null;
    await removeDriveAuthToken(tokenToRemove);
  }
  cachedWebAuthToken = null;

  const disconnectedState: DriveSyncState = {
    status: 'disconnected',
    customClientId: prevState.customClientId,
  };
  await saveSyncState(disconnectedState);
  broadcastDriveSyncUpdate({ state: disconnectedState });

  return {
    ok: true,
    state: disconnectedState,
  };
}

function scheduleAutoDriveSync(): void {
  if (autoSyncTimer !== null) {
    clearTimeout(autoSyncTimer);
  }
  autoSyncTimer = setTimeout(() => {
    autoSyncTimer = null;
    void loadSyncState().then((state) => {
      if (state.status === 'disconnected') return;
      void runDriveSync({ interactive: false });
    });
  }, AUTO_SYNC_DEBOUNCE_MS);
}

// Automatically debounce-sync local conversation/tombstone edits when connected,
// while suppressing echoes from our own remote-merge writes.
chromeApi?.storage?.onChanged?.addListener((changes, areaName) => {
  if (areaName !== 'local') return;
  const hasConvChange = CHROME_STORAGE_KEYS.CONVERSATIONS in changes;
  const hasTombChange = CHROME_STORAGE_KEYS.CONVERSATION_TOMBSTONES in changes;
  if (!hasConvChange && !hasTombChange) return;

  if (isApplyingRemoteWrite) return;

  void (async () => {
    const state = await loadSyncState();
    if (state.status === 'disconnected') return;

    if (Date.now() < suppressStorageEventsUntil && lastAppliedFingerprint) {
      const [rawConvs, rawTombs] = await Promise.all([
        storageGet<Conversation[]>(CHROME_STORAGE_KEYS.CONVERSATIONS),
        storageGet<ConversationTombstones>(CHROME_STORAGE_KEYS.CONVERSATION_TOMBSTONES),
      ]);
      const currentFp = buildDataFingerprint(
        Array.isArray(rawConvs) ? rawConvs : [],
        normalizeTombstones(rawTombs)
      );
      if (currentFp === lastAppliedFingerprint) {
        return;
      }
    }

    scheduleAutoDriveSync();
  })();
});

chromeApi?.action?.onClicked?.addListener((tab) => {
  const url = tab.url ?? '';
  if (tab.id !== undefined && url.startsWith('https://gemini.google.com')) {
    chromeApi.tabs?.sendMessage?.(tab.id, { type: 'FOLIO_TOGGLE_OVERLAY' });
  } else {
    chromeApi.tabs?.create?.({ url: 'https://gemini.google.com/app' });
  }
});

interface ScfCapturedHtmlMessage {
  type: 'FOLIO_SCF_HTML_CAPTURED';
  scfOrigin: string;
  frameUrl?: string;
  html: string;
  title?: string;
  source?: string;
}

interface ChromeScriptingApi {
  executeScript?: <T = unknown>(injection: {
    target: { tabId: number; allFrames?: boolean };
    func: () => T | Promise<T>;
  }) => Promise<Array<{ frameId?: number; result?: T }>>;
}

function getChromeScriptingApi(): ChromeScriptingApi | undefined {
  const g = globalThis as unknown as { chrome?: { scripting?: ChromeScriptingApi } };
  return g.chrome?.scripting;
}

/**
 * Self-contained function executed via `chrome.scripting.executeScript({ allFrames: true })`
 * to capture HTML from already-mounted `*.scf.usercontent.goog` / `blob:https://*.scf.usercontent.goog/*`
 * frames (e.g., tabs that were open before the extension was loaded/reloaded).
 */
async function inlineCaptureScfFrame(): Promise<{
  scfOrigin: string;
  frameUrl: string;
  html: string;
  title?: string;
  source: string;
} | null> {
  if (window === window.top) return null;

  let scfOrigin = '';
  try {
    if (
      window.location.origin &&
      /^https:\/\/[^/]+\.usercontent\.goog$/i.test(window.location.origin)
    ) {
      scfOrigin = window.location.origin.toLowerCase();
    } else {
      const cleaned = window.location.href.replace(/^blob:/i, '');
      const parsed = new URL(cleaned);
      if (/\.usercontent\.goog$/i.test(parsed.hostname)) {
        scfOrigin = parsed.origin.toLowerCase();
      }
    }
  } catch {
    return null;
  }
  if (!scfOrigin) return null;

  const isRenderable = (raw: string): boolean => {
    const trimmed = raw.trim();
    if (trimmed.length < 120 || trimmed.length > 3 * 1024 * 1024) return false;
    if (
      !/<!doctype\s+html/i.test(trimmed) &&
      !/<html[\s>]/i.test(trimmed) &&
      !/<body[\s>]/i.test(trimmed)
    ) {
      return false;
    }
    return (
      /<(canvas|svg|script|style|table|form|input|button|h1|h2|h3)\b/i.test(trimmed) ||
      trimmed.length >= 600
    );
  };

  let html = '';
  let source = '';

  // Tier 2: Same-origin fetch(location.href) for pristine blob: document source
  if (window.location.protocol === 'blob:') {
    try {
      const res = await fetch(window.location.href);
      if (res.ok) {
        const text = (await res.text()).trim();
        if (isRenderable(text)) {
          html = text;
          source = 'scf-scripting-blob-fetch';
        }
      }
    } catch {
      // Fall through to DOM serialization
    }
  }

  // Tier 3: Live DOM fallback
  if (!html && document.documentElement && document.body) {
    const bodyHtml = document.body.innerHTML.trim();
    if (
      bodyHtml.length >= 120 ||
      Boolean(
        document.body.querySelector(
          'canvas, svg, table, form, iframe, [class*="widget"], [class*="card"]'
        )
      )
    ) {
      const serialized = `<!DOCTYPE html>\n${document.documentElement.outerHTML}`;
      if (isRenderable(serialized)) {
        html = serialized;
        source = 'scf-scripting-dom';
      }
    }
  }

  if (!html) return null;

  const titleMatch =
    html.match(/<title[^>]*>([^<]{1,120})<\/title>/i) ||
    html.match(/<h1[^>]*>([^<]{1,120})<\/h1>/i) ||
    html.match(/<h2[^>]*>([^<]{1,120})<\/h2>/i);
  const title = titleMatch?.[1]?.trim() || undefined;

  return {
    scfOrigin,
    frameUrl: window.location.href,
    html,
    title,
    source,
  };
}

async function requestScfCaptureForTab(tabId: number): Promise<number> {
  let capturedCount = 0;

  // 1. Ping any already-injected `scfCapture.js` subframes in this tab
  try {
    chromeApi?.tabs?.sendMessage?.(tabId, { type: 'FOLIO_REQUEST_SCF_CAPTURE' }, () => {
      void chromeApi?.runtime?.lastError;
    });
  } catch {
    // Ignore
  }

  // 2. Fallback: run `chrome.scripting.executeScript({ allFrames: true })` for already-open tabs
  const scripting = getChromeScriptingApi();
  if (!scripting?.executeScript) return capturedCount;

  try {
    const results = await scripting.executeScript({
      target: { tabId, allFrames: true },
      func: inlineCaptureScfFrame,
    });
    if (!Array.isArray(results)) return capturedCount;
    for (const item of results) {
      const captured = item?.result;
      if (!captured?.scfOrigin || !captured?.html) continue;
      capturedCount += 1;
      const relayMsg: ScfCapturedHtmlMessage = {
        type: 'FOLIO_SCF_HTML_CAPTURED',
        scfOrigin: captured.scfOrigin,
        frameUrl: captured.frameUrl,
        html: captured.html,
        title: captured.title,
        source: captured.source,
      };
      try {
        chromeApi?.tabs?.sendMessage?.(tabId, relayMsg, () => {
          void chromeApi?.runtime?.lastError;
        });
      } catch {
        // Ignore
      }
    }
  } catch {
    // Ignore if tab is closed or scripting unavailable
  }

  return capturedCount;
}

chromeApi?.runtime?.onMessage?.addListener((rawMsg, sender, sendResponse) => {
  const msg = rawMsg as
    | (
        | { type?: 'FOLIO_FETCH_MEDIA'; url?: string }
        | { type?: 'FOLIO_REQUEST_SCF_CAPTURE' }
        | ScfCapturedHtmlMessage
        | BackgroundDriveSyncRequest
      )
    | null;

  if (!msg || typeof msg !== 'object') return undefined;

  if (msg.type === 'FOLIO_SCF_HTML_CAPTURED' && typeof msg.html === 'string' && typeof msg.scfOrigin === 'string') {
    const tabId = (sender as { tab?: { id?: number } } | undefined)?.tab?.id;
    if (typeof tabId === 'number') {
      try {
        chromeApi?.tabs?.sendMessage?.(
          tabId,
          {
            type: 'FOLIO_SCF_HTML_CAPTURED',
            scfOrigin: msg.scfOrigin,
            frameUrl: msg.frameUrl,
            html: msg.html,
            title: msg.title,
            source: msg.source,
          } satisfies ScfCapturedHtmlMessage,
          () => {
            void chromeApi?.runtime?.lastError;
          }
        );
      } catch {
        // Ignore if top frame content script is not mounted
      }
    }
    sendResponse({ ok: true });
    return false;
  }

  if (msg.type === 'FOLIO_REQUEST_SCF_CAPTURE') {
    const tabId = (sender as { tab?: { id?: number } } | undefined)?.tab?.id;
    if (typeof tabId !== 'number') {
      sendResponse({ ok: false, capturedCount: 0 });
      return false;
    }
    void requestScfCaptureForTab(tabId)
      .then((capturedCount) => sendResponse({ ok: true, capturedCount }))
      .catch(() => sendResponse({ ok: false, capturedCount: 0 }));
    return true;
  }

  if (msg.type === 'FOLIO_FETCH_MEDIA' && typeof msg.url === 'string') {
    void fetchMediaAsDataUrl(msg.url)
      .then((result) => sendResponse(result))
      .catch((err) =>
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : 'Medienabruf fehlgeschlagen',
        })
      );
    return true; // Keep message channel open for async response
  }

  if (msg.type === 'DRIVE_SYNC_GET_STATUS') {
    void loadSyncState()
      .then((state) => sendResponse({ ok: true, state } satisfies BackgroundDriveSyncResponse))
      .catch((err) =>
        sendResponse({
          ok: false,
          state: DEFAULT_DRIVE_SYNC_STATE,
          error: formatSyncError(err),
        } satisfies BackgroundDriveSyncResponse)
      );
    return true;
  }

  if (msg.type === 'DRIVE_SYNC_CONNECT') {
    void runDriveSync({
      interactive: true,
      connectMode: true,
      customClientIdOverride: msg.customClientId,
    })
      .then((res) => sendResponse(res))
      .catch((err) =>
        sendResponse({
          ok: false,
          state: { ...DEFAULT_DRIVE_SYNC_STATE, lastError: formatSyncError(err) },
          error: formatSyncError(err),
        } satisfies BackgroundDriveSyncResponse)
      );
    return true;
  }

  if (msg.type === 'DRIVE_SYNC_DISCONNECT') {
    void handleDriveSyncDisconnect()
      .then((res) => sendResponse(res))
      .catch((err) =>
        sendResponse({
          ok: false,
          state: { ...DEFAULT_DRIVE_SYNC_STATE, lastError: formatSyncError(err) },
          error: formatSyncError(err),
        } satisfies BackgroundDriveSyncResponse)
      );
    return true;
  }

  if (msg.type === 'DRIVE_SYNC_NOW') {
    void runDriveSync({
      interactive: Boolean(msg.interactive),
      connectMode: false,
    })
      .then((res) => sendResponse(res))
      .catch((err) =>
        sendResponse({
          ok: false,
          state: { status: 'error', lastError: formatSyncError(err) },
          error: formatSyncError(err),
        } satisfies BackgroundDriveSyncResponse)
      );
    return true;
  }

  return undefined;
});

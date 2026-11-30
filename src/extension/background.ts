import type { Conversation } from '../types/chat';
import {
  DEFAULT_CLOUD_SYNC_STATE,
  DEFAULT_DRIVE_SYNC_STATE,
  type CloudImportResult,
  type CloudSyncConfig,
  type CloudSyncState,
  type CloudSyncSummary,
  type ConversationTombstones,
  type DriveSyncState,
  type DriveSyncSummary,
} from '../types/sync';
import {
  checkCloudHealth,
  importToCloud,
  normalizeApiBaseUrl,
  syncWithCloud,
} from '../utils/cloudSync';
import { offloadConversationAttachments } from '../utils/cloudMedia';
import {
  DriveAuthError,
  fetchGoogleUserProfile,
  mergeConversations,
  syncWithGoogleDrive,
} from '../utils/driveSync';
import { reconcileDuplicateGeminiConversations } from '../utils/geminiSync';
import {
  getChromeApi,
  getDriveAuthToken,
  getManifestOAuthClientId,
  isPlaceholderOAuthClientId,
  launchDriveWebAuthFlow,
  removeDriveAuthToken,
  storageGet,
  storageGetChecked,
  storageRemove,
  storageSet,
} from './chromeApi';
import {
  CHROME_STORAGE_KEYS,
  type BackgroundCloudSyncRequest,
  type BackgroundCloudSyncResponse,
  type BackgroundDriveSyncBroadcast,
  type BackgroundDriveSyncRequest,
  type BackgroundDriveSyncResponse,
  type BackgroundFetchMediaRequest,
  type BackgroundFetchMediaResponse,
  type BackgroundRequestScfCaptureMessage,
  type BackgroundScfHtmlCapturedMessage,
  type BackgroundToggleOverlayMessage,
} from './types';

const chromeApi = getChromeApi();
const MAX_MEDIA_BYTES = 25 * 1024 * 1024; // 25 MB safety limit (covers AI images, GIFs, Veo clips)
const MEDIA_FETCH_TIMEOUT_MS = 14_000;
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

async function fetchMediaAsDataUrl(url: string): Promise<BackgroundFetchMediaResponse> {
  if (!/^https?:\/\//i.test(url)) {
    return { ok: false, error: 'Ungültige Medien-URL' };
  }

  const controller = new AbortController();
  let timedOut = false;
  const timeoutId = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, MEDIA_FETCH_TIMEOUT_MS);

  try {
    let response: Response | null = null;
    let lastStatus: number | undefined;
    // Try with Google session cookies first (required for authenticated lh3.googleusercontent.com/gg/* AI images/GIFs/videos)
    for (const credentials of ['include', 'omit'] as const) {
      if (controller.signal.aborted) break;
      try {
        const res = await fetch(url, {
          credentials,
          redirect: 'follow',
          signal: controller.signal,
        });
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
        void res.body?.cancel().catch(() => {});
      } catch {
        if (controller.signal.aborted) break;
        // Try next credentials mode
      }
    }

    if (!response) {
      return {
        ok: false,
        error: timedOut
          ? 'Zeitüberschreitung beim Laden des Mediums.'
          : 'Medium konnte nicht geladen werden.',
        status: lastStatus,
      };
    }

    const contentLength = Number(response.headers.get('content-length') ?? '0');
    if (contentLength > MAX_MEDIA_BYTES) {
      void response.body?.cancel().catch(() => {});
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
  } catch (err) {
    return {
      ok: false,
      error: timedOut
        ? 'Zeitüberschreitung beim Laden des Mediums.'
        : err instanceof Error
          ? err.message
          : 'Medium konnte nicht geladen werden.',
    };
  } finally {
    clearTimeout(timeoutId);
  }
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

interface DriveSyncOptions {
  interactive: boolean;
  connectMode?: boolean;
  customClientIdOverride?: string;
}

interface QueuedSyncDeferred {
  promise: Promise<BackgroundDriveSyncResponse>;
  resolve: (res: BackgroundDriveSyncResponse) => void;
}

let cachedWebAuthToken: CachedWebAuthToken | null = null;
let lastChromeAuthToken: string | null = null;
let syncInFlight: Promise<BackgroundDriveSyncResponse> | null = null;
let activeSyncInteractive = false;
let queuedSyncOptions: DriveSyncOptions | null = null;
let queuedSyncDeferred: QueuedSyncDeferred | null = null;
let autoSyncTimer: ReturnType<typeof setTimeout> | null = null;
let disconnectGeneration = 0;
let isApplyingRemoteWrite = false;
let suppressStorageEventsUntil = 0;
let lastAppliedFingerprint: string | null = null;

function mergeQueuedSyncOptions(
  existing: DriveSyncOptions | null,
  incoming: DriveSyncOptions
): DriveSyncOptions {
  return {
    interactive: Boolean(existing?.interactive || incoming.interactive),
    connectMode: Boolean(existing?.connectMode || incoming.connectMode),
    customClientIdOverride:
      incoming.customClientIdOverride !== undefined
        ? incoming.customClientIdOverride
        : existing?.customClientIdOverride,
  };
}

function hasQueuedSync(): boolean {
  return queuedSyncOptions !== null;
}

function buildDataFingerprint(
  conversations: Conversation[],
  tombstones: ConversationTombstones
): string {
  const convSummary = conversations
    .map((c) => {
      const nodes = c.nodes || {};
      const nodeGeminiChatIds = Object.values(nodes)
        .map((n) => n.geminiChatId || '')
        .filter(Boolean)
        .sort();
      const linkedChatIds = Array.isArray(c.linkedGeminiChatIds)
        ? [...c.linkedGeminiChatIds].sort()
        : [];
      const deletedNodeEntries = c.deletedNodeIds
        ? Object.entries(c.deletedNodeIds).sort(([a], [b]) => a.localeCompare(b))
        : [];
      return [
        c.id,
        c.updatedAt,
        c.title,
        Boolean(c.pinned),
        c.activeNodeId,
        Object.keys(nodes).length,
        c.rootGeminiChatId ?? null,
        linkedChatIds,
        nodeGeminiChatIds,
        deletedNodeEntries,
        c.notes?.blocks?.length ?? 0,
        c.notes?.highlights?.length ?? 0,
      ];
    })
    .sort((a, b) => String(a[0]).localeCompare(String(b[0])));
  const tombSummary = Object.entries(tombstones).sort(([a], [b]) => a.localeCompare(b));
  return JSON.stringify({ c: convSummary, t: tombSummary });
}

function isAuthInteractionError(message?: string): boolean {
  if (!message) return false;
  const lower = message.toLowerCase();
  return (
    lower.includes('interaction_required') ||
    lower.includes('login_required') ||
    lower.includes('consent_required') ||
    lower.includes('account_selection_required') ||
    lower.includes('user interaction required') ||
    lower.includes('401') ||
    lower.includes('abgelaufen') ||
    lower.includes('token')
  );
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
            tabsApi.sendMessage!(tab.id, message, { frameId: 0 }, () => {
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

async function loadCachedWebAuthToken(clientId: string): Promise<CachedWebAuthToken | null> {
  if (
    cachedWebAuthToken &&
    cachedWebAuthToken.clientId === clientId &&
    Date.now() < cachedWebAuthToken.expiresAt
  ) {
    return cachedWebAuthToken;
  }
  const stored = await storageGet<CachedWebAuthToken>(CHROME_STORAGE_KEYS.DRIVE_WEB_AUTH_TOKEN);
  if (
    stored &&
    typeof stored.token === 'string' &&
    stored.token &&
    stored.clientId === clientId &&
    typeof stored.expiresAt === 'number' &&
    Date.now() < stored.expiresAt
  ) {
    cachedWebAuthToken = stored;
    return stored;
  }
  return null;
}

async function saveCachedWebAuthToken(entry: CachedWebAuthToken): Promise<void> {
  cachedWebAuthToken = entry;
  await storageSet(CHROME_STORAGE_KEYS.DRIVE_WEB_AUTH_TOKEN, entry);
}

async function clearCachedWebAuthToken(): Promise<void> {
  cachedWebAuthToken = null;
  await storageRemove(CHROME_STORAGE_KEYS.DRIVE_WEB_AUTH_TOKEN);
}

async function acquireDriveAccessToken(options: {
  interactive: boolean;
  customClientId?: string;
  loginHint?: string;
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
    if (!options.forceRefresh) {
      const cached = await loadCachedWebAuthToken(customClientId);
      if (cached) {
        return { token: cached.token, mode: 'web' };
      }
    }
    const { token, expiresInSec } = await launchDriveWebAuthFlow(
      customClientId,
      options.interactive,
      options.loginHint
    );
    const ttlMs = Math.max(60, (expiresInSec ?? 3600) - 90) * 1000;
    await saveCachedWebAuthToken({
      token,
      clientId: customClientId,
      expiresAt: Date.now() + ttlMs,
    });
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

  if (!options.forceRefresh) {
    const cached = await loadCachedWebAuthToken(manifestClientId!);
    if (cached) {
      return { token: cached.token, mode: 'web' };
    }
  }

  const { token, expiresInSec } = await launchDriveWebAuthFlow(
    manifestClientId!,
    options.interactive,
    options.loginHint
  );
  const ttlMs = Math.max(60, (expiresInSec ?? 3600) - 90) * 1000;
  await saveCachedWebAuthToken({
    token,
    clientId: manifestClientId!,
    expiresAt: Date.now() + ttlMs,
  });
  return { token, mode: 'web' };
}

async function invalidateAcquiredToken(acquired: AcquiredToken): Promise<void> {
  if (acquired.mode === 'chrome') {
    await removeDriveAuthToken(acquired.token);
    if (lastChromeAuthToken === acquired.token) {
      lastChromeAuthToken = null;
    }
  } else {
    await clearCachedWebAuthToken();
  }
}

async function withDriveAuthRetry<T>(
  options: { interactive: boolean; customClientId?: string; loginHint?: string },
  fn: (accessToken: string) => Promise<T>
): Promise<T> {
  const first = await acquireDriveAccessToken({
    interactive: options.interactive,
    customClientId: options.customClientId,
    loginHint: options.loginHint,
    forceRefresh: false,
  });

  try {
    return await fn(first.token);
  } catch (err) {
    if (!(err instanceof DriveAuthError)) {
      throw err;
    }

    // 401 Unauthorized: invalidate cached token and retry ONCE (silently first, then interactively if allowed)
    await invalidateAcquiredToken(first);
    try {
      let refreshed: AcquiredToken;
      try {
        refreshed = await acquireDriveAccessToken({
          interactive: false,
          customClientId: options.customClientId,
          loginHint: options.loginHint,
          forceRefresh: true,
        });
      } catch (silentErr) {
        if (!options.interactive) {
          throw silentErr;
        }
        refreshed = await acquireDriveAccessToken({
          interactive: true,
          customClientId: options.customClientId,
          loginHint: options.loginHint,
          forceRefresh: true,
        });
      }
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

/** Losslessly merges remote sync results with concurrent local edits made while the sync request was in flight. */
function mergeConcurrentLocalChanges(
  remoteConversations: Conversation[],
  remoteTombstones: ConversationTombstones,
  latestConvs: Conversation[],
  latestTombs: ConversationTombstones
): { conversations: Conversation[]; tombstones: ConversationTombstones } {
  const mergedTombs: ConversationTombstones = { ...remoteTombstones };
  for (const [id, ts] of Object.entries(latestTombs)) {
    mergedTombs[id] = Math.max(mergedTombs[id] ?? 0, ts);
  }
  const syncedById = new Map(remoteConversations.map((c) => [c.id, c]));
  const latestById = new Map(latestConvs.map((c) => [c.id, c]));
  const allIds = new Set([...syncedById.keys(), ...latestById.keys()]);
  let mergedConvs: Conversation[] = [];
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
  const preReconcileUpdatedAt = new Map(mergedConvs.map((c) => [c.id, c.updatedAt]));
  const reconciled = reconcileDuplicateGeminiConversations(mergedConvs);
  if (reconciled.changed) {
    const reconciledAt = Date.now();
    for (const removedId of reconciled.removedConversationIds) {
      const removedUpdatedAt = preReconcileUpdatedAt.get(removedId) ?? 0;
      mergedTombs[removedId] = Math.max(
        mergedTombs[removedId] ?? 0,
        reconciledAt,
        removedUpdatedAt + 1
      );
    }
    mergedConvs = reconciled.conversations;
  }
  mergedConvs.sort((a, b) => b.updatedAt - a.updatedAt);
  return { conversations: mergedConvs, tombstones: mergedTombs };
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
        loginHint: prevState.connectedEmail,
      },
      async (accessToken) => {
        const fetchedProfile =
          options.connectMode || !connectedEmail
            ? await fetchGoogleUserProfile(accessToken)
            : null;

        const [convsRes, tombsRes] = await Promise.all([
          storageGetChecked<Conversation[]>(CHROME_STORAGE_KEYS.CONVERSATIONS),
          storageGetChecked<ConversationTombstones>(CHROME_STORAGE_KEYS.CONVERSATION_TOMBSTONES),
        ]);
        if (!convsRes.ok || !tombsRes.ok) {
          throw new Error('Lokaler Erweiterungsspeicher konnte nicht gelesen werden.');
        }
        const localConversations = Array.isArray(convsRes.value) ? convsRes.value : [];
        const localTombstones = normalizeTombstones(tombsRes.value);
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
    const [latestConvsRes, latestTombsRes] = await Promise.all([
      storageGetChecked<Conversation[]>(CHROME_STORAGE_KEYS.CONVERSATIONS),
      storageGetChecked<ConversationTombstones>(CHROME_STORAGE_KEYS.CONVERSATION_TOMBSTONES),
    ]);
    if (!latestConvsRes.ok || !latestTombsRes.ok) {
      throw new Error('Lokaler Erweiterungsspeicher konnte nicht gelesen werden.');
    }
    const latestConvs = Array.isArray(latestConvsRes.value) ? latestConvsRes.value : [];
    const latestTombs = normalizeTombstones(latestTombsRes.value);

    const beforeFingerprint = buildDataFingerprint(latestConvs, latestTombs);
    let finalConversations = result.conversations;
    let finalTombstones = result.tombstones;

    if (beforeFingerprint !== initialFingerprint) {
      // Local storage changed while network sync was in-flight: merge losslessly and queue follow-up upload
      const merged = mergeConcurrentLocalChanges(
        result.conversations,
        result.tombstones,
        latestConvs,
        latestTombs
      );
      finalConversations = merged.conversations;
      finalTombstones = merged.tombstones;
      queuedSyncOptions = mergeQueuedSyncOptions(queuedSyncOptions, { interactive: false });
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
      pendingChanges: hasQueuedSync(),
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

function runDriveSync(options: DriveSyncOptions): Promise<BackgroundDriveSyncResponse> {
  if (syncInFlight) {
    // Queue a single follow-up sync when the active one finishes, preserving higher-priority options
    queuedSyncOptions = mergeQueuedSyncOptions(queuedSyncOptions, options);
    if (options.connectMode || (options.interactive && !activeSyncInteractive)) {
      if (!queuedSyncDeferred) {
        let resolveDeferred!: (res: BackgroundDriveSyncResponse) => void;
        const deferredPromise = new Promise<BackgroundDriveSyncResponse>((resolve) => {
          resolveDeferred = resolve;
        });
        queuedSyncDeferred = { promise: deferredPromise, resolve: resolveDeferred };
      }
      return queuedSyncDeferred.promise;
    }
    return syncInFlight;
  }

  const myGeneration = disconnectGeneration;
  activeSyncInteractive = options.interactive;
  const promise = executeDriveSyncInternal(options).finally(() => {
    syncInFlight = null;
    activeSyncInteractive = false;
    const nextOptions = queuedSyncOptions;
    const deferred = queuedSyncDeferred;
    queuedSyncOptions = null;
    queuedSyncDeferred = null;

    if (nextOptions && disconnectGeneration === myGeneration) {
      const followUp = runDriveSync(nextOptions);
      if (deferred) {
        void followUp.then(deferred.resolve);
      }
    } else if (deferred) {
      void loadSyncState().then((currentState) => {
        deferred.resolve({
          ok: false,
          state: currentState,
          error: 'Verbindung wurde getrennt.',
        });
      });
    }
  });

  syncInFlight = promise;
  return promise;
}

async function handleDriveSyncDisconnect(): Promise<BackgroundDriveSyncResponse> {
  disconnectGeneration += 1;
  queuedSyncOptions = null;
  const pendingDeferred = queuedSyncDeferred;
  queuedSyncDeferred = null;
  if (autoSyncTimer !== null) {
    clearTimeout(autoSyncTimer);
    autoSyncTimer = null;
  }

  const prevState = await loadSyncState();
  if (lastChromeAuthToken) {
    const tokenToRemove = lastChromeAuthToken;
    lastChromeAuthToken = null;
    await removeDriveAuthToken(tokenToRemove);
  } else if (chromeApi?.identity?.getAuthToken) {
    // MV3 SW may have restarted since last sync; best-effort lookup & revoke of Chrome's cached token
    try {
      const cachedToken = await getDriveAuthToken(false);
      if (cachedToken) {
        await removeDriveAuthToken(cachedToken);
      }
    } catch {
      // No cached Chrome identity token or unsupported browser
    }
  }
  await clearCachedWebAuthToken();

  const disconnectedState: DriveSyncState = {
    status: 'disconnected',
    customClientId: prevState.customClientId,
  };
  await saveSyncState(disconnectedState);
  broadcastDriveSyncUpdate({ state: disconnectedState });

  const response: BackgroundDriveSyncResponse = {
    ok: true,
    state: disconnectedState,
  };
  if (pendingDeferred) {
    pendingDeferred.resolve({
      ok: false,
      state: disconnectedState,
      error: 'Verbindung wurde getrennt.',
    });
  }
  return response;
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

// ============================================================================
// Cloudflare Worker Cloud Sync Orchestration (MV3 Background Service Worker)
// ============================================================================

const DEFAULT_CLOUD_SYNC_CONFIG: CloudSyncConfig = {
  apiBaseUrl: '',
  enabled: false,
};

let cloudSyncInFlight: Promise<BackgroundCloudSyncResponse> | null = null;
let cloudSyncQueued = false;
let cloudAutoSyncTimer: ReturnType<typeof setTimeout> | null = null;
let cloudDisconnectGeneration = 0;

function formatCloudSyncError(err: unknown): string {
  if (err instanceof Error && err.message) {
    return err.message;
  }
  return 'Cloud Sync fehlgeschlagen.';
}

async function loadCloudSyncConfig(): Promise<CloudSyncConfig> {
  const stored = await storageGet<Partial<CloudSyncConfig>>(
    CHROME_STORAGE_KEYS.CLOUD_SYNC_CONFIG
  );
  const apiBaseUrl =
    typeof stored?.apiBaseUrl === 'string' ? normalizeApiBaseUrl(stored.apiBaseUrl) : '';
  const apiToken =
    typeof stored?.apiToken === 'string' && stored.apiToken.trim()
      ? stored.apiToken.trim()
      : undefined;
  const enabled = Boolean(stored?.enabled && apiBaseUrl);
  return {
    apiBaseUrl,
    ...(apiToken ? { apiToken } : {}),
    enabled,
  };
}

async function saveCloudSyncConfigStorage(config: CloudSyncConfig): Promise<void> {
  await storageSet(CHROME_STORAGE_KEYS.CLOUD_SYNC_CONFIG, config);
}

async function loadCloudSyncState(config?: CloudSyncConfig): Promise<CloudSyncState> {
  const resolvedConfig = config ?? (await loadCloudSyncConfig());
  const stored = await storageGet<Partial<CloudSyncState>>(
    CHROME_STORAGE_KEYS.CLOUD_SYNC_STATE
  );
  const merged: CloudSyncState = {
    ...DEFAULT_CLOUD_SYNC_STATE,
    ...(stored && typeof stored === 'object' ? stored : {}),
    apiBaseUrl:
      typeof stored?.apiBaseUrl === 'string' && stored.apiBaseUrl
        ? normalizeApiBaseUrl(stored.apiBaseUrl)
        : resolvedConfig.apiBaseUrl,
  };
  if (merged.status === 'syncing' && !cloudSyncInFlight) {
    merged.status = resolvedConfig.enabled ? 'idle' : 'disconnected';
  }
  if (!resolvedConfig.enabled && merged.status === 'idle') {
    merged.status = 'disconnected';
  }
  return merged;
}

async function saveCloudSyncState(state: CloudSyncState): Promise<void> {
  await storageSet(CHROME_STORAGE_KEYS.CLOUD_SYNC_STATE, state);
}

async function offloadConversationsForCloud(
  config: CloudSyncConfig,
  conversations: Conversation[]
): Promise<Conversation[]> {
  const offloaded: Conversation[] = [];
  for (const conversation of conversations) {
    try {
      const nextConversation = await offloadConversationAttachments({ config, conversation });
      offloaded.push(nextConversation);
    } catch {
      offloaded.push(conversation);
    }
  }
  return offloaded;
}

async function executeCloudSyncInternal(): Promise<BackgroundCloudSyncResponse> {
  const myGeneration = cloudDisconnectGeneration;
  const config = await loadCloudSyncConfig();
  const prevState = await loadCloudSyncState(config);

  if (!config.enabled) {
    return {
      ok: false,
      config,
      state: prevState,
      error: 'Cloud Sync ist nicht verbunden.',
    };
  }

  const syncingState: CloudSyncState = {
    ...prevState,
    status: 'syncing',
    apiBaseUrl: config.apiBaseUrl,
    lastError: undefined,
  };
  await saveCloudSyncState(syncingState);

  try {
    const [convsRes, tombsRes] = await Promise.all([
      storageGetChecked<Conversation[]>(CHROME_STORAGE_KEYS.CONVERSATIONS),
      storageGetChecked<ConversationTombstones>(CHROME_STORAGE_KEYS.CONVERSATION_TOMBSTONES),
    ]);
    if (!convsRes.ok || !tombsRes.ok) {
      throw new Error('Lokaler Erweiterungsspeicher konnte nicht gelesen werden.');
    }
    const localConversations = Array.isArray(convsRes.value) ? convsRes.value : [];
    const localTombstones = normalizeTombstones(tombsRes.value);
    const initialFingerprint = buildDataFingerprint(localConversations, localTombstones);

    const preparedConversations = await offloadConversationsForCloud(config, localConversations);
    const result = await syncWithCloud({
      config,
      localConversations: preparedConversations,
      localTombstones,
    });

    if (cloudDisconnectGeneration !== myGeneration) {
      const currentConfig = await loadCloudSyncConfig();
      const currentState = await loadCloudSyncState(currentConfig);
      return {
        ok: false,
        config: currentConfig,
        state: currentState,
        error: 'Verbindung wurde getrennt.',
      };
    }

    const [latestConvsRes, latestTombsRes] = await Promise.all([
      storageGetChecked<Conversation[]>(CHROME_STORAGE_KEYS.CONVERSATIONS),
      storageGetChecked<ConversationTombstones>(CHROME_STORAGE_KEYS.CONVERSATION_TOMBSTONES),
    ]);
    if (!latestConvsRes.ok || !latestTombsRes.ok) {
      throw new Error('Lokaler Erweiterungsspeicher konnte nicht gelesen werden.');
    }
    const latestConvs = Array.isArray(latestConvsRes.value) ? latestConvsRes.value : [];
    const latestTombs = normalizeTombstones(latestTombsRes.value);

    const beforeFingerprint = buildDataFingerprint(latestConvs, latestTombs);
    let finalConversations = result.conversations;
    let finalTombstones = result.tombstones;

    if (beforeFingerprint !== initialFingerprint) {
      const merged = mergeConcurrentLocalChanges(
        result.conversations,
        result.tombstones,
        latestConvs,
        latestTombs
      );
      finalConversations = merged.conversations;
      finalTombstones = merged.tombstones;
      cloudSyncQueued = true;
    }

    const afterFingerprint = buildDataFingerprint(finalConversations, finalTombstones);
    const localDataChanged =
      beforeFingerprint !== afterFingerprint ||
      result.stats.downloaded > 0 ||
      result.stats.deleted > 0;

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

    const summary: CloudSyncSummary = result.stats;
    const nextState: CloudSyncState = {
      ...prevState,
      status: 'idle',
      apiBaseUrl: config.apiBaseUrl,
      lastSyncedAt: result.syncedAt,
      lastError: undefined,
      pendingChanges: cloudSyncQueued,
    };
    await saveCloudSyncState(nextState);

    return {
      ok: true,
      config,
      state: nextState,
      summary,
    };
  } catch (err) {
    if (cloudDisconnectGeneration !== myGeneration) {
      const currentConfig = await loadCloudSyncConfig();
      const currentState = await loadCloudSyncState(currentConfig);
      return {
        ok: false,
        config: currentConfig,
        state: currentState,
        error: 'Verbindung wurde getrennt.',
      };
    }

    const errorMessage = formatCloudSyncError(err);
    const errorState: CloudSyncState = {
      ...prevState,
      status: 'error',
      apiBaseUrl: config.apiBaseUrl,
      lastError: errorMessage,
    };
    await saveCloudSyncState(errorState);

    return {
      ok: false,
      config,
      state: errorState,
      error: errorMessage,
    };
  }
}

function runCloudSync(): Promise<BackgroundCloudSyncResponse> {
  if (cloudSyncInFlight) {
    cloudSyncQueued = true;
    return cloudSyncInFlight;
  }

  const myGeneration = cloudDisconnectGeneration;
  const promise = executeCloudSyncInternal().finally(() => {
    cloudSyncInFlight = null;
    const shouldFollowUp = cloudSyncQueued && cloudDisconnectGeneration === myGeneration;
    cloudSyncQueued = false;
    if (shouldFollowUp) {
      void runCloudSync();
    }
  });

  cloudSyncInFlight = promise;
  return promise;
}

async function handleCloudSyncSaveConfig(
  rawConfig: CloudSyncConfig
): Promise<BackgroundCloudSyncResponse> {
  const prevConfig = await loadCloudSyncConfig();
  const prevState = await loadCloudSyncState(prevConfig);

  const apiBaseUrl = normalizeApiBaseUrl(
    typeof rawConfig?.apiBaseUrl === 'string' ? rawConfig.apiBaseUrl : ''
  );
  const apiToken =
    typeof rawConfig?.apiToken === 'string' && rawConfig.apiToken.trim()
      ? rawConfig.apiToken.trim()
      : undefined;

  if (!apiBaseUrl) {
    const errorMessage = 'Bitte eine gültige Worker-URL eingeben.';
    const errorState: CloudSyncState = {
      ...prevState,
      status: prevConfig.enabled ? 'error' : 'disconnected',
      apiBaseUrl: prevConfig.apiBaseUrl,
      lastError: errorMessage,
    };
    await saveCloudSyncState(errorState);
    return {
      ok: false,
      config: prevConfig,
      state: errorState,
      error: errorMessage,
    };
  }

  const normalizedConfig: CloudSyncConfig = {
    apiBaseUrl,
    ...(apiToken ? { apiToken } : {}),
    enabled: true,
  };

  try {
    const health = await checkCloudHealth(normalizedConfig);
    if (!health.ok || !health.authenticated) {
      throw new Error(
        !health.ok
          ? 'Cloud-Worker ist nicht erreichbar.'
          : 'Cloud-Authentifizierung fehlgeschlagen.'
      );
    }

    if (cloudAutoSyncTimer !== null) {
      clearTimeout(cloudAutoSyncTimer);
      cloudAutoSyncTimer = null;
    }
    cloudSyncQueued = false;

    const connectedState: CloudSyncState = {
      status: 'idle',
      apiBaseUrl: normalizedConfig.apiBaseUrl,
      authMethod: health.authMethod,
      userEmail: health.userEmail,
      lastSyncedAt: prevState.lastSyncedAt,
      migratedAt: prevState.migratedAt,
      lastError: undefined,
      pendingChanges: false,
    };
    await saveCloudSyncConfigStorage(normalizedConfig);
    await saveCloudSyncState(connectedState);

    return await runCloudSync();
  } catch (err) {
    const errorMessage = formatCloudSyncError(err);
    const errorState: CloudSyncState = {
      ...prevState,
      status: prevConfig.enabled ? 'error' : 'disconnected',
      apiBaseUrl: normalizedConfig.apiBaseUrl,
      lastError: errorMessage,
    };
    await saveCloudSyncState(errorState);
    return {
      ok: false,
      config: prevConfig,
      state: errorState,
      error: errorMessage,
    };
  }
}

async function handleCloudSyncDisconnect(): Promise<BackgroundCloudSyncResponse> {
  cloudDisconnectGeneration += 1;
  if (cloudAutoSyncTimer !== null) {
    clearTimeout(cloudAutoSyncTimer);
    cloudAutoSyncTimer = null;
  }
  cloudSyncQueued = false;

  const prevConfig = await loadCloudSyncConfig();
  const nextConfig: CloudSyncConfig = {
    ...prevConfig,
    enabled: false,
  };
  await saveCloudSyncConfigStorage(nextConfig);

  const disconnectedState: CloudSyncState = {
    status: 'disconnected',
    apiBaseUrl: nextConfig.apiBaseUrl,
  };
  await saveCloudSyncState(disconnectedState);

  return {
    ok: true,
    config: nextConfig,
    state: disconnectedState,
  };
}

async function handleCloudSyncMigrate(): Promise<BackgroundCloudSyncResponse> {
  const myGeneration = cloudDisconnectGeneration;
  const config = await loadCloudSyncConfig();
  const prevState = await loadCloudSyncState(config);

  if (!config.enabled) {
    return {
      ok: false,
      config,
      state: prevState,
      result: null,
      error: 'Cloud Sync ist nicht verbunden.',
    };
  }

  const syncingState: CloudSyncState = {
    ...prevState,
    status: 'syncing',
    apiBaseUrl: config.apiBaseUrl,
    lastError: undefined,
  };
  await saveCloudSyncState(syncingState);

  try {
    const [convsRes, tombsRes] = await Promise.all([
      storageGetChecked<Conversation[]>(CHROME_STORAGE_KEYS.CONVERSATIONS),
      storageGetChecked<ConversationTombstones>(CHROME_STORAGE_KEYS.CONVERSATION_TOMBSTONES),
    ]);
    if (!convsRes.ok || !tombsRes.ok) {
      throw new Error('Lokaler Erweiterungsspeicher konnte nicht gelesen werden.');
    }
    const localConversations = Array.isArray(convsRes.value) ? convsRes.value : [];
    const localTombstones = normalizeTombstones(tombsRes.value);

    const preparedConversations = await offloadConversationsForCloud(config, localConversations);
    const importResult: CloudImportResult = await importToCloud({
      config,
      conversations: preparedConversations,
      tombstones: localTombstones,
    });

    if (cloudDisconnectGeneration !== myGeneration) {
      const currentConfig = await loadCloudSyncConfig();
      const currentState = await loadCloudSyncState(currentConfig);
      return {
        ok: false,
        config: currentConfig,
        state: currentState,
        result: null,
        error: 'Verbindung wurde getrennt.',
      };
    }

    const nextState: CloudSyncState = {
      ...prevState,
      status: 'idle',
      apiBaseUrl: config.apiBaseUrl,
      migratedAt: importResult.syncedAt,
      lastSyncedAt: importResult.syncedAt,
      lastError: undefined,
      pendingChanges: false,
    };
    await saveCloudSyncState(nextState);

    return {
      ok: true,
      config,
      state: nextState,
      result: importResult,
    };
  } catch (err) {
    if (cloudDisconnectGeneration !== myGeneration) {
      const currentConfig = await loadCloudSyncConfig();
      const currentState = await loadCloudSyncState(currentConfig);
      return {
        ok: false,
        config: currentConfig,
        state: currentState,
        result: null,
        error: 'Verbindung wurde getrennt.',
      };
    }

    const errorMessage = formatCloudSyncError(err);
    const errorState: CloudSyncState = {
      ...prevState,
      status: 'error',
      apiBaseUrl: config.apiBaseUrl,
      lastError: errorMessage,
    };
    await saveCloudSyncState(errorState);

    return {
      ok: false,
      config,
      state: errorState,
      result: null,
      error: errorMessage,
    };
  }
}

function scheduleAutoCloudSync(): void {
  if (cloudAutoSyncTimer !== null) {
    clearTimeout(cloudAutoSyncTimer);
  }
  cloudAutoSyncTimer = setTimeout(() => {
    cloudAutoSyncTimer = null;
    void loadCloudSyncConfig().then((config) => {
      if (!config.enabled) return;
      void runCloudSync();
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

  // If a sync is already in flight, queue a follow-up instead of racing on state writes
  if (syncInFlight) {
    queuedSyncOptions = mergeQueuedSyncOptions(queuedSyncOptions, { interactive: false });
  }
  if (cloudSyncInFlight) {
    cloudSyncQueued = true;
  }

  void (async () => {
    const [driveState, cloudConfig] = await Promise.all([
      loadSyncState(),
      loadCloudSyncConfig(),
    ]);
    const driveConnected = driveState.status !== 'disconnected';
    const cloudConnected = cloudConfig.enabled;
    if (!driveConnected && !cloudConnected) return;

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

    // Re-check after awaits so we never clobber sync state written by a concurrent sync
    if (isApplyingRemoteWrite) return;

    if (driveConnected) {
      if (syncInFlight) {
        queuedSyncOptions = mergeQueuedSyncOptions(queuedSyncOptions, { interactive: false });
      } else {
        const freshState = await loadSyncState();
        if (freshState.status !== 'disconnected' && !syncInFlight) {
          if (!freshState.pendingChanges) {
            const pendingState: DriveSyncState = { ...freshState, pendingChanges: true };
            await saveSyncState(pendingState);
            broadcastDriveSyncUpdate({ state: pendingState });
          }

          // Do not loop failing non-interactive auto-syncs when auth requires user interaction;
          // keep pendingChanges: true so the next manual sync or reconnect flushes local edits.
          if (!(freshState.status === 'error' && isAuthInteractionError(freshState.lastError))) {
            scheduleAutoDriveSync();
          }
        }
      }
    }

    if (cloudConnected) {
      if (cloudSyncInFlight) {
        cloudSyncQueued = true;
      } else {
        const freshCloudConfig = await loadCloudSyncConfig();
        if (freshCloudConfig.enabled && !cloudSyncInFlight) {
          const freshCloudState = await loadCloudSyncState(freshCloudConfig);
          if (!freshCloudState.pendingChanges) {
            await saveCloudSyncState({ ...freshCloudState, pendingChanges: true });
          }
          scheduleAutoCloudSync();
        }
      }
    }
  })();
});

chromeApi?.action?.onClicked?.addListener((tab) => {
  const url = tab.url ?? '';
  let isGeminiTab = false;
  try {
    isGeminiTab = Boolean(url) && new URL(url).origin === 'https://gemini.google.com';
  } catch {
    isGeminiTab = false;
  }
  if (tab.id !== undefined && isGeminiTab) {
    try {
      const toggleMsg: BackgroundToggleOverlayMessage = { type: 'FOLIO_TOGGLE_OVERLAY' };
      chromeApi.tabs?.sendMessage?.(tab.id, toggleMsg, { frameId: 0 }, () => {
        try {
          void chromeApi?.runtime?.lastError;
        } catch {
          // Ignore
        }
      });
    } catch {
      // Ignore stale tab
    }
  } else {
    try {
      chromeApi.tabs?.create?.({ url: 'https://gemini.google.com/app' });
    } catch {
      // Ignore
    }
  }
});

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

  // Never capture frames nested inside Folio's own chrome-extension:// overlay or sandboxed cards
  try {
    const ancestors = window.location.ancestorOrigins;
    if (ancestors && ancestors.length > 0) {
      for (let i = 0; i < ancestors.length; i++) {
        if (/^chrome-extension:/i.test(ancestors[i])) {
          return null;
        }
      }
    }
  } catch {
    // Ignore
  }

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
      if (parsed.protocol === 'https:' && /\.usercontent\.goog$/i.test(parsed.hostname)) {
        scfOrigin = parsed.origin.toLowerCase();
      }
    }
  } catch {
    // Ignore and try referrer / ancestorOrigins fallback below
  }
  if (!scfOrigin) {
    try {
      const ref = (document.referrer ?? '').trim();
      if (ref) {
        const refParsed = new URL(ref);
        if (refParsed.protocol === 'https:' && /\.usercontent\.goog$/i.test(refParsed.hostname)) {
          scfOrigin = refParsed.origin.toLowerCase();
        }
      }
    } catch {
      // Ignore
    }
  }
  const hrefLower = (window.location.href || '').toLowerCase();
  const isVirtualDocUrl =
    hrefLower === 'about:srcdoc' ||
    hrefLower === 'about:blank' ||
    hrefLower.startsWith('blob:') ||
    hrefLower.startsWith('data:');
  if (!scfOrigin && isVirtualDocUrl) {
    let isGeminiContext = false;
    try {
      const ancestors = window.location.ancestorOrigins;
      if (ancestors && ancestors.length > 0) {
        for (let i = 0; i < ancestors.length; i++) {
          const orig = ancestors[i];
          if (/^https:\/\/[^/]+\.usercontent\.goog$/i.test(orig)) {
            scfOrigin = orig.toLowerCase();
            break;
          }
          if (/^https:\/\/gemini\.google\.com$/i.test(orig)) {
            isGeminiContext = true;
          }
        }
      }
    } catch {
      // Ignore
    }
    if (!scfOrigin && !isGeminiContext) {
      try {
        const ref = (document.referrer ?? '').trim();
        if (ref && new URL(ref).origin === 'https://gemini.google.com') {
          isGeminiContext = true;
        }
      } catch {
        // Ignore
      }
    }
    if (!scfOrigin && isGeminiContext) {
      const slug = (document.title || '')
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 48);
      scfOrigin = `srcdoc:${slug || 'gemini-preview'}`;
    }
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
      const relayMsg: BackgroundScfHtmlCapturedMessage = {
        type: 'FOLIO_SCF_HTML_CAPTURED',
        scfOrigin: captured.scfOrigin,
        frameUrl: captured.frameUrl,
        html: captured.html,
        title: captured.title,
        source: captured.source,
      };
      try {
        chromeApi?.tabs?.sendMessage?.(tabId, relayMsg, { frameId: 0 }, () => {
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
        | Partial<BackgroundFetchMediaRequest>
        | Partial<BackgroundRequestScfCaptureMessage>
        | BackgroundScfHtmlCapturedMessage
        | BackgroundDriveSyncRequest
        | BackgroundCloudSyncRequest
      )
    | null;

  if (!msg || typeof msg !== 'object') return undefined;

  const safeRespond = (payload: unknown) => {
    try {
      sendResponse(payload);
    } catch {
      // Tab or message channel closed before async response finished
    }
  };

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
          } satisfies BackgroundScfHtmlCapturedMessage,
          { frameId: 0 },
          () => {
            void chromeApi?.runtime?.lastError;
          }
        );
      } catch {
        // Ignore if top frame content script is not mounted
      }
    }
    safeRespond({ ok: true });
    return false;
  }

  if (msg.type === 'FOLIO_REQUEST_SCF_CAPTURE') {
    const tabId = (sender as { tab?: { id?: number } } | undefined)?.tab?.id;
    if (typeof tabId !== 'number') {
      safeRespond({ ok: false, capturedCount: 0 });
      return false;
    }
    void requestScfCaptureForTab(tabId)
      .then((capturedCount) => safeRespond({ ok: true, capturedCount }))
      .catch(() => safeRespond({ ok: false, capturedCount: 0 }));
    return true;
  }

  if (msg.type === 'FOLIO_FETCH_MEDIA' && typeof msg.url === 'string') {
    void fetchMediaAsDataUrl(msg.url)
      .then((result) => safeRespond(result))
      .catch((err) =>
        safeRespond({
          ok: false,
          error: err instanceof Error ? err.message : 'Medienabruf fehlgeschlagen',
        })
      );
    return true; // Keep message channel open for async response
  }

  if (msg.type === 'DRIVE_SYNC_GET_STATUS') {
    void loadSyncState()
      .then((state) => safeRespond({ ok: true, state } satisfies BackgroundDriveSyncResponse))
      .catch((err) =>
        safeRespond({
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
      .then((res) => safeRespond(res))
      .catch((err) =>
        safeRespond({
          ok: false,
          state: { ...DEFAULT_DRIVE_SYNC_STATE, lastError: formatSyncError(err) },
          error: formatSyncError(err),
        } satisfies BackgroundDriveSyncResponse)
      );
    return true;
  }

  if (msg.type === 'DRIVE_SYNC_DISCONNECT') {
    void handleDriveSyncDisconnect()
      .then((res) => safeRespond(res))
      .catch((err) =>
        safeRespond({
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
      .then((res) => safeRespond(res))
      .catch((err) =>
        safeRespond({
          ok: false,
          state: { status: 'error', lastError: formatSyncError(err) },
          error: formatSyncError(err),
        } satisfies BackgroundDriveSyncResponse)
      );
    return true;
  }

  if (msg.type === 'CLOUD_SYNC_GET_STATUS') {
    void (async () => {
      const config = await loadCloudSyncConfig();
      const state = await loadCloudSyncState(config);
      return { ok: true, config, state } satisfies BackgroundCloudSyncResponse;
    })()
      .then((res) => safeRespond(res))
      .catch((err) =>
        safeRespond({
          ok: false,
          config: DEFAULT_CLOUD_SYNC_CONFIG,
          state: {
            ...DEFAULT_CLOUD_SYNC_STATE,
            status: 'error',
            lastError: formatCloudSyncError(err),
          },
          error: formatCloudSyncError(err),
        } satisfies BackgroundCloudSyncResponse)
      );
    return true;
  }

  if (msg.type === 'CLOUD_SYNC_SAVE_CONFIG') {
    void handleCloudSyncSaveConfig(msg.config)
      .then((res) => safeRespond(res))
      .catch((err) =>
        safeRespond({
          ok: false,
          config: DEFAULT_CLOUD_SYNC_CONFIG,
          state: {
            ...DEFAULT_CLOUD_SYNC_STATE,
            status: 'error',
            lastError: formatCloudSyncError(err),
          },
          error: formatCloudSyncError(err),
        } satisfies BackgroundCloudSyncResponse)
      );
    return true;
  }

  if (msg.type === 'CLOUD_SYNC_DISCONNECT') {
    void handleCloudSyncDisconnect()
      .then((res) => safeRespond(res))
      .catch((err) =>
        safeRespond({
          ok: false,
          config: DEFAULT_CLOUD_SYNC_CONFIG,
          state: {
            ...DEFAULT_CLOUD_SYNC_STATE,
            status: 'error',
            lastError: formatCloudSyncError(err),
          },
          error: formatCloudSyncError(err),
        } satisfies BackgroundCloudSyncResponse)
      );
    return true;
  }

  if (msg.type === 'CLOUD_SYNC_NOW') {
    void runCloudSync()
      .then((res) => safeRespond(res))
      .catch((err) =>
        safeRespond({
          ok: false,
          config: DEFAULT_CLOUD_SYNC_CONFIG,
          state: {
            ...DEFAULT_CLOUD_SYNC_STATE,
            status: 'error',
            lastError: formatCloudSyncError(err),
          },
          error: formatCloudSyncError(err),
        } satisfies BackgroundCloudSyncResponse)
      );
    return true;
  }

  if (msg.type === 'CLOUD_SYNC_MIGRATE') {
    void handleCloudSyncMigrate()
      .then((res) => safeRespond(res))
      .catch((err) =>
        safeRespond({
          ok: false,
          config: DEFAULT_CLOUD_SYNC_CONFIG,
          state: {
            ...DEFAULT_CLOUD_SYNC_STATE,
            status: 'error',
            lastError: formatCloudSyncError(err),
          },
          result: null,
          error: formatCloudSyncError(err),
        } satisfies BackgroundCloudSyncResponse)
      );
    return true;
  }

  return undefined;
});

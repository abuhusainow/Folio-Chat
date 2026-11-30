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
  type DriveSyncStatusResponse,
  type DriveSyncSummary,
} from '../types/sync';
import { getChromeApi, getDriveRedirectUrl } from './chromeApi';
import {
  deleteCachedMedia,
  getCachedMedia,
  setCachedMedia,
} from '../utils/mediaCache';
import {
  CHROME_STORAGE_KEYS,
  type BackgroundCloudSyncRequest,
  type BackgroundCloudSyncResponse,
  type BackgroundDriveSyncRequest,
  type BackgroundDriveSyncResponse,
  type ContentToFolioMessage,
  type EditGeminiPromptPayload,
  type FolioToContentMessage,
  type GeminiResponseAction,
  type PortalClipRect,
  type PortalViewportRect,
  type RegenerateGeminiResponsePayload,
  type SendPromptToGeminiPayload,
} from './types';

/**
 * Returns true when Folio Chat is running inside the Chrome Extension
 * (embedded as the Gemini overlay iframe).
 */
export function isExtensionMode(): boolean {
  if (typeof window === 'undefined') return false;
  const params = new URLSearchParams(window.location.search);
  if (params.get('extension') === '1') return true;
  if (window.location.protocol === 'chrome-extension:') return true;
  try {
    return Boolean(getChromeApi()?.runtime?.id && window.parent !== window);
  } catch {
    return false;
  }
}

function isTrustedContentMessageEvent(event: MessageEvent): boolean {
  if (typeof window === 'undefined') return false;
  if (window.parent === window || event.source !== window.parent) return false;
  if (window.location.protocol === 'chrome-extension:') {
    return event.origin === 'https://gemini.google.com';
  }
  return true;
}

/**
 * Sends a typed message from the Folio Chat iframe up to the Gemini content script.
 */
export function postToGeminiContent(message: FolioToContentMessage): void {
  if (typeof window === 'undefined' || window.parent === window) return;
  try {
    window.parent.postMessage(message, 'https://gemini.google.com');
  } catch {
    // Fallback if parent origin differs during local preview
    window.parent.postMessage(message, '*');
  }
}

export function subscribeToGeminiContent(
  handler: (msg: ContentToFolioMessage) => void
): () => void {
  if (typeof window === 'undefined') return () => {};

  const listener = (event: MessageEvent) => {
    if (!isTrustedContentMessageEvent(event)) return;
    const data = event.data as Partial<ContentToFolioMessage> | null;
    if (!data || typeof data !== 'object' || data.source !== 'folio-content') {
      return;
    }
    handler(data as ContentToFolioMessage);
  };

  window.addEventListener('message', listener);
  return () => window.removeEventListener('message', listener);
}

export function requestCloseFolioOverlay(): void {
  postToGeminiContent({ source: 'folio-ui', type: 'FOLIO_CLOSE_OVERLAY' });
}

export function requestGeminiSync(): void {
  postToGeminiContent({ source: 'folio-ui', type: 'FOLIO_REQUEST_SYNC' });
}

export function notifyFolioReady(): void {
  postToGeminiContent({ source: 'folio-ui', type: 'FOLIO_READY' });
}

export function sendPromptThroughGemini(payload: SendPromptToGeminiPayload): void {
  postToGeminiContent({
    source: 'folio-ui',
    type: 'FOLIO_SEND_PROMPT',
    payload,
  });
}

export function regenerateGeminiResponseNative(payload: RegenerateGeminiResponsePayload): void {
  postToGeminiContent({
    source: 'folio-ui',
    type: 'FOLIO_REGENERATE_RESPONSE',
    payload,
  });
}

export function editGeminiPromptNative(payload: EditGeminiPromptPayload): void {
  postToGeminiContent({
    source: 'folio-ui',
    type: 'FOLIO_EDIT_PROMPT',
    payload,
  });
}

export function stopGeminiGeneration(requestId?: string): void {
  postToGeminiContent({
    source: 'folio-ui',
    type: 'FOLIO_STOP_GENERATION',
    requestId,
  });
}

export function openGeminiChatInNativeUI(chatId: string, closeOverlay = true): void {
  postToGeminiContent({
    source: 'folio-ui',
    type: 'FOLIO_OPEN_GEMINI_CHAT',
    chatId,
    closeOverlay,
  });
}

export function startNewGeminiChatNative(): void {
  postToGeminiContent({
    source: 'folio-ui',
    type: 'FOLIO_NEW_GEMINI_CHAT',
  });
}

export function renameGeminiChatNative(chatId: string, newTitle: string): void {
  if (!chatId || !newTitle.trim()) return;
  postToGeminiContent({
    source: 'folio-ui',
    type: 'FOLIO_RENAME_GEMINI_CHAT',
    chatId,
    newTitle: newTitle.trim(),
  });
}

export function pinGeminiChatNative(chatId: string): void {
  if (!chatId) return;
  postToGeminiContent({
    source: 'folio-ui',
    type: 'FOLIO_PIN_GEMINI_CHAT',
    chatId,
  });
}

export function requestGeminiUiState(): void {
  postToGeminiContent({
    source: 'folio-ui',
    type: 'FOLIO_REQUEST_UI_STATE',
  });
}

export function requestGeminiToolsDiscovery(): void {
  postToGeminiContent({
    source: 'folio-ui',
    type: 'FOLIO_REQUEST_TOOLS',
  });
}

export function selectGeminiModelNative(modelLabel: string): void {
  if (!modelLabel.trim()) return;
  postToGeminiContent({
    source: 'folio-ui',
    type: 'FOLIO_SELECT_MODEL',
    modelLabel: modelLabel.trim(),
  });
}

export function selectGeminiThinkingLevelNative(thinkingLevelLabel: string): void {
  if (!thinkingLevelLabel.trim()) return;
  postToGeminiContent({
    source: 'folio-ui',
    type: 'FOLIO_SELECT_THINKING_LEVEL',
    thinkingLevelLabel: thinkingLevelLabel.trim(),
  });
}

export function toggleGeminiToolNative(toolLabel: string): void {
  if (!toolLabel.trim()) return;
  postToGeminiContent({
    source: 'folio-ui',
    type: 'FOLIO_TOGGLE_TOOL',
    toolLabel: toolLabel.trim(),
  });
}

export function toggleGeminiTtsNative(
  targetGeminiChatId: string | null,
  modelTurnIndex: number,
  nodeId: string
): void {
  postToGeminiContent({
    source: 'folio-ui',
    type: 'FOLIO_TOGGLE_TTS',
    targetGeminiChatId,
    modelTurnIndex,
    nodeId,
  });
}

export function triggerGeminiResponseActionNative(
  targetGeminiChatId: string | null,
  modelTurnIndex: number,
  action: GeminiResponseAction
): void {
  postToGeminiContent({
    source: 'folio-ui',
    type: 'FOLIO_RESPONSE_ACTION',
    targetGeminiChatId,
    modelTurnIndex,
    action,
  });
}

export function requestHydrateCanvasApp(options?: {
  targetGeminiChatId?: string | null;
  title?: string;
}): void {
  postToGeminiContent({
    source: 'folio-ui',
    type: 'FOLIO_HYDRATE_CANVAS',
    targetGeminiChatId: options?.targetGeminiChatId ?? null,
    title: options?.title,
  });
}

export function deleteGeminiChatsInBackground(chatIds: string[]): void {
  const unique = Array.from(new Set(chatIds.filter(Boolean)));
  if (unique.length === 0) return;
  postToGeminiContent({
    source: 'folio-ui',
    type: 'FOLIO_DELETE_GEMINI_CHATS',
    chatIds: unique,
  });
}

export function toggleGeminiDictationBridge(active: boolean): void {
  postToGeminiContent({
    source: 'folio-ui',
    type: 'FOLIO_TOGGLE_DICTATION',
    active,
  });
}

export function sendGeminiFeedbackNative(
  targetGeminiChatId: string | null,
  modelTurnIndex: number,
  feedback: 'good' | 'bad'
): void {
  postToGeminiContent({
    source: 'folio-ui',
    type: 'FOLIO_FEEDBACK_RESPONSE',
    targetGeminiChatId,
    modelTurnIndex,
    feedback,
  });
}

export function syncNativePortalFrame(payload: {
  portalId: string;
  frameUrl: string;
  title: string;
  rect: PortalViewportRect | null;
  clipRect?: PortalClipRect | null;
  fullscreen?: boolean;
  reloadKey?: number;
}): void {
  postToGeminiContent({
    source: 'folio-ui',
    type: 'FOLIO_PORTAL_SYNC',
    ...payload,
  });
}

export function removeNativePortalFrame(portalId: string): void {
  postToGeminiContent({
    source: 'folio-ui',
    type: 'FOLIO_PORTAL_REMOVE',
    portalId,
  });
}

interface MediaCacheEntry {
  dataUrl: string;
  mimeType: string;
}

const mediaDataCache = new Map<string, MediaCacheEntry>();
const inflightMediaRequests = new Map<string, Promise<MediaCacheEntry | null>>();

/**
 * Fetches authenticated Gemini/Google media (`blob:` from `gemini.google.com` or
 * cookie-gated `googleusercontent.com` / `google.com` AI images, GIFs, uploaded previews,
 * Veo videos, audio) via:
 *   1. In-memory cache
 *   2. Persistent IndexedDB cache (`folio-media-cache-v1`) so expiring signed URLs stay visible days later
 *   3. Content script + MV3 background service worker fetch (which also populates both caches)
 */
export function fetchMediaViaExtension(
  url: string,
  options?: { forceRefresh?: boolean; targetGeminiChatId?: string | null }
): Promise<MediaCacheEntry | null> {
  if (typeof window === 'undefined' || !url || url.startsWith('data:')) {
    return Promise.resolve(null);
  }
  const forceRefresh = Boolean(options?.forceRefresh);
  if (forceRefresh) {
    mediaDataCache.delete(url);
    void deleteCachedMedia(url);
  } else {
    const cached = mediaDataCache.get(url);
    if (cached) return Promise.resolve(cached);
  }

  const existingPromise = inflightMediaRequests.get(url);
  if (existingPromise && !forceRefresh) return existingPromise;

  const rememberInMemory = (entry: MediaCacheEntry) => {
    if (mediaDataCache.size >= 80) {
      const firstKey = mediaDataCache.keys().next().value;
      if (firstKey) mediaDataCache.delete(firstKey);
    }
    mediaDataCache.set(url, entry);
  };

  const promise = (async (): Promise<MediaCacheEntry | null> => {
    // 2. Check persistent IndexedDB cache before hitting the network / expired signed URL
    if (!forceRefresh) {
      const persisted = await getCachedMedia(url);
      if (persisted?.dataUrl) {
        rememberInMemory(persisted);
        return persisted;
      }
    }

    // 3. Fetch via content script + MV3 background service worker
    if (window.parent === window) {
      // Standalone extension tab (no Gemini content.ts parent): route http(s) directly to background SW
      if (!/^https?:\/\//i.test(url)) {
        return null;
      }
      let sendMessage: ((message: unknown, callback?: (response: unknown) => void) => void) | undefined;
      let runtimeObj: NonNullable<ReturnType<typeof getChromeApi>>['runtime'];
      try {
        runtimeObj = getChromeApi()?.runtime;
        sendMessage = runtimeObj?.sendMessage;
      } catch {
        return null;
      }
      if (!sendMessage || !runtimeObj) {
        return null;
      }
      return new Promise<MediaCacheEntry | null>((resolve) => {
        let settled = false;
        const finishDirect = (entry: MediaCacheEntry | null) => {
          if (settled) return;
          settled = true;
          window.clearTimeout(timeoutId);
          if (entry) {
            rememberInMemory(entry);
            void setCachedMedia(url, entry);
          }
          resolve(entry);
        };
        const timeoutId = window.setTimeout(() => finishDirect(null), 15_000);
        try {
          sendMessage!.call(runtimeObj, { type: 'FOLIO_FETCH_MEDIA', url }, (rawResp: unknown) => {
            try {
              if (getChromeApi()?.runtime?.lastError) {
                finishDirect(null);
                return;
              }
            } catch {
              finishDirect(null);
              return;
            }
            const resp = rawResp as
              | { ok?: boolean; dataUrl?: string; mimeType?: string }
              | undefined;
            if (resp?.ok && resp.dataUrl) {
              finishDirect({
                dataUrl: resp.dataUrl,
                mimeType: resp.mimeType || 'application/octet-stream',
              });
            } else {
              finishDirect(null);
            }
          });
        } catch {
          finishDirect(null);
        }
      });
    }

    return new Promise<MediaCacheEntry | null>((resolve) => {
      const requestId = `media_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
      let settled = false;

      const cleanup = () => {
        window.removeEventListener('message', onMessage);
        window.clearTimeout(timeoutId);
      };

      const finish = (entry: MediaCacheEntry | null) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (entry) {
          rememberInMemory(entry);
          // Persist permanently in IndexedDB so expiring Google signed URLs survive browser restarts & days later
          void setCachedMedia(url, entry);
        }
        resolve(entry);
      };

      const onMessage = (event: MessageEvent) => {
        if (!isTrustedContentMessageEvent(event)) return;
        const data = event.data as Partial<ContentToFolioMessage> | null;
        if (
          !data ||
          data.source !== 'folio-content' ||
          data.type !== 'GEMINI_MEDIA_RESULT' ||
          data.requestId !== requestId
        ) {
          return;
        }
        if (data.dataUrl) {
          finish({
            dataUrl: data.dataUrl,
            mimeType: data.mimeType || 'application/octet-stream',
          });
        } else {
          finish(null);
        }
      };

      const timeoutId = window.setTimeout(() => finish(null), 15_000);
      window.addEventListener('message', onMessage);

      postToGeminiContent({
        source: 'folio-ui',
        type: 'FOLIO_FETCH_MEDIA',
        requestId,
        url,
        targetGeminiChatId: options?.targetGeminiChatId ?? null,
        forceRefresh,
      });
    });
  })().finally(() => {
    if (inflightMediaRequests.get(url) === promise) {
      inflightMediaRequests.delete(url);
    }
  });

  inflightMediaRequests.set(url, promise);
  return promise;
}

// ============================================================================
// Google Drive appDataFolder Sync Bridge
// ============================================================================

export interface DriveSyncUpdateEvent {
  state: DriveSyncState;
  result?: DriveSyncSummary;
  conversations?: Conversation[];
  tombstones?: ConversationTombstones;
}

export function getExtensionRedirectUrl(): string | undefined {
  return getDriveRedirectUrl();
}

function sendDriveSyncRequest(
  request: BackgroundDriveSyncRequest,
  timeoutMs: number
): Promise<DriveSyncStatusResponse> {
  if (typeof window === 'undefined' || !isExtensionMode()) {
    return Promise.resolve({ state: DEFAULT_DRIVE_SYNC_STATE });
  }

  // Direct extension-page fallback (e.g. if opened in its own chrome-extension:// tab)
  let directRuntime: NonNullable<ReturnType<typeof getChromeApi>>['runtime'];
  let directSendMessage:
    | ((message: unknown, callback?: (response: unknown) => void) => void)
    | undefined;
  try {
    directRuntime = getChromeApi()?.runtime;
    directSendMessage = directRuntime?.sendMessage;
  } catch {
    directRuntime = undefined;
    directSendMessage = undefined;
  }

  if (window.parent === window && directRuntime && directSendMessage) {
    return new Promise((resolve) => {
      let settled = false;
      const finishDirect = (response: DriveSyncStatusResponse) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timeoutId);
        resolve(response);
      };

      const timeoutId = window.setTimeout(() => {
        finishDirect({
          state: {
            ...DEFAULT_DRIVE_SYNC_STATE,
            status: 'error',
            lastError: 'Zeitüberschreitung bei der Google Drive Synchronisierung.',
          },
        });
      }, timeoutMs);

      try {
        directSendMessage!.call(directRuntime, request, (rawResp: unknown) => {
          let lastErr: string | undefined;
          try {
            const errObj = getChromeApi()?.runtime?.lastError;
            if (errObj) {
              lastErr = errObj.message || 'Unbekannter Chrome-Fehler';
            }
          } catch {
            lastErr = 'Extension context invalidated';
          }
          const resp = rawResp as BackgroundDriveSyncResponse | undefined;
          if (lastErr || !resp?.state) {
            finishDirect({
              state: {
                ...DEFAULT_DRIVE_SYNC_STATE,
                status: 'error',
                lastError:
                  lastErr ||
                  resp?.error ||
                  'Google Drive Sync konnte nicht erreicht werden.',
              },
            });
            return;
          }
          finishDirect({ state: resp.state, result: resp.result });
        });
      } catch (err) {
        finishDirect({
          state: {
            ...DEFAULT_DRIVE_SYNC_STATE,
            status: 'error',
            lastError:
              err instanceof Error ? err.message : 'Google Drive Sync fehlgeschlagen.',
          },
        });
      }
    });
  }

  return new Promise((resolve) => {
    const requestId = `drive_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
    let settled = false;

    const cleanup = () => {
      window.removeEventListener('message', onMessage);
      window.clearTimeout(timeoutId);
    };

    const finish = (response: DriveSyncStatusResponse) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(response);
    };

    const onMessage = (event: MessageEvent) => {
      if (!isTrustedContentMessageEvent(event)) return;
      const data = event.data as Partial<ContentToFolioMessage> | null;
      if (
        !data ||
        data.source !== 'folio-content' ||
        data.type !== 'DRIVE_SYNC_STATE_UPDATED' ||
        data.requestId !== requestId ||
        !data.state
      ) {
        return;
      }
      finish({ state: data.state, result: data.result });
    };

    const timeoutId = window.setTimeout(() => {
      finish({
        state: {
          ...DEFAULT_DRIVE_SYNC_STATE,
          status: 'error',
          lastError: 'Zeitüberschreitung bei der Google Drive Synchronisierung.',
        },
      });
    }, timeoutMs);

    window.addEventListener('message', onMessage);

    switch (request.type) {
      case 'DRIVE_SYNC_CONNECT':
        postToGeminiContent({
          source: 'folio-ui',
          type: 'DRIVE_SYNC_CONNECT',
          requestId,
          customClientId: request.customClientId,
        });
        break;
      case 'DRIVE_SYNC_DISCONNECT':
        postToGeminiContent({
          source: 'folio-ui',
          type: 'DRIVE_SYNC_DISCONNECT',
          requestId,
        });
        break;
      case 'DRIVE_SYNC_NOW':
        postToGeminiContent({
          source: 'folio-ui',
          type: 'DRIVE_SYNC_NOW',
          requestId,
          interactive: request.interactive,
        });
        break;
      case 'DRIVE_SYNC_GET_STATUS':
        postToGeminiContent({
          source: 'folio-ui',
          type: 'DRIVE_SYNC_GET_STATUS',
          requestId,
        });
        break;
    }
  });
}

export function connectGoogleDriveSync(
  customClientId?: string
): Promise<DriveSyncStatusResponse> {
  return sendDriveSyncRequest(
    {
      type: 'DRIVE_SYNC_CONNECT',
      customClientId: customClientId?.trim() || undefined,
    },
    120_000
  );
}

export function disconnectGoogleDriveSync(): Promise<DriveSyncStatusResponse> {
  return sendDriveSyncRequest({ type: 'DRIVE_SYNC_DISCONNECT' }, 15_000);
}

export function triggerGoogleDriveSync(options?: {
  interactive?: boolean;
}): Promise<DriveSyncStatusResponse> {
  return sendDriveSyncRequest(
    {
      type: 'DRIVE_SYNC_NOW',
      interactive: options?.interactive,
    },
    options?.interactive ? 120_000 : 45_000
  );
}

export function getGoogleDriveSyncStatus(): Promise<DriveSyncStatusResponse> {
  return sendDriveSyncRequest({ type: 'DRIVE_SYNC_GET_STATUS' }, 15_000);
}

export function subscribeToDriveSyncUpdates(
  handler: (update: DriveSyncUpdateEvent) => void
): () => void {
  if (typeof window === 'undefined') return () => {};

  const messageListener = (event: MessageEvent) => {
    if (!isTrustedContentMessageEvent(event)) return;
    const data = event.data as Partial<ContentToFolioMessage> | null;
    if (
      !data ||
      typeof data !== 'object' ||
      data.source !== 'folio-content' ||
      data.type !== 'DRIVE_SYNC_STATE_UPDATED' ||
      !data.state
    ) {
      return;
    }
    handler({
      state: data.state,
      result: data.result,
      conversations: data.conversations,
      tombstones: data.tombstones,
    });
  };

  window.addEventListener('message', messageListener);

  // If opened directly in a standalone extension tab (no content.ts parent), mirror storage changes
  let storageListener:
    | ((
        changes: Record<string, { oldValue?: unknown; newValue?: unknown }>,
        areaName: string
      ) => void)
    | null = null;
  if (window.parent === window) {
    storageListener = (changes, areaName) => {
      if (areaName !== 'local') return;
      const stateChange = changes[CHROME_STORAGE_KEYS.DRIVE_SYNC_STATE];
      if (stateChange?.newValue && typeof stateChange.newValue === 'object') {
        handler({ state: stateChange.newValue as DriveSyncState });
      }
    };
    try {
      getChromeApi()?.storage?.onChanged?.addListener(storageListener);
    } catch {
      storageListener = null;
    }
  }

  return () => {
    window.removeEventListener('message', messageListener);
    if (storageListener) {
      try {
        getChromeApi()?.storage?.onChanged?.removeListener?.(storageListener);
      } catch {
        // Ignore invalidated extension context
      }
      storageListener = null;
    }
  };
}

// ============================================================================
// Cloudflare Worker Cloud Sync Bridge
// ============================================================================

const DEFAULT_CLOUD_SYNC_CONFIG: CloudSyncConfig = {
  apiBaseUrl: '',
  enabled: false,
};

function sendCloudSyncRequest(
  request: BackgroundCloudSyncRequest,
  timeoutMs: number
): Promise<BackgroundCloudSyncResponse> {
  if (typeof window === 'undefined' || !isExtensionMode()) {
    return Promise.resolve({
      ok: false,
      config: DEFAULT_CLOUD_SYNC_CONFIG,
      state: DEFAULT_CLOUD_SYNC_STATE,
    });
  }

  const fallbackConfig: CloudSyncConfig =
    request.type === 'CLOUD_SYNC_SAVE_CONFIG' ? request.config : DEFAULT_CLOUD_SYNC_CONFIG;

  const buildErrorResponse = (errorMessage: string): BackgroundCloudSyncResponse => ({
    ok: false,
    config: fallbackConfig,
    state: {
      ...DEFAULT_CLOUD_SYNC_STATE,
      apiBaseUrl: fallbackConfig.apiBaseUrl,
      status: 'error',
      lastError: errorMessage,
    },
    error: errorMessage,
  });

  let runtimeObj: NonNullable<ReturnType<typeof getChromeApi>>['runtime'];
  let sendMessage:
    | ((message: unknown, callback?: (response: unknown) => void) => void)
    | undefined;
  try {
    runtimeObj = getChromeApi()?.runtime;
    sendMessage = runtimeObj?.sendMessage;
  } catch {
    runtimeObj = undefined;
    sendMessage = undefined;
  }

  if (!runtimeObj || !sendMessage) {
    return Promise.resolve(buildErrorResponse('Cloud Sync konnte nicht erreicht werden.'));
  }

  return new Promise<BackgroundCloudSyncResponse>((resolve) => {
    let settled = false;
    const finish = (response: BackgroundCloudSyncResponse) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeoutId);
      resolve(response);
    };

    const timeoutId = window.setTimeout(() => {
      finish(buildErrorResponse('Zeitüberschreitung bei der Cloud-Synchronisierung.'));
    }, timeoutMs);

    try {
      sendMessage!.call(runtimeObj, request, (rawResp: unknown) => {
        let lastErr: string | undefined;
        try {
          const errObj = getChromeApi()?.runtime?.lastError;
          if (errObj) {
            lastErr = errObj.message || 'Unbekannter Chrome-Fehler';
          }
        } catch {
          lastErr = 'Extension context invalidated';
        }

        const resp = rawResp as Partial<BackgroundCloudSyncResponse> | undefined;
        if (lastErr || !resp || !resp.state || !resp.config) {
          finish(
            buildErrorResponse(
              lastErr || resp?.error || 'Cloud Sync konnte nicht erreicht werden.'
            )
          );
          return;
        }

        finish({
          ok: Boolean(resp.ok),
          config: resp.config,
          state: resp.state,
          summary: resp.summary,
          result: resp.result,
          error: resp.error,
        });
      });
    } catch (err) {
      finish(
        buildErrorResponse(
          err instanceof Error ? err.message : 'Cloud Sync fehlgeschlagen.'
        )
      );
    }
  });
}

export function getCloudSyncStatus(): Promise<{
  config: CloudSyncConfig;
  state: CloudSyncState;
}> {
  return sendCloudSyncRequest({ type: 'CLOUD_SYNC_GET_STATUS' }, 15_000).then(
    ({ config, state }) => ({ config, state })
  );
}

export function saveCloudSyncConfig(config: CloudSyncConfig): Promise<{
  config: CloudSyncConfig;
  state: CloudSyncState;
}> {
  return sendCloudSyncRequest({ type: 'CLOUD_SYNC_SAVE_CONFIG', config }, 45_000).then(
    ({ config: nextConfig, state }) => ({ config: nextConfig, state })
  );
}

export function disconnectCloudSync(): Promise<{
  config: CloudSyncConfig;
  state: CloudSyncState;
}> {
  return sendCloudSyncRequest({ type: 'CLOUD_SYNC_DISCONNECT' }, 15_000).then(
    ({ config, state }) => ({ config, state })
  );
}

export function triggerCloudSync(): Promise<{
  config: CloudSyncConfig;
  state: CloudSyncState;
  summary?: CloudSyncSummary;
}> {
  return sendCloudSyncRequest({ type: 'CLOUD_SYNC_NOW' }, 45_000).then(
    ({ config, state, summary }) => ({ config, state, summary })
  );
}

export function migrateLocalToCloud(): Promise<{
  config: CloudSyncConfig;
  state: CloudSyncState;
  result: CloudImportResult | null;
}> {
  return sendCloudSyncRequest({ type: 'CLOUD_SYNC_MIGRATE' }, 120_000).then(
    ({ config, state, result }) => ({
      config,
      state,
      result: result ?? null,
    })
  );
}

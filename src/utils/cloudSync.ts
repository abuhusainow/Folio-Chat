import type { Conversation } from '../types/chat';
import type {
  CloudImportResult,
  CloudSearchResult,
  CloudSyncConfig,
  CloudSyncSummary,
  ConversationTombstones,
} from '../types/sync';

const RETRYABLE_HTTP_STATUSES = new Set([429, 500, 502, 503, 504]);
const MAX_TRANSIENT_RETRIES = 2;
const BASE_RETRY_DELAY_MS = 50;
const MAX_RETRY_DELAY_MS = 1000;

export class CloudAuthError extends Error {
  readonly status: number;

  constructor(
    status = 401,
    message = `Cloud sync authentication failed (${status})`
  ) {
    super(message);
    this.name = 'CloudAuthError';
    this.status = status;
  }
}

export class CloudApiError extends Error {
  readonly status: number;
  readonly details?: string;

  constructor(status: number, message: string, details?: string) {
    super(message);
    this.name = 'CloudApiError';
    this.status = status;
    this.details = details;
  }
}

export interface CloudHealthResult {
  ok: boolean;
  status?: string;
  db?: string;
  r2?: string;
  authenticated: boolean;
  authMethod?: 'access' | 'bearer' | 'dev';
  userEmail?: string;
  timestamp?: number;
}

export interface SyncWithCloudOptions {
  config: CloudSyncConfig;
  localConversations: Conversation[];
  localTombstones?: ConversationTombstones;
  prefs?: Record<string, unknown>;
  fetchImpl?: typeof fetch;
}

export interface CloudSyncResult {
  conversations: Conversation[];
  tombstones: ConversationTombstones;
  prefs: Record<string, unknown>;
  stats: CloudSyncSummary;
  syncedAt: number;
}

export interface ImportToCloudOptions {
  config: CloudSyncConfig;
  conversations: Conversation[];
  tombstones?: ConversationTombstones;
  prefs?: Record<string, unknown>;
  fetchImpl?: typeof fetch;
}

export interface SearchCloudNodesOptions {
  config: CloudSyncConfig;
  query: string;
  limit?: number;
  fetchImpl?: typeof fetch;
}

/** Normalizes a Worker API base URL by trimming whitespace and stripping trailing slashes. */
export function normalizeApiBaseUrl(url: string): string {
  const trimmed = url.trim().replace(/\/+$/, '');
  return trimmed === '' || trimmed === '/' ? '' : trimmed;
}

/** Joins normalized `config.apiBaseUrl` and `path` (ensuring a single leading slash on `path`). */
export function buildCloudApiUrl(config: CloudSyncConfig, path: string): string {
  const base = normalizeApiBaseUrl(config.apiBaseUrl);
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  return `${base}${normalizedPath}`;
}

function parseRetryAfterMs(header: string | null | undefined): number | null {
  if (!header) return null;
  const trimmed = header.trim();
  if (!trimmed) return null;
  const seconds = Number(trimmed);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(MAX_RETRY_DELAY_MS, Math.round(seconds * 1000));
  }
  const parsedDate = Date.parse(trimmed);
  if (Number.isFinite(parsedDate)) {
    return Math.min(MAX_RETRY_DELAY_MS, Math.max(0, parsedDate - Date.now()));
  }
  return null;
}

function sleepMs(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function extractErrorInfo(status: number, bodyText: string): { message: string; details?: string } {
  const trimmed = bodyText.trim();
  if (!trimmed) {
    return { message: `Cloud API request failed with status ${status}` };
  }
  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>;
    const msgCandidate =
      (typeof parsed.message === 'string' && parsed.message.trim()) ||
      (typeof parsed.error === 'string' && parsed.error.trim()) ||
      '';
    const detailsCandidate =
      typeof parsed.details === 'string' && parsed.details.trim()
        ? parsed.details.trim()
        : trimmed;
    return {
      message: msgCandidate || `Cloud API request failed with status ${status}`,
      details: detailsCandidate,
    };
  } catch {
    return {
      message: `Cloud API request failed with status ${status}`,
      details: trimmed,
    };
  }
}

/**
 * Shared fetch wrapper for the Folio Cloud Sync API.
 * Adds auth/JSON headers, maps 401/403 to CloudAuthError, and retries transient 429/5xx responses.
 */
export async function cloudFetch<T = unknown>(
  config: CloudSyncConfig,
  path: string,
  init: RequestInit = {},
  fetchImpl: typeof fetch = fetch
): Promise<T> {
  const url = buildCloudApiUrl(config, path);
  const headers = new Headers(init.headers);
  if (!headers.has('Accept')) {
    headers.set('Accept', 'application/json');
  }

  const token = config.apiToken?.trim();
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }

  if (typeof init.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const requestInit: RequestInit = {
    ...init,
    headers,
  };

  for (let attempt = 0; attempt <= MAX_TRANSIENT_RETRIES; attempt++) {
    const response = await fetchImpl(url, requestInit);

    if (response.status === 401 || response.status === 403) {
      const errorText = await response.text().catch(() => '');
      const { message } = extractErrorInfo(response.status, errorText);
      throw new CloudAuthError(response.status, message);
    }

    if (RETRYABLE_HTTP_STATUSES.has(response.status) && attempt < MAX_TRANSIENT_RETRIES) {
      const retryAfterMs = parseRetryAfterMs(response.headers?.get?.('Retry-After'));
      const backoffMs = Math.min(MAX_RETRY_DELAY_MS, BASE_RETRY_DELAY_MS * Math.pow(2, attempt));
      await sleepMs(retryAfterMs ?? backoffMs);
      continue;
    }

    const text = await response.text().catch(() => '');

    if (!response.ok) {
      const { message, details } = extractErrorInfo(response.status, text);
      throw new CloudApiError(response.status, message, details);
    }

    if (!text.trim()) {
      throw new CloudApiError(
        response.status,
        'Cloud API returned an empty response where JSON was expected'
      );
    }

    try {
      return JSON.parse(text) as T;
    } catch {
      throw new CloudApiError(
        response.status,
        'Cloud API returned invalid JSON',
        text
      );
    }
  }

  throw new CloudApiError(500, 'Cloud API request failed after retries');
}

/** Verifies Worker health (`GET /api/health`) and current auth session (`GET /api/me`). */
export async function checkCloudHealth(
  config: CloudSyncConfig,
  fetchImpl: typeof fetch = fetch
): Promise<CloudHealthResult> {
  const health = await cloudFetch<Record<string, unknown>>(
    config,
    '/api/health',
    { method: 'GET' },
    fetchImpl
  );
  const me = await cloudFetch<Record<string, unknown>>(
    config,
    '/api/me',
    { method: 'GET' },
    fetchImpl
  );

  const status = typeof health.status === 'string' ? health.status : undefined;
  const db = typeof health.db === 'string' ? health.db : undefined;
  const r2 = typeof health.r2 === 'string' ? health.r2 : undefined;
  const timestamp = typeof health.timestamp === 'number' ? health.timestamp : undefined;
  const ok = typeof health.ok === 'boolean' ? health.ok : status === 'ok';

  const authMethod =
    me.authMethod === 'access' || me.authMethod === 'bearer' || me.authMethod === 'dev'
      ? me.authMethod
      : undefined;
  const userEmail =
    typeof me.userEmail === 'string'
      ? me.userEmail
      : typeof me.email === 'string'
        ? me.email
        : undefined;
  const authenticated =
    typeof me.authenticated === 'boolean'
      ? me.authenticated
      : Boolean(authMethod || userEmail);

  return {
    ok,
    ...(status !== undefined ? { status } : {}),
    ...(db !== undefined ? { db } : {}),
    ...(r2 !== undefined ? { r2 } : {}),
    authenticated,
    ...(authMethod !== undefined ? { authMethod } : {}),
    ...(userEmail !== undefined ? { userEmail } : {}),
    ...(timestamp !== undefined ? { timestamp } : {}),
  };
}

/** Performs a full bi-directional cloud sync via `POST /api/sync`. */
export async function syncWithCloud(
  options: SyncWithCloudOptions
): Promise<CloudSyncResult> {
  const {
    config,
    localConversations,
    localTombstones,
    prefs,
    fetchImpl = fetch,
  } = options;

  const payload = {
    conversations: localConversations,
    tombstones: localTombstones ?? {},
    ...(prefs !== undefined ? { prefs } : {}),
  };

  const data = await cloudFetch<Record<string, unknown>>(
    config,
    '/api/sync',
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
    fetchImpl
  );

  const conversations = Array.isArray(data.conversations)
    ? (data.conversations as Conversation[])
    : [];
  const tombstones =
    data.tombstones && typeof data.tombstones === 'object' && !Array.isArray(data.tombstones)
      ? (data.tombstones as ConversationTombstones)
      : {};
  const returnedPrefs =
    data.prefs && typeof data.prefs === 'object' && !Array.isArray(data.prefs)
      ? (data.prefs as Record<string, unknown>)
      : {};

  const rawStats =
    data.stats && typeof data.stats === 'object' && !Array.isArray(data.stats)
      ? (data.stats as Record<string, unknown>)
      : data;

  const syncedAt =
    typeof data.syncedAt === 'number'
      ? data.syncedAt
      : typeof rawStats.syncedAt === 'number'
        ? rawStats.syncedAt
        : Date.now();

  const stats: CloudSyncSummary = {
    uploaded: Number(rawStats.uploaded ?? 0),
    downloaded: Number(rawStats.downloaded ?? 0),
    deleted: Number(rawStats.deleted ?? 0),
    syncedAt,
  };

  return {
    conversations,
    tombstones,
    prefs: returnedPrefs,
    stats,
    syncedAt,
  };
}

/** Imports local conversations, tombstones, and prefs to the cloud via `POST /api/import`. */
export async function importToCloud(
  options: ImportToCloudOptions
): Promise<CloudImportResult> {
  const {
    config,
    conversations,
    tombstones,
    prefs,
    fetchImpl = fetch,
  } = options;

  const payload = {
    conversations,
    tombstones: tombstones ?? {},
    ...(prefs !== undefined ? { prefs } : {}),
  };

  const data = await cloudFetch<Record<string, unknown>>(
    config,
    '/api/import',
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
    fetchImpl
  );

  const src =
    data.stats && typeof data.stats === 'object' && !Array.isArray(data.stats)
      ? { ...data, ...(data.stats as Record<string, unknown>) }
      : data;

  return {
    imported: Number(src.imported ?? 0),
    skipped: Number(src.skipped ?? 0),
    tombstonesApplied: Number(src.tombstonesApplied ?? 0),
    syncedAt: typeof src.syncedAt === 'number' ? src.syncedAt : Date.now(),
  };
}

/** Searches cloud chat nodes via `GET /api/search`. Returns `[]` immediately for blank queries. */
export async function searchCloudNodes(
  options: SearchCloudNodesOptions
): Promise<CloudSearchResult[]> {
  const { config, query, limit, fetchImpl = fetch } = options;
  const trimmed = query.trim();
  if (!trimmed) {
    return [];
  }

  const params = new URLSearchParams({ q: trimmed });
  if (limit !== undefined && Number.isFinite(limit)) {
    params.set('limit', String(limit));
  }

  const data = await cloudFetch<CloudSearchResult[] | { results?: CloudSearchResult[] }>(
    config,
    `/api/search?${params.toString()}`,
    { method: 'GET' },
    fetchImpl
  );

  if (Array.isArray(data)) {
    return data;
  }
  if (data && typeof data === 'object' && Array.isArray(data.results)) {
    return data.results;
  }
  return [];
}

function unwrapPrefsObject(data: unknown): Record<string, unknown> {
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    const obj = data as Record<string, unknown>;
    if ('prefs' in obj && obj.prefs && typeof obj.prefs === 'object' && !Array.isArray(obj.prefs)) {
      return obj.prefs as Record<string, unknown>;
    }
    return obj;
  }
  return {};
}

/** Fetches user preferences stored in the cloud via `GET /api/prefs`. */
export async function fetchCloudPrefs(
  config: CloudSyncConfig,
  fetchImpl: typeof fetch = fetch
): Promise<Record<string, unknown>> {
  const data = await cloudFetch<unknown>(
    config,
    '/api/prefs',
    { method: 'GET' },
    fetchImpl
  );
  return unwrapPrefsObject(data);
}

/** Saves user preferences to the cloud via `PUT /api/prefs`. */
export async function saveCloudPrefs(
  config: CloudSyncConfig,
  prefs: Record<string, unknown>,
  fetchImpl: typeof fetch = fetch
): Promise<Record<string, unknown>> {
  const data = await cloudFetch<unknown>(
    config,
    '/api/prefs',
    {
      method: 'PUT',
      body: JSON.stringify({ prefs }),
    },
    fetchImpl
  );
  return unwrapPrefsObject(data);
}

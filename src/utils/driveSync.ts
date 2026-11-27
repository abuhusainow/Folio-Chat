import type {
  ChatNode,
  ChatNoteHighlight,
  Conversation,
  ConversationNotes,
  NoteDocumentBlock,
} from '../types/chat';
import type {
  ConversationTombstones,
  DriveSyncResult,
  DriveUserProfile,
  SyncIndex,
  SyncIndexConversationEntry,
  SyncWithGoogleDriveOptions,
} from '../types/sync';
import { reconcileDuplicateGeminiConversations } from './geminiSync';

export const DRIVE_API_BASE = 'https://www.googleapis.com/drive/v3';
export const DRIVE_UPLOAD_API_BASE = 'https://www.googleapis.com/upload/drive/v3';
export const SYNC_INDEX_FILENAME = 'folio-sync-index.json';
export const CONVERSATION_FILE_PREFIX = 'folio-conv-';
export const CONVERSATION_FILE_SUFFIX = '.json';

export function getConversationDriveFilename(conversationId: string): string {
  return `${CONVERSATION_FILE_PREFIX}${conversationId}${CONVERSATION_FILE_SUFFIX}`;
}

export class DriveAuthError extends Error {
  readonly status = 401;

  constructor(message = 'Google Drive authentication expired or invalid (401)') {
    super(message);
    this.name = 'DriveAuthError';
  }
}

export class DriveApiError extends Error {
  readonly status: number;
  readonly details?: string;

  constructor(status: number, message: string, details?: string) {
    super(message);
    this.name = 'DriveApiError';
    this.status = status;
    this.details = details;
  }
}

export class DriveCorruptDataError extends Error {
  constructor(message = 'Google Drive file contained invalid JSON') {
    super(message);
    this.name = 'DriveCorruptDataError';
  }
}

const RETRYABLE_HTTP_STATUSES = new Set([429, 500, 502, 503, 504]);
const MAX_TRANSIENT_RETRIES = 2;
const BASE_RETRY_DELAY_MS = 50;
const MAX_RETRY_DELAY_MS = 1000;

function parseRetryAfterMs(header: string | null): number | null {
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

function escapeDriveQueryValue(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

async function safeReadErrorText(response: Response): Promise<string> {
  try {
    return await response.text();
  } catch {
    return '';
  }
}

async function safeParseApiJson<T>(response: Response, context: string): Promise<T> {
  try {
    return (await response.json()) as T;
  } catch (err) {
    const details = err instanceof Error ? err.message : undefined;
    throw new DriveApiError(
      response.status || 500,
      `Google Drive API returned invalid JSON for ${context}`,
      details
    );
  }
}

async function driveFetch(
  fetchImpl: typeof fetch,
  accessToken: string,
  url: string,
  init: RequestInit = {}
): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${accessToken}`);

  for (let attempt = 0; attempt <= MAX_TRANSIENT_RETRIES; attempt += 1) {
    const response = await fetchImpl(url, {
      ...init,
      headers,
    });

    if (response.status === 401) {
      const details = await safeReadErrorText(response);
      throw new DriveAuthError(
        details
          ? `Google Drive authentication failed (401): ${details.slice(0, 200)}`
          : 'Google Drive authentication expired or invalid (401)'
      );
    }

    if (!response.ok) {
      if (RETRYABLE_HTTP_STATUSES.has(response.status) && attempt < MAX_TRANSIENT_RETRIES) {
        const retryAfterMs = parseRetryAfterMs(response.headers?.get?.('Retry-After') ?? null);
        const backoffMs = Math.min(MAX_RETRY_DELAY_MS, BASE_RETRY_DELAY_MS * Math.pow(2, attempt));
        await sleepMs(retryAfterMs ?? backoffMs);
        continue;
      }

      const details = await safeReadErrorText(response);
      throw new DriveApiError(
        response.status,
        `Google Drive API request failed (${response.status})`,
        details || undefined
      );
    }

    return response;
  }

  throw new DriveApiError(500, 'Google Drive API request failed after retries');
}

/**
 * Fetches the signed-in Google user's profile via Drive's `/about` endpoint.
 * Works with only the `https://www.googleapis.com/auth/drive.appdata` scope.
 */
export async function fetchGoogleUserProfile(
  accessToken: string,
  fetchImpl: typeof fetch = fetch
): Promise<DriveUserProfile> {
  const url = `${DRIVE_API_BASE}/about?fields=${encodeURIComponent('user(emailAddress,displayName)')}`;
  const response = await driveFetch(fetchImpl, accessToken, url, { method: 'GET' });
  const data = await safeParseApiJson<{
    user?: { emailAddress?: string; displayName?: string };
  }>(response, 'about');

  const emailAddress = data?.user?.emailAddress?.trim();
  if (!emailAddress) {
    throw new DriveApiError(500, 'Google Drive about response did not contain a user email address');
  }

  return {
    emailAddress,
    displayName: data.user?.displayName?.trim() || undefined,
  };
}

/**
 * Fetches the signed-in Google user's email address using only the `drive.appdata` scope.
 */
export async function fetchGoogleUserEmail(
  accessToken: string,
  fetchImpl: typeof fetch = fetch
): Promise<string> {
  const profile = await fetchGoogleUserProfile(accessToken, fetchImpl);
  return profile.emailAddress;
}

interface DriveFileListItem {
  id: string;
  name: string;
  modifiedTime?: string;
}

async function findAppDataFilesByName(
  fetchImpl: typeof fetch,
  accessToken: string,
  name: string
): Promise<DriveFileListItem[]> {
  const q = `name='${escapeDriveQueryValue(name)}' and trashed=false`;
  const params = new URLSearchParams({
    spaces: 'appDataFolder',
    q,
    fields: 'files(id,name,modifiedTime)',
    orderBy: 'modifiedTime desc',
    pageSize: '20',
  });
  const url = `${DRIVE_API_BASE}/files?${params.toString()}`;
  const response = await driveFetch(fetchImpl, accessToken, url, { method: 'GET' });
  const data = await safeParseApiJson<{ files?: DriveFileListItem[] }>(response, 'files.list');
  return Array.isArray(data?.files) ? data.files : [];
}

async function downloadAppDataJson<T>(
  fetchImpl: typeof fetch,
  accessToken: string,
  fileId: string
): Promise<T> {
  const url = `${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}?alt=media`;
  const response = await driveFetch(fetchImpl, accessToken, url, { method: 'GET' });
  try {
    return (await response.json()) as T;
  } catch (err) {
    const details = err instanceof Error ? err.message : 'Invalid JSON';
    throw new DriveCorruptDataError(`Corrupted JSON in Drive file ${fileId}: ${details}`);
  }
}

async function createAppDataJsonFile(
  fetchImpl: typeof fetch,
  accessToken: string,
  name: string,
  data: unknown
): Promise<string> {
  const boundary = `folio_sync_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  const metadata = JSON.stringify({
    name,
    parents: ['appDataFolder'],
    mimeType: 'application/json',
  });
  const payload = JSON.stringify(data);

  const body =
    `--${boundary}\r\n` +
    `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${metadata}\r\n` +
    `--${boundary}\r\n` +
    `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${payload}\r\n` +
    `--${boundary}--`;

  const url = `${DRIVE_UPLOAD_API_BASE}/files?uploadType=multipart&fields=id`;
  const response = await driveFetch(fetchImpl, accessToken, url, {
    method: 'POST',
    headers: {
      'Content-Type': `multipart/related; boundary=${boundary}`,
    },
    body,
  });

  const created = await safeParseApiJson<{ id?: string }>(response, `create ${name}`);
  if (!created?.id) {
    throw new DriveApiError(500, `Google Drive did not return a file ID for ${name}`);
  }
  return created.id;
}

async function updateAppDataJsonFile(
  fetchImpl: typeof fetch,
  accessToken: string,
  fileId: string,
  data: unknown
): Promise<string> {
  const url = `${DRIVE_UPLOAD_API_BASE}/files/${encodeURIComponent(fileId)}?uploadType=media&fields=id`;
  const response = await driveFetch(fetchImpl, accessToken, url, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json; charset=UTF-8',
    },
    body: JSON.stringify(data),
  });
  const updated = await safeParseApiJson<{ id?: string }>(response, `update ${fileId}`);
  return updated?.id || fileId;
}

async function upsertAppDataJsonFile(
  fetchImpl: typeof fetch,
  accessToken: string,
  fileId: string | null | undefined,
  name: string,
  data: unknown
): Promise<string> {
  if (fileId) {
    try {
      return await updateAppDataJsonFile(fetchImpl, accessToken, fileId, data);
    } catch (err) {
      if (!(err instanceof DriveApiError && err.status === 404)) {
        throw err;
      }
    }
  }
  return createAppDataJsonFile(fetchImpl, accessToken, name, data);
}

async function deleteAppDataFile(
  fetchImpl: typeof fetch,
  accessToken: string,
  fileId: string
): Promise<void> {
  const url = `${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}`;
  try {
    await driveFetch(fetchImpl, accessToken, url, { method: 'DELETE' });
  } catch (err) {
    // Deleting an already-deleted file is idempotent.
    if (err instanceof DriveApiError && err.status === 404) {
      return;
    }
    throw err;
  }
}

function normalizeSyncIndex(raw: unknown): SyncIndex {
  const obj = (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as Partial<SyncIndex>;
  const conversations: Record<string, SyncIndexConversationEntry> = {};
  if (obj.conversations && typeof obj.conversations === 'object' && !Array.isArray(obj.conversations)) {
    for (const [id, entry] of Object.entries(obj.conversations)) {
      if (
        entry &&
        typeof entry === 'object' &&
        !Array.isArray(entry) &&
        typeof entry.driveFileId === 'string' &&
        entry.driveFileId.trim().length > 0 &&
        typeof entry.updatedAt === 'number' &&
        Number.isFinite(entry.updatedAt)
      ) {
        conversations[id] = {
          updatedAt: entry.updatedAt,
          driveFileId: entry.driveFileId,
        };
      }
    }
  }

  const tombstones: ConversationTombstones = {};
  if (obj.tombstones && typeof obj.tombstones === 'object' && !Array.isArray(obj.tombstones)) {
    for (const [id, ts] of Object.entries(obj.tombstones)) {
      if (typeof ts === 'number' && Number.isFinite(ts)) {
        tombstones[id] = ts;
      }
    }
  }

  return {
    version: 1,
    updatedAt: typeof obj.updatedAt === 'number' && Number.isFinite(obj.updatedAt) ? obj.updatedAt : 0,
    conversations,
    tombstones,
  };
}

function isValidConversation(raw: unknown, expectedId?: string): raw is Conversation {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const conv = raw as Partial<Conversation>;
  if (typeof conv.id !== 'string' || conv.id.trim().length === 0) return false;
  if (expectedId !== undefined && conv.id !== expectedId) return false;
  if (typeof conv.title !== 'string') return false;
  if (typeof conv.createdAt !== 'number' || !Number.isFinite(conv.createdAt)) return false;
  if (typeof conv.updatedAt !== 'number' || !Number.isFinite(conv.updatedAt)) return false;
  if (!Array.isArray(conv.rootIds)) return false;
  if (!conv.nodes || typeof conv.nodes !== 'object' || Array.isArray(conv.nodes)) return false;
  if (conv.activeNodeId !== null && typeof conv.activeNodeId !== 'string') return false;
  return true;
}

function uniqueOrderedStrings(primary: string[] | undefined, secondary: string[] | undefined): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const list of [primary, secondary]) {
    if (!list) continue;
    for (const item of list) {
      if (!seen.has(item)) {
        seen.add(item);
        result.push(item);
      }
    }
  }
  return result;
}

function mergeChatNode(newerNode: ChatNode, olderNode: ChatNode): ChatNode {
  const merged: ChatNode = {
    ...olderNode,
    ...newerNode,
    // Keep non-empty content if newer happened to be empty while older had text.
    content: newerNode.content !== '' ? newerNode.content : olderNode.content,
    // Clearable user-edited/transient fields must strictly follow newerNode (never resurrect cleared values from olderNode).
    branchColor: newerNode.branchColor,
    branchColorScope: newerNode.branchColorScope,
    branchLabel: newerNode.branchLabel,
    error: newerNode.error,
    feedback: newerNode.feedback,
    // Preserve immutable-ish metadata if missing on newer.
    sourceQuote: newerNode.sourceQuote ?? olderNode.sourceQuote,
    geminiChatId: newerNode.geminiChatId ?? olderNode.geminiChatId,
    geminiChatUrl: newerNode.geminiChatUrl ?? olderNode.geminiChatUrl,
    attachments:
      newerNode.attachments && newerNode.attachments.length > 0
        ? newerNode.attachments
        : olderNode.attachments,
    mergeParentIds: newerNode.mergeParentIds ?? olderNode.mergeParentIds,
    mergeSourceNodeIds: newerNode.mergeSourceNodeIds ?? olderNode.mergeSourceNodeIds,
  };
  if (merged.branchColor === undefined) delete merged.branchColor;
  if (merged.branchColorScope === undefined) delete merged.branchColorScope;
  if (merged.branchLabel === undefined) delete merged.branchLabel;
  if (merged.error === undefined) delete merged.error;
  if (merged.feedback === undefined) delete merged.feedback;
  return merged;
}

function mergeConversationNotes(
  newerNotes: ConversationNotes | undefined,
  olderNotes: ConversationNotes | undefined
): ConversationNotes | undefined {
  if (!newerNotes && !olderNotes) return undefined;
  if (!newerNotes) {
    return {
      docTitle: olderNotes!.docTitle ?? '',
      highlights: Array.isArray(olderNotes!.highlights) ? olderNotes!.highlights : [],
      blocks: Array.isArray(olderNotes!.blocks) ? olderNotes!.blocks : [],
    };
  }
  if (!olderNotes) {
    return {
      docTitle: newerNotes.docTitle ?? '',
      highlights: Array.isArray(newerNotes.highlights) ? newerNotes.highlights : [],
      blocks: Array.isArray(newerNotes.blocks) ? newerNotes.blocks : [],
    };
  }

  const docTitle = newerNotes.docTitle || olderNotes.docTitle || '';
  const newerHighlights = Array.isArray(newerNotes.highlights) ? newerNotes.highlights : [];
  const olderHighlights = Array.isArray(olderNotes.highlights) ? olderNotes.highlights : [];
  const newerBlocks = Array.isArray(newerNotes.blocks) ? newerNotes.blocks : [];
  const olderBlocks = Array.isArray(olderNotes.blocks) ? olderNotes.blocks : [];

  // Merge highlights by highlight.id, keeping the one with the newer updatedAt.
  const olderHighlightMap = new Map<string, ChatNoteHighlight>();
  for (const h of olderHighlights) {
    olderHighlightMap.set(h.id, h);
  }

  const mergedHighlights: ChatNoteHighlight[] = [];
  const seenHighlightIds = new Set<string>();

  for (const nh of newerHighlights) {
    seenHighlightIds.add(nh.id);
    const oh = olderHighlightMap.get(nh.id);
    if (!oh) {
      mergedHighlights.push(nh);
    } else {
      mergedHighlights.push(nh.updatedAt >= oh.updatedAt ? nh : oh);
    }
  }

  for (const oh of olderHighlights) {
    if (!seenHighlightIds.has(oh.id)) {
      seenHighlightIds.add(oh.id);
      mergedHighlights.push(oh);
    }
  }

  // Merge blocks without losing blocks from either side.
  const mergedBlocks: NoteDocumentBlock[] = [...newerBlocks];
  const seenBlockIds = new Set(newerBlocks.map((b) => b.id));
  const seenCalloutHighlightIds = new Set(
    newerBlocks
      .filter((b): b is Extract<NoteDocumentBlock, { type: 'callout' }> => b.type === 'callout')
      .map((b) => b.highlightId)
  );

  for (const ob of olderBlocks) {
    if (seenBlockIds.has(ob.id)) continue;
    if (ob.type === 'callout' && seenCalloutHighlightIds.has(ob.highlightId)) {
      continue;
    }
    seenBlockIds.add(ob.id);
    if (ob.type === 'callout') {
      seenCalloutHighlightIds.add(ob.highlightId);
    }
    mergedBlocks.push(ob);
  }

  return {
    docTitle,
    highlights: mergedHighlights,
    blocks: mergedBlocks,
  };
}

/**
 * Losslessly merges two versions of the same Conversation:
 * - Newer `updatedAt` wins for top-level metadata (`title`, `pinned`, `activeNodeId`, `model`, etc.).
 * - `nodes` are merged by `node.id` so branches created on different devices are both preserved.
 * - `notes.highlights` are merged by `highlight.id` keeping the newer `updatedAt`.
 * - `notes.blocks` are merged without losing blocks from either side.
 */
export function mergeConversations(local: Conversation, remote: Conversation): Conversation {
  const localUpdatedAt = Number.isFinite(local.updatedAt) ? local.updatedAt : 0;
  const remoteUpdatedAt = Number.isFinite(remote.updatedAt) ? remote.updatedAt : 0;
  const localCreatedAt = Number.isFinite(local.createdAt) ? local.createdAt : localUpdatedAt;
  const remoteCreatedAt = Number.isFinite(remote.createdAt) ? remote.createdAt : remoteUpdatedAt;

  const localIsNewer = localUpdatedAt >= remoteUpdatedAt;
  const newer = localIsNewer ? local : remote;
  const older = localIsNewer ? remote : local;

  const newerNodes =
    newer.nodes && typeof newer.nodes === 'object' && !Array.isArray(newer.nodes) ? newer.nodes : {};
  const olderNodes =
    older.nodes && typeof older.nodes === 'object' && !Array.isArray(older.nodes) ? older.nodes : {};

  // Merge node-level tombstones from both sides so deleted branches are never resurrected.
  const mergedDeletedNodeIds: Record<string, number> = {};
  for (const src of [older.deletedNodeIds, newer.deletedNodeIds]) {
    if (!src || typeof src !== 'object' || Array.isArray(src)) continue;
    for (const [id, ts] of Object.entries(src)) {
      if (typeof ts === 'number' && Number.isFinite(ts) && ts > 0) {
        mergedDeletedNodeIds[id] = Math.max(mergedDeletedNodeIds[id] ?? 0, ts);
      }
    }
  }
  const hasDeletedNodes = Object.keys(mergedDeletedNodeIds).length > 0;

  const deletedNodeChatIds = new Set<string>();
  const mergedNodes: Record<string, ChatNode> = {};
  const allNodeIds = new Set([...Object.keys(olderNodes), ...Object.keys(newerNodes)]);
  for (const nodeId of allNodeIds) {
    const newerNode = newerNodes[nodeId];
    const olderNode = olderNodes[nodeId];
    const deletedAt = mergedDeletedNodeIds[nodeId];
    if (deletedAt !== undefined) {
      if (newerNode?.geminiChatId) deletedNodeChatIds.add(newerNode.geminiChatId);
      if (olderNode?.geminiChatId) deletedNodeChatIds.add(olderNode.geminiChatId);
      continue;
    }
    if (newerNode && olderNode) {
      mergedNodes[nodeId] = mergeChatNode(newerNode, olderNode);
    } else if (newerNode) {
      mergedNodes[nodeId] = newerNode;
    } else if (olderNode) {
      mergedNodes[nodeId] = olderNode;
    }
  }

  // Strip references to deleted nodes from surviving mergeParentIds / mergeSourceNodeIds.
  if (hasDeletedNodes) {
    for (const [id, node] of Object.entries(mergedNodes)) {
      const cleanedParents = node.mergeParentIds?.filter((pid) => mergedDeletedNodeIds[pid] === undefined);
      const cleanedSources = node.mergeSourceNodeIds?.filter(
        (sid) => mergedDeletedNodeIds[sid] === undefined
      );
      const parentsChanged =
        node.mergeParentIds !== undefined && cleanedParents!.length !== node.mergeParentIds.length;
      const sourcesChanged =
        node.mergeSourceNodeIds !== undefined &&
        cleanedSources!.length !== node.mergeSourceNodeIds.length;
      if (parentsChanged || sourcesChanged) {
        const updated: ChatNode = { ...node };
        if (cleanedParents && cleanedParents.length > 0) {
          updated.mergeParentIds = cleanedParents;
        } else if (parentsChanged) {
          delete updated.mergeParentIds;
        }
        if (cleanedSources && cleanedSources.length > 0) {
          updated.mergeSourceNodeIds = cleanedSources;
        } else if (sourcesChanged) {
          delete updated.mergeSourceNodeIds;
        }
        mergedNodes[id] = updated;
      }
    }
  }

  // Repair any surviving orphan nodes whose parentId was deleted (or is missing from mergedNodes)
  // by re-attaching them to their nearest surviving ancestor, or promoting them to root if none exists.
  const promotedRootIds: string[] = [];
  for (const [id, node] of Object.entries(mergedNodes)) {
    if (node.parentId === null || mergedNodes[node.parentId]) continue;

    const visited = new Set<string>([id]);
    let cursor: string | null = node.parentId;
    let survivingAncestorId: string | null = null;

    while (cursor && !visited.has(cursor)) {
      visited.add(cursor);
      if (mergedNodes[cursor]) {
        survivingAncestorId = cursor;
        break;
      }
      const deletedAncestor: ChatNode | undefined = newerNodes[cursor] ?? olderNodes[cursor];
      cursor = deletedAncestor ? deletedAncestor.parentId : null;
    }

    mergedNodes[id] = {
      ...node,
      parentId: survivingAncestorId,
    };
    if (survivingAncestorId === null) {
      promotedRootIds.push(id);
    }
  }

  const combinedRootIds = uniqueOrderedStrings(
    uniqueOrderedStrings(
      Array.isArray(newer.rootIds) ? newer.rootIds : undefined,
      Array.isArray(older.rootIds) ? older.rootIds : undefined
    ),
    promotedRootIds
  );
  const rootIds =
    Object.keys(mergedNodes).length > 0
      ? combinedRootIds.filter((id) => Boolean(mergedNodes[id]))
      : combinedRootIds;

  const activeNodeId: string | null =
    newer.activeNodeId !== null && mergedNodes[newer.activeNodeId]
      ? newer.activeNodeId
      : older.activeNodeId !== null && mergedNodes[older.activeNodeId]
        ? older.activeNodeId
        : (rootIds[0] ?? null);

  const survivingNodeChatIds = new Set<string>();
  for (const node of Object.values(mergedNodes)) {
    if (node.geminiChatId) survivingNodeChatIds.add(node.geminiChatId);
  }
  const linkedGeminiChatIds = uniqueOrderedStrings(
    newer.linkedGeminiChatIds,
    older.linkedGeminiChatIds
  ).filter((chatId) => !deletedNodeChatIds.has(chatId) || survivingNodeChatIds.has(chatId));

  const mergedNotes = mergeConversationNotes(newer.notes, older.notes);

  const result: Conversation = {
    id: local.id,
    title: newer.title,
    createdAt: Math.min(localCreatedAt, remoteCreatedAt),
    updatedAt: Math.max(localUpdatedAt, remoteUpdatedAt),
    rootIds,
    nodes: mergedNodes,
    activeNodeId,
    model: newer.model,
  };

  const presetId = newer.presetId ?? older.presetId;
  if (presetId !== undefined) result.presetId = presetId;

  const contextMode = newer.contextMode ?? older.contextMode;
  if (contextMode !== undefined) result.contextMode = contextMode;

  const rootGeminiChatId = newer.rootGeminiChatId ?? older.rootGeminiChatId;
  if (
    rootGeminiChatId !== undefined &&
    (!deletedNodeChatIds.has(rootGeminiChatId) || survivingNodeChatIds.has(rootGeminiChatId))
  ) {
    result.rootGeminiChatId = rootGeminiChatId;
  }

  if (linkedGeminiChatIds.length > 0) {
    result.linkedGeminiChatIds = linkedGeminiChatIds;
  }

  if (newer.pinned !== undefined) {
    result.pinned = newer.pinned;
  }

  if (mergedNotes !== undefined) {
    result.notes = mergedNotes;
  }

  if (hasDeletedNodes) {
    result.deletedNodeIds = mergedDeletedNodeIds;
  }

  return result;
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (!deepEqual(a[i], b[i])) return false;
    }
    return true;
  }
  if (typeof a === 'object' && typeof b === 'object') {
    const aObj = a as Record<string, unknown>;
    const bObj = b as Record<string, unknown>;
    const aKeys = Object.keys(aObj).filter((k) => aObj[k] !== undefined);
    const bKeys = Object.keys(bObj).filter((k) => bObj[k] !== undefined);
    if (aKeys.length !== bKeys.length) return false;
    for (const key of aKeys) {
      if (!Object.prototype.hasOwnProperty.call(bObj, key)) return false;
      if (!deepEqual(aObj[key], bObj[key])) return false;
    }
    return true;
  }
  return false;
}

/**
 * Synchronizes local Folio conversations and deletion tombstones with Google Drive's
 * hidden `appDataFolder` using 1 manifest (`folio-sync-index.json`) and 1 file per
 * conversation (`folio-conv-<id>.json`).
 */
export async function syncWithGoogleDrive(
  options: SyncWithGoogleDriveOptions
): Promise<DriveSyncResult> {
  const {
    accessToken,
    localConversations,
    localTombstones = {},
    fetchImpl = fetch,
    now = () => Date.now(),
  } = options;

  // 1. Read or initialize remote sync index (merging & cleaning up duplicate index files if present).
  const existingIndexFiles = await findAppDataFilesByName(
    fetchImpl,
    accessToken,
    SYNC_INDEX_FILENAME
  );

  let remoteIndex: SyncIndex = normalizeSyncIndex(null);
  let indexFileId: string | null = null;
  let hadDuplicateIndexFiles = false;
  let hadCorruptIndexFiles = false;
  let firstCorruptIndexFileId: string | null = null;
  const duplicateIndexFileIdsToDelete: string[] = [];

  for (const file of existingIndexFiles) {
    let parsed: SyncIndex;
    try {
      const rawIndex = await downloadAppDataJson<unknown>(fetchImpl, accessToken, file.id);
      parsed = normalizeSyncIndex(rawIndex);
    } catch (err) {
      if (err instanceof DriveApiError && err.status === 404) {
        continue;
      }
      if (err instanceof DriveCorruptDataError) {
        hadCorruptIndexFiles = true;
        if (indexFileId === null && firstCorruptIndexFileId === null) {
          firstCorruptIndexFileId = file.id;
        } else {
          duplicateIndexFileIdsToDelete.push(file.id);
        }
        continue;
      }
      throw err;
    }

    if (indexFileId === null) {
      indexFileId = file.id;
      remoteIndex = parsed;
      if (firstCorruptIndexFileId !== null) {
        duplicateIndexFileIdsToDelete.push(firstCorruptIndexFileId);
        firstCorruptIndexFileId = null;
      }
    } else {
      hadDuplicateIndexFiles = true;
      remoteIndex.updatedAt = Math.max(remoteIndex.updatedAt, parsed.updatedAt);
      for (const [convId, entry] of Object.entries(parsed.conversations)) {
        const existing = remoteIndex.conversations[convId];
        if (!existing || entry.updatedAt > existing.updatedAt) {
          remoteIndex.conversations[convId] = entry;
        }
      }
      for (const [convId, ts] of Object.entries(parsed.tombstones)) {
        remoteIndex.tombstones[convId] = Math.max(remoteIndex.tombstones[convId] ?? 0, ts);
      }
      duplicateIndexFileIdsToDelete.push(file.id);
    }
  }

  // If every existing remote index file was corrupt, reuse the first one so Step 4 self-heals it.
  if (indexFileId === null && firstCorruptIndexFileId !== null) {
    indexFileId = firstCorruptIndexFileId;
    firstCorruptIndexFileId = null;
  }

  // 2. Merge tombstones (keep max deletedAt per conversation ID).
  const mergedTombstones: ConversationTombstones = {};
  const allTombstoneIds = new Set([
    ...Object.keys(remoteIndex.tombstones),
    ...Object.keys(localTombstones),
  ]);
  for (const id of allTombstoneIds) {
    const localTs = localTombstones[id];
    const remoteTs = remoteIndex.tombstones[id];
    const maxTs = Math.max(
      typeof localTs === 'number' ? localTs : -Infinity,
      typeof remoteTs === 'number' ? remoteTs : -Infinity
    );
    if (Number.isFinite(maxTs)) {
      mergedTombstones[id] = maxTs;
    }
  }

  // 3. Reconcile conversations across local and remote.
  const localMap = new Map<string, Conversation>();
  for (const conv of localConversations) {
    localMap.set(conv.id, conv);
  }

  const allConvIds = new Set([
    ...localMap.keys(),
    ...Object.keys(remoteIndex.conversations),
  ]);

  const nextIndexConversations: Record<string, SyncIndexConversationEntry> = {};
  let resultConversations: Conversation[] = [];

  let uploaded = 0;
  let downloaded = 0;
  let deleted = 0;
  let indexDirty = indexFileId === null || hadDuplicateIndexFiles || hadCorruptIndexFiles;

  for (const convId of allConvIds) {
    const localConv = localMap.get(convId);
    const remoteMeta = remoteIndex.conversations[convId];
    const deletedAt = mergedTombstones[convId];

    // Apply tombstone rules.
    if (deletedAt !== undefined) {
      const localUpdatedAt = localConv?.updatedAt ?? -Infinity;
      const remoteUpdatedAt = remoteMeta?.updatedAt ?? -Infinity;
      const maxUpdatedAt = Math.max(localUpdatedAt, remoteUpdatedAt);

      if (deletedAt >= maxUpdatedAt) {
        // Deletion wins: remove remotely if present, omit locally.
        if (remoteMeta) {
          await deleteAppDataFile(fetchImpl, accessToken, remoteMeta.driveFileId);
          indexDirty = true;
        }
        deleted += 1;
        continue;
      }

      // Conversation was updated AFTER deletedAt -> keep alive and clear stale tombstone.
      delete mergedTombstones[convId];
      indexDirty = true;
    }

    const aliveLocal =
      localConv && (deletedAt === undefined || localConv.updatedAt > deletedAt)
        ? localConv
        : undefined;
    const aliveRemote =
      remoteMeta && (deletedAt === undefined || remoteMeta.updatedAt > deletedAt)
        ? remoteMeta
        : undefined;

    // Case A: Local only -> upload to Drive.
    if (aliveLocal && !aliveRemote) {
      const driveFileId = await upsertAppDataJsonFile(
        fetchImpl,
        accessToken,
        remoteMeta?.driveFileId,
        getConversationDriveFilename(convId),
        aliveLocal
      );
      nextIndexConversations[convId] = {
        updatedAt: aliveLocal.updatedAt,
        driveFileId,
      };
      resultConversations.push(aliveLocal);
      uploaded += 1;
      indexDirty = true;
      continue;
    }

    // Case B: Remote only -> download from Drive.
    if (!aliveLocal && aliveRemote) {
      let rawRemoteConv: unknown;
      try {
        rawRemoteConv = await downloadAppDataJson<unknown>(
          fetchImpl,
          accessToken,
          aliveRemote.driveFileId
        );
      } catch (err) {
        if (err instanceof DriveApiError && err.status === 404) {
          // Remote file disappeared out-of-band; drop stale index entry.
          indexDirty = true;
          continue;
        }
        if (err instanceof DriveCorruptDataError) {
          // Skip corrupt remote-only file without crashing the rest of sync; keep index entry intact.
          nextIndexConversations[convId] = aliveRemote;
          continue;
        }
        throw err;
      }

      if (!isValidConversation(rawRemoteConv, convId)) {
        nextIndexConversations[convId] = aliveRemote;
        continue;
      }

      const remoteConv = rawRemoteConv;
      if (remoteConv.updatedAt !== aliveRemote.updatedAt) {
        indexDirty = true;
      }
      nextIndexConversations[convId] = {
        updatedAt: remoteConv.updatedAt,
        driveFileId: aliveRemote.driveFileId,
      };
      resultConversations.push(remoteConv);
      downloaded += 1;
      continue;
    }

    // Case C: Both local and remote exist.
    if (aliveLocal && aliveRemote) {
      if (aliveLocal.updatedAt === aliveRemote.updatedAt) {
        // Already in sync.
        nextIndexConversations[convId] = aliveRemote;
        resultConversations.push(aliveLocal);
        continue;
      }

      // Download remote conversation and merge losslessly.
      let remoteConv: Conversation | null = null;
      try {
        const rawRemoteConv = await downloadAppDataJson<unknown>(
          fetchImpl,
          accessToken,
          aliveRemote.driveFileId
        );
        remoteConv = isValidConversation(rawRemoteConv, convId) ? rawRemoteConv : null;
      } catch (err) {
        if (
          (err instanceof DriveApiError && err.status === 404) ||
          err instanceof DriveCorruptDataError
        ) {
          remoteConv = null;
        } else {
          throw err;
        }
      }

      if (!remoteConv) {
        // Remote file missing or corrupted; heal by uploading local conversation.
        const driveFileId = await upsertAppDataJsonFile(
          fetchImpl,
          accessToken,
          aliveRemote.driveFileId,
          getConversationDriveFilename(convId),
          aliveLocal
        );
        nextIndexConversations[convId] = {
          updatedAt: aliveLocal.updatedAt,
          driveFileId,
        };
        resultConversations.push(aliveLocal);
        uploaded += 1;
        indexDirty = true;
        continue;
      }

      let merged = mergeConversations(aliveLocal, remoteConv);
      const differsFromRemote = !deepEqual(merged, remoteConv);
      const differsFromLocal = !deepEqual(merged, aliveLocal);

      if (differsFromRemote) {
        // Ensure merged.updatedAt is strictly greater than remoteConv.updatedAt so
        // other devices holding remoteConv will detect and pull the merged state.
        if (merged.updatedAt <= remoteConv.updatedAt) {
          merged = {
            ...merged,
            updatedAt: Math.max(now(), remoteConv.updatedAt + 1),
          };
        }
        const driveFileId = await upsertAppDataJsonFile(
          fetchImpl,
          accessToken,
          aliveRemote.driveFileId,
          getConversationDriveFilename(convId),
          merged
        );
        nextIndexConversations[convId] = {
          updatedAt: merged.updatedAt,
          driveFileId,
        };
        uploaded += 1;
        indexDirty = true;
      } else {
        if (remoteConv.updatedAt !== aliveRemote.updatedAt) {
          indexDirty = true;
        }
        nextIndexConversations[convId] = {
          updatedAt: remoteConv.updatedAt,
          driveFileId: aliveRemote.driveFileId,
        };
      }

      if (differsFromLocal) {
        downloaded += 1;
      }

      resultConversations.push(merged);
    }
  }

  // 3b. Reconcile cross-conversation duplicates that share the same native geminiChatId
  // (e.g. a sub-branch prematurely imported as a standalone top-level chat on another device).
  const preReconcileById = new Map(resultConversations.map((c) => [c.id, c]));
  const reconciled = reconcileDuplicateGeminiConversations(resultConversations);
  if (reconciled.changed) {
    const reconciledAt = now();
    for (const removedId of reconciled.removedConversationIds) {
      const removedUpdatedAt = preReconcileById.get(removedId)?.updatedAt ?? 0;
      mergedTombstones[removedId] = Math.max(
        mergedTombstones[removedId] ?? 0,
        reconciledAt,
        removedUpdatedAt + 1
      );
      const driveFileId =
        nextIndexConversations[removedId]?.driveFileId ??
        remoteIndex.conversations[removedId]?.driveFileId;
      if (driveFileId) {
        await deleteAppDataFile(fetchImpl, accessToken, driveFileId);
      }
      delete nextIndexConversations[removedId];
      deleted += 1;
      indexDirty = true;
    }

    const updatedReconciledConversations: Conversation[] = [];
    for (const conv of reconciled.conversations) {
      const prevConv = preReconcileById.get(conv.id);
      if (prevConv && !deepEqual(conv, prevConv)) {
        const existingEntry = nextIndexConversations[conv.id];
        let toUpload = conv;
        if (existingEntry && toUpload.updatedAt <= existingEntry.updatedAt) {
          toUpload = {
            ...toUpload,
            updatedAt: Math.max(reconciledAt, existingEntry.updatedAt + 1),
          };
        }
        const driveFileId = await upsertAppDataJsonFile(
          fetchImpl,
          accessToken,
          existingEntry?.driveFileId,
          getConversationDriveFilename(toUpload.id),
          toUpload
        );
        nextIndexConversations[toUpload.id] = {
          updatedAt: toUpload.updatedAt,
          driveFileId,
        };
        updatedReconciledConversations.push(toUpload);
        uploaded += 1;
        indexDirty = true;
      } else {
        updatedReconciledConversations.push(conv);
      }
    }
    resultConversations = updatedReconciledConversations;
  }

  const syncedAt = now();

  if (!deepEqual(mergedTombstones, remoteIndex.tombstones)) {
    indexDirty = true;
  }

  // 4. Atomically write updated index at the end if anything changed.
  if (indexDirty) {
    const nextIndex: SyncIndex = {
      version: 1,
      updatedAt: syncedAt,
      conversations: nextIndexConversations,
      tombstones: mergedTombstones,
    };
    indexFileId = await upsertAppDataJsonFile(
      fetchImpl,
      accessToken,
      indexFileId,
      SYNC_INDEX_FILENAME,
      nextIndex
    );
  }

  // 5. Clean up duplicate/corrupt extra index files only AFTER the merged index is persisted.
  for (const dupFileId of duplicateIndexFileIdsToDelete) {
    if (dupFileId === indexFileId) continue;
    try {
      await deleteAppDataFile(fetchImpl, accessToken, dupFileId);
    } catch (err) {
      if (err instanceof DriveAuthError) {
        throw err;
      }
      // Best-effort cleanup; merged index is already safely written.
    }
  }

  resultConversations.sort((a, b) => b.updatedAt - a.updatedAt);

  return {
    conversations: resultConversations,
    tombstones: mergedTombstones,
    uploaded,
    downloaded,
    deleted,
    syncedAt,
  };
}

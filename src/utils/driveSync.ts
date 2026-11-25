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

async function driveFetch(
  fetchImpl: typeof fetch,
  accessToken: string,
  url: string,
  init: RequestInit = {}
): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${accessToken}`);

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
    const details = await safeReadErrorText(response);
    throw new DriveApiError(
      response.status,
      `Google Drive API request failed (${response.status})`,
      details || undefined
    );
  }

  return response;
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
  const data = (await response.json()) as {
    user?: { emailAddress?: string; displayName?: string };
  };

  const emailAddress = data.user?.emailAddress?.trim();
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

async function findAppDataFileByName(
  fetchImpl: typeof fetch,
  accessToken: string,
  name: string
): Promise<DriveFileListItem | null> {
  const q = `name='${escapeDriveQueryValue(name)}' and trashed=false`;
  const params = new URLSearchParams({
    spaces: 'appDataFolder',
    q,
    fields: 'files(id,name,modifiedTime)',
    orderBy: 'modifiedTime desc',
    pageSize: '10',
  });
  const url = `${DRIVE_API_BASE}/files?${params.toString()}`;
  const response = await driveFetch(fetchImpl, accessToken, url, { method: 'GET' });
  const data = (await response.json()) as { files?: DriveFileListItem[] };
  return data.files && data.files.length > 0 ? data.files[0] : null;
}

async function downloadAppDataJson<T>(
  fetchImpl: typeof fetch,
  accessToken: string,
  fileId: string
): Promise<T> {
  const url = `${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}?alt=media`;
  const response = await driveFetch(fetchImpl, accessToken, url, { method: 'GET' });
  return (await response.json()) as T;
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

  const created = (await response.json()) as { id?: string };
  if (!created.id) {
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
  const updated = (await response.json()) as { id?: string };
  return updated.id || fileId;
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
  const obj = (raw && typeof raw === 'object' ? raw : {}) as Partial<SyncIndex>;
  const conversations: Record<string, SyncIndexConversationEntry> = {};
  if (obj.conversations && typeof obj.conversations === 'object') {
    for (const [id, entry] of Object.entries(obj.conversations)) {
      if (
        entry &&
        typeof entry === 'object' &&
        typeof entry.driveFileId === 'string' &&
        typeof entry.updatedAt === 'number'
      ) {
        conversations[id] = {
          updatedAt: entry.updatedAt,
          driveFileId: entry.driveFileId,
        };
      }
    }
  }

  const tombstones: ConversationTombstones = {};
  if (obj.tombstones && typeof obj.tombstones === 'object') {
    for (const [id, ts] of Object.entries(obj.tombstones)) {
      if (typeof ts === 'number' && Number.isFinite(ts)) {
        tombstones[id] = ts;
      }
    }
  }

  return {
    version: 1,
    updatedAt: typeof obj.updatedAt === 'number' ? obj.updatedAt : 0,
    conversations,
    tombstones,
  };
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
  return merged;
}

function mergeConversationNotes(
  newerNotes: ConversationNotes | undefined,
  olderNotes: ConversationNotes | undefined
): ConversationNotes | undefined {
  if (!newerNotes && !olderNotes) return undefined;
  if (!newerNotes) return olderNotes;
  if (!olderNotes) return newerNotes;

  const docTitle = newerNotes.docTitle || olderNotes.docTitle;

  // Merge highlights by highlight.id, keeping the one with the newer updatedAt.
  const olderHighlightMap = new Map<string, ChatNoteHighlight>();
  for (const h of olderNotes.highlights) {
    olderHighlightMap.set(h.id, h);
  }

  const mergedHighlights: ChatNoteHighlight[] = [];
  const seenHighlightIds = new Set<string>();

  for (const nh of newerNotes.highlights) {
    seenHighlightIds.add(nh.id);
    const oh = olderHighlightMap.get(nh.id);
    if (!oh) {
      mergedHighlights.push(nh);
    } else {
      mergedHighlights.push(nh.updatedAt >= oh.updatedAt ? nh : oh);
    }
  }

  for (const oh of olderNotes.highlights) {
    if (!seenHighlightIds.has(oh.id)) {
      seenHighlightIds.add(oh.id);
      mergedHighlights.push(oh);
    }
  }

  // Merge blocks without losing blocks from either side.
  const mergedBlocks: NoteDocumentBlock[] = [...newerNotes.blocks];
  const seenBlockIds = new Set(newerNotes.blocks.map((b) => b.id));
  const seenCalloutHighlightIds = new Set(
    newerNotes.blocks
      .filter((b): b is Extract<NoteDocumentBlock, { type: 'callout' }> => b.type === 'callout')
      .map((b) => b.highlightId)
  );

  for (const ob of olderNotes.blocks) {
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
  const localIsNewer = local.updatedAt >= remote.updatedAt;
  const newer = localIsNewer ? local : remote;
  const older = localIsNewer ? remote : local;

  const mergedNodes: Record<string, ChatNode> = {};
  const allNodeIds = new Set([...Object.keys(older.nodes), ...Object.keys(newer.nodes)]);
  for (const nodeId of allNodeIds) {
    const newerNode = newer.nodes[nodeId];
    const olderNode = older.nodes[nodeId];
    if (newerNode && olderNode) {
      mergedNodes[nodeId] = mergeChatNode(newerNode, olderNode);
    } else if (newerNode) {
      mergedNodes[nodeId] = newerNode;
    } else if (olderNode) {
      mergedNodes[nodeId] = olderNode;
    }
  }

  const combinedRootIds = uniqueOrderedStrings(newer.rootIds, older.rootIds);
  const rootIds =
    Object.keys(mergedNodes).length > 0
      ? combinedRootIds.filter((id) => Boolean(mergedNodes[id]))
      : combinedRootIds;

  let activeNodeId: string | null = newer.activeNodeId;
  if (activeNodeId !== null && !mergedNodes[activeNodeId]) {
    activeNodeId =
      older.activeNodeId !== null && mergedNodes[older.activeNodeId] ? older.activeNodeId : null;
  }

  const linkedGeminiChatIds = uniqueOrderedStrings(
    newer.linkedGeminiChatIds,
    older.linkedGeminiChatIds
  );

  const mergedNotes = mergeConversationNotes(newer.notes, older.notes);

  const result: Conversation = {
    id: local.id,
    title: newer.title,
    createdAt: Math.min(local.createdAt, remote.createdAt),
    updatedAt: Math.max(local.updatedAt, remote.updatedAt),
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
  if (rootGeminiChatId !== undefined) result.rootGeminiChatId = rootGeminiChatId;

  if (linkedGeminiChatIds.length > 0) {
    result.linkedGeminiChatIds = linkedGeminiChatIds;
  }

  if (newer.pinned !== undefined) {
    result.pinned = newer.pinned;
  }

  if (mergedNotes !== undefined) {
    result.notes = mergedNotes;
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

  // 1. Read or initialize remote sync index.
  const existingIndexFile = await findAppDataFileByName(
    fetchImpl,
    accessToken,
    SYNC_INDEX_FILENAME
  );

  let remoteIndex: SyncIndex;
  let indexFileId: string | null = existingIndexFile?.id ?? null;

  if (indexFileId) {
    try {
      const rawIndex = await downloadAppDataJson<unknown>(fetchImpl, accessToken, indexFileId);
      remoteIndex = normalizeSyncIndex(rawIndex);
    } catch (err) {
      if (err instanceof DriveApiError && err.status === 404) {
        indexFileId = null;
        remoteIndex = normalizeSyncIndex(null);
      } else {
        throw err;
      }
    }
  } else {
    remoteIndex = normalizeSyncIndex(null);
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
  const resultConversations: Conversation[] = [];

  let uploaded = 0;
  let downloaded = 0;
  let deleted = 0;
  let indexDirty = indexFileId === null;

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
      const driveFileId = remoteMeta
        ? await updateAppDataJsonFile(fetchImpl, accessToken, remoteMeta.driveFileId, aliveLocal)
        : await createAppDataJsonFile(
            fetchImpl,
            accessToken,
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
      let remoteConv: Conversation;
      try {
        remoteConv = await downloadAppDataJson<Conversation>(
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
        throw err;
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
        remoteConv = await downloadAppDataJson<Conversation>(
          fetchImpl,
          accessToken,
          aliveRemote.driveFileId
        );
      } catch (err) {
        if (err instanceof DriveApiError && err.status === 404) {
          remoteConv = null;
        } else {
          throw err;
        }
      }

      if (!remoteConv) {
        // Remote file missing; re-upload local conversation.
        const driveFileId = await createAppDataJsonFile(
          fetchImpl,
          accessToken,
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
        const driveFileId = await updateAppDataJsonFile(
          fetchImpl,
          accessToken,
          aliveRemote.driveFileId,
          merged
        );
        nextIndexConversations[convId] = {
          updatedAt: merged.updatedAt,
          driveFileId,
        };
        uploaded += 1;
        indexDirty = true;
      } else {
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
    if (indexFileId) {
      await updateAppDataJsonFile(fetchImpl, accessToken, indexFileId, nextIndex);
    } else {
      await createAppDataJsonFile(fetchImpl, accessToken, SYNC_INDEX_FILENAME, nextIndex);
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

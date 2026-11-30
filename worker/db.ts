import type {
  BranchColorScope,
  BranchStatus,
  ChatAttachment,
  ChatNode,
  ChatNoteHighlight,
  ContextMode,
  Conversation,
  ConversationNotes,
  GeminiModelId,
  HighlightAnchor,
  IntelligencePresetId,
  MessageRole,
  NoteDocumentBlock,
} from '../src/types/chat';
import type { D1Database, D1PreparedStatement } from './env';

export interface SyncRequestPayload {
  conversations: Conversation[];
  tombstones?: Record<string, number>;
  since?: number;
}

export interface SyncResponsePayload {
  conversations: Conversation[];
  tombstones: Record<string, number>;
  uploaded: number;
  downloaded: number;
  deleted: number;
  syncedAt: number;
}

export interface ImportRequestPayload {
  conversations: Conversation[];
  tombstones?: Record<string, number>;
}

export interface ImportResponsePayload {
  imported: number;
  merged: number;
  skipped: number;
  total: number;
  syncedAt: number;
}

export interface SearchHit {
  conversationId: string;
  conversationTitle: string;
  nodeId: string;
  role: 'user' | 'model';
  branchLabel?: string;
  sourceQuote?: string;
  snippet: string;
  createdAt: number;
}

export interface UserPrefsRecord {
  prefs: Record<string, unknown>;
  updatedAt: number;
}

export interface MediaRecord {
  id: string;
  userId: string;
  r2Key: string;
  sha256: string;
  mimeType: string;
  size: number;
  filename?: string;
  sourceUrl?: string;
  createdAt: number;
}

export interface DeletedNoteState {
  deletedHighlights?: Record<string, number>;
  deletedBlocks?: Record<string, number>;
}

interface ConversationRow {
  user_id: string;
  id: string;
  title: string;
  created_at: number;
  updated_at: number;
  active_node_id: string | null;
  model: string;
  preset_id: string | null;
  context_mode: string | null;
  root_gemini_chat_id: string | null;
  linked_gemini_chat_ids_json: string | null;
  root_ids_json: string;
  pinned: number;
  notes_doc_title: string | null;
  deleted_node_ids_json: string | null;
}

interface ChatNodeRow {
  user_id: string;
  conversation_id: string;
  id: string;
  parent_id: string | null;
  role: string;
  content: string;
  created_at: number;
  branch_label: string | null;
  source_quote: string | null;
  is_branch_start: number;
  status: string | null;
  model: string | null;
  preset_id: string | null;
  gemini_model_label: string | null;
  error: string | null;
  gemini_chat_id: string | null;
  gemini_chat_url: string | null;
  branch_color: string | null;
  branch_color_scope: string | null;
  token_count: number | null;
  merge_parent_ids_json: string | null;
  merge_source_node_ids_json: string | null;
  attachments_json: string | null;
  feedback: string | null;
}

interface NoteHighlightRow {
  user_id: string;
  conversation_id: string;
  id: string;
  node_id: string;
  quote: string;
  anchor_json: string | null;
  color: string;
  emoji: string;
  title: string | null;
  note: string;
  source_branch_label: string | null;
  orphaned: number;
  created_at: number;
  updated_at: number;
  deleted_at: number | null;
}

interface NoteBlockRow {
  user_id: string;
  conversation_id: string;
  id: string;
  position: number;
  type: string;
  content: string | null;
  highlight_id: string | null;
  deleted_at: number | null;
}

interface TombstoneRow {
  conversation_id: string;
  deleted_at: number;
}

interface DeletedNoteRow {
  conversation_id: string;
  id: string;
  deleted_at: number;
}

interface UserPrefsRow {
  prefs_json: string;
  updated_at: number;
}

interface MediaObjectRow {
  id: string;
  user_id: string;
  r2_key: string;
  sha256: string;
  mime_type: string;
  size: number;
  filename: string | null;
  source_url: string | null;
  created_at: number;
}

interface SearchRow {
  conversation_id: string;
  conversation_title: string;
  node_id: string;
  role: string;
  branch_label: string | null;
  source_quote: string | null;
  content: string;
  created_at: number;
  fts_snippet?: string | null;
}

function parseJsonSafe<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function uniqueOrderedStrings(
  primary: string[] | undefined,
  secondary: string[] | undefined
): string[] {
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
    content: newerNode.content !== '' ? newerNode.content : olderNode.content,
    branchColor: newerNode.branchColor,
    branchColorScope: newerNode.branchColorScope,
    branchLabel: newerNode.branchLabel,
    error: newerNode.error,
    feedback: newerNode.feedback,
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

function isHighlightTombstoned(
  highlight: ChatNoteHighlight,
  deletedHighlights: Record<string, number> | undefined
): boolean {
  const deletedAt = deletedHighlights?.[highlight.id];
  if (typeof deletedAt !== 'number' || !Number.isFinite(deletedAt) || deletedAt <= 0) {
    return false;
  }
  const updatedAt = Number.isFinite(highlight.updatedAt) ? highlight.updatedAt : 0;
  return deletedAt >= updatedAt;
}

function isBlockTombstoned(
  block: NoteDocumentBlock,
  olderUpdatedAt: number,
  deletedBlocks: Record<string, number> | undefined
): boolean {
  const deletedAt = deletedBlocks?.[block.id];
  if (typeof deletedAt !== 'number' || !Number.isFinite(deletedAt) || deletedAt <= 0) {
    return false;
  }
  return deletedAt >= olderUpdatedAt;
}

function mergeConversationNotes(
  newerNotes: ConversationNotes | undefined,
  olderNotes: ConversationNotes | undefined,
  newerUpdatedAt: number,
  olderUpdatedAt: number,
  deletedNoteState?: DeletedNoteState
): ConversationNotes | undefined {
  if (!newerNotes && !olderNotes) return undefined;

  const deletedHighlights = deletedNoteState?.deletedHighlights;
  const deletedBlocks = deletedNoteState?.deletedBlocks;

  if (!newerNotes) {
    const olderHighlights = Array.isArray(olderNotes!.highlights) ? olderNotes!.highlights : [];
    const olderBlocks = Array.isArray(olderNotes!.blocks) ? olderNotes!.blocks : [];
    return {
      docTitle: olderNotes!.docTitle ?? '',
      highlights: olderHighlights.filter((h) => !isHighlightTombstoned(h, deletedHighlights)),
      blocks: olderBlocks.filter((b) => !isBlockTombstoned(b, olderUpdatedAt, deletedBlocks)),
    };
  }

  if (!olderNotes) {
    const newerHighlights = Array.isArray(newerNotes.highlights) ? newerNotes.highlights : [];
    const newerBlocks = Array.isArray(newerNotes.blocks) ? newerNotes.blocks : [];
    return {
      docTitle: newerNotes.docTitle ?? '',
      highlights: newerHighlights.filter((h) => !isHighlightTombstoned(h, deletedHighlights)),
      blocks: newerBlocks.filter((b) => !isBlockTombstoned(b, olderUpdatedAt, deletedBlocks)),
    };
  }

  const docTitle = newerNotes.docTitle || olderNotes.docTitle || '';
  const newerHighlights = Array.isArray(newerNotes.highlights) ? newerNotes.highlights : [];
  const olderHighlights = Array.isArray(olderNotes.highlights) ? olderNotes.highlights : [];
  const newerBlocks = Array.isArray(newerNotes.blocks) ? newerNotes.blocks : [];
  const olderBlocks = Array.isArray(olderNotes.blocks) ? olderNotes.blocks : [];

  const newerIsStrictlyNewer = newerUpdatedAt > olderUpdatedAt;

  const olderHighlightMap = new Map<string, ChatNoteHighlight>();
  for (const h of olderHighlights) {
    olderHighlightMap.set(h.id, h);
  }

  const mergedHighlights: ChatNoteHighlight[] = [];
  const seenHighlightIds = new Set<string>();

  for (const nh of newerHighlights) {
    seenHighlightIds.add(nh.id);
    const oh = olderHighlightMap.get(nh.id);
    const candidate = oh ? (nh.updatedAt >= oh.updatedAt ? nh : oh) : nh;
    if (!isHighlightTombstoned(candidate, deletedHighlights)) {
      mergedHighlights.push(candidate);
    }
  }

  for (const oh of olderHighlights) {
    if (seenHighlightIds.has(oh.id)) continue;
    seenHighlightIds.add(oh.id);
    if (isHighlightTombstoned(oh, deletedHighlights)) continue;
    // Respect deletion from strictly newer side when olderHighlight wasn't updated after newer.updatedAt.
    if (newerIsStrictlyNewer && oh.updatedAt <= newerUpdatedAt) continue;
    mergedHighlights.push(oh);
  }

  const mergedBlocks: NoteDocumentBlock[] = [];
  const seenBlockIds = new Set<string>();
  const seenCalloutHighlightIds = new Set<string>();

  for (const nb of newerBlocks) {
    if (isBlockTombstoned(nb, olderUpdatedAt, deletedBlocks)) continue;
    if (seenBlockIds.has(nb.id)) continue;
    seenBlockIds.add(nb.id);
    if (nb.type === 'callout') {
      seenCalloutHighlightIds.add(nb.highlightId);
    }
    mergedBlocks.push(nb);
  }

  for (const ob of olderBlocks) {
    if (seenBlockIds.has(ob.id)) continue;
    if (ob.type === 'callout' && seenCalloutHighlightIds.has(ob.highlightId)) {
      continue;
    }
    if (isBlockTombstoned(ob, olderUpdatedAt, deletedBlocks)) continue;
    // Respect block deletion from strictly newer side.
    if (newerIsStrictlyNewer) continue;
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
 * Losslessly merges two versions of the same Conversation while honoring
 * node tombstones and note highlight/block soft-deletion tombstones.
 */
export function mergeConversations(
  local: Conversation,
  remote: Conversation,
  deletedNoteState?: DeletedNoteState
): Conversation {
  const localUpdatedAt = Number.isFinite(local.updatedAt) ? local.updatedAt : 0;
  const remoteUpdatedAt = Number.isFinite(remote.updatedAt) ? remote.updatedAt : 0;
  const localCreatedAt = Number.isFinite(local.createdAt) ? local.createdAt : localUpdatedAt;
  const remoteCreatedAt = Number.isFinite(remote.createdAt) ? remote.createdAt : remoteUpdatedAt;

  const localIsNewer = localUpdatedAt >= remoteUpdatedAt;
  const newer = localIsNewer ? local : remote;
  const older = localIsNewer ? remote : local;
  const newerUpdatedAt = localIsNewer ? localUpdatedAt : remoteUpdatedAt;
  const olderUpdatedAt = localIsNewer ? remoteUpdatedAt : localUpdatedAt;

  const newerNodes =
    newer.nodes && typeof newer.nodes === 'object' && !Array.isArray(newer.nodes) ? newer.nodes : {};
  const olderNodes =
    older.nodes && typeof older.nodes === 'object' && !Array.isArray(older.nodes) ? older.nodes : {};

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

  if (hasDeletedNodes) {
    for (const [id, node] of Object.entries(mergedNodes)) {
      const cleanedParents = node.mergeParentIds?.filter(
        (pid) => mergedDeletedNodeIds[pid] === undefined
      );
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

  const mergedNotes = mergeConversationNotes(
    newer.notes,
    older.notes,
    newerUpdatedAt,
    olderUpdatedAt,
    deletedNoteState
  );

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

function normalizeConversationForCompare(conv: Conversation): Conversation {
  const normalized: Conversation = {
    ...conv,
    pinned: conv.pinned ? true : undefined,
    linkedGeminiChatIds:
      conv.linkedGeminiChatIds && conv.linkedGeminiChatIds.length > 0
        ? conv.linkedGeminiChatIds
        : undefined,
    deletedNodeIds:
      conv.deletedNodeIds && Object.keys(conv.deletedNodeIds).length > 0
        ? conv.deletedNodeIds
        : undefined,
  };
  if (normalized.pinned === undefined) delete normalized.pinned;
  if (normalized.linkedGeminiChatIds === undefined) delete normalized.linkedGeminiChatIds;
  if (normalized.deletedNodeIds === undefined) delete normalized.deletedNodeIds;
  return normalized;
}

function conversationsEqual(a: Conversation, b: Conversation): boolean {
  return deepEqual(normalizeConversationForCompare(a), normalizeConversationForCompare(b));
}

function mapChatNodeRow(row: ChatNodeRow): ChatNode {
  const node: ChatNode = {
    id: row.id,
    parentId: row.parent_id ?? null,
    role: row.role as MessageRole,
    content: row.content,
    createdAt: row.created_at,
  };
  if (row.branch_label !== null) node.branchLabel = row.branch_label;
  if (row.source_quote !== null) node.sourceQuote = row.source_quote;
  if (row.is_branch_start) node.isBranchStart = true;
  if (row.status !== null) node.status = row.status as BranchStatus;
  if (row.model !== null) node.model = row.model as GeminiModelId;
  if (row.preset_id !== null) node.presetId = row.preset_id as IntelligencePresetId;
  if (row.gemini_model_label !== null) node.geminiModelLabel = row.gemini_model_label;
  if (row.error !== null) node.error = row.error;
  if (row.gemini_chat_id !== null) node.geminiChatId = row.gemini_chat_id;
  if (row.gemini_chat_url !== null) node.geminiChatUrl = row.gemini_chat_url;
  if (row.branch_color !== null) node.branchColor = row.branch_color;
  if (row.branch_color_scope !== null) {
    node.branchColorScope = row.branch_color_scope as BranchColorScope;
  }
  if (row.token_count !== null) node.tokenCount = row.token_count;

  const mergeParentIds = parseJsonSafe<string[] | null>(row.merge_parent_ids_json, null);
  if (Array.isArray(mergeParentIds)) node.mergeParentIds = mergeParentIds;

  const mergeSourceNodeIds = parseJsonSafe<string[] | null>(
    row.merge_source_node_ids_json,
    null
  );
  if (Array.isArray(mergeSourceNodeIds)) node.mergeSourceNodeIds = mergeSourceNodeIds;

  const attachments = parseJsonSafe<ChatAttachment[] | null>(row.attachments_json, null);
  if (Array.isArray(attachments)) node.attachments = attachments;

  if (row.feedback === 'good' || row.feedback === 'bad') {
    node.feedback = row.feedback;
  }
  return node;
}

function mapHighlightRow(row: NoteHighlightRow): ChatNoteHighlight {
  const highlight: ChatNoteHighlight = {
    id: row.id,
    nodeId: row.node_id,
    quote: row.quote,
    color: row.color,
    emoji: row.emoji,
    note: row.note,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
  const anchor = parseJsonSafe<HighlightAnchor | null>(row.anchor_json, null);
  if (anchor) highlight.anchor = anchor;
  if (row.title !== null) highlight.title = row.title;
  if (row.source_branch_label !== null) highlight.sourceBranchLabel = row.source_branch_label;
  if (row.orphaned) highlight.orphaned = true;
  return highlight;
}

function mapBlockRow(row: NoteBlockRow): NoteDocumentBlock {
  if (row.type === 'callout') {
    return {
      id: row.id,
      type: 'callout',
      highlightId: row.highlight_id ?? '',
    };
  }
  return {
    id: row.id,
    type: 'thought',
    content: row.content ?? '',
  };
}

function hydrateConversation(
  row: ConversationRow,
  nodeRows: ChatNodeRow[],
  highlightRows: NoteHighlightRow[],
  blockRows: NoteBlockRow[]
): Conversation {
  const nodes: Record<string, ChatNode> = {};
  for (const nr of nodeRows) {
    nodes[nr.id] = mapChatNodeRow(nr);
  }

  const rootIds = parseJsonSafe<string[]>(row.root_ids_json, []);
  const conv: Conversation = {
    id: row.id,
    title: row.title,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    rootIds: Array.isArray(rootIds) ? rootIds : [],
    nodes,
    activeNodeId: row.active_node_id ?? null,
    model: row.model as GeminiModelId,
  };

  if (row.preset_id !== null) conv.presetId = row.preset_id as IntelligencePresetId;
  if (row.context_mode !== null) conv.contextMode = row.context_mode as ContextMode;
  if (row.root_gemini_chat_id !== null) conv.rootGeminiChatId = row.root_gemini_chat_id;

  const linkedIds = parseJsonSafe<string[] | null>(row.linked_gemini_chat_ids_json, null);
  if (Array.isArray(linkedIds) && linkedIds.length > 0) {
    conv.linkedGeminiChatIds = linkedIds;
  }

  if (row.pinned) {
    conv.pinned = true;
  }

  if (row.notes_doc_title !== null || highlightRows.length > 0 || blockRows.length > 0) {
    conv.notes = {
      docTitle: row.notes_doc_title ?? '',
      highlights: highlightRows.map(mapHighlightRow),
      blocks: blockRows.map(mapBlockRow),
    };
  }

  const deletedNodeIds = parseJsonSafe<Record<string, number> | null>(
    row.deleted_node_ids_json,
    null
  );
  if (
    deletedNodeIds &&
    typeof deletedNodeIds === 'object' &&
    !Array.isArray(deletedNodeIds) &&
    Object.keys(deletedNodeIds).length > 0
  ) {
    conv.deletedNodeIds = deletedNodeIds;
  }

  return conv;
}

function groupRowsByConversationId<T extends { conversation_id: string }>(
  rows: T[]
): Map<string, T[]> {
  const map = new Map<string, T[]>();
  for (const row of rows) {
    const list = map.get(row.conversation_id);
    if (list) {
      list.push(row);
    } else {
      map.set(row.conversation_id, [row]);
    }
  }
  return map;
}

export async function listConversations(
  db: D1Database,
  userId: string,
  options?: { since?: number }
): Promise<{ conversations: Conversation[]; tombstones: Record<string, number> }> {
  const hasSince = typeof options?.since === 'number' && Number.isFinite(options.since);

  const convStmt = hasSince
    ? db
        .prepare(
          'SELECT * FROM conversations WHERE user_id = ? AND updated_at >= ? ORDER BY updated_at DESC'
        )
        .bind(userId, options!.since!)
    : db.prepare('SELECT * FROM conversations WHERE user_id = ? ORDER BY updated_at DESC').bind(userId);

  const tombstoneStmt = db
    .prepare('SELECT conversation_id, deleted_at FROM conversation_tombstones WHERE user_id = ?')
    .bind(userId);

  const [convResult, tombstoneResult] = await Promise.all([
    convStmt.all<ConversationRow>(),
    tombstoneStmt.all<TombstoneRow>(),
  ]);

  const tombstones: Record<string, number> = {};
  for (const row of tombstoneResult.results) {
    tombstones[row.conversation_id] = row.deleted_at;
  }

  if (convResult.results.length === 0) {
    return { conversations: [], tombstones };
  }

  const nodesStmt = hasSince
    ? db
        .prepare(
          `SELECT n.* FROM chat_nodes n
           INNER JOIN conversations c ON n.user_id = c.user_id AND n.conversation_id = c.id
           WHERE c.user_id = ? AND c.updated_at >= ?
           ORDER BY n.created_at ASC`
        )
        .bind(userId, options!.since!)
    : db
        .prepare('SELECT * FROM chat_nodes WHERE user_id = ? ORDER BY created_at ASC')
        .bind(userId);

  const highlightsStmt = hasSince
    ? db
        .prepare(
          `SELECT h.* FROM note_highlights h
           INNER JOIN conversations c ON h.user_id = c.user_id AND h.conversation_id = c.id
           WHERE c.user_id = ? AND c.updated_at >= ? AND h.deleted_at IS NULL
           ORDER BY h.created_at ASC`
        )
        .bind(userId, options!.since!)
    : db
        .prepare(
          'SELECT * FROM note_highlights WHERE user_id = ? AND deleted_at IS NULL ORDER BY created_at ASC'
        )
        .bind(userId);

  const blocksStmt = hasSince
    ? db
        .prepare(
          `SELECT b.* FROM note_blocks b
           INNER JOIN conversations c ON b.user_id = c.user_id AND b.conversation_id = c.id
           WHERE c.user_id = ? AND c.updated_at >= ? AND b.deleted_at IS NULL
           ORDER BY b.position ASC`
        )
        .bind(userId, options!.since!)
    : db
        .prepare(
          'SELECT * FROM note_blocks WHERE user_id = ? AND deleted_at IS NULL ORDER BY position ASC'
        )
        .bind(userId);

  const [nodesRes, highlightsRes, blocksRes] = await Promise.all([
    nodesStmt.all<ChatNodeRow>(),
    highlightsStmt.all<NoteHighlightRow>(),
    blocksStmt.all<NoteBlockRow>(),
  ]);

  const nodesByConv = groupRowsByConversationId(nodesRes.results);
  const highlightsByConv = groupRowsByConversationId(highlightsRes.results);
  const blocksByConv = groupRowsByConversationId(blocksRes.results);

  const conversations = convResult.results.map((row) =>
    hydrateConversation(
      row,
      nodesByConv.get(row.id) ?? [],
      highlightsByConv.get(row.id) ?? [],
      blocksByConv.get(row.id) ?? []
    )
  );

  return { conversations, tombstones };
}

export async function getConversation(
  db: D1Database,
  userId: string,
  conversationId: string
): Promise<Conversation | null> {
  const row = await db
    .prepare('SELECT * FROM conversations WHERE user_id = ? AND id = ?')
    .bind(userId, conversationId)
    .first<ConversationRow>();

  if (!row) return null;

  const [nodesRes, highlightsRes, blocksRes] = await Promise.all([
    db
      .prepare(
        'SELECT * FROM chat_nodes WHERE user_id = ? AND conversation_id = ? ORDER BY created_at ASC'
      )
      .bind(userId, conversationId)
      .all<ChatNodeRow>(),
    db
      .prepare(
        'SELECT * FROM note_highlights WHERE user_id = ? AND conversation_id = ? AND deleted_at IS NULL ORDER BY created_at ASC'
      )
      .bind(userId, conversationId)
      .all<NoteHighlightRow>(),
    db
      .prepare(
        'SELECT * FROM note_blocks WHERE user_id = ? AND conversation_id = ? AND deleted_at IS NULL ORDER BY position ASC'
      )
      .bind(userId, conversationId)
      .all<NoteBlockRow>(),
  ]);

  return hydrateConversation(row, nodesRes.results, highlightsRes.results, blocksRes.results);
}

export async function upsertConversation(
  db: D1Database,
  userId: string,
  conversation: Conversation,
  now: () => number = Date.now
): Promise<Conversation> {
  const softDeleteTs = Math.max(conversation.updatedAt, now());
  const statements: D1PreparedStatement[] = [];

  const linkedJson =
    conversation.linkedGeminiChatIds && conversation.linkedGeminiChatIds.length > 0
      ? JSON.stringify(conversation.linkedGeminiChatIds)
      : null;
  const deletedNodesJson =
    conversation.deletedNodeIds && Object.keys(conversation.deletedNodeIds).length > 0
      ? JSON.stringify(conversation.deletedNodeIds)
      : null;
  const notesDocTitle = conversation.notes ? (conversation.notes.docTitle ?? '') : null;

  statements.push(
    db
      .prepare(
        `INSERT INTO conversations (
           user_id, id, title, created_at, updated_at, active_node_id, model,
           preset_id, context_mode, root_gemini_chat_id, linked_gemini_chat_ids_json,
           root_ids_json, pinned, notes_doc_title, deleted_node_ids_json
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id, id) DO UPDATE SET
           title = excluded.title,
           created_at = excluded.created_at,
           updated_at = excluded.updated_at,
           active_node_id = excluded.active_node_id,
           model = excluded.model,
           preset_id = excluded.preset_id,
           context_mode = excluded.context_mode,
           root_gemini_chat_id = excluded.root_gemini_chat_id,
           linked_gemini_chat_ids_json = excluded.linked_gemini_chat_ids_json,
           root_ids_json = excluded.root_ids_json,
           pinned = excluded.pinned,
           notes_doc_title = excluded.notes_doc_title,
           deleted_node_ids_json = excluded.deleted_node_ids_json`
      )
      .bind(
        userId,
        conversation.id,
        conversation.title,
        conversation.createdAt,
        conversation.updatedAt,
        conversation.activeNodeId ?? null,
        conversation.model,
        conversation.presetId ?? null,
        conversation.contextMode ?? null,
        conversation.rootGeminiChatId ?? null,
        linkedJson,
        JSON.stringify(conversation.rootIds ?? []),
        conversation.pinned ? 1 : 0,
        notesDocTitle,
        deletedNodesJson
      )
  );

  // Clear any tombstone for this conversation when upserted directly or resurrected with newer timestamp.
  statements.push(
    db
      .prepare('DELETE FROM conversation_tombstones WHERE user_id = ? AND conversation_id = ?')
      .bind(userId, conversation.id)
  );

  // Replace chat nodes atomically; triggers keep chat_nodes_fts in sync.
  statements.push(
    db
      .prepare('DELETE FROM chat_nodes WHERE user_id = ? AND conversation_id = ?')
      .bind(userId, conversation.id)
  );

  const nodes = Object.values(conversation.nodes ?? {});
  for (const node of nodes) {
    statements.push(
      db
        .prepare(
          `INSERT INTO chat_nodes (
             user_id, conversation_id, id, parent_id, role, content, created_at,
             branch_label, source_quote, is_branch_start, status, model, preset_id,
             gemini_model_label, error, gemini_chat_id, gemini_chat_url, branch_color,
             branch_color_scope, token_count, merge_parent_ids_json,
             merge_source_node_ids_json, attachments_json, feedback
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          userId,
          conversation.id,
          node.id,
          node.parentId ?? null,
          node.role,
          node.content,
          node.createdAt,
          node.branchLabel ?? null,
          node.sourceQuote ?? null,
          node.isBranchStart ? 1 : 0,
          node.status ?? null,
          node.model ?? null,
          node.presetId ?? null,
          node.geminiModelLabel ?? null,
          node.error ?? null,
          node.geminiChatId ?? null,
          node.geminiChatUrl ?? null,
          node.branchColor ?? null,
          node.branchColorScope ?? null,
          node.tokenCount ?? null,
          node.mergeParentIds ? JSON.stringify(node.mergeParentIds) : null,
          node.mergeSourceNodeIds ? JSON.stringify(node.mergeSourceNodeIds) : null,
          node.attachments ? JSON.stringify(node.attachments) : null,
          node.feedback ?? null
        )
    );
  }

  // Soft-delete any previously active highlights before re-activating current highlights.
  statements.push(
    db
      .prepare(
        'UPDATE note_highlights SET deleted_at = ? WHERE user_id = ? AND conversation_id = ? AND deleted_at IS NULL'
      )
      .bind(softDeleteTs, userId, conversation.id)
  );

  const highlights = conversation.notes?.highlights ?? [];
  for (const h of highlights) {
    statements.push(
      db
        .prepare(
          `INSERT INTO note_highlights (
             user_id, conversation_id, id, node_id, quote, anchor_json, color, emoji,
             title, note, source_branch_label, orphaned, created_at, updated_at, deleted_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
           ON CONFLICT(user_id, conversation_id, id) DO UPDATE SET
             node_id = excluded.node_id,
             quote = excluded.quote,
             anchor_json = excluded.anchor_json,
             color = excluded.color,
             emoji = excluded.emoji,
             title = excluded.title,
             note = excluded.note,
             source_branch_label = excluded.source_branch_label,
             orphaned = excluded.orphaned,
             created_at = excluded.created_at,
             updated_at = excluded.updated_at,
             deleted_at = NULL`
        )
        .bind(
          userId,
          conversation.id,
          h.id,
          h.nodeId,
          h.quote,
          h.anchor ? JSON.stringify(h.anchor) : null,
          h.color,
          h.emoji,
          h.title ?? null,
          h.note,
          h.sourceBranchLabel ?? null,
          h.orphaned ? 1 : 0,
          h.createdAt,
          h.updatedAt
        )
    );
  }

  // Soft-delete any previously active blocks before re-activating current blocks with positions.
  statements.push(
    db
      .prepare(
        'UPDATE note_blocks SET deleted_at = ? WHERE user_id = ? AND conversation_id = ? AND deleted_at IS NULL'
      )
      .bind(softDeleteTs, userId, conversation.id)
  );

  const blocks = conversation.notes?.blocks ?? [];
  for (let i = 0; i < blocks.length; i += 1) {
    const b = blocks[i];
    statements.push(
      db
        .prepare(
          `INSERT INTO note_blocks (
             user_id, conversation_id, id, position, type, content, highlight_id, deleted_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL)
           ON CONFLICT(user_id, conversation_id, id) DO UPDATE SET
             position = excluded.position,
             type = excluded.type,
             content = excluded.content,
             highlight_id = excluded.highlight_id,
             deleted_at = NULL`
        )
        .bind(
          userId,
          conversation.id,
          b.id,
          i,
          b.type,
          b.type === 'thought' ? b.content : null,
          b.type === 'callout' ? b.highlightId : null
        )
    );
  }

  await db.batch(statements);
  return conversation;
}

export async function deleteConversation(
  db: D1Database,
  userId: string,
  conversationId: string,
  deletedAt: number = Date.now()
): Promise<{ deleted: boolean; deletedAt: number }> {
  const results = await db.batch([
    db
      .prepare('DELETE FROM note_blocks WHERE user_id = ? AND conversation_id = ?')
      .bind(userId, conversationId),
    db
      .prepare('DELETE FROM note_highlights WHERE user_id = ? AND conversation_id = ?')
      .bind(userId, conversationId),
    db
      .prepare('DELETE FROM chat_nodes WHERE user_id = ? AND conversation_id = ?')
      .bind(userId, conversationId),
    db
      .prepare('DELETE FROM conversations WHERE user_id = ? AND id = ?')
      .bind(userId, conversationId),
    db
      .prepare(
        `INSERT INTO conversation_tombstones (user_id, conversation_id, deleted_at)
         VALUES (?, ?, ?)
         ON CONFLICT(user_id, conversation_id) DO UPDATE SET
           deleted_at = MAX(conversation_tombstones.deleted_at, excluded.deleted_at)`
      )
      .bind(userId, conversationId, deletedAt),
  ]);

  const tombstoneRow = await db
    .prepare(
      'SELECT deleted_at FROM conversation_tombstones WHERE user_id = ? AND conversation_id = ?'
    )
    .bind(userId, conversationId)
    .first<{ deleted_at: number }>();

  const convDeleteResult = results[3];
  const deleted = (convDeleteResult?.meta?.changes ?? 0) > 0;
  return {
    deleted,
    deletedAt: tombstoneRow?.deleted_at ?? deletedAt,
  };
}

async function loadDeletedNoteStateByConversation(
  db: D1Database,
  userId: string
): Promise<Map<string, DeletedNoteState>> {
  const [highlightRes, blockRes] = await Promise.all([
    db
      .prepare(
        'SELECT conversation_id, id, deleted_at FROM note_highlights WHERE user_id = ? AND deleted_at IS NOT NULL'
      )
      .bind(userId)
      .all<DeletedNoteRow>(),
    db
      .prepare(
        'SELECT conversation_id, id, deleted_at FROM note_blocks WHERE user_id = ? AND deleted_at IS NOT NULL'
      )
      .bind(userId)
      .all<DeletedNoteRow>(),
  ]);

  const map = new Map<string, DeletedNoteState>();
  const ensureState = (convId: string): DeletedNoteState => {
    let state = map.get(convId);
    if (!state) {
      state = {};
      map.set(convId, state);
    }
    return state;
  };

  for (const row of highlightRes.results) {
    const state = ensureState(row.conversation_id);
    if (!state.deletedHighlights) state.deletedHighlights = {};
    state.deletedHighlights[row.id] = row.deleted_at;
  }

  for (const row of blockRes.results) {
    const state = ensureState(row.conversation_id);
    if (!state.deletedBlocks) state.deletedBlocks = {};
    state.deletedBlocks[row.id] = row.deleted_at;
  }

  return map;
}

function mergeTombstoneMaps(
  d1Tombstones: Record<string, number>,
  incomingTombstones: Record<string, number> | undefined
): Record<string, number> {
  const merged: Record<string, number> = { ...d1Tombstones };
  if (!incomingTombstones || typeof incomingTombstones !== 'object') {
    return merged;
  }
  for (const [id, ts] of Object.entries(incomingTombstones)) {
    if (typeof ts === 'number' && Number.isFinite(ts) && ts > 0) {
      merged[id] = Math.max(merged[id] ?? 0, ts);
    }
  }
  return merged;
}

async function upsertTombstones(
  db: D1Database,
  userId: string,
  tombstonesToPersist: Array<[string, number]>
): Promise<void> {
  if (tombstonesToPersist.length === 0) return;
  const statements = tombstonesToPersist.map(([convId, ts]) =>
    db
      .prepare(
        `INSERT INTO conversation_tombstones (user_id, conversation_id, deleted_at)
         VALUES (?, ?, ?)
         ON CONFLICT(user_id, conversation_id) DO UPDATE SET
           deleted_at = MAX(conversation_tombstones.deleted_at, excluded.deleted_at)`
      )
      .bind(userId, convId, ts)
  );
  await db.batch(statements);
}

export async function syncConversations(
  db: D1Database,
  userId: string,
  payload: SyncRequestPayload,
  now: () => number = Date.now
): Promise<SyncResponsePayload> {
  const [{ conversations: d1List, tombstones: d1Tombstones }, deletedNoteStateByConv] =
    await Promise.all([listConversations(db, userId), loadDeletedNoteStateByConversation(db, userId)]);

  const d1Map = new Map<string, Conversation>();
  for (const conv of d1List) {
    d1Map.set(conv.id, conv);
  }

  const incomingMap = new Map<string, Conversation>();
  for (const conv of payload.conversations ?? []) {
    if (!conv || typeof conv.id !== 'string' || !conv.id) continue;
    const existingIncoming = incomingMap.get(conv.id);
    incomingMap.set(
      conv.id,
      existingIncoming ? mergeConversations(existingIncoming, conv) : conv
    );
  }

  const mergedTombstones = mergeTombstoneMaps(d1Tombstones, payload.tombstones);
  const allConvIds = new Set([...d1Map.keys(), ...incomingMap.keys()]);

  const resultConversations: Conversation[] = [];
  let uploaded = 0;
  let downloaded = 0;
  let deleted = 0;

  const tombstonesToClear: string[] = [];

  for (const convId of allConvIds) {
    const localConv = d1Map.get(convId);
    const remoteConv = incomingMap.get(convId);
    const deletedAt = mergedTombstones[convId];

    if (deletedAt !== undefined) {
      const localUpdatedAt = localConv?.updatedAt ?? -Infinity;
      const remoteUpdatedAt = remoteConv?.updatedAt ?? -Infinity;
      const maxUpdatedAt = Math.max(localUpdatedAt, remoteUpdatedAt);

      if (deletedAt >= maxUpdatedAt) {
        if (localConv) {
          await deleteConversation(db, userId, convId, deletedAt);
        } else if (d1Tombstones[convId] !== deletedAt) {
          await upsertTombstones(db, userId, [[convId, deletedAt]]);
        }
        deleted += 1;
        continue;
      }

      delete mergedTombstones[convId];
      tombstonesToClear.push(convId);
    }

    const aliveLocal =
      localConv && (deletedAt === undefined || localConv.updatedAt > deletedAt)
        ? localConv
        : undefined;
    const aliveRemote =
      remoteConv && (deletedAt === undefined || remoteConv.updatedAt > deletedAt)
        ? remoteConv
        : undefined;

    if (!aliveLocal && aliveRemote) {
      await upsertConversation(db, userId, aliveRemote, now);
      resultConversations.push(aliveRemote);
      uploaded += 1;
      continue;
    }

    if (aliveLocal && !aliveRemote) {
      resultConversations.push(aliveLocal);
      downloaded += 1;
      continue;
    }

    if (aliveLocal && aliveRemote) {
      if (conversationsEqual(aliveLocal, aliveRemote)) {
        resultConversations.push(aliveLocal);
        continue;
      }

      let merged = mergeConversations(
        aliveLocal,
        aliveRemote,
        deletedNoteStateByConv.get(convId)
      );

      const differsFromLocal = !conversationsEqual(merged, aliveLocal);
      const differsFromRemote = !conversationsEqual(merged, aliveRemote);

      if (differsFromLocal) {
        if (merged.updatedAt <= aliveLocal.updatedAt) {
          merged = {
            ...merged,
            updatedAt: Math.max(now(), aliveLocal.updatedAt + 1),
          };
        }
        await upsertConversation(db, userId, merged, now);
        uploaded += 1;
      }

      if (differsFromRemote) {
        downloaded += 1;
      }

      resultConversations.push(merged);
    }
  }

  // Persist any remaining incoming tombstones that weren't tied to an existing D1 conversation.
  const tombstonesToPersist: Array<[string, number]> = [];
  for (const [convId, ts] of Object.entries(mergedTombstones)) {
    if (d1Tombstones[convId] !== ts) {
      tombstonesToPersist.push([convId, ts]);
    }
  }
  await upsertTombstones(db, userId, tombstonesToPersist);

  if (tombstonesToClear.length > 0) {
    await db.batch(
      tombstonesToClear.map((convId) =>
        db
          .prepare('DELETE FROM conversation_tombstones WHERE user_id = ? AND conversation_id = ?')
          .bind(userId, convId)
      )
    );
  }

  resultConversations.sort((a, b) => b.updatedAt - a.updatedAt);

  const hasSince = typeof payload.since === 'number' && Number.isFinite(payload.since);
  const returnedConversations = hasSince
    ? resultConversations.filter((c) => c.updatedAt >= payload.since!)
    : resultConversations;

  return {
    conversations: returnedConversations,
    tombstones: mergedTombstones,
    uploaded,
    downloaded,
    deleted,
    syncedAt: now(),
  };
}

export async function importConversations(
  db: D1Database,
  userId: string,
  payload: ImportRequestPayload,
  now: () => number = Date.now
): Promise<ImportResponsePayload> {
  const [{ conversations: existingList, tombstones: d1Tombstones }, deletedNoteStateByConv] =
    await Promise.all([listConversations(db, userId), loadDeletedNoteStateByConversation(db, userId)]);

  const existingMap = new Map<string, Conversation>();
  for (const conv of existingList) {
    existingMap.set(conv.id, conv);
  }

  const mergedTombstones = mergeTombstoneMaps(d1Tombstones, payload.tombstones);
  const tombstonesToPersist: Array<[string, number]> = [];
  for (const [convId, ts] of Object.entries(mergedTombstones)) {
    if (d1Tombstones[convId] !== ts) {
      tombstonesToPersist.push([convId, ts]);
    }
  }
  await upsertTombstones(db, userId, tombstonesToPersist);

  let imported = 0;
  let merged = 0;
  let skipped = 0;

  const incomingList = payload.conversations ?? [];
  for (const conv of incomingList) {
    if (!conv || typeof conv.id !== 'string' || !conv.id) {
      skipped += 1;
      continue;
    }

    const deletedAt = mergedTombstones[conv.id];
    if (deletedAt !== undefined) {
      if (deletedAt >= conv.updatedAt) {
        const existing = existingMap.get(conv.id);
        if (existing && deletedAt >= existing.updatedAt) {
          await deleteConversation(db, userId, conv.id, deletedAt);
          existingMap.delete(conv.id);
        }
        skipped += 1;
        continue;
      }
      delete mergedTombstones[conv.id];
      await db
        .prepare('DELETE FROM conversation_tombstones WHERE user_id = ? AND conversation_id = ?')
        .bind(userId, conv.id)
        .run();
    }

    const existing = existingMap.get(conv.id);
    if (!existing) {
      await upsertConversation(db, userId, conv, now);
      existingMap.set(conv.id, conv);
      imported += 1;
      continue;
    }

    const mergedConv = mergeConversations(
      existing,
      conv,
      deletedNoteStateByConv.get(conv.id)
    );
    if (conversationsEqual(mergedConv, existing)) {
      skipped += 1;
      continue;
    }

    await upsertConversation(db, userId, mergedConv, now);
    existingMap.set(conv.id, mergedConv);
    merged += 1;
  }

  return {
    imported,
    merged,
    skipped,
    total: incomingList.length,
    syncedAt: now(),
  };
}

function buildFtsMatchQuery(rawQuery: string): string | null {
  const tokens = rawQuery
    .trim()
    .split(/\s+/)
    .map((t) => t.replace(/"/g, '').trim())
    .filter((t) => t.length > 0);
  if (tokens.length === 0) return null;
  return tokens.map((token) => `"${token}"*`).join(' ');
}

function hasSpecialSearchChars(rawQuery: string): boolean {
  return /[^\p{L}\p{N}\s]/u.test(rawQuery);
}

function escapeLikePattern(raw: string): string {
  return raw.replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_');
}

function buildLikeSnippet(row: SearchRow, query: string): string {
  const haystack = row.content || row.branch_label || row.source_quote || '';
  if (!haystack) return '';
  const idx = haystack.toLowerCase().indexOf(query.toLowerCase());
  if (idx === -1) {
    return haystack.length > 160 ? `${haystack.slice(0, 157)}...` : haystack;
  }
  const start = Math.max(0, idx - 50);
  const end = Math.min(haystack.length, idx + query.length + 80);
  const prefix = start > 0 ? '...' : '';
  const suffix = end < haystack.length ? '...' : '';
  return `${prefix}${haystack.slice(start, end)}${suffix}`;
}

function mapSearchRow(row: SearchRow, query: string): SearchHit {
  const hit: SearchHit = {
    conversationId: row.conversation_id,
    conversationTitle: row.conversation_title,
    nodeId: row.node_id,
    role: row.role === 'model' ? 'model' : 'user',
    snippet: row.fts_snippet && row.fts_snippet.length > 0 ? row.fts_snippet : buildLikeSnippet(row, query),
    createdAt: row.created_at,
  };
  if (row.branch_label !== null) hit.branchLabel = row.branch_label;
  if (row.source_quote !== null) hit.sourceQuote = row.source_quote;
  return hit;
}

async function searchNodesLike(
  db: D1Database,
  userId: string,
  trimmedQuery: string,
  limit: number
): Promise<SearchHit[]> {
  const likePattern = `%${escapeLikePattern(trimmedQuery.toLowerCase())}%`;
  const res = await db
    .prepare(
      `SELECT
         n.conversation_id,
         c.title AS conversation_title,
         n.id AS node_id,
         n.role,
         n.branch_label,
         n.source_quote,
         n.content,
         n.created_at
       FROM chat_nodes n
       INNER JOIN conversations c ON c.user_id = n.user_id AND c.id = n.conversation_id
       WHERE n.user_id = ?
         AND (
           LOWER(n.content) LIKE ? ESCAPE '\\'
           OR LOWER(COALESCE(n.branch_label, '')) LIKE ? ESCAPE '\\'
           OR LOWER(COALESCE(n.source_quote, '')) LIKE ? ESCAPE '\\'
         )
       ORDER BY n.created_at DESC
       LIMIT ?`
    )
    .bind(userId, likePattern, likePattern, likePattern, limit)
    .all<SearchRow>();

  return res.results.map((row) => mapSearchRow(row, trimmedQuery));
}

export async function searchNodes(
  db: D1Database,
  userId: string,
  query: string,
  limit = 20
): Promise<SearchHit[]> {
  const trimmed = query.trim();
  if (!trimmed) return [];

  const safeLimit = Math.max(1, Math.min(100, Math.floor(limit)));
  const ftsQuery = !hasSpecialSearchChars(trimmed) ? buildFtsMatchQuery(trimmed) : null;

  if (ftsQuery) {
    try {
      const res = await db
        .prepare(
          `SELECT
             n.conversation_id,
             c.title AS conversation_title,
             n.id AS node_id,
             n.role,
             n.branch_label,
             n.source_quote,
             n.content,
             n.created_at,
             snippet(chat_nodes_fts, -1, '<mark>', '</mark>', '...', 24) AS fts_snippet
           FROM chat_nodes_fts
           INNER JOIN chat_nodes n ON n.rowid = chat_nodes_fts.rowid
           INNER JOIN conversations c ON c.user_id = n.user_id AND c.id = n.conversation_id
           WHERE n.user_id = ? AND chat_nodes_fts MATCH ?
           ORDER BY bm25(chat_nodes_fts), n.created_at DESC
           LIMIT ?`
        )
        .bind(userId, ftsQuery, safeLimit)
        .all<SearchRow>();

      return res.results.map((row) => mapSearchRow(row, trimmed));
    } catch {
      // Fall back to LIKE search when FTS5 rejects syntax or expression.
    }
  }

  return searchNodesLike(db, userId, trimmed, safeLimit);
}

export async function getUserPrefs(db: D1Database, userId: string): Promise<UserPrefsRecord> {
  const row = await db
    .prepare('SELECT prefs_json, updated_at FROM user_prefs WHERE user_id = ?')
    .bind(userId)
    .first<UserPrefsRow>();

  if (!row) {
    return { prefs: {}, updatedAt: 0 };
  }

  const parsed = parseJsonSafe<Record<string, unknown>>(row.prefs_json, {});
  return {
    prefs: parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {},
    updatedAt: row.updated_at,
  };
}

export async function putUserPrefs(
  db: D1Database,
  userId: string,
  prefs: Record<string, unknown>,
  now: () => number = Date.now
): Promise<UserPrefsRecord> {
  const safePrefs = prefs && typeof prefs === 'object' && !Array.isArray(prefs) ? prefs : {};
  const updatedAt = now();
  await db
    .prepare(
      `INSERT INTO user_prefs (user_id, prefs_json, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         prefs_json = excluded.prefs_json,
         updated_at = excluded.updated_at`
    )
    .bind(userId, JSON.stringify(safePrefs), updatedAt)
    .run();

  return { prefs: safePrefs, updatedAt };
}

function mapMediaRow(row: MediaObjectRow): MediaRecord {
  const record: MediaRecord = {
    id: row.id,
    userId: row.user_id,
    r2Key: row.r2_key,
    sha256: row.sha256,
    mimeType: row.mime_type,
    size: row.size,
    createdAt: row.created_at,
  };
  if (row.filename !== null) record.filename = row.filename;
  if (row.source_url !== null) record.sourceUrl = row.source_url;
  return record;
}

export async function findMediaBySha256(
  db: D1Database,
  userId: string,
  sha256: string
): Promise<MediaRecord | null> {
  const row = await db
    .prepare(
      'SELECT * FROM media_objects WHERE user_id = ? AND sha256 = ? ORDER BY created_at DESC LIMIT 1'
    )
    .bind(userId, sha256)
    .first<MediaObjectRow>();

  return row ? mapMediaRow(row) : null;
}

export async function insertMediaRecord(
  db: D1Database,
  record: MediaRecord
): Promise<MediaRecord> {
  await db
    .prepare(
      `INSERT INTO media_objects (
         id, user_id, r2_key, sha256, mime_type, size, filename, source_url, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         user_id = excluded.user_id,
         r2_key = excluded.r2_key,
         sha256 = excluded.sha256,
         mime_type = excluded.mime_type,
         size = excluded.size,
         filename = excluded.filename,
         source_url = excluded.source_url,
         created_at = excluded.created_at`
    )
    .bind(
      record.id,
      record.userId,
      record.r2Key,
      record.sha256,
      record.mimeType,
      record.size,
      record.filename ?? null,
      record.sourceUrl ?? null,
      record.createdAt
    )
    .run();

  return record;
}

export async function getMediaRecord(
  db: D1Database,
  id: string
): Promise<MediaRecord | null> {
  const row = await db
    .prepare('SELECT * FROM media_objects WHERE id = ? LIMIT 1')
    .bind(id)
    .first<MediaObjectRow>();

  return row ? mapMediaRow(row) : null;
}

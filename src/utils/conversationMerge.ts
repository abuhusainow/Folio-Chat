import type {
  ChatNode,
  ChatNoteHighlight,
  Conversation,
  ConversationNotes,
  NoteDocumentBlock,
} from '../types/chat';

function uniqueOrderedStrings(
  ...lists: Array<readonly string[] | undefined>
): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (typeof item !== 'string' || !item) continue;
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
 * - `nodes` are merged by `node.id` so branches created on different devices/tabs are both preserved.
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

import {
  DEFAULT_PRESET_ID,
  resolveIntelligencePreset,
  type BranchStatus,
  type ChatNode,
  type Conversation,
  type GeminiModelId,
  type IntelligencePresetId,
  type MessageRole,
} from '../types/chat';

export interface SiblingInfo {
  siblings: ChatNode[];
  index: number;
  total: number;
}

export interface BranchStats {
  totalNodes: number;
  branchCount: number;
  maxDepth: number;
  abandonedCount: number;
  forkCount: number;
}

export interface ApiHistoryMessage {
  role: MessageRole;
  text: string;
}

export function createId(prefix = 'node'): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export function createEmptyConversation(
  title = 'Neuer Chat',
  model: GeminiModelId = 'gemini-4-hydrogen',
  presetId?: IntelligencePresetId
): Conversation {
  const now = Date.now();
  const preset = resolveIntelligencePreset(presetId ?? DEFAULT_PRESET_ID, model);
  return {
    id: createId('chat'),
    title,
    createdAt: now,
    updatedAt: now,
    rootIds: [],
    nodes: {},
    activeNodeId: null,
    model: preset.model,
    presetId: preset.id,
    contextMode: 'compact',
  };
}

/**
 * Returns the ordered array of nodes from root down to targetNodeId.
 * Protects against cycles if malformed data is ever loaded.
 */
export function getPathToNode(conv: Conversation, targetNodeId: string | null): ChatNode[] {
  if (!targetNodeId || !conv.nodes[targetNodeId]) {
    return [];
  }

  const path: ChatNode[] = [];
  const visited = new Set<string>();
  let currentId: string | null = targetNodeId;

  while (currentId && conv.nodes[currentId] && !visited.has(currentId)) {
    visited.add(currentId);
    const node: ChatNode = conv.nodes[currentId];
    path.push(node);
    currentId = node.parentId;
  }

  return path.reverse();
}

/**
 * Returns direct children of a parent node, ordered chronologically by creation time.
 */
export function getChildren(conv: Conversation, parentId: string | null): ChatNode[] {
  if (parentId === null) {
    return Array.from(new Set(conv.rootIds))
      .map((id) => conv.nodes[id])
      .filter((n): n is ChatNode => Boolean(n))
      .sort((a, b) => a.createdAt - b.createdAt);
  }

  return Object.values(conv.nodes)
    .filter((n) => n.parentId === parentId)
    .sort((a, b) => a.createdAt - b.createdAt);
}

/**
 * Returns sibling group info for a given node so linear chat views can switch branches inline.
 */
export function getSiblingInfo(conv: Conversation, nodeId: string): SiblingInfo {
  const node = conv.nodes[nodeId];
  if (!node) {
    return { siblings: [], index: -1, total: 0 };
  }
  const siblings = getChildren(conv, node.parentId);
  const index = siblings.findIndex((s) => s.id === nodeId);
  return {
    siblings,
    index,
    total: siblings.length,
  };
}

/**
 * Follows the latest-created descendant from a chosen branch node down to its leaf,
 * so switching to a sibling branch displays its full continuation immediately.
 */
export function getDeepestLeaf(conv: Conversation, startNodeId: string): string {
  let currentId = startNodeId;
  const visited = new Set<string>();

  while (!visited.has(currentId)) {
    visited.add(currentId);
    const children = getChildren(conv, currentId);
    if (children.length === 0) {
      break;
    }
    // Prefer the most recently created active child if available, else latest child
    const activeChildren = children.filter((c) => c.status !== 'abandoned');
    const next =
      activeChildren.length > 0
        ? activeChildren[activeChildren.length - 1]
        : children[children.length - 1];
    currentId = next.id;
  }

  return currentId;
}

/**
 * Derives a compact, human-readable branch label from a message snippet.
 */
export function deriveBranchLabel(content: string, maxLength = 34): string {
  const cleaned = content.replace(/[#*`>_]/g, '').replace(/\s+/g, ' ').trim();
  if (!cleaned) return 'Neuer Branch';
  if (cleaned.length <= maxLength) return cleaned;
  return `${cleaned.slice(0, maxLength - 1).trimEnd()}…`;
}

/**
 * Adds a new message node under parentId (null for root) and moves activeNodeId to it.
 */
export function addNode(
  conv: Conversation,
  params: {
    id?: string;
    parentId: string | null;
    role: MessageRole;
    content: string;
    branchLabel?: string;
    sourceQuote?: string;
    isBranchStart?: boolean;
    mergeParentIds?: string[];
    mergeSourceNodeIds?: string[];
    attachments?: ChatNode['attachments'];
    tokenCount?: number;
    model?: GeminiModelId;
    presetId?: IntelligencePresetId;
    geminiModelLabel?: string;
    createdAt?: number;
  }
): { conversation: Conversation; node: ChatNode } {
  const now = params.createdAt ?? Date.now();
  const id = params.id ?? createId('msg');
  const safeParentId = params.parentId === id ? null : params.parentId;

  const existingSiblings = getChildren(conv, safeParentId);
  const existingContinuationSiblings = existingSiblings.filter(
    (s) => !s.isBranchStart && !s.sourceQuote?.trim()
  );
  const isForkChild = existingContinuationSiblings.length >= 1 && params.role === 'user';
  const cleanedQuote = params.sourceQuote?.trim() || undefined;
  const explicitlyBranched = Boolean(params.isBranchStart || cleanedQuote);

  const node: ChatNode = {
    id,
    parentId: safeParentId,
    role: params.role,
    content: params.content,
    createdAt: now,
    status: 'active',
    model: params.model,
    presetId: params.presetId,
    geminiModelLabel: params.geminiModelLabel,
    sourceQuote: cleanedQuote,
    isBranchStart: explicitlyBranched || isForkChild || undefined,
    mergeParentIds:
      params.mergeParentIds && params.mergeParentIds.length > 0
        ? Array.from(new Set(params.mergeParentIds))
        : undefined,
    mergeSourceNodeIds:
      params.mergeSourceNodeIds && params.mergeSourceNodeIds.length > 0
        ? Array.from(new Set(params.mergeSourceNodeIds))
        : undefined,
    attachments:
      params.attachments && params.attachments.length > 0
        ? params.attachments
        : undefined,
    tokenCount: params.tokenCount,
    branchLabel:
      params.branchLabel?.trim() ||
      (cleanedQuote
        ? deriveBranchLabel(cleanedQuote, 30)
        : isForkChild || explicitlyBranched
          ? deriveBranchLabel(params.content)
          : undefined),
  };

  const nextRootIds =
    safeParentId === null
      ? conv.rootIds.includes(id)
        ? conv.rootIds
        : [...conv.rootIds, id]
      : conv.rootIds.includes(id)
        ? conv.rootIds.filter((rootId) => rootId !== id)
        : conv.rootIds;

  const shouldAutoTitle =
    conv.rootIds.length === 0 &&
    safeParentId === null &&
    params.role === 'user' &&
    (conv.title === 'Neuer Chat' || conv.title.trim() === '');

  const nextTitle = shouldAutoTitle ? deriveBranchLabel(params.content, 44) : conv.title;

  return {
    node,
    conversation: {
      ...conv,
      title: nextTitle,
      updatedAt: now,
      rootIds: nextRootIds,
      nodes: {
        ...conv.nodes,
        [id]: node,
      },
      activeNodeId: id,
    },
  };
}

export function updateNode(
  conv: Conversation,
  nodeId: string,
  patch: Partial<
    Pick<
      ChatNode,
      | 'content'
      | 'branchLabel'
      | 'status'
      | 'error'
      | 'model'
      | 'presetId'
      | 'geminiModelLabel'
      | 'branchColor'
      | 'branchColorScope'
      | 'tokenCount'
      | 'mergeParentIds'
      | 'mergeSourceNodeIds'
      | 'feedback'
    >
  >
): Conversation {
  const existing = conv.nodes[nodeId];
  if (!existing) return conv;

  return {
    ...conv,
    updatedAt: Date.now(),
    nodes: {
      ...conv.nodes,
      [nodeId]: {
        ...existing,
        ...patch,
      },
    },
  };
}

export function toggleBranchAbandoned(conv: Conversation, nodeId: string): Conversation {
  const existing = conv.nodes[nodeId];
  if (!existing) return conv;
  const nextStatus: BranchStatus = existing.status === 'abandoned' ? 'active' : 'abandoned';
  return updateNode(conv, nodeId, { status: nextStatus });
}

/**
 * Deletes a node and its entire descendant subtree, restoring activeNodeId safely.
 */
export function deleteSubtree(conv: Conversation, targetNodeId: string): Conversation {
  const target = conv.nodes[targetNodeId];
  if (!target) return conv;

  const toDelete = new Set<string>();
  const stack = [targetNodeId];

  while (stack.length > 0) {
    const id = stack.pop()!;
    if (toDelete.has(id)) continue;
    toDelete.add(id);
    for (const child of getChildren(conv, id)) {
      stack.push(child.id);
    }
  }

  const nextNodes: Record<string, ChatNode> = {};
  for (const [id, node] of Object.entries(conv.nodes)) {
    if (!toDelete.has(id)) {
      const cleanedMergeParents = node.mergeParentIds?.filter((pid) => !toDelete.has(pid));
      const cleanedMergeSources = node.mergeSourceNodeIds?.filter((sid) => !toDelete.has(sid));
      const needsClean =
        (node.mergeParentIds !== undefined &&
          cleanedMergeParents!.length !== node.mergeParentIds.length) ||
        (node.mergeSourceNodeIds !== undefined &&
          cleanedMergeSources!.length !== node.mergeSourceNodeIds.length);
      nextNodes[id] = needsClean
        ? {
            ...node,
            mergeParentIds:
              cleanedMergeParents && cleanedMergeParents.length > 0
                ? cleanedMergeParents
                : undefined,
            mergeSourceNodeIds:
              cleanedMergeSources && cleanedMergeSources.length > 0
                ? cleanedMergeSources
                : undefined,
          }
        : node;
    }
  }

  const nextRootIds = conv.rootIds.filter((id) => !toDelete.has(id) && Boolean(nextNodes[id]));

  let nextActiveNodeId = conv.activeNodeId;
  if (!nextActiveNodeId || toDelete.has(nextActiveNodeId) || !nextNodes[nextActiveNodeId]) {
    if (target.parentId && nextNodes[target.parentId]) {
      // Navigate to parent or another sibling under parent if one exists
      const remainingSiblings = Object.values(nextNodes)
        .filter((n) => n.parentId === target.parentId)
        .sort((a, b) => a.createdAt - b.createdAt);
      if (remainingSiblings.length > 0) {
        const tempConv: Conversation = {
          ...conv,
          rootIds: nextRootIds,
          nodes: nextNodes,
        };
        nextActiveNodeId = getDeepestLeaf(tempConv, remainingSiblings[remainingSiblings.length - 1].id);
      } else {
        nextActiveNodeId = target.parentId;
      }
    } else if (nextRootIds.length > 0) {
      const tempConv: Conversation = {
        ...conv,
        rootIds: nextRootIds,
        nodes: nextNodes,
      };
      nextActiveNodeId = getDeepestLeaf(tempConv, nextRootIds[nextRootIds.length - 1]);
    } else {
      nextActiveNodeId = null;
    }
  }

  const deletedAt = Date.now();
  const nextDeletedNodeIds: Record<string, number> = {
    ...(conv.deletedNodeIds ?? {}),
  };
  for (const id of toDelete) {
    nextDeletedNodeIds[id] = deletedAt;
  }

  return {
    ...conv,
    updatedAt: deletedAt,
    rootIds: nextRootIds,
    nodes: nextNodes,
    activeNodeId: nextActiveNodeId,
    deletedNodeIds: nextDeletedNodeIds,
  };
}

/**
 * Builds the exact linear API history from Root to parentNodeId so each branch
 * maintains completely isolated context from sibling branches.
 */
export function buildApiHistory(conv: Conversation, parentNodeId: string | null): ApiHistoryMessage[] {
  const path = getPathToNode(conv, parentNodeId);
  return path
    .filter((node) => node.content.trim().length > 0 && !node.error)
    .map((node) => ({
      role: node.role,
      text: node.content,
    }));
}

/**
 * Computes structural summary statistics for a conversation tree.
 */
export function getBranchStats(conv: Conversation): BranchStats {
  const allNodes = Object.values(conv.nodes);
  if (allNodes.length === 0) {
    return {
      totalNodes: 0,
      branchCount: 0,
      maxDepth: 0,
      abandonedCount: 0,
      forkCount: 0,
    };
  }

  const childMap = new Map<string | null, ChatNode[]>();
  for (const node of allNodes) {
    const list = childMap.get(node.parentId) ?? [];
    list.push(node);
    childMap.set(node.parentId, list);
  }

  let leafCount = 0;
  let abandonedCount = 0;
  let forkCount = 0;
  let maxDepth = 0;

  const validRootIds = Array.from(new Set(conv.rootIds)).filter((id) => Boolean(conv.nodes[id]));
  if (validRootIds.length > 1) {
    forkCount += 1;
  }

  for (const node of allNodes) {
    const children = childMap.get(node.id) ?? [];
    if (children.length === 0) {
      leafCount += 1;
    }
    if (children.length > 1) {
      forkCount += 1;
    }
    if (node.status === 'abandoned') {
      abandonedCount += 1;
    }
  }

  const computeDepth = (nodeId: string, depth: number, visited: Set<string>) => {
    if (visited.has(nodeId)) return;
    visited.add(nodeId);
    if (depth > maxDepth) maxDepth = depth;
    const children = childMap.get(nodeId) ?? [];
    for (const child of children) {
      computeDepth(child.id, depth + 1, visited);
    }
  };

  for (const rootId of validRootIds) {
    computeDepth(rootId, 1, new Set());
  }

  return {
    totalNodes: allNodes.length,
    branchCount: leafCount,
    maxDepth,
    abandonedCount,
    forkCount,
  };
}

/**
 * Builds a clean breadcrumb trail of branch segments along the active path.
 */
export function getActiveBranchBreadcrumb(conv: Conversation, targetNodeId: string | null): string[] {
  const path = getPathToNode(conv, targetNodeId);
  if (path.length === 0) return [];

  const segments: string[] = ['Hauptpfad'];
  for (let i = 0; i < path.length; i++) {
    const node = path[i];
    const siblingInfo = getSiblingInfo(conv, node.id);
    const hasCustomLabel = Boolean(node.branchLabel && node.branchLabel.trim().length > 0);
    if (siblingInfo.total > 1 || hasCustomLabel) {
      const label = hasCustomLabel
        ? node.branchLabel!.trim()
        : `Branch ${siblingInfo.index + 1}`;
      if (segments[segments.length - 1] !== label) {
        segments.push(label);
      }
    }
  }

  return segments;
}

export interface BranchColumn {
  id: string;
  title: string;
  originNodeId: string | null;
  firstNodeId: string;
  nodes: ChatNode[];
  sourceQuote?: string;
  siblingInfo: SiblingInfo;
}

/**
 * Splits an active conversation path into side-by-side Folio branch columns.
 * The first column holds the root conversation up to the first branch point;
 * each subsequent branch point (fork, labeled branch, quoted selection, or explicit branch)
 * opens as a distinct column to the right.
 */
export function splitPathIntoBranchColumns(
  conv: Conversation,
  targetNodeId: string | null
): BranchColumn[] {
  const path = getPathToNode(conv, targetNodeId);
  if (path.length === 0) return [];

  const columns: BranchColumn[] = [];

  for (let i = 0; i < path.length; i++) {
    const node = path[i];
    const siblingInfo = getSiblingInfo(conv, node.id);
    const startsNewColumn = i === 0 || isChildBranchStart(conv, node);

    if (startsNewColumn) {
      const title =
        i === 0
          ? 'Hauptchat'
          : node.branchLabel?.trim() ||
            (node.sourceQuote ? deriveBranchLabel(node.sourceQuote, 28) : undefined) ||
            (siblingInfo.total > 1
              ? `Branch ${siblingInfo.index + 1}`
              : deriveBranchLabel(node.content, 28));

      columns.push({
        id: `col_${node.id}`,
        title,
        originNodeId: node.parentId,
        firstNodeId: node.id,
        nodes: [node],
        sourceQuote: node.sourceQuote,
        siblingInfo,
      });
    } else {
      columns[columns.length - 1].nodes.push(node);
    }
  }

  return columns;
}

/**
 * Walks up from `nodeId` to find the root node of its linear branch window
 * (either a conversation root `parentId === null` or an explicit branch start `isBranchStart`).
 */
export function findBranchRootForNode(conv: Conversation, nodeId: string | null): string | null {
  if (!nodeId || !conv.nodes[nodeId]) return conv.rootIds[0] ?? null;

  let current: ChatNode | undefined = conv.nodes[nodeId];
  let lastValidId: string = current.id;
  const visited = new Set<string>();

  while (current && !visited.has(current.id)) {
    visited.add(current.id);
    lastValidId = current.id;
    if (current.parentId === null) {
      return current.id;
    }
    if (isChildBranchStart(conv, current)) {
      return current.id;
    }
    current = conv.nodes[current.parentId];
  }

  return lastValidId;
}

/**
 * Walks direct in-branch continuations (`!isChildBranchStart`) from `startNodeId`
 * down to the last node of that same linear branch (never jumping sideways into a sub-branch).
 */
export function getLinearBranchLeaf(conv: Conversation, startNodeId: string): string {
  if (!conv.nodes[startNodeId]) return startNodeId;
  let currentId = startNodeId;
  const visited = new Set<string>([currentId]);

  while (true) {
    const children = getChildren(conv, currentId);
    if (children.length === 0) break;
    const continuation = children.find((c) => !isChildBranchStart(conv, c));
    if (!continuation || visited.has(continuation.id)) break;
    visited.add(continuation.id);
    currentId = continuation.id;
  }

  return currentId;
}

/**
 * Checks whether a child node starts a separate branch window rather than continuing
 * its parent's linear chat thread.
 */
export function isChildBranchStart(conv: Conversation, child: ChatNode): boolean {
  if (child.role !== 'user') return false;
  if (child.isBranchStart) return true;
  if (child.sourceQuote?.trim()) return true;
  // If parent has multiple children and this child isn't the first non-branch continuation
  const siblings = getChildren(conv, child.parentId);
  if (siblings.length > 1) {
    const firstContinuation = siblings.find(
      (s) => !s.isBranchStart && !s.sourceQuote?.trim()
    );
    if (firstContinuation && firstContinuation.id !== child.id) {
      return true;
    }
    if (!firstContinuation && siblings[0]?.id !== child.id) {
      return true;
    }
  }
  return false;
}

/**
 * Returns `true` ONLY for branch entry points ("Einstiegspunkte" in the 2D tree):
 * - The Hauptbranch / Hauptchat root (`parentId === null`)
 * - Any branch / Abzweigung start (`isChildBranchStart(conv, node)`)
 *
 * Intermediate continuation prompts and all Gemini outputs inside a branch return `false`
 * and therefore cannot be deleted individually.
 */
export function isBranchEntryNode(conv: Conversation, nodeId: string | null): boolean {
  if (!nodeId) return false;
  const node = conv.nodes[nodeId];
  if (!node) return false;
  if (node.parentId === null) return true;
  return isChildBranchStart(conv, node);
}

/**
 * Returns the full linear message thread for a single Folio window starting at `startNodeId`,
 * following continuation messages (`!isChildBranchStart`) and skipping child branches that
 * live in their own separate windows.
 */
export function getLinearBranchThread(conv: Conversation, startNodeId: string): ChatNode[] {
  const start = conv.nodes[startNodeId];
  if (!start) return [];

  const thread: ChatNode[] = [start];
  const visited = new Set<string>([start.id]);
  let current: ChatNode = start;

  while (true) {
    const children = getChildren(conv, current.id);
    if (children.length === 0) break;

    // Pick the continuation child (not a separate branch window)
    const continuation = children.find((c) => !isChildBranchStart(conv, c));
    if (!continuation || visited.has(continuation.id)) break;

    visited.add(continuation.id);
    thread.push(continuation);
    current = continuation;
  }

  return thread;
}

/**
 * Returns all outgoing branch-start children attached to `nodeId`
 * (including any merged branches that selected `nodeId` as a source tile).
 */
export function getOutgoingBranchChildren(conv: Conversation, nodeId: string): ChatNode[] {
  const direct = getChildren(conv, nodeId).filter((child) => isChildBranchStart(conv, child));
  const seen = new Set(direct.map((c) => c.id));
  const mergedOutgoing: ChatNode[] = [];

  const targetNode = conv.nodes[nodeId];
  // If a user prompt was selected (e.g. without its model reply), also surface the merge on the paired model reply
  const matchIds = new Set<string>([nodeId]);
  if (targetNode?.role === 'model' && targetNode.parentId && conv.nodes[targetNode.parentId]?.role === 'user') {
    matchIds.add(targetNode.parentId);
  }

  for (const candidate of Object.values(conv.nodes)) {
    if (seen.has(candidate.id) || candidate.id === nodeId) continue;
    const sources = candidate.mergeSourceNodeIds ?? candidate.mergeParentIds;
    if (!sources || sources.length === 0) continue;
    if (sources.some((srcId) => matchIds.has(srcId))) {
      seen.add(candidate.id);
      mergedOutgoing.push(candidate);
    }
  }

  mergedOutgoing.sort((a, b) => a.createdAt - b.createdAt);
  return [...direct, ...mergedOutgoing];
}



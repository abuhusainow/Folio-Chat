import type { ChatNode } from '../types/chat';

export type TreeSelectionNode = Pick<ChatNode, 'id' | 'parentId' | 'role'>;

export interface EntryBranchRangeItem {
  rootNodeId: string;
  parentBranchRootId: string | null;
  threadNodeIds: string[];
}

export interface WorldRect {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface BoundingBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Walks parent pointers from `nodeId` up to the root, returning node IDs in
 * top-down hierarchical order `[root, ..., nodeId]`.
 */
function getNodePathIds(
  nodes: Record<string, TreeSelectionNode>,
  nodeId: string
): string[] {
  const path: string[] = [];
  const visited = new Set<string>();
  let currentId: string | null = nodeId;

  while (currentId && nodes[currentId] && !visited.has(currentId)) {
    visited.add(currentId);
    path.push(currentId);
    currentId = nodes[currentId].parentId;
  }

  path.reverse();
  return path;
}

/**
 * Walks `parentBranchRootId` pointers from `rootNodeId` up to the root entry,
 * returning entry root IDs in top-down hierarchical order `[root, ..., rootNodeId]`.
 */
function getEntryPathIds(
  entryByRoot: Map<string, EntryBranchRangeItem>,
  rootNodeId: string
): string[] {
  const path: string[] = [];
  const visited = new Set<string>();
  let currentId: string | null = rootNodeId;

  while (currentId && entryByRoot.has(currentId) && !visited.has(currentId)) {
    visited.add(currentId);
    path.push(currentId);
    currentId = entryByRoot.get(currentId)?.parentBranchRootId ?? null;
  }

  path.reverse();
  return path;
}

/**
 * Computes the hierarchical range of node IDs connecting `anchorId` and `targetId`:
 * - If one is an ancestor of the other: returns all node IDs along the path from
 *   the ancestor down to the descendant (inclusive).
 * - If they are in different branches sharing a Lowest Common Ancestor (LCA):
 *   returns LCA + all nodes along `LCA -> ... -> anchorId` and `LCA -> ... -> targetId`
 *   (deduplicated, hierarchical order).
 * - If disjoint roots (no LCA): returns `[anchorId, targetId]` (deduplicated).
 */
export function getHierarchicalSelectionRange(
  nodes: Record<string, TreeSelectionNode>,
  anchorId: string,
  targetId: string
): string[] {
  const hasAnchor = Boolean(nodes[anchorId]);
  const hasTarget = Boolean(nodes[targetId]);
  if (!hasAnchor && !hasTarget) return [];
  if (!hasAnchor) return [targetId];
  if (!hasTarget) return [anchorId];
  if (anchorId === targetId) return [anchorId];

  const pathA = getNodePathIds(nodes, anchorId);
  const pathB = getNodePathIds(nodes, targetId);

  let lcaIndex = -1;
  while (
    lcaIndex + 1 < pathA.length &&
    lcaIndex + 1 < pathB.length &&
    pathA[lcaIndex + 1] === pathB[lcaIndex + 1]
  ) {
    lcaIndex++;
  }

  if (lcaIndex === -1) {
    return [anchorId, targetId];
  }

  // Ancestor/descendant or diverging branches sharing pathA[lcaIndex] as LCA
  return Array.from(new Set([...pathA.slice(lcaIndex), ...pathB.slice(lcaIndex + 1)]));
}

/**
 * Computes the hierarchical range over the branch-entry tree (`parentBranchRootId`)
 * connecting `anchorRootId` and `targetRootId`, returning the deduplicated union
 * of `threadNodeIds` for all entries in the range.
 */
export function getEntryBranchRange(
  entries: EntryBranchRangeItem[],
  anchorRootId: string,
  targetRootId: string
): string[] {
  const entryByRoot = new Map<string, EntryBranchRangeItem>();
  for (const entry of entries) {
    entryByRoot.set(entry.rootNodeId, entry);
  }

  const hasAnchor = entryByRoot.has(anchorRootId);
  const hasTarget = entryByRoot.has(targetRootId);
  if (!hasAnchor && !hasTarget) return [];
  if (!hasAnchor) {
    return Array.from(new Set(entryByRoot.get(targetRootId)!.threadNodeIds));
  }
  if (!hasTarget) {
    return Array.from(new Set(entryByRoot.get(anchorRootId)!.threadNodeIds));
  }

  let rangeRootIds: string[];
  if (anchorRootId === targetRootId) {
    rangeRootIds = [anchorRootId];
  } else {
    const pathA = getEntryPathIds(entryByRoot, anchorRootId);
    const pathB = getEntryPathIds(entryByRoot, targetRootId);

    let lcaIndex = -1;
    while (
      lcaIndex + 1 < pathA.length &&
      lcaIndex + 1 < pathB.length &&
      pathA[lcaIndex + 1] === pathB[lcaIndex + 1]
    ) {
      lcaIndex++;
    }

    if (lcaIndex === -1) {
      rangeRootIds = [anchorRootId, targetRootId];
    } else {
      rangeRootIds = Array.from(
        new Set([...pathA.slice(lcaIndex), ...pathB.slice(lcaIndex + 1)])
      );
    }
  }

  const result = new Set<string>();
  for (const rootId of rangeRootIds) {
    const entry = entryByRoot.get(rootId);
    if (!entry) continue;
    for (const nodeId of entry.threadNodeIds) {
      result.add(nodeId);
    }
  }
  return Array.from(result);
}

/**
 * Returns the hidden parent user node ID for a model tile when user tiles are hidden,
 * or `null` otherwise.
 */
function getHiddenUserParentId(
  tileId: string,
  nodes: Record<string, TreeSelectionNode>,
  showUserTiles: boolean
): string | null {
  if (showUserTiles) return null;
  const node = nodes[tileId];
  if (node?.role === 'model' && node.parentId && nodes[node.parentId]?.role === 'user') {
    return node.parentId;
  }
  return null;
}

/**
 * When `showUserTiles === false`, expands any selected model node IDs to also include
 * their immediate hidden `user` parent node so Q&A turns stay intact.
 */
export function expandIdsWithHiddenUser(
  ids: string[],
  nodes: Record<string, TreeSelectionNode>,
  showUserTiles: boolean
): string[] {
  if (showUserTiles) return Array.from(new Set(ids));
  const expanded = new Set<string>(ids);
  for (const id of ids) {
    const hiddenParentId = getHiddenUserParentId(id, nodes, showUserTiles);
    if (hiddenParentId) {
      expanded.add(hiddenParentId);
    }
  }
  return Array.from(expanded);
}

/**
 * Toggles ONLY `tileId` in/out of `prevIds`.
 * When `showUserTiles === false` and `tileId` is a model node with a `user` parent:
 * - On add: also includes the hidden parent user node.
 * - On remove: removes the hidden parent user node ONLY if no other remaining
 *   selected tile has that same hidden user node as its parent.
 */
export function toggleSingleTileSelection(
  prevIds: string[],
  tileId: string,
  nodes: Record<string, TreeSelectionNode>,
  showUserTiles: boolean
): { nextIds: string[]; added: boolean } {
  const hiddenUserParentId = getHiddenUserParentId(tileId, nodes, showUserTiles);

  if (prevIds.includes(tileId)) {
    let nextIds = prevIds.filter((id) => id !== tileId);
    if (hiddenUserParentId) {
      const stillSharedByAnotherSelectedTile = nextIds.some(
        (id) => id !== hiddenUserParentId && nodes[id]?.parentId === hiddenUserParentId
      );
      if (!stillSharedByAnotherSelectedTile) {
        nextIds = nextIds.filter((id) => id !== hiddenUserParentId);
      }
    }
    return { nextIds, added: false };
  }

  const nextSet = new Set(prevIds);
  if (hiddenUserParentId) {
    nextSet.add(hiddenUserParentId);
  }
  nextSet.add(tileId);
  return { nextIds: Array.from(nextSet), added: true };
}

/**
 * Converts a screen/client drag rectangle (`start` to `current`) inside `containerRect`
 * into world-space coordinates given the canvas pan/zoom `transform`.
 */
export function screenRectToWorldRect(
  start: { x: number; y: number },
  current: { x: number; y: number },
  containerRect: { left: number; top: number },
  transform: { x: number; y: number; scale: number }
): WorldRect {
  const safeScale = transform.scale || 1;
  const worldStartX = (start.x - containerRect.left - transform.x) / safeScale;
  const worldStartY = (start.y - containerRect.top - transform.y) / safeScale;
  const worldCurrentX = (current.x - containerRect.left - transform.x) / safeScale;
  const worldCurrentY = (current.y - containerRect.top - transform.y) / safeScale;

  return {
    minX: Math.min(worldStartX, worldCurrentX),
    minY: Math.min(worldStartY, worldCurrentY),
    maxX: Math.max(worldStartX, worldCurrentX),
    maxY: Math.max(worldStartY, worldCurrentY),
  };
}

/**
 * Returns all boxes whose AABB overlaps `worldRect` (strict overlap on both axes).
 */
export function findIntersectingBoxes<T extends BoundingBox>(
  worldRect: WorldRect,
  boxes: T[]
): T[] {
  return boxes.filter(
    (b) =>
      b.x < worldRect.maxX &&
      b.x + b.width > worldRect.minX &&
      b.y < worldRect.maxY &&
      b.y + b.height > worldRect.minY
  );
}

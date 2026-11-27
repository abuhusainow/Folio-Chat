import type { ChatNode, Conversation, TreeLayoutStyle, TreeOrientation } from '../types/chat';
import { deriveBranchLabel, getChildren, getPathToNode, isBranchEntryNode } from './treeOps';

export interface PositionedNode {
  node: ChatNode;
  x: number;
  y: number;
  width: number;
  height: number;
  depth: number;
  childCount: number;
  isActive: boolean;
  isOnActivePath: boolean;
  isAbandoned: boolean;
  isLeaf: boolean;
  branchIndex: number;
  siblingCount: number;
}

export interface LayoutEdge {
  id: string;
  sourceId: string;
  targetId: string;
  path: string;
  isOnActivePath: boolean;
  isAbandoned: boolean;
  isMergeEdge?: boolean;
  isBranchEdge?: boolean;
  label?: string;
  labelX: number;
  labelY: number;
}

export interface LayoutThreadGroup {
  id: string;
  rootNodeId: string;
  label: string;
  isRoot: boolean;
  isOnActivePath: boolean;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface TreeLayoutResult {
  nodes: PositionedNode[];
  edges: LayoutEdge[];
  threadGroups: LayoutThreadGroup[];
  bounds: {
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
    width: number;
    height: number;
  };
}

export const NODE_WIDTH = 224;
export const NODE_HEIGHT = 96;
const SIBLING_GAP_VERTICAL = 26;
const LEVEL_GAP_VERTICAL = 48;
const SIBLING_GAP_HORIZONTAL = 22;
const LEVEL_GAP_HORIZONTAL = 64;
const SIBLING_GAP_VERTICAL_COLUMN = 46;
const LEVEL_GAP_VERTICAL_COMPACT = 20;
const SIBLING_GAP_HORIZONTAL_COLUMN = 38;
const LEVEL_GAP_HORIZONTAL_COMPACT = 28;
const THREAD_GROUP_PAD_X = 12;
const THREAD_GROUP_PAD_TOP = 26;
const THREAD_GROUP_PAD_BOTTOM = 12;
const CANVAS_PADDING = 32;

/**
 * Computes a collision-free tidy 2D hierarchical tree layout in either
 * vertical (top-to-bottom) or horizontal (left-to-right) orientation,
 * supporting 3 layout styles for direct in-branch continuations:
 * - `'spine'` (Stamm-Achse): continuations centered straight below; new branches fan right
 * - `'symmetric'` (Symmetrisch): continuations centered straight below; new branches fan left & right
 * - `'column'` (Zweig-Säule): continuations tightly stacked inside grouped thread columns; new branches start separate columns
 */
export function computeTreeLayout(
  conv: Conversation,
  orientation: TreeOrientation = 'vertical',
  options?: { hideUserNodes?: boolean; layoutStyle?: TreeLayoutStyle }
): TreeLayoutResult {
  const hideUserNodes = Boolean(options?.hideUserNodes);
  const layoutStyle: TreeLayoutStyle = options?.layoutStyle ?? 'spine';
  const isColumnStyle = layoutStyle === 'column';

  // When hideUserNodes is true, skip 'user' tiles that have children and connect
  // their 'model' replies directly to the nearest visible ancestor tile.
  const collectVisibleNodes = (rawList: ChatNode[], visited = new Set<string>()): ChatNode[] => {
    const out: ChatNode[] = [];
    for (const item of rawList) {
      if (visited.has(item.id)) continue;
      visited.add(item.id);
      if (hideUserNodes && item.role === 'user') {
        const kids = getChildren(conv, item.id);
        if (kids.length > 0) {
          out.push(...collectVisibleNodes(kids, visited));
        } else {
          out.push(item);
        }
      } else {
        out.push(item);
      }
    }
    return out;
  };

  // Collect declared roots plus any orphan nodes (parentId === null not in rootIds, or missing parent)
  const rawRoots: ChatNode[] = [...getChildren(conv, null)];
  const rawRootSet = new Set(rawRoots.map((n) => n.id));
  const orphanNodes = Object.values(conv.nodes)
    .filter((n) => !rawRootSet.has(n.id) && (n.parentId === null || !conv.nodes[n.parentId]))
    .sort((a, b) => a.createdAt - b.createdAt);
  rawRoots.push(...orphanNodes);

  const roots = collectVisibleNodes(rawRoots);
  const allNodesList = Object.values(conv.nodes);
  if (roots.length === 0 && allNodesList.length === 0) {
    return {
      nodes: [],
      edges: [],
      threadGroups: [],
      bounds: { minX: 0, minY: 0, maxX: 0, maxY: 0, width: 0, height: 0 },
    };
  }

  const activePath = getPathToNode(conv, conv.activeNodeId);
  const activePathIds = new Set(activePath.map((n) => n.id));

  // Build adjacency and abandoned propagation (a descendant of an abandoned node is also visually muted)
  const childrenMap = new Map<string, ChatNode[]>();
  const visibleParentMap = new Map<string, string>();
  const abandonedMap = new Map<string, boolean>();
  const depthMap = new Map<string, number>();

  const visitedMeta = new Set<string>();
  const traverseMeta = (node: ChatNode, depth: number, parentAbandoned: boolean) => {
    if (visitedMeta.has(node.id)) return;
    visitedMeta.add(node.id);
    depthMap.set(node.id, depth);
    const isAbandoned = parentAbandoned || node.status === 'abandoned';
    abandonedMap.set(node.id, isAbandoned);

    const rawChildren = collectVisibleNodes(getChildren(conv, node.id));
    const children: ChatNode[] = [];
    for (const child of rawChildren) {
      if (visitedMeta.has(child.id)) continue;
      children.push(child);
      visibleParentMap.set(child.id, node.id);
      traverseMeta(child, depth + 1, isAbandoned);
    }
    childrenMap.set(node.id, children);
  };

  const finalRoots: ChatNode[] = [];
  for (const root of roots) {
    if (visitedMeta.has(root.id)) continue;
    finalRoots.push(root);
    traverseMeta(root, 0, false);
  }

  // Recover any nodes stuck in disconnected cycles (no root and no missing parent)
  const sortedRemaining = allNodesList
    .filter((n) => !visitedMeta.has(n.id))
    .sort((a, b) => a.createdAt - b.createdAt);
  for (const candidate of sortedRemaining) {
    if (visitedMeta.has(candidate.id)) continue;
    const visibleCandidates = collectVisibleNodes([candidate]).filter((n) => !visitedMeta.has(n.id));
    for (const vRoot of visibleCandidates) {
      if (visitedMeta.has(vRoot.id)) continue;
      finalRoots.push(vRoot);
      traverseMeta(vRoot, 0, false);
    }
  }

  if (finalRoots.length === 0) {
    return {
      nodes: [],
      edges: [],
      threadGroups: [],
      bounds: { minX: 0, minY: 0, maxX: 0, maxY: 0, width: 0, height: 0 },
    };
  }

  // Helper: determine whether a visible child starts a NEW branch vs. continues the parent's branch
  const isVisibleChildBranchStart = (parentId: string, child: ChatNode): boolean => {
    // When hideUserNodes skips a user prompt between parent and model reply, inspect that skipped user node
    if (hideUserNodes && child.role === 'model' && child.parentId && child.parentId !== parentId) {
      const skippedUser = conv.nodes[child.parentId];
      if (skippedUser) {
        return isBranchEntryNode(conv, skippedUser.id);
      }
    }
    if (child.role === 'model') return false;
    return isBranchEntryNode(conv, child.id);
  };

  // Partition each node's visible children into at most one direct continuation + outgoing branches
  const continuationChildMap = new Map<string, ChatNode | null>();
  const branchChildrenMap = new Map<string, ChatNode[]>();

  for (const [nodeId, kids] of childrenMap.entries()) {
    let continuation: ChatNode | null = null;
    const branches: ChatNode[] = [];
    for (const child of kids) {
      if (!continuation && !isVisibleChildBranchStart(nodeId, child)) {
        continuation = child;
      } else {
        branches.push(child);
      }
    }
    continuationChildMap.set(nodeId, continuation);
    branchChildrenMap.set(nodeId, branches);
  }

  // Step 1: Post-order anchor-relative extent calculation
  // Guarantees every direct continuation sits EXACTLY centered under its parent (offset = 0)
  // while branch subtrees never overlap the continuation spine or each other.
  const breadthSize = orientation === 'vertical' ? NODE_WIDTH : NODE_HEIGHT;
  const halfBreadth = breadthSize / 2;
  const siblingGap =
    orientation === 'vertical'
      ? isColumnStyle
        ? SIBLING_GAP_VERTICAL_COLUMN
        : SIBLING_GAP_VERTICAL
      : isColumnStyle
        ? SIBLING_GAP_HORIZONTAL_COLUMN
        : SIBLING_GAP_HORIZONTAL;
  const normalLevelGap =
    orientation === 'vertical' ? LEVEL_GAP_VERTICAL : LEVEL_GAP_HORIZONTAL;
  const continuationLevelGap =
    orientation === 'vertical'
      ? isColumnStyle
        ? LEVEL_GAP_VERTICAL_COMPACT
        : LEVEL_GAP_VERTICAL
      : isColumnStyle
        ? LEVEL_GAP_HORIZONTAL_COMPACT
        : LEVEL_GAP_HORIZONTAL;

  const leftExtent = new Map<string, number>();
  const rightExtent = new Map<string, number>();
  const childBreadthOffset = new Map<string, number>();

  const measureExtents = (nodeId: string, visited: Set<string>): { left: number; right: number } => {
    if (visited.has(nodeId)) return { left: halfBreadth, right: halfBreadth };
    visited.add(nodeId);

    let L = halfBreadth;
    let R = halfBreadth;

    const continuation = continuationChildMap.get(nodeId) ?? null;
    if (continuation) {
      const cExt = measureExtents(continuation.id, visited);
      childBreadthOffset.set(continuation.id, 0);
      L = Math.max(L, cExt.left);
      R = Math.max(R, cExt.right);
    }

    const branches = branchChildrenMap.get(nodeId) ?? [];
    if (layoutStyle === 'symmetric') {
      let leftCursor = L;
      let rightCursor = R;
      branches.forEach((branch, idx) => {
        const bExt = measureExtents(branch.id, visited);
        if (idx % 2 === 0) {
          // 1st, 3rd, ... branch goes right (or below in horizontal)
          const offset = rightCursor + siblingGap + bExt.left;
          childBreadthOffset.set(branch.id, offset);
          rightCursor = offset + bExt.right;
        } else {
          // 2nd, 4th, ... branch goes left (or above in horizontal)
          const offset = -(leftCursor + siblingGap + bExt.right);
          childBreadthOffset.set(branch.id, offset);
          leftCursor = -offset + bExt.left;
        }
      });
      L = leftCursor;
      R = rightCursor;
    } else {
      // 'spine' & 'column': all outgoing branches fan cleanly to the right (or below in horizontal)
      let rightCursor = R;
      for (const branch of branches) {
        const bExt = measureExtents(branch.id, visited);
        const offset = rightCursor + siblingGap + bExt.left;
        childBreadthOffset.set(branch.id, offset);
        rightCursor = offset + bExt.right;
      }
      R = rightCursor;
    }

    leftExtent.set(nodeId, L);
    rightExtent.set(nodeId, R);
    return { left: L, right: R };
  };

  const visitedExtents = new Set<string>();
  for (const root of finalRoots) {
    measureExtents(root.id, visitedExtents);
  }

  // Step 2: Pre-order coordinate placement with continuation locked to parent's center axis
  const positionedMap = new Map<string, PositionedNode>();
  const depthStepNormal =
    (orientation === 'vertical' ? NODE_HEIGHT : NODE_WIDTH) + normalLevelGap;
  const depthStepContinuation =
    (orientation === 'vertical' ? NODE_HEIGHT : NODE_WIDTH) + continuationLevelGap;

  const placeSubtree = (
    node: ChatNode,
    centerCoord: number,
    depthCoord: number,
    branchIndex: number,
    siblingCount: number,
    visited: Set<string>
  ) => {
    if (visited.has(node.id)) return;
    visited.add(node.id);

    const depth = depthMap.get(node.id) ?? 0;
    const children = childrenMap.get(node.id) ?? [];

    const x = orientation === 'vertical' ? centerCoord - NODE_WIDTH / 2 : depthCoord;
    const y = orientation === 'vertical' ? depthCoord : centerCoord - NODE_HEIGHT / 2;

    positionedMap.set(node.id, {
      node,
      x,
      y,
      width: NODE_WIDTH,
      height: NODE_HEIGHT,
      depth,
      childCount: children.length,
      isActive: conv.activeNodeId === node.id,
      isOnActivePath: activePathIds.has(node.id),
      isAbandoned: abandonedMap.get(node.id) ?? false,
      isLeaf: children.length === 0,
      branchIndex,
      siblingCount,
    });

    const continuation = continuationChildMap.get(node.id) ?? null;
    const branches = branchChildrenMap.get(node.id) ?? [];

    if (continuation) {
      placeSubtree(
        continuation,
        centerCoord,
        depthCoord + depthStepContinuation,
        0,
        children.length,
        visited
      );
    }

    branches.forEach((branch, idx) => {
      const offset = childBreadthOffset.get(branch.id) ?? 0;
      placeSubtree(
        branch,
        centerCoord + offset,
        depthCoord + depthStepNormal,
        continuation ? idx + 1 : idx,
        children.length,
        visited
      );
    });
  };

  const startDepthCoord =
    CANVAS_PADDING + (isColumnStyle && orientation === 'vertical' ? THREAD_GROUP_PAD_TOP : 0);
  let rootCursor = CANVAS_PADDING + (isColumnStyle ? THREAD_GROUP_PAD_X : 0);
  const visitedPlace = new Set<string>();
  finalRoots.forEach((root, idx) => {
    const lExt = leftExtent.get(root.id) ?? halfBreadth;
    const rExt = rightExtent.get(root.id) ?? halfBreadth;
    const rootCenter = rootCursor + lExt;
    placeSubtree(root, rootCenter, startDepthCoord, idx, finalRoots.length, visitedPlace);
    rootCursor = rootCenter + rExt + siblingGap;
  });

  const nodes = Array.from(positionedMap.values());

  // Resolve visible merge parent IDs for a positioned node (handling hideUserNodes cleanly)
  const resolveVisibleMergeParents = (pNode: PositionedNode): string[] => {
    const rawIds =
      pNode.node.mergeParentIds ??
      (hideUserNodes && pNode.node.role === 'model' && pNode.node.parentId
        ? conv.nodes[pNode.node.parentId]?.mergeParentIds
        : undefined);
    if (!rawIds || rawIds.length < 2) return [];

    const visibleIds: string[] = [];
    for (const rawId of rawIds) {
      if (positionedMap.has(rawId)) {
        if (!visibleIds.includes(rawId)) visibleIds.push(rawId);
      } else if (hideUserNodes) {
        const rawNode = conv.nodes[rawId];
        if (rawNode?.role === 'user') {
          const modelChild = getChildren(conv, rawId).find((c) => positionedMap.has(c.id));
          const fallbackParent =
            rawNode.parentId && positionedMap.has(rawNode.parentId) ? rawNode.parentId : null;
          const resolved = modelChild?.id ?? fallbackParent;
          if (resolved && !visibleIds.includes(resolved)) visibleIds.push(resolved);
        }
      }
    }
    return visibleIds.filter((id) => id !== pNode.node.id);
  };

  // Reposition multi-parent merge nodes cleanly centered below/after ALL their converging parents
  const shiftSubtree = (rootId: string, dx: number, dy: number, visited = new Set<string>()) => {
    if (visited.has(rootId)) return;
    visited.add(rootId);
    const target = positionedMap.get(rootId);
    if (!target) return;
    target.x += dx;
    target.y += dy;
    const kids = childrenMap.get(rootId) ?? [];
    for (const k of kids) {
      shiftSubtree(k.id, dx, dy, visited);
    }
  };

  const levelStepVal =
    orientation === 'vertical'
      ? NODE_HEIGHT + LEVEL_GAP_VERTICAL
      : NODE_WIDTH + LEVEL_GAP_HORIZONTAL;

  // Process merge nodes in ascending depth order so chained merge nodes use updated parent coordinates
  const nodesByDepth = [...nodes].sort((a, b) => a.depth - b.depth);
  for (const pNode of nodesByDepth) {
    const mergeParents = resolveVisibleMergeParents(pNode);
    if (mergeParents.length < 2) continue;

    const parentNodes = mergeParents
      .map((id) => positionedMap.get(id))
      .filter((n): n is PositionedNode => Boolean(n));
    if (parentNodes.length < 2) continue;

    if (orientation === 'vertical') {
      const avgCenterX =
        parentNodes.reduce((sum, p) => sum + p.x + p.width / 2, 0) / parentNodes.length;
      const maxParentY = Math.max(...parentNodes.map((p) => p.y));
      const desiredX = avgCenterX - pNode.width / 2;
      const desiredY = Math.max(pNode.y, maxParentY + levelStepVal);
      const dx = desiredX - pNode.x;
      const dy = desiredY - pNode.y;
      if (Math.abs(dx) > 1 || Math.abs(dy) > 1) {
        shiftSubtree(pNode.node.id, dx, dy);
      }
    } else {
      const avgCenterY =
        parentNodes.reduce((sum, p) => sum + p.y + p.height / 2, 0) / parentNodes.length;
      const maxParentX = Math.max(...parentNodes.map((p) => p.x));
      const desiredX = Math.max(pNode.x, maxParentX + levelStepVal);
      const desiredY = avgCenterY - pNode.height / 2;
      const dx = desiredX - pNode.x;
      const dy = desiredY - pNode.y;
      if (Math.abs(dx) > 1 || Math.abs(dy) > 1) {
        shiftSubtree(pNode.node.id, dx, dy);
      }
    }
  }

  // Helper: check if `ancestorId` is an ancestor of `descendantId` in the visible tree
  const isVisibleAncestor = (ancestorId: string, descendantId: string): boolean => {
    let curr: string | undefined = descendantId;
    const seen = new Set<string>();
    while (curr && !seen.has(curr)) {
      if (curr === ancestorId) return true;
      seen.add(curr);
      curr = visibleParentMap.get(curr);
    }
    return false;
  };

  // Helper: in 'column' style, find the chain head of a continuation column so shifts keep columns aligned
  const getColumnChainHead = (nodeId: string): string => {
    let curr = nodeId;
    const seen = new Set<string>([curr]);
    while (true) {
      const parentId = visibleParentMap.get(curr);
      if (!parentId || seen.has(parentId)) break;
      if (continuationChildMap.get(parentId)?.id !== curr) break;
      seen.add(parentId);
      curr = parentId;
    }
    return curr;
  };

  // Collision-free guarantee pass: ensure no two tiles overlap anywhere on the 2D canvas
  const minGapX = orientation === 'vertical' ? siblingGap : continuationLevelGap;
  const minGapY = orientation === 'vertical' ? continuationLevelGap : siblingGap;
  for (let pass = 0; pass < 8; pass++) {
    let movedAny = false;
    const sorted = [...nodes].sort((a, b) =>
      orientation === 'vertical' ? a.y - b.y || a.x - b.x : a.x - b.x || a.y - b.y
    );

    for (let i = 0; i < sorted.length; i++) {
      for (let j = i + 1; j < sorted.length; j++) {
        const a = sorted[i];
        const b = sorted[j];
        const overlapX =
          Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x) + (orientation === 'vertical' ? minGapX : 0);
        const overlapY =
          Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y) + (orientation === 'horizontal' ? minGapY : 0);

        if (overlapX > 0 && overlapY > 0) {
          if (orientation === 'vertical') {
            // Always push the rightmost node (preserving relative left-to-right order)
            const [leftNode, rightNode] = a.x <= b.x ? [a, b] : [b, a];
            const pushX = leftNode.x + leftNode.width + siblingGap - rightNode.x;
            if (pushX > 0) {
              let shiftTargetId = rightNode.node.id;
              if (isColumnStyle) {
                const headId = getColumnChainHead(rightNode.node.id);
                if (!isVisibleAncestor(headId, leftNode.node.id)) {
                  shiftTargetId = headId;
                }
              }
              shiftSubtree(shiftTargetId, pushX, 0);
              movedAny = true;
            }
          } else {
            // Always push the bottommost node (preserving relative top-to-bottom order)
            const [topNode, bottomNode] = a.y <= b.y ? [a, b] : [b, a];
            const pushY = topNode.y + topNode.height + siblingGap - bottomNode.y;
            if (pushY > 0) {
              let shiftTargetId = bottomNode.node.id;
              if (isColumnStyle) {
                const headId = getColumnChainHead(bottomNode.node.id);
                if (!isVisibleAncestor(headId, topNode.node.id)) {
                  shiftTargetId = headId;
                }
              }
              shiftSubtree(shiftTargetId, 0, pushY);
              movedAny = true;
            }
          }
        }
      }
    }
    if (!movedAny) break;
  }

  const edges: LayoutEdge[] = [];
  const emittedEdgeKeys = new Set<string>();

  for (const pNode of nodes) {
    const mergeParents = resolveVisibleMergeParents(pNode);
    const primaryParentId = visibleParentMap.get(pNode.node.id) ?? pNode.node.parentId;
    const allParents =
      mergeParents.length >= 2
        ? mergeParents
        : primaryParentId
          ? [primaryParentId]
          : [];
    const isConvergence = mergeParents.length >= 2;

    for (const parentId of allParents) {
      const parent = positionedMap.get(parentId);
      if (!parent) continue;
      const edgeKey = `${parent.node.id}->${pNode.node.id}`;
      if (emittedEdgeKeys.has(edgeKey)) continue;
      emittedEdgeKeys.add(edgeKey);

      const isBranchEdge =
        !isConvergence &&
        continuationChildMap.get(parent.node.id)?.id !== pNode.node.id;

      let sx: number;
      let sy: number;
      let tx: number;
      let ty: number;
      let path: string;

      if (orientation === 'vertical') {
        if (isColumnStyle && isBranchEdge && pNode.x > parent.x + parent.width * 0.5) {
          // In 'column' style, exit cleanly from the right side of the parent tile into the new branch column
          sx = parent.x + parent.width;
          sy = parent.y + parent.height / 2;
          tx = pNode.x + pNode.width / 2;
          ty = pNode.y;
          const ctrlX = Math.max(sx + 24, tx);
          path = `M ${sx} ${sy} C ${ctrlX} ${sy}, ${tx} ${sy}, ${tx} ${ty}`;
        } else {
          sx = parent.x + parent.width / 2;
          sy = parent.y + parent.height;
          tx = pNode.x + pNode.width / 2;
          ty = pNode.y;
          const midY = sy + (ty - sy) * 0.52;
          path = `M ${sx} ${sy} C ${sx} ${midY}, ${tx} ${midY}, ${tx} ${ty}`;
        }
      } else {
        if (isColumnStyle && isBranchEdge && pNode.y > parent.y + parent.height * 0.5) {
          sx = parent.x + parent.width / 2;
          sy = parent.y + parent.height;
          tx = pNode.x;
          ty = pNode.y + pNode.height / 2;
          const ctrlY = Math.max(sy + 20, ty);
          path = `M ${sx} ${sy} C ${sx} ${ctrlY}, ${sx} ${ty}, ${tx} ${ty}`;
        } else {
          sx = parent.x + parent.width;
          sy = parent.y + parent.height / 2;
          tx = pNode.x;
          ty = pNode.y + pNode.height / 2;
          const midX = sx + (tx - sx) * 0.52;
          path = `M ${sx} ${sy} C ${midX} ${sy}, ${midX} ${ty}, ${tx} ${ty}`;
        }
      }

      const isOnActivePath = parent.isOnActivePath && pNode.isOnActivePath;
      const label =
        !isConvergence && pNode.siblingCount > 1 && pNode.node.branchLabel
          ? pNode.node.branchLabel
          : undefined;

      edges.push({
        id: edgeKey,
        sourceId: parent.node.id,
        targetId: pNode.node.id,
        path,
        isOnActivePath,
        isAbandoned: pNode.isAbandoned,
        isMergeEdge: isConvergence,
        isBranchEdge,
        label,
        labelX: (sx + tx) / 2,
        labelY: (sy + ty) / 2,
      });
    }
  }

  // Compute grouped thread containers for 'column' (Zweig-Säule) layout style
  const threadGroups: LayoutThreadGroup[] = [];
  if (isColumnStyle) {
    const visitedInGroup = new Set<string>();
    for (const pNode of nodes) {
      if (visitedInGroup.has(pNode.node.id)) continue;
      const parentId = visibleParentMap.get(pNode.node.id);
      const isContinuationOfParent =
        Boolean(parentId) && continuationChildMap.get(parentId!)?.id === pNode.node.id;
      if (isContinuationOfParent) continue;

      const chain: PositionedNode[] = [];
      let curr: PositionedNode | undefined = pNode;
      while (curr && !visitedInGroup.has(curr.node.id)) {
        visitedInGroup.add(curr.node.id);
        chain.push(curr);
        const nextCont = continuationChildMap.get(curr.node.id);
        curr = nextCont ? positionedMap.get(nextCont.id) : undefined;
      }

      if (chain.length === 0) continue;

      let gMinX = Infinity;
      let gMinY = Infinity;
      let gMaxX = -Infinity;
      let gMaxY = -Infinity;
      let isGroupActive = false;

      for (const item of chain) {
        gMinX = Math.min(gMinX, item.x);
        gMinY = Math.min(gMinY, item.y);
        gMaxX = Math.max(gMaxX, item.x + item.width);
        gMaxY = Math.max(gMaxY, item.y + item.height);
        if (item.isOnActivePath) isGroupActive = true;
      }

      const isRoot = !parentId;
      const firstNode = chain[0].node;
      const labelSourceNode =
        hideUserNodes && firstNode.role === 'model' && firstNode.parentId
          ? conv.nodes[firstNode.parentId] ?? firstNode
          : firstNode;
      const rawLabel =
        isRoot
          ? 'Hauptzweig'
          : labelSourceNode.branchLabel?.trim() ||
            (labelSourceNode.sourceQuote?.trim()
              ? deriveBranchLabel(labelSourceNode.sourceQuote, 24)
              : deriveBranchLabel(labelSourceNode.content, 24)) ||
            'Branch';

      threadGroups.push({
        id: `group_${firstNode.id}`,
        rootNodeId: labelSourceNode.id,
        label: rawLabel,
        isRoot,
        isOnActivePath: isGroupActive,
        x: gMinX - THREAD_GROUP_PAD_X,
        y: gMinY - THREAD_GROUP_PAD_TOP,
        width: gMaxX - gMinX + THREAD_GROUP_PAD_X * 2,
        height: gMaxY - gMinY + THREAD_GROUP_PAD_TOP + THREAD_GROUP_PAD_BOTTOM,
      });
    }
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const n of nodes) {
    minX = Math.min(minX, n.x);
    minY = Math.min(minY, n.y);
    maxX = Math.max(maxX, n.x + n.width);
    maxY = Math.max(maxY, n.y + n.height);
  }
  for (const g of threadGroups) {
    minX = Math.min(minX, g.x);
    minY = Math.min(minY, g.y);
    maxX = Math.max(maxX, g.x + g.width);
    maxY = Math.max(maxY, g.y + g.height);
  }

  return {
    nodes,
    edges,
    threadGroups,
    bounds: {
      minX: Number.isFinite(minX) ? minX : 0,
      minY: Number.isFinite(minY) ? minY : 0,
      maxX: Number.isFinite(maxX) ? maxX : 0,
      maxY: Number.isFinite(maxY) ? maxY : 0,
      width: Number.isFinite(maxX - minX) ? maxX - minX : 0,
      height: Number.isFinite(maxY - minY) ? maxY - minY : 0,
    },
  };
}

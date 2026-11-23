import type { ChatNode, Conversation, TreeOrientation } from '../types/chat';
import { getChildren, getPathToNode } from './treeOps';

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
  label?: string;
  labelX: number;
  labelY: number;
}

export interface TreeLayoutResult {
  nodes: PositionedNode[];
  edges: LayoutEdge[];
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
const CANVAS_PADDING = 32;

/**
 * Computes a collision-free tidy 2D hierarchical tree layout in either
 * vertical (top-to-bottom) or horizontal (left-to-right) orientation.
 */
export function computeTreeLayout(
  conv: Conversation,
  orientation: TreeOrientation = 'vertical',
  options?: { hideUserNodes?: boolean }
): TreeLayoutResult {
  const hideUserNodes = Boolean(options?.hideUserNodes);

  // When hideUserNodes is true, skip 'user' tiles that have children and connect
  // their 'model' replies directly to the nearest visible ancestor tile.
  const collectVisibleNodes = (rawList: ChatNode[], visited = new Set<string>()): ChatNode[] => {
    if (!hideUserNodes) return rawList;
    const out: ChatNode[] = [];
    for (const item of rawList) {
      if (visited.has(item.id)) continue;
      visited.add(item.id);
      if (item.role === 'user') {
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

  const roots = collectVisibleNodes(getChildren(conv, null));
  if (roots.length === 0) {
    return {
      nodes: [],
      edges: [],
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

  const traverseMeta = (node: ChatNode, depth: number, parentAbandoned: boolean, visited: Set<string>) => {
    if (visited.has(node.id)) return;
    visited.add(node.id);
    depthMap.set(node.id, depth);
    const isAbandoned = parentAbandoned || node.status === 'abandoned';
    abandonedMap.set(node.id, isAbandoned);

    const children = collectVisibleNodes(getChildren(conv, node.id));
    childrenMap.set(node.id, children);
    for (const child of children) {
      visibleParentMap.set(child.id, node.id);
      traverseMeta(child, depth + 1, isAbandoned, visited);
    }
  };

  for (const root of roots) {
    traverseMeta(root, 0, false, new Set());
  }

  // Step 1: Post-order subtree span calculation (breadth axis = X for vertical, Y for horizontal)
  const unitBreadth =
    orientation === 'vertical'
      ? NODE_WIDTH + SIBLING_GAP_VERTICAL
      : NODE_HEIGHT + SIBLING_GAP_HORIZONTAL;

  const subtreeSpan = new Map<string, number>();

  const measureSpan = (nodeId: string, visited: Set<string>): number => {
    if (visited.has(nodeId)) return unitBreadth;
    visited.add(nodeId);
    const children = childrenMap.get(nodeId) ?? [];
    if (children.length === 0) {
      subtreeSpan.set(nodeId, unitBreadth);
      return unitBreadth;
    }
    let total = 0;
    for (const child of children) {
      total += measureSpan(child.id, visited);
    }
    const span = Math.max(unitBreadth, total);
    subtreeSpan.set(nodeId, span);
    return span;
  };

  for (const root of roots) {
    measureSpan(root.id, new Set());
  }

  // Step 2: Pre-order coordinate placement centered over children
  const positionedMap = new Map<string, PositionedNode>();

  const placeSubtree = (
    node: ChatNode,
    breadthStart: number,
    branchIndex: number,
    siblingCount: number,
    visited: Set<string>
  ) => {
    if (visited.has(node.id)) return;
    visited.add(node.id);

    const span = subtreeSpan.get(node.id) ?? unitBreadth;
    const depth = depthMap.get(node.id) ?? 0;
    const children = childrenMap.get(node.id) ?? [];

    let x: number;
    let y: number;

    if (orientation === 'vertical') {
      x = breadthStart + (span - NODE_WIDTH) / 2;
      y = CANVAS_PADDING + depth * (NODE_HEIGHT + LEVEL_GAP_VERTICAL);
    } else {
      x = CANVAS_PADDING + depth * (NODE_WIDTH + LEVEL_GAP_HORIZONTAL);
      y = breadthStart + (span - NODE_HEIGHT) / 2;
    }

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

    if (children.length > 0) {
      const childrenTotalSpan = children.reduce(
        (sum, c) => sum + (subtreeSpan.get(c.id) ?? unitBreadth),
        0
      );
      let cursor = breadthStart + (span - childrenTotalSpan) / 2;
      children.forEach((child, idx) => {
        const childSpan = subtreeSpan.get(child.id) ?? unitBreadth;
        placeSubtree(child, cursor, idx, children.length, visited);
        cursor += childSpan;
      });
    }
  };

  let rootCursor = CANVAS_PADDING;
  roots.forEach((root, idx) => {
    const span = subtreeSpan.get(root.id) ?? unitBreadth;
    placeSubtree(root, rootCursor, idx, roots.length, new Set());
    rootCursor += span;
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

  for (const pNode of nodes) {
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

  // Collision-free guarantee pass: ensure no two tiles overlap anywhere on the 2D canvas
  const minGapX = orientation === 'vertical' ? SIBLING_GAP_VERTICAL : LEVEL_GAP_HORIZONTAL;
  const minGapY = orientation === 'vertical' ? LEVEL_GAP_VERTICAL : SIBLING_GAP_HORIZONTAL;
  for (let pass = 0; pass < 6; pass++) {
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
            const pushX = a.x + a.width + SIBLING_GAP_VERTICAL - b.x;
            if (pushX > 0) {
              shiftSubtree(b.node.id, pushX, 0);
              movedAny = true;
            }
          } else {
            const pushY = a.y + a.height + SIBLING_GAP_HORIZONTAL - b.y;
            if (pushY > 0) {
              shiftSubtree(b.node.id, 0, pushY);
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

      let sx: number;
      let sy: number;
      let tx: number;
      let ty: number;
      let path: string;

      if (orientation === 'vertical') {
        sx = parent.x + parent.width / 2;
        sy = parent.y + parent.height;
        tx = pNode.x + pNode.width / 2;
        ty = pNode.y;
        const midY = sy + (ty - sy) * 0.52;
        path = `M ${sx} ${sy} C ${sx} ${midY}, ${tx} ${midY}, ${tx} ${ty}`;
      } else {
        sx = parent.x + parent.width;
        sy = parent.y + parent.height / 2;
        tx = pNode.x;
        ty = pNode.y + pNode.height / 2;
        const midX = sx + (tx - sx) * 0.52;
        path = `M ${sx} ${sy} C ${midX} ${sy}, ${midX} ${ty}, ${tx} ${ty}`;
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
        label,
        labelX: (sx + tx) / 2,
        labelY: (sy + ty) / 2,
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

  return {
    nodes,
    edges,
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

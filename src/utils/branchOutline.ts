import type { ChatNode, Conversation, TreeOrientation } from '../types/chat';
import { resolveNodeBranchColor } from './branchColors';
import { estimateTokens } from './contextBuilder';
import {
  deriveBranchLabel,
  findBranchRootForNode,
  getLinearBranchThread,
  getOutgoingBranchChildren,
} from './treeOps';

export interface BranchEntry {
  rootNodeId: string;
  parentBranchRootId: string | null;
  mergeParentBranchRootIds: string[];
  depth: number;
  title: string;
  threadNodes: ChatNode[];
  leafNodeId: string;
  messageCount: number;
  totalTokens: number;
  childBranchCount: number;
  color: string | null;
  isAbandoned: boolean;
}

export type SearchScope = 'all' | 'current';

export interface SearchMatchResult {
  nodeId: string;
  branchRootId: string;
  branchTitle: string;
  role: 'user' | 'model';
  matchedIn: 'title' | 'content';
  matchQuality: 'exact' | 'similar';
  score: number;
  snippet: string;
}

export interface PositionedEntryNode {
  entry: BranchEntry;
  x: number;
  y: number;
  width: number;
  height: number;
  isActive: boolean;
}

export interface PositionedEntryEdge {
  id: string;
  sourceId: string;
  targetId: string;
  path: string;
  isActive: boolean;
  isMergeEdge?: boolean;
}

export interface EntryPointsLayoutResult {
  nodes: PositionedEntryNode[];
  edges: PositionedEntryEdge[];
  bounds: { minX: number; minY: number; maxX: number; maxY: number; width: number; height: number };
}

/**
 * Derives a clean display title for a branch entry point:
 * prefers user-customized `branchLabel`, otherwise auto-generates from quote/prompt/conversation title.
 */
export function resolveBranchEntryTitle(
  conv: Conversation,
  rootNode: ChatNode,
  depth: number
): string {
  if (rootNode.branchLabel?.trim()) {
    return rootNode.branchLabel.trim();
  }
  if (depth === 0) {
    if (conv.title?.trim() && conv.title.trim() !== 'Neuer Chat') {
      return conv.title.trim();
    }
    return deriveBranchLabel(rootNode.content, 36) || 'Hauptchat';
  }
  if (rootNode.sourceQuote?.trim()) {
    return deriveBranchLabel(rootNode.sourceQuote, 36);
  }
  return deriveBranchLabel(rootNode.content, 36) || 'Neuer Zweig';
}

/**
 * Builds an ordered, depth-indented outline containing ONLY the entry points of each branch
 * (Hauptchat + every sub-branch start), never individual intermediate messages.
 */
export function buildBranchOutline(conv: Conversation): BranchEntry[] {
  const entries: BranchEntry[] = [];
  const visited = new Set<string>();

  const visitBranch = (
    rootNodeId: string,
    parentBranchRootId: string | null,
    depth: number
  ) => {
    if (visited.has(rootNodeId)) return;
    const rootNode = conv.nodes[rootNodeId];
    if (!rootNode) return;
    visited.add(rootNodeId);

    const threadNodes = getLinearBranchThread(conv, rootNodeId);
    if (threadNodes.length === 0) return;

    // Collect all outgoing child branches across every message in this linear branch
    const outgoingBranchRoots: ChatNode[] = [];
    const seenOutgoing = new Set<string>();
    for (const n of threadNodes) {
      const children = getOutgoingBranchChildren(conv, n.id);
      for (const child of children) {
        if (!visited.has(child.id) && !seenOutgoing.has(child.id)) {
          seenOutgoing.add(child.id);
          outgoingBranchRoots.push(child);
        }
      }
    }

    const leafNode = threadNodes[threadNodes.length - 1];
    const resolvedColor = resolveNodeBranchColor(conv, rootNodeId);
    const totalTokens = threadNodes.reduce(
      (sum, n) =>
        sum +
        (typeof n.tokenCount === 'number' &&
        Number.isFinite(n.tokenCount) &&
        (n.tokenCount > 0 || (n.tokenCount === 0 && !n.content.trim()))
          ? n.tokenCount
          : estimateTokens(n.content)),
      0
    );
    const mergeParentBranchRootIds = Array.from(
      new Set(
        (rootNode.mergeParentIds ?? [])
          .map((pid) => findBranchRootForNode(conv, pid))
          .filter((rid): rid is string => Boolean(rid && rid !== rootNodeId))
      )
    );

    entries.push({
      rootNodeId,
      parentBranchRootId,
      mergeParentBranchRootIds,
      depth,
      title: resolveBranchEntryTitle(conv, rootNode, depth),
      threadNodes,
      leafNodeId: leafNode.id,
      messageCount: threadNodes.length,
      totalTokens,
      childBranchCount: outgoingBranchRoots.length,
      color: resolvedColor?.color ?? null,
      isAbandoned: leafNode.status === 'abandoned',
    });

    for (const childRoot of outgoingBranchRoots) {
      visitBranch(childRoot.id, rootNodeId, depth + 1);
    }
  };

  for (const rootId of conv.rootIds) {
    visitBranch(rootId, null, 0);
  }

  return entries;
}

// --- Fuzzy / Approximate Accuracy-Ranked Search ---

function levenshteinDistance(a: string, b: string, maxLimit = 3): number {
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > maxLimit) return maxLimit + 1;
  if (la === 0) return lb;
  if (lb === 0) return la;

  let prev = new Array<number>(lb + 1);
  let curr = new Array<number>(lb + 1);
  for (let j = 0; j <= lb; j++) prev[j] = j;

  for (let i = 1; i <= la; i++) {
    curr[0] = i;
    let rowMin = curr[0];
    for (let j = 1; j <= lb; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
      if (curr[j] < rowMin) rowMin = curr[j];
    }
    if (rowMin > maxLimit) return maxLimit + 1;
    [prev, curr] = [curr, prev];
  }

  return prev[lb];
}

function isOrderedSubsequence(query: string, target: string): boolean {
  if (query.length < 3) return false;
  let qi = 0;
  for (let ti = 0; ti < target.length && qi < query.length; ti++) {
    if (target[ti] === query[qi]) qi++;
  }
  return qi === query.length;
}

function scoreTextMatch(
  rawText: string,
  queryLower: string,
  queryTokens: string[],
  isTitle: boolean
): { score: number; quality: 'exact' | 'similar'; matchIndex: number } | null {
  if (!rawText.trim()) return null;
  const lower = rawText.toLowerCase();
  const titleBoost = isTitle ? 180 : 0;

  // 1. Exact full string match
  if (lower.trim() === queryLower) {
    return { score: 1100 + titleBoost, quality: 'exact', matchIndex: 0 };
  }

  // 2. Exact phrase substring match
  const exactIdx = lower.indexOf(queryLower);
  if (exactIdx !== -1) {
    const beforeChar = exactIdx === 0 ? ' ' : lower[exactIdx - 1];
    const isWordStart = !/[a-z0-9äöüß]/i.test(beforeChar);
    const positionBonus = Math.max(0, 40 - Math.floor(exactIdx / 12));
    return {
      score: 860 + titleBoost + (isWordStart ? 60 : 0) + positionBonus,
      quality: 'exact',
      matchIndex: exactIdx,
    };
  }

  // 3. Token-level exact / prefix / fuzzy (Levenshtein) matching
  const words = lower.split(/[^a-z0-9äöüß]+/i).filter(Boolean);
  let matchedTokens = 0;
  let tokenScoreSum = 0;
  let exactTokenCount = 0;
  let firstMatchIdx = -1;

  for (const qt of queryTokens) {
    const directIdx = lower.indexOf(qt);
    if (directIdx !== -1) {
      matchedTokens++;
      exactTokenCount++;
      tokenScoreSum += 1.0;
      if (firstMatchIdx === -1) firstMatchIdx = directIdx;
      continue;
    }

    // Approximate token match (Levenshtein distance for words >= 3 chars)
    if (qt.length >= 3) {
      const maxDist = qt.length >= 7 ? 2 : 1;
      let bestSim = 0;
      let bestWord = '';
      for (const w of words) {
        if (Math.abs(w.length - qt.length) > maxDist) continue;
        const dist = levenshteinDistance(qt, w, maxDist);
        if (dist <= maxDist) {
          const sim = 1 - dist / Math.max(qt.length, w.length);
          if (sim > bestSim) {
            bestSim = sim;
            bestWord = w;
          }
        }
      }
      if (bestSim > 0) {
        matchedTokens++;
        tokenScoreSum += bestSim * 0.78;
        if (firstMatchIdx === -1 && bestWord) {
          firstMatchIdx = lower.indexOf(bestWord);
        }
      }
    }
  }

  if (matchedTokens > 0) {
    const coverage = matchedTokens / queryTokens.length;
    const avgQuality = tokenScoreSum / queryTokens.length;
    // Require reasonable coverage for multi-word queries
    if (coverage >= 0.5) {
      const base = Math.round(360 + avgQuality * 360 + coverage * 80);
      const isAllExact = exactTokenCount === queryTokens.length;
      return {
        score: base + titleBoost,
        quality: isAllExact ? 'exact' : 'similar',
        matchIndex: Math.max(0, firstMatchIdx),
      };
    }
  }

  // 4. Fallback: ordered subsequence on titles or short texts
  if (queryLower.length >= 4 && lower.length <= 200 && isOrderedSubsequence(queryLower, lower)) {
    return {
      score: 240 + titleBoost,
      quality: 'similar',
      matchIndex: 0,
    };
  }

  return null;
}

function buildMatchSnippet(text: string, matchIndex: number, maxLen = 96): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  const clampedRawIndex = Math.max(0, Math.min(text.length, matchIndex));
  const mappedIndex = text.slice(0, clampedRawIndex).replace(/\s+/g, ' ').trimStart().length;
  const start = Math.max(0, Math.min(mappedIndex - 28, clean.length - maxLen));
  const end = Math.min(clean.length, start + maxLen);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < clean.length ? '…' : '';
  return `${prefix}${clean.slice(start, end).trim()}${suffix}`;
}

/**
 * Searches branch titles AND conversation messages, supporting exact & approximate matches,
 * sorted strictly descending by match accuracy (exact highest, then closest approximations).
 */
export function searchConversationNodes(
  conv: Conversation,
  rawQuery: string,
  scope: SearchScope,
  activeNodeId: string | null
): SearchMatchResult[] {
  const queryLower = rawQuery.trim().toLowerCase();
  if (!queryLower) return [];

  const queryTokens = queryLower.split(/\s+/).filter(Boolean);
  const outline = buildBranchOutline(conv);
  const activeBranchRootId = findBranchRootForNode(conv, activeNodeId ?? conv.activeNodeId);

  const targetEntries =
    scope === 'current' && activeBranchRootId
      ? outline.filter((e) => e.rootNodeId === activeBranchRootId)
      : outline;

  const results: SearchMatchResult[] = [];

  for (const entry of targetEntries) {
    // 1. Check branch title match
    const titleMatch = scoreTextMatch(entry.title, queryLower, queryTokens, true);
    if (titleMatch) {
      results.push({
        nodeId: entry.rootNodeId,
        branchRootId: entry.rootNodeId,
        branchTitle: entry.title,
        role: 'user',
        matchedIn: 'title',
        matchQuality: titleMatch.quality,
        score: titleMatch.score,
        snippet: entry.title,
      });
    }

    // 2. Check every message inside this branch's conversation
    for (const node of entry.threadNodes) {
      const contentMatch = scoreTextMatch(node.content, queryLower, queryTokens, false);
      if (contentMatch) {
        results.push({
          nodeId: node.id,
          branchRootId: entry.rootNodeId,
          branchTitle: entry.title,
          role: node.role,
          matchedIn: 'content',
          matchQuality: contentMatch.quality,
          score: contentMatch.score,
          snippet: buildMatchSnippet(node.content, contentMatch.matchIndex),
        });
      }
    }
  }

  // Deduplicate by nodeId keeping the highest-scoring match
  const bestByNode = new Map<string, SearchMatchResult>();
  for (const r of results) {
    const prev = bestByNode.get(r.nodeId);
    if (!prev || r.score > prev.score) {
      bestByNode.set(r.nodeId, r);
    }
  }

  return Array.from(bestByNode.values()).sort((a, b) => b.score - a.score);
}

/**
 * Computes a clean non-overlapping 2D tree layout for the "Main Entry Points" view
 * (each card represents one branch / Gemini chat entry point).
 */
export function computeEntryPointsLayout(
  entries: BranchEntry[],
  orientation: TreeOrientation,
  activeBranchRootId: string | null
): EntryPointsLayoutResult {
  if (entries.length === 0) {
    return {
      nodes: [],
      edges: [],
      bounds: { minX: 0, minY: 0, maxX: 0, maxY: 0, width: 0, height: 0 },
    };
  }

  const nodeW = 246;
  const nodeH = 92;
  const gapX = orientation === 'vertical' ? 44 : 84;
  const gapY = orientation === 'vertical' ? 76 : 36;

  const entryMap = new Map<string, BranchEntry>();
  const childrenMap = new Map<string, string[]>();
  const roots: string[] = [];

  for (const e of entries) {
    entryMap.set(e.rootNodeId, e);
    if (!childrenMap.has(e.rootNodeId)) {
      childrenMap.set(e.rootNodeId, []);
    }
  }
  const seenEntries = new Set<string>();
  for (const e of entries) {
    if (seenEntries.has(e.rootNodeId)) continue;
    seenEntries.add(e.rootNodeId);
    if (
      e.parentBranchRootId &&
      e.parentBranchRootId !== e.rootNodeId &&
      entryMap.has(e.parentBranchRootId)
    ) {
      childrenMap.get(e.parentBranchRootId)!.push(e.rootNodeId);
    } else {
      roots.push(e.rootNodeId);
    }
  }

  const slotStep = orientation === 'vertical' ? nodeW + gapX : nodeH + gapY;
  const levelStep = orientation === 'vertical' ? nodeH + gapY : nodeW + gapX;

  let nextLeafSlot = 0;
  const coords = new Map<string, { x: number; y: number }>();
  const visiting = new Set<string>();

  const place = (id: string, level: number): number => {
    if (coords.has(id)) {
      const existing = coords.get(id)!;
      return orientation === 'vertical' ? existing.x : existing.y;
    }
    visiting.add(id);
    const children = (childrenMap.get(id) ?? []).filter(
      (cid) => !visiting.has(cid) && !coords.has(cid)
    );
    let primary: number;
    if (children.length === 0) {
      primary = nextLeafSlot * slotStep;
      nextLeafSlot++;
    } else {
      const childCenters = children.map((cid) => place(cid, level + 1));
      primary = (childCenters[0] + childCenters[childCenters.length - 1]) / 2;
    }

    const x = orientation === 'vertical' ? primary : level * levelStep;
    const y = orientation === 'vertical' ? level * levelStep : primary;
    coords.set(id, { x, y });
    visiting.delete(id);
    return primary;
  };

  for (const r of roots) {
    if (!coords.has(r)) {
      place(r, 0);
    }
  }
  for (const e of entries) {
    if (!coords.has(e.rootNodeId)) {
      place(e.rootNodeId, 0);
    }
  }

  const nodes: PositionedEntryNode[] = [];
  const edges: PositionedEntryEdge[] = [];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const e of entries) {
    const pos = coords.get(e.rootNodeId);
    if (!pos) continue;
    minX = Math.min(minX, pos.x);
    minY = Math.min(minY, pos.y);
    maxX = Math.max(maxX, pos.x + nodeW);
    maxY = Math.max(maxY, pos.y + nodeH);

    nodes.push({
      entry: e,
      x: pos.x,
      y: pos.y,
      width: nodeW,
      height: nodeH,
      isActive: e.rootNodeId === activeBranchRootId,
    });

    const sourceBranchIds =
      e.mergeParentBranchRootIds.length >= 2
        ? e.mergeParentBranchRootIds
        : e.parentBranchRootId
          ? [e.parentBranchRootId]
          : [];
    const isMerge = e.mergeParentBranchRootIds.length >= 2;

    for (const srcId of sourceBranchIds) {
      if (!coords.has(srcId)) continue;
      const pPos = coords.get(srcId)!;
      let path: string;
      if (orientation === 'vertical') {
        const sx = pPos.x + nodeW / 2;
        const sy = pPos.y + nodeH;
        const tx = pos.x + nodeW / 2;
        const ty = pos.y;
        const midY = (sy + ty) / 2;
        path = `M ${sx} ${sy} C ${sx} ${midY}, ${tx} ${midY}, ${tx} ${ty}`;
      } else {
        const sx = pPos.x + nodeW;
        const sy = pPos.y + nodeH / 2;
        const tx = pos.x;
        const ty = pos.y + nodeH / 2;
        const midX = (sx + tx) / 2;
        path = `M ${sx} ${sy} C ${midX} ${sy}, ${midX} ${ty}, ${tx} ${ty}`;
      }

      edges.push({
        id: `entry_edge_${srcId}_${e.rootNodeId}`,
        sourceId: srcId,
        targetId: e.rootNodeId,
        path,
        isActive: e.rootNodeId === activeBranchRootId,
        isMergeEdge: isMerge,
      });
    }
  }

  return {
    nodes,
    edges,
    bounds: {
      minX: isFinite(minX) ? minX : 0,
      minY: isFinite(minY) ? minY : 0,
      maxX: isFinite(maxX) ? maxX : 0,
      maxY: isFinite(maxY) ? maxY : 0,
      width: isFinite(maxX - minX) ? maxX - minX : 0,
      height: isFinite(maxY - minY) ? maxY - minY : 0,
    },
  };
}

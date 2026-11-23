import type { ChatNode, Conversation } from '../types/chat';
import { estimateTokens } from './contextBuilder';
import { resolveBranchEntryTitle } from './branchOutline';
import { findBranchRootForNode, getLinearBranchThread, getPathToNode } from './treeOps';

/**
 * Reference context window size (tokens) used for the 50% auto-summary threshold.
 */
export const CONTEXT_WINDOW_MAX_TOKENS = 128_000;
export const CONTEXT_SUMMARY_THRESHOLD_RATIO = 0.5;
export const CONTEXT_SUMMARY_THRESHOLD_TOKENS = Math.floor(
  CONTEXT_WINDOW_MAX_TOKENS * CONTEXT_SUMMARY_THRESHOLD_RATIO
);

/**
 * Returns the token count for a single tile (uses cached `node.tokenCount` if present,
 * otherwise computes deterministically from `node.content`).
 */
export function getNodeTokenCount(node: ChatNode): number {
  if (typeof node.tokenCount === 'number' && node.tokenCount >= 0) {
    return node.tokenCount;
  }
  return estimateTokens(node.content);
}

/**
 * Returns the total token sum for a linear branch starting at `branchRootId`.
 */
export function getBranchTotalTokens(conv: Conversation, branchRootId: string): number {
  const thread = getLinearBranchThread(conv, branchRootId);
  return thread.reduce((sum, node) => sum + getNodeTokenCount(node), 0);
}

/**
 * Formats a token count cleanly for compact UI badges (e.g. `420`, `2.4k`, `68k`).
 */
export function formatTokenCount(tokens: number): string {
  if (tokens < 1000) return `${tokens}`;
  if (tokens < 10_000) return `${(tokens / 1000).toFixed(1)}k`;
  return `${Math.round(tokens / 1000)}k`;
}

/**
 * If `idA` is an ancestor of `idB` (or `idB` is an ancestor of `idA`) — even across
 * multiple nested sub-branches (e.g. Chat B -> Chat B.2 -> C1 -> C3) — returns all node IDs
 * along the hierarchical path between them (inclusive).
 * Returns `null` if neither node is an ancestor of the other.
 */
export function getHierarchicalRangeNodeIds(
  conv: Conversation,
  idA: string,
  idB: string
): string[] | null {
  if (!conv.nodes[idA] || !conv.nodes[idB]) return null;
  if (idA === idB) return [idA];

  // Check if idA is an ancestor of idB
  const pathToB = getPathToNode(conv, idB);
  const idxAInB = pathToB.findIndex((n) => n.id === idA);
  if (idxAInB !== -1) {
    return pathToB.slice(idxAInB).map((n) => n.id);
  }

  // Check if idB is an ancestor of idA
  const pathToA = getPathToNode(conv, idA);
  const idxBInA = pathToA.findIndex((n) => n.id === idB);
  if (idxBInA !== -1) {
    return pathToA.slice(idxBInA).map((n) => n.id);
  }

  return null;
}

/**
 * Resolves the clean 2D visual convergence endpoints (`mergeParentIds`) from a set of selected tiles:
 * - Keeps ONLY the hierarchically deepest selected leaves (any selected tile that has another
 *   selected descendant below it along any sub-branch does NOT draw its own redundant line).
 * - Independent selected tiles with no selected descendants below them each keep their own line.
 * Note: ALL exact selected tiles are still preserved in `mergeSourceNodeIds` so every selected tile
 * keeps its clickable branch link in Flow, Split, and Spalten and full Provenance highlighting!
 */
export function resolveMergeEndpoints(conv: Conversation, selectedIds: string[]): string[] {
  const valid = Array.from(new Set(selectedIds.filter((id) => Boolean(conv.nodes[id]))));
  if (valid.length <= 1) return valid;

  // Mark every strict ancestor of any selected node as having a selected descendant
  const hasSelectedDescendant = new Set<string>();
  for (const id of valid) {
    const path = getPathToNode(conv, id);
    for (let i = 0; i < path.length - 1; i++) {
      hasSelectedDescendant.add(path[i].id);
    }
  }

  const endpoints = valid.filter((id) => !hasSelectedDescendant.has(id));
  return endpoints.sort(
    (a, b) => (conv.nodes[a]?.createdAt ?? 0) - (conv.nodes[b]?.createdAt ?? 0)
  );
}

/**
 * Finds the nearest already-selected strict ancestor of `targetNodeId` along its path to root,
 * and returns all node IDs along the path from that ancestor down to `targetNodeId` (inclusive).
 * Enables selecting a shared top tile once and then Shift+Clicking multiple branch bottoms!
 */
export function getRangeFromNearestSelectedAncestor(
  conv: Conversation,
  targetNodeId: string,
  selectedIds: Set<string>
): string[] | null {
  const path = getPathToNode(conv, targetNodeId);
  if (path.length < 2) return null;

  // Walk upwards from immediate parent toward root to find the nearest already-selected ancestor
  for (let i = path.length - 2; i >= 0; i--) {
    if (selectedIds.has(path[i].id)) {
      return path.slice(i).map((n) => n.id);
    }
  }
  return null;
}

export interface TileProvenanceInfo {
  targetNodeId: string;
  /** Exact origin tiles that fed into this tile/branch (herkunft) */
  sourceNodeIds: Set<string>;
  /** All branch roots participating in the origin */
  sourceBranchRootIds: Set<string>;
  /** Downstream tiles/branches that originated FROM this tile (wohin er geht) */
  outgoingNodeIds: Set<string>;
  isMergedBranch: boolean;
}

/**
 * Computes full bidirectional provenance for a hovered tile:
 * - Where it comes from (`sourceNodeIds` & `sourceBranchRootIds`):
 *   - For a merged branch (or any tile inside it): ALL exact `mergeSourceNodeIds` (individual tiles + selected branch tiles).
 *   - For a regular branch/tile: its ancestor path up to root.
 * - Where it goes (`outgoingNodeIds`):
 *   - Direct child nodes AND any downstream merged branches that referenced this tile as a source/endpoint.
 */
export function getTileProvenance(conv: Conversation, nodeId: string): TileProvenanceInfo | null {
  const node = conv.nodes[nodeId];
  if (!node) return null;

  const branchRootId = findBranchRootForNode(conv, nodeId) ?? nodeId;
  const branchRoot = conv.nodes[branchRootId];

  // Check if this node or its branch root (or hidden parent user node) is a merged branch
  const parentUser =
    node.role === 'model' && node.parentId && conv.nodes[node.parentId]?.role === 'user'
      ? conv.nodes[node.parentId]
      : null;

  const explicitSources =
    node.mergeSourceNodeIds ??
    parentUser?.mergeSourceNodeIds ??
    branchRoot?.mergeSourceNodeIds ??
    node.mergeParentIds ??
    parentUser?.mergeParentIds ??
    branchRoot?.mergeParentIds;

  const isMergedBranch = Boolean(explicitSources && explicitSources.length > 0);
  const sourceNodeIds = new Set<string>();
  const sourceBranchRootIds = new Set<string>();

  if (isMergedBranch && explicitSources) {
    for (const srcId of explicitSources) {
      if (!conv.nodes[srcId]) continue;
      sourceNodeIds.add(srcId);
      const srcRoot = findBranchRootForNode(conv, srcId);
      if (srcRoot) sourceBranchRootIds.add(srcRoot);
    }
    // Also include preceding nodes inside this merged branch itself up to `nodeId`
    const ownPath = getPathToNode(conv, nodeId);
    const rootIdx = ownPath.findIndex((n) => n.id === branchRootId);
    if (rootIdx !== -1) {
      for (let i = rootIdx; i < ownPath.length - 1; i++) {
        sourceNodeIds.add(ownPath[i].id);
      }
    }
  } else {
    const ancestorPath = getPathToNode(conv, nodeId).slice(0, -1);
    for (const anc of ancestorPath) {
      sourceNodeIds.add(anc.id);
      const ancRoot = findBranchRootForNode(conv, anc.id);
      if (ancRoot) sourceBranchRootIds.add(ancRoot);
    }
  }

  // Outgoing destinations ("wohin er geht"): direct children + any merge nodes referencing this tile
  const outgoingNodeIds = new Set<string>();
  const checkIds = new Set<string>([nodeId]);
  if (parentUser) checkIds.add(parentUser.id);

  for (const candidate of Object.values(conv.nodes)) {
    if (candidate.id === nodeId) continue;
    if (candidate.parentId && checkIds.has(candidate.parentId)) {
      outgoingNodeIds.add(candidate.id);
    }
    if (candidate.mergeParentIds?.some((id) => checkIds.has(id))) {
      outgoingNodeIds.add(candidate.id);
    }
    if (candidate.mergeSourceNodeIds?.some((id) => checkIds.has(id))) {
      outgoingNodeIds.add(candidate.id);
    }
  }

  return {
    targetNodeId: nodeId,
    sourceNodeIds,
    sourceBranchRootIds,
    outgoingNodeIds,
    isMergedBranch,
  };
}

export interface MergedBranchContextResult {
  branchGroups: Array<{
    branchRootId: string;
    branchTitle: string;
    nodes: ChatNode[];
    tokens: number;
  }>;
  totalSelectedTokens: number;
  contextUsagePercent: number;
  exceedsHalfContext: boolean;
  endpoints: string[];
  promptText: string;
}

function summarizeTextCompact(text: string, maxChars: number): string {
  const flat = text
    .replace(/```[\s\S]*?```/g, '[Code]')
    .replace(/[#*_>`]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (flat.length <= maxChars) return flat;
  return `${flat.slice(0, Math.max(16, maxChars - 1)).trimEnd()}…`;
}

/**
 * Builds the merged context payload for starting a new Gemini chat from a collection
 * of selected tiles across one or more branches:
 * - Calculates exact token sum and % of context window.
 * - If total selected tokens > 50% of context window (or `forceSummarize` is true):
 *   automatically creates compressed per-branch summaries combined cleanly!
 * - Otherwise includes the selected tiles grouped by branch.
 * - If `includeSummary === false`, returns only the user's question (clean new chat).
 */
export function buildMergedBranchContext(
  conv: Conversation,
  selectedIds: string[],
  userMessage: string,
  options?: {
    includeSummary?: boolean;
    branchLabel?: string;
    contextWindowMaxTokens?: number;
  }
): MergedBranchContextResult {
  const maxWindow = options?.contextWindowMaxTokens ?? CONTEXT_WINDOW_MAX_TOKENS;
  const threshold = Math.floor(maxWindow * CONTEXT_SUMMARY_THRESHOLD_RATIO);
  const includeSummary = options?.includeSummary !== false;

  const validNodes = Array.from(new Set(selectedIds))
    .map((id) => conv.nodes[id])
    .filter((n): n is ChatNode => Boolean(n && n.content.trim().length > 0))
    .sort((a, b) => a.createdAt - b.createdAt);

  const endpoints = resolveMergeEndpoints(conv, selectedIds);

  // Group selected nodes by their branch root
  const groupMap = new Map<string, ChatNode[]>();
  for (const node of validNodes) {
    const rootId = findBranchRootForNode(conv, node.id) ?? node.id;
    const list = groupMap.get(rootId) ?? [];
    list.push(node);
    groupMap.set(rootId, list);
  }

  const branchGroups = Array.from(groupMap.entries()).map(([branchRootId, nodes]) => {
    const rootNode = conv.nodes[branchRootId] ?? nodes[0];
    const depth = rootNode.parentId === null ? 0 : 1;
    const branchTitle = resolveBranchEntryTitle(conv, rootNode, depth);
    const tokens = nodes.reduce((sum, n) => sum + getNodeTokenCount(n), 0);
    return {
      branchRootId,
      branchTitle,
      nodes,
      tokens,
    };
  });

  const totalSelectedTokens = branchGroups.reduce((sum, g) => sum + g.tokens, 0);
  const contextUsagePercent = Math.min(100, (totalSelectedTokens / maxWindow) * 100);
  const exceedsHalfContext = totalSelectedTokens > threshold;

  const trimmedQuestion = userMessage.trim();
  if (!includeSummary || branchGroups.length === 0) {
    return {
      branchGroups,
      totalSelectedTokens,
      contextUsagePercent,
      exceedsHalfContext,
      endpoints,
      promptText: trimmedQuestion,
    };
  }

  const labelHint = options?.branchLabel?.trim() ? ` (${options.branchLabel.trim()})` : '';
  const sections: string[] = [];

  if (exceedsHalfContext) {
    // > 50% of context window: compress each branch into a compact structured summary
    const perBranchCharBudget = Math.max(
      260,
      Math.min(1400, Math.floor((maxWindow * 0.25 * 4) / Math.max(1, branchGroups.length)))
    );

    for (const group of branchGroups) {
      const perMsgBudget = Math.max(
        90,
        Math.floor(perBranchCharBudget / Math.max(1, group.nodes.length))
      );
      const lines = group.nodes.map((n) => {
        const who = n.role === 'user' ? 'Nutzer' : 'Gemini';
        return `- ${who}: ${summarizeTextCompact(n.content, perMsgBudget)}`;
      });
      sections.push(`### Zweig-Summary: ${group.branchTitle}\n${lines.join('\n')}`);
    }
  } else {
    // <= 50% of context window: pass selected tiles cleanly grouped by branch
    for (const group of branchGroups) {
      const lines = group.nodes.map((n) => {
        const who = n.role === 'user' ? 'Nutzer' : 'Gemini';
        return `${who}: ${n.content.trim()}`;
      });
      sections.push(`### Zweig: ${group.branchTitle}\n${lines.join('\n\n')}`);
    }
  }

  const header = exceedsHalfContext
    ? `[Folio-Merge Kontext${labelHint} — automatisch zusammengefasste Zweig-Summaries (>50% Kontextfenster), bitte direkt auf meine Frage unten antworten]`
    : `[Folio-Merge Kontext${labelHint} — vollständiger zusammengeführter Chat-Verlauf aus ${branchGroups.length} ${branchGroups.length === 1 ? 'Zweig' : 'Zweigen'} (≤50% Kontextfenster, ungekürzt), bitte direkt auf meine Frage unten antworten]`;

  const promptText = [header, sections.join('\n\n'), '---', trimmedQuestion].join('\n\n');

  return {
    branchGroups,
    totalSelectedTokens,
    contextUsagePercent,
    exceedsHalfContext,
    endpoints,
    promptText,
  };
}

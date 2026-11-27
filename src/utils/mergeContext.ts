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
  if (
    typeof node.tokenCount === 'number' &&
    Number.isFinite(node.tokenCount) &&
    (node.tokenCount > 0 || (node.tokenCount === 0 && !node.content.trim()))
  ) {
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

export type MergeContextMode = 'full' | 'summary';
export type MergeSelectionKind = 'branch' | 'tile';

export interface MergeBranchOptions {
  branchLabel?: string;
  entryModes?: Record<string, MergeContextMode>;
  includeSummary?: boolean;
  showUserTiles?: boolean;
  contextWindowMaxTokens?: number;
}

export interface MergeContextEntry {
  entryId: string;
  kind: MergeSelectionKind;
  branchRootId: string;
  branchLabel: string;
  nodeIds: string[];
  displayTileCount: number;
  messageCount: number;
  previewText: string;
  fullTokens: number;
  summaryTokens: number;
  effectiveMode: MergeContextMode;
  effectiveTokens: number;
}

export interface MergedBranchContextResult {
  branchGroups: Array<{
    branchRootId: string;
    branchTitle: string;
    nodes: ChatNode[];
    tokens: number;
  }>;
  entries: MergeContextEntry[];
  forceSummaryAll: boolean;
  exceedsHalfContext: boolean;
  rawTotalTokens: number;
  rawContextUsagePercent: number;
  effectiveTotalTokens: number;
  effectiveContextUsagePercent: number;
  totalSelectedTokens: number;
  contextUsagePercent: number;
  endpoints: string[];
  contextBody: string;
  promptText: string;
}

export type MergedBranchContext = MergedBranchContextResult;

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
 * Counts how many visible tiles are represented by `selectedTileIds`.
 * When `showUserTiles === false`, a selected `[parentUser, model]` Q&A pair
 * where `model.parentId === parentUser.id` counts as 1 visible tile instead of 2.
 */
export function countVisibleSelectedTiles(
  conversation: Conversation,
  selectedTileIds: string[],
  showUserTiles: boolean
): number {
  const validNodes = Array.from(new Set(selectedTileIds))
    .map((id) => conversation.nodes[id])
    .filter((n): n is ChatNode => Boolean(n));

  if (showUserTiles || validNodes.length <= 1) {
    return validNodes.length;
  }

  const nodeById = new Map<string, ChatNode>(validNodes.map((n) => [n.id, n]));
  const pairedUserIds = new Set<string>();
  let pairCount = 0;

  for (const node of validNodes) {
    if (node.role !== 'model' || !node.parentId) continue;
    const parent = nodeById.get(node.parentId);
    if (parent && parent.role === 'user' && !pairedUserIds.has(parent.id)) {
      pairedUserIds.add(parent.id);
      pairCount += 1;
    }
  }

  return validNodes.length - pairCount;
}

interface RawEntryDraft {
  entryId: string;
  kind: MergeSelectionKind;
  branchRootId: string;
  branchLabel: string;
  nodes: ChatNode[];
  displayTileCount: number;
  previewText: string;
  fullTokens: number;
}

function buildEntrySummaryLines(
  nodes: ChatNode[],
  perEntryCharBudget: number
): { lines: string[]; summaryTokens: number } {
  const perMsgBudget = Math.min(
    320,
    Math.max(90, Math.floor(perEntryCharBudget / Math.max(1, nodes.length)))
  );
  const lines: string[] = [];
  let summaryTokens = 0;

  for (const n of nodes) {
    const who = n.role === 'user' ? 'Nutzer' : 'Gemini';
    const compact = summarizeTextCompact(n.content, perMsgBudget);
    lines.push(`- ${who}: ${compact}`);
    summaryTokens += Math.min(getNodeTokenCount(n), estimateTokens(compact));
  }

  return { lines, summaryTokens };
}

/**
 * Builds the merged context payload for starting a new Gemini chat from a collection
 * of selected tiles across one or more branches:
 * - Classifies each branch group as either a whole `'branch'` or individual `'tile'` entries.
 * - Computes `rawTotalTokens` and enforces `forceSummaryAll = rawTotalTokens * 2 >= maxWindow`
 *   (strict `>= 50%` rule based on raw tokens so toggling summary never flip-flops).
 * - Supports per-entry `'full'` vs `'summary'` modes when below 50% of context window.
 * - Exposes both `contextBody` (without trailing user question) and `promptText` (with question).
 * - If `includeSummary === false`, returns empty `contextBody` and only the user's question in `promptText`.
 */
export function buildMergedBranchContext(
  conv: Conversation,
  selectedIds: string[],
  userMessage: string,
  options?: MergeBranchOptions
): MergedBranchContextResult {
  const maxWindow = Math.max(1, options?.contextWindowMaxTokens ?? CONTEXT_WINDOW_MAX_TOKENS);
  const includeSummary = options?.includeSummary !== false;
  const showUserTiles = options?.showUserTiles !== false;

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

  // Classify each branch group into either a whole 'branch' entry or individual 'tile' entries
  const drafts: RawEntryDraft[] = [];

  for (const group of branchGroups) {
    const fullThread = getLinearBranchThread(conv, group.branchRootId).filter(
      (n) => n.content.trim().length > 0
    );
    const selectedInBranch = new Set(group.nodes.map((n) => n.id));
    const isWholeBranch =
      fullThread.length > 0 && fullThread.every((n) => selectedInBranch.has(n.id));

    if (isWholeBranch) {
      const displayTileCount = countVisibleSelectedTiles(
        conv,
        group.nodes.map((n) => n.id),
        showUserTiles
      );
      const previewSource =
        group.nodes.find((n) => n.role === 'user')?.content ?? group.nodes[0]?.content ?? group.branchTitle;
      drafts.push({
        entryId: `branch:${group.branchRootId}`,
        kind: 'branch',
        branchRootId: group.branchRootId,
        branchLabel: group.branchTitle,
        nodes: group.nodes,
        displayTileCount,
        previewText: summarizeTextCompact(previewSource, 90),
        fullTokens: group.tokens,
      });
      continue;
    }

    if (!showUserTiles) {
      const nodeById = new Map<string, ChatNode>(group.nodes.map((n) => [n.id, n]));
      const pairedUserByModelId = new Map<string, ChatNode>();
      const pairedUserIds = new Set<string>();

      for (const node of group.nodes) {
        if (node.role !== 'model' || !node.parentId) continue;
        const parent = nodeById.get(node.parentId);
        if (parent && parent.role === 'user' && !pairedUserIds.has(parent.id)) {
          pairedUserIds.add(parent.id);
          pairedUserByModelId.set(node.id, parent);
        }
      }

      for (const node of group.nodes) {
        if (pairedUserIds.has(node.id)) {
          // Will be emitted together with its paired model tile
          continue;
        }
        const pairedUser = pairedUserByModelId.get(node.id);
        const entryNodes = pairedUser ? [pairedUser, node] : [node];
        const fullTokens = entryNodes.reduce((sum, n) => sum + getNodeTokenCount(n), 0);
        drafts.push({
          entryId: `tile:${node.id}`,
          kind: 'tile',
          branchRootId: group.branchRootId,
          branchLabel: group.branchTitle,
          nodes: entryNodes,
          displayTileCount: 1,
          previewText: summarizeTextCompact(node.content, 90),
          fullTokens,
        });
      }
    } else {
      for (const node of group.nodes) {
        drafts.push({
          entryId: `tile:${node.id}`,
          kind: 'tile',
          branchRootId: group.branchRootId,
          branchLabel: group.branchTitle,
          nodes: [node],
          displayTileCount: 1,
          previewText: summarizeTextCompact(node.content, 90),
          fullTokens: getNodeTokenCount(node),
        });
      }
    }
  }

  const rawTotalTokens = drafts.reduce((sum, d) => sum + d.fullTokens, 0);
  const rawContextUsagePercent = Math.min(100, (rawTotalTokens / maxWindow) * 100);
  const forceSummaryAll = rawTotalTokens * 2 >= maxWindow;
  const exceedsHalfContext = forceSummaryAll;

  const perEntryCharBudget = Math.max(
    260,
    Math.min(1400, Math.floor((maxWindow * 0.25 * 4) / Math.max(1, drafts.length)))
  );

  const summaryDataByEntryId = new Map<string, { lines: string[]; summaryTokens: number }>();
  const entries: MergeContextEntry[] = drafts.map((draft) => {
    const summaryData = buildEntrySummaryLines(draft.nodes, perEntryCharBudget);
    summaryDataByEntryId.set(draft.entryId, summaryData);

    const effectiveMode: MergeContextMode = forceSummaryAll
      ? 'summary'
      : options?.entryModes?.[draft.entryId] ?? 'full';
    const effectiveTokens =
      effectiveMode === 'summary' ? summaryData.summaryTokens : draft.fullTokens;

    return {
      entryId: draft.entryId,
      kind: draft.kind,
      branchRootId: draft.branchRootId,
      branchLabel: draft.branchLabel,
      nodeIds: draft.nodes.map((n) => n.id),
      displayTileCount: draft.displayTileCount,
      messageCount: draft.nodes.length,
      previewText: draft.previewText,
      fullTokens: draft.fullTokens,
      summaryTokens: summaryData.summaryTokens,
      effectiveMode,
      effectiveTokens,
    };
  });

  const effectiveTotalTokens = entries.reduce((sum, e) => sum + e.effectiveTokens, 0);
  const effectiveContextUsagePercent = Math.min(100, (effectiveTotalTokens / maxWindow) * 100);

  const trimmedQuestion = userMessage.trim();
  if (!includeSummary || entries.length === 0) {
    return {
      branchGroups,
      entries,
      forceSummaryAll,
      exceedsHalfContext,
      rawTotalTokens,
      rawContextUsagePercent,
      effectiveTotalTokens,
      effectiveContextUsagePercent,
      totalSelectedTokens: rawTotalTokens,
      contextUsagePercent: rawContextUsagePercent,
      endpoints,
      contextBody: '',
      promptText: trimmedQuestion,
    };
  }

  const labelHint = options?.branchLabel?.trim() ? ` (${options.branchLabel.trim()})` : '';
  const sections: string[] = [];

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const draft = drafts[i];
    if (entry.effectiveMode === 'summary') {
      const summaryData = summaryDataByEntryId.get(entry.entryId)!;
      const heading =
        entry.kind === 'branch'
          ? `### Zweig-Summary: ${entry.branchLabel}`
          : `### Kachel-Summary (${entry.branchLabel})`;
      sections.push(`${heading}\n${summaryData.lines.join('\n')}`);
    } else {
      const lines = draft.nodes.map((n) => {
        const who = n.role === 'user' ? 'Nutzer' : 'Gemini';
        return `${who}: ${n.content.trim()}`;
      });
      const heading =
        entry.kind === 'branch'
          ? `### Zweig (Gesamter Chat): ${entry.branchLabel}`
          : `### Kachel (Gesamter Chat — ${entry.branchLabel})`;
      sections.push(`${heading}\n${lines.join('\n\n')}`);
    }
  }

  const hasFull = entries.some((e) => e.effectiveMode === 'full');
  const hasSummary = entries.some((e) => e.effectiveMode === 'summary');

  let header: string;
  if (forceSummaryAll) {
    header = `[Folio-Merge Kontext${labelHint} — automatisch zusammengefasste Zweig-Summaries (≥ 50% Kontextfenster), bitte direkt auf meine Frage unten antworten]`;
  } else if (hasFull && hasSummary) {
    header = `[Folio-Merge Kontext${labelHint} — gemischter Kontext aus Gesamter Chat & Summary (< 50% Kontextfenster), bitte direkt auf meine Frage unten antworten]`;
  } else if (hasSummary) {
    header = `[Folio-Merge Kontext${labelHint} — ausgewählte Summaries (< 50% Kontextfenster), bitte direkt auf meine Frage unten antworten]`;
  } else {
    header = `[Folio-Merge Kontext${labelHint} — vollständiger zusammengeführter Chat-Verlauf aus ${branchGroups.length} ${branchGroups.length === 1 ? 'Zweig' : 'Zweigen'} (< 50% Kontextfenster, ungekürzt), bitte direkt auf meine Frage unten antworten]`;
  }

  const contextBody = [header, sections.join('\n\n')].join('\n\n');
  const promptText = trimmedQuestion
    ? [contextBody, '---', trimmedQuestion].join('\n\n')
    : contextBody;

  return {
    branchGroups,
    entries,
    forceSummaryAll,
    exceedsHalfContext,
    rawTotalTokens,
    rawContextUsagePercent,
    effectiveTotalTokens,
    effectiveContextUsagePercent,
    totalSelectedTokens: rawTotalTokens,
    contextUsagePercent: rawContextUsagePercent,
    endpoints,
    contextBody,
    promptText,
  };
}

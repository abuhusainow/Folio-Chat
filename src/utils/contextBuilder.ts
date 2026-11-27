import type { ChatNode, ContextMode, Conversation } from '../types/chat';
import {
  buildApiHistory,
  getPathToNode,
  splitPathIntoBranchColumns,
  type ApiHistoryMessage,
} from './treeOps';

export interface SmartContextResult {
  history: ApiHistoryMessage[];
  branchContextSummary?: string;
  estimatedTokens: number;
  isBranched: boolean;
  mode: ContextMode;
  omittedMessagesCount: number;
}

const MAX_RECENT_TURNS_COMPACT = 4; // 2 user + 2 assistant turns verbatim
const MAX_VERBATIM_MSG_CHARS = 1100;
const MAX_SUMMARY_CHARS = 720;
const MAX_ANCHOR_CHARS = 380;

/**
 * Rough token heuristic (~4 chars per token for mixed German/Markdown prose).
 */
export function estimateTokens(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return Math.max(1, Math.ceil(trimmed.length / 4));
}

function cleanSnippet(text: string, maxChars: number): string {
  const flat = text
    .replace(/```[\s\S]*?```/g, '[Code]')
    .replace(/\|[^\n]+\|/g, ' ')
    .replace(/[#*_>`]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (flat.length <= maxChars) return flat;
  return `${flat.slice(0, maxChars - 1).trimEnd()}…`;
}

function summarizeNodesCompact(nodes: ChatNode[], maxTotalChars = MAX_SUMMARY_CHARS): string {
  const lines: string[] = [];
  let usedChars = 0;

  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    if (!node.content.trim() || node.error) continue;

    const prefix = node.role === 'user' ? 'Nutzer' : 'Assistent';
    const labelHint = node.branchLabel ? ` [${node.branchLabel}]` : '';
    const perLineBudget = node.role === 'user' ? 110 : 150;
    const line = `- ${prefix}${labelHint}: ${cleanSnippet(node.content, perLineBudget)}`;

    if (usedChars + line.length + 1 > maxTotalChars) {
      break;
    }
    lines.push(line);
    usedChars += line.length + 1;
  }

  return lines.join('\n');
}

function trimMessageForCompact(node: ChatNode): ApiHistoryMessage {
  const content =
    node.content.length <= MAX_VERBATIM_MSG_CHARS
      ? node.content
      : `${node.content.slice(0, MAX_VERBATIM_MSG_CHARS - 24).trimEnd()}\n… [gekürzt]`;
  return {
    role: node.role,
    text: content,
  };
}

/**
 * Builds the exact API context payload for a turn.
 *
 * In `'compact'` mode (default):
 * - Avoids re-sending long verbatim ancestor histories across branches.
 * - Produces a short structured `branchContextSummary` of ancestor branches + the
 *   specific anchor message / highlighted excerpt (`sourceQuote`) being branched from.
 * - Keeps only the most recent messages inside the active branch verbatim.
 *
 * In `'full'` mode:
 * - Sends the complete verbatim path from root to `parentNodeId` (still strictly
 *   isolated from sibling branches).
 */
export function buildSmartBranchContext(
  conv: Conversation,
  parentNodeId: string | null,
  options?: {
    mode?: ContextMode;
    isStartingNewBranch?: boolean;
    sourceQuote?: string;
    nextUserMessage?: string;
  }
): SmartContextResult {
  const mode: ContextMode = options?.mode ?? conv.contextMode ?? 'compact';
  const path = getPathToNode(conv, parentNodeId).filter(
    (n) => n.content.trim().length > 0 && !n.error
  );
  const columns = splitPathIntoBranchColumns(conv, parentNodeId);
  const isBranched = columns.length > 1 || Boolean(options?.isStartingNewBranch);

  if (path.length === 0) {
    const nextTokens = estimateTokens(options?.nextUserMessage ?? '');
    return {
      history: [],
      estimatedTokens: nextTokens,
      isBranched: false,
      mode,
      omittedMessagesCount: 0,
    };
  }

  // Full verbatim path mode
  if (mode === 'full') {
    const history = buildApiHistory(conv, parentNodeId);
    const totalChars =
      history.reduce((sum, m) => sum + m.text.length, 0) +
      (options?.sourceQuote?.length ?? 0) +
      (options?.nextUserMessage?.length ?? 0);
    return {
      history,
      estimatedTokens: totalChars <= 0 ? 0 : Math.max(1, Math.ceil(totalChars / 4)),
      isBranched,
      mode: 'full',
      omittedMessagesCount: 0,
    };
  }

  // Compact mode: Case 1 — Starting a brand-new branch right from parentNodeId
  if (options?.isStartingNewBranch) {
    const anchorNode = path[path.length - 1];
    const ancestorNodes = path.slice(0, -1);

    const summaryParts: string[] = [];
    if (ancestorNodes.length > 0) {
      const digest = summarizeNodesCompact(ancestorNodes, 480);
      if (digest) {
        summaryParts.push(`Kurzes Summary des bisherigen Verlaufs:\n${digest}`);
      }
    }

    if (anchorNode) {
      const anchorText = cleanSnippet(anchorNode.content, MAX_ANCHOR_CHARS);
      summaryParts.push(`Bezugspunkt (Ausgangsnachricht für diesen Branch):\n${anchorText}`);
    }

    if (options.sourceQuote?.trim()) {
      summaryParts.push(`Markierte Bezugsstelle:\n„${options.sourceQuote.trim()}“`);
    }

    const branchContextSummary = summaryParts.join('\n\n');
    const totalTokens =
      estimateTokens(branchContextSummary) + estimateTokens(options.nextUserMessage ?? '');

    return {
      history: [],
      branchContextSummary,
      estimatedTokens: totalTokens,
      isBranched: true,
      mode: 'compact',
      omittedMessagesCount: path.length,
    };
  }

  // Compact mode: Case 2 — Continuing inside an existing branch (column >= 2)
  if (columns.length > 1) {
    const currentCol = columns[columns.length - 1];
    const currentBranchNodes = currentCol.nodes.filter(
      (n) => n.content.trim().length > 0 && !n.error
    );
    const currentBranchIds = new Set(currentBranchNodes.map((n) => n.id));
    const ancestorNodes = path.filter((n) => !currentBranchIds.has(n.id));

    const summaryParts: string[] = [];
    if (ancestorNodes.length > 0) {
      const anchorNode = ancestorNodes[ancestorNodes.length - 1];
      const earlierAncestors = ancestorNodes.slice(0, -1);
      if (earlierAncestors.length > 0) {
        const digest = summarizeNodesCompact(earlierAncestors, 420);
        if (digest) {
          summaryParts.push(`Kurzes Summary vor diesem Branch:\n${digest}`);
        }
      }
      if (anchorNode) {
        summaryParts.push(
          `Abzweigungspunkt (${currentCol.title}):\n${cleanSnippet(anchorNode.content, MAX_ANCHOR_CHARS)}`
        );
      }
    }

    if (currentCol.sourceQuote) {
      summaryParts.push(`Markierte Bezugsstelle dieses Branches:\n„${currentCol.sourceQuote}“`);
    }

    // If current branch itself grew long, keep only recent window verbatim and fold older ones into summary
    let recentBranchNodes = currentBranchNodes;
    let omittedCount = ancestorNodes.length;

    if (currentBranchNodes.length > MAX_RECENT_TURNS_COMPACT) {
      const olderInBranch = currentBranchNodes.slice(0, -MAX_RECENT_TURNS_COMPACT);
      recentBranchNodes = currentBranchNodes.slice(-MAX_RECENT_TURNS_COMPACT);
      omittedCount += olderInBranch.length;
      const olderDigest = summarizeNodesCompact(olderInBranch, 300);
      if (olderDigest) {
        summaryParts.push(`Ältere Nachrichten in diesem Branch:\n${olderDigest}`);
      }
    }

    const history = recentBranchNodes.map(trimMessageForCompact);
    const branchContextSummary = summaryParts.length > 0 ? summaryParts.join('\n\n') : undefined;

    const totalTokens =
      estimateTokens(branchContextSummary ?? '') +
      history.reduce((sum, m) => sum + estimateTokens(m.text), 0) +
      estimateTokens(options?.nextUserMessage ?? '');

    return {
      history,
      branchContextSummary,
      estimatedTokens: totalTokens,
      isBranched: true,
      mode: 'compact',
      omittedMessagesCount: omittedCount,
    };
  }

  // Compact mode: Case 3 — Normal linear chat (single column)
  if (path.length <= MAX_RECENT_TURNS_COMPACT) {
    const history = path.map(trimMessageForCompact);
    const totalTokens =
      history.reduce((sum, m) => sum + estimateTokens(m.text), 0) +
      estimateTokens(options?.nextUserMessage ?? '');
    return {
      history,
      estimatedTokens: totalTokens,
      isBranched: false,
      mode: 'compact',
      omittedMessagesCount: 0,
    };
  }

  const olderNodes = path.slice(0, -MAX_RECENT_TURNS_COMPACT);
  const recentNodes = path.slice(-MAX_RECENT_TURNS_COMPACT);
  const digest = summarizeNodesCompact(olderNodes, 480);
  const branchContextSummary = digest
    ? `Kurzes Summary früherer Chat-Nachrichten:\n${digest}`
    : undefined;
  const history = recentNodes.map(trimMessageForCompact);

  const totalTokens =
    estimateTokens(branchContextSummary ?? '') +
    history.reduce((sum, m) => sum + estimateTokens(m.text), 0) +
    estimateTokens(options?.nextUserMessage ?? '');

  return {
    history,
    branchContextSummary,
    estimatedTokens: totalTokens,
    isBranched: false,
    mode: 'compact',
    omittedMessagesCount: olderNodes.length,
  };
}

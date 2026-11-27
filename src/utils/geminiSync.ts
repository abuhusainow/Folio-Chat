import type { ChatNode, Conversation } from '../types/chat';
import type { ScrapedGeminiChat } from '../extension/types';
import { estimateTokens, type SmartContextResult } from './contextBuilder';
import { countMathExpressions } from './mathNormalize';
import {
  addNode,
  createEmptyConversation,
  getBranchStats,
  getChildren,
  getDeepestLeaf,
  getPathToNode,
  isChildBranchStart,
} from './treeOps';

/**
 * Extracts the native Gemini chat ID from a gemini.google.com URL.
 * Supports:
 *   https://gemini.google.com/app/abc123def
 *   https://gemini.google.com/u/1/app/abc123def?hl=de
 * Returns null for bare /app or non-chat pages.
 */
export function extractGeminiChatId(url: string): string | null {
  try {
    const parsed = new URL(url, 'https://gemini.google.com');
    const match = parsed.pathname.match(/^(?:\/u\/\d+)?\/app\/([a-zA-Z0-9_-]{4,})/);
    return match ? match[1] : null;
  } catch {
    return null;
  }
}

export function buildGeminiBaseAppUrl(currentUrl?: string): string {
  if (currentUrl) {
    try {
      const parsed = new URL(currentUrl, 'https://gemini.google.com');
      const accountMatch = parsed.pathname.match(/^(\/u\/\d+)\//);
      if (accountMatch) {
        return `https://gemini.google.com${accountMatch[1]}/app`;
      }
    } catch {
      // Fall back to default /app
    }
  }
  return 'https://gemini.google.com/app';
}

export function buildGeminiChatUrl(chatId: string, currentUrl?: string): string {
  return `${buildGeminiBaseAppUrl(currentUrl)}/${chatId}`;
}

/**
 * Walks up from `nodeId` to find the native Gemini chat ID backing the current branch segment.
 * Stops if it hits a node with `geminiChatId`, or falls back to `conv.rootGeminiChatId`.
 */
export function findBranchGeminiChatId(conv: Conversation, nodeId: string | null): string | null {
  if (!nodeId) return conv.rootGeminiChatId ?? null;

  const path = getPathToNode(conv, nodeId);
  for (let i = path.length - 1; i >= 0; i--) {
    const id = path[i].geminiChatId;
    if (id) return id;
  }
  return conv.rootGeminiChatId ?? null;
}

/**
 * Determines whether sending a message under `effectiveParentId` must start
 * a brand-new Gemini chat (a new branch) vs continuing an existing Gemini chat.
 *
 * Rules:
 * - If `isExplicitBranch` is true (Abzweigung: "Branch" button, text quote, Draft Branch pane)
 *   -> ALWAYS starts a brand-new Gemini chat so each branch keeps its own clean context window!
 * - If `effectiveParentId` is null (empty conversation / new root) -> NEW Gemini chat.
 * - If `effectiveParentId` already has a non-branch continuation child (forking mid-thread) -> NEW Gemini chat.
 * - If `effectiveParentId` only has outgoing branch children (`isBranchStart: true`), continuing
 *   in the parent window (`isExplicitBranch === false`) STILL continues the parent's own Gemini chat!
 */
export function resolveGeminiBranchTarget(
  conv: Conversation,
  effectiveParentId: string | null,
  isExplicitBranch: boolean
): {
  isNewBranch: boolean;
  targetGeminiChatId: string | null;
} {
  if (effectiveParentId === null || isExplicitBranch) {
    return { isNewBranch: true, targetGeminiChatId: null };
  }

  const existingContinuationChildren = getChildren(conv, effectiveParentId).filter(
    (child) => !isChildBranchStart(conv, child)
  );
  if (existingContinuationChildren.length > 0) {
    return { isNewBranch: true, targetGeminiChatId: null };
  }

  const existingChatId = findBranchGeminiChatId(conv, effectiveParentId);
  if (!existingChatId) {
    return { isNewBranch: true, targetGeminiChatId: null };
  }

  return { isNewBranch: false, targetGeminiChatId: existingChatId };
}

/**
 * Collects all unique Gemini chat IDs linked anywhere in a conversation.
 */
export function collectLinkedGeminiChatIds(conv: Conversation): string[] {
  const ids = new Set<string>();
  const addId = (raw?: string | null) => {
    const cleaned = raw?.trim();
    if (cleaned) ids.add(cleaned);
  };
  addId(conv.rootGeminiChatId);
  if (Array.isArray(conv.linkedGeminiChatIds)) {
    for (const id of conv.linkedGeminiChatIds) {
      addId(id);
    }
  }
  for (const node of Object.values(conv.nodes)) {
    addId(node.geminiChatId);
    if (!node.geminiChatId && node.geminiChatUrl) {
      addId(extractGeminiChatId(node.geminiChatUrl));
    }
  }
  return Array.from(ids);
}

/**
 * Computes which native Gemini chat IDs became completely orphaned after deleting a subtree
 * (i.e. present in `beforeConv`, but no longer referenced by ANY surviving node in `afterConv`),
 * and returns a cleaned `conversation` whose `linkedGeminiChatIds` / `rootGeminiChatId`
 * no longer reference those deleted chats.
 */
export function pruneDeletedSubtreeGeminiChats(
  beforeConv: Conversation,
  afterConv: Conversation
): { conversation: Conversation; deletedChatIds: string[] } {
  const beforeIds = collectLinkedGeminiChatIds(beforeConv);
  const survivingNodeChatIds = new Set<string>();
  for (const node of Object.values(afterConv.nodes)) {
    const id = getNodeGeminiChatId(node);
    if (id) {
      survivingNodeChatIds.add(id);
    }
  }

  const deletedChatIds = beforeIds.filter((id) => !survivingNodeChatIds.has(id));
  const nextLinked = Array.from(survivingNodeChatIds);
  const nextRoot =
    afterConv.rootGeminiChatId && survivingNodeChatIds.has(afterConv.rootGeminiChatId)
      ? afterConv.rootGeminiChatId
      : undefined;

  return {
    deletedChatIds,
    conversation: {
      ...afterConv,
      rootGeminiChatId: nextRoot,
      linkedGeminiChatIds: nextLinked,
    },
  };
}

/**
 * Attaches a Gemini chat ID & URL to one or more nodes and updates `linkedGeminiChatIds`
 * (and `rootGeminiChatId` if the root node is being linked).
 */
export function attachGeminiChatIdToNodes(
  conv: Conversation,
  nodeIds: string[],
  geminiChatId: string,
  geminiChatUrl?: string
): Conversation {
  const url = geminiChatUrl || buildGeminiChatUrl(geminiChatId);
  const nextNodes: Record<string, ChatNode> = { ...conv.nodes };
  let isRootLinked = false;

  for (const nodeId of nodeIds) {
    const existing = nextNodes[nodeId];
    if (!existing) continue;
    nextNodes[nodeId] = {
      ...existing,
      geminiChatId,
      geminiChatUrl: url,
    };
    if (existing.parentId === null) {
      isRootLinked = true;
    }
  }

  const linkedSet = new Set(collectLinkedGeminiChatIds(conv));
  linkedSet.add(geminiChatId);

  return {
    ...conv,
    nodes: nextNodes,
    rootGeminiChatId: isRootLinked && !conv.rootGeminiChatId ? geminiChatId : conv.rootGeminiChatId,
    linkedGeminiChatIds: Array.from(linkedSet),
    updatedAt: Date.now(),
  };
}

function getNodeGeminiChatId(node: ChatNode): string | null {
  const direct = node.geminiChatId?.trim();
  if (direct) return direct;
  if (node.geminiChatUrl) {
    return extractGeminiChatId(node.geminiChatUrl);
  }
  return null;
}

/**
 * Returns true if `text` starts with a Folio-generated branch or merge context header
 * (`[Folio-Branch Kontext...]` or `[Folio-Merge Kontext...]`).
 */
export function isFolioBranchContextPrompt(text: string): boolean {
  return /^\[folio-(?:branch|merge)\s+kontext\b/i.test(text.trim());
}

/**
 * Compares two conversations by structural richness so canonical multi-branch trees
 * always outrank standalone linear imports. Returns > 0 if `a` is richer than `b`.
 */
function compareConversationRichness(a: Conversation, b: Conversation): number {
  const aLinked = collectLinkedGeminiChatIds(a).length;
  const bLinked = collectLinkedGeminiChatIds(b).length;
  if (aLinked !== bLinked) return aLinked - bLinked;

  const aStats = getBranchStats(a);
  const bStats = getBranchStats(b);
  if (aStats.branchCount !== bStats.branchCount) return aStats.branchCount - bStats.branchCount;
  if (aStats.forkCount !== bStats.forkCount) return aStats.forkCount - bStats.forkCount;
  if (aStats.totalNodes !== bStats.totalNodes) return aStats.totalNodes - bStats.totalNodes;

  const aNotesCount = (a.notes?.highlights.length ?? 0) + (a.notes?.blocks.length ?? 0);
  const bNotesCount = (b.notes?.highlights.length ?? 0) + (b.notes?.blocks.length ?? 0);
  if (aNotesCount !== bNotesCount) return aNotesCount - bNotesCount;

  if (a.updatedAt !== b.updatedAt) return a.updatedAt - b.updatedAt;
  if (a.createdAt !== b.createdAt) return b.createdAt - a.createdAt;
  return b.id.localeCompare(a.id);
}

/**
 * Finds the Folio conversation and the deepest leaf node belonging to a given `geminiChatId`.
 * Checks both `node.geminiChatId` and `extractGeminiChatId(node.geminiChatUrl)` as fallback,
 * and prefers the richest owning conversation (multi-branch tree over standalone duplicate).
 */
export function findConversationByGeminiChatId(
  conversations: Conversation[],
  geminiChatId: string
): { conversation: Conversation; targetNodeId: string | null } | null {
  const candidates: Array<{
    conversation: Conversation;
    targetNodeId: string | null;
    hasDirectNodeMatch: boolean;
  }> = [];

  for (const conv of conversations) {
    const matchingNodes = Object.values(conv.nodes)
      .filter((n) => getNodeGeminiChatId(n) === geminiChatId)
      .sort((a, b) => a.createdAt - b.createdAt);

    if (matchingNodes.length > 0) {
      const latest = matchingNodes[matchingNodes.length - 1];
      candidates.push({
        conversation: conv,
        targetNodeId: latest.id,
        hasDirectNodeMatch: true,
      });
      continue;
    }

    if (
      conv.rootGeminiChatId === geminiChatId ||
      conv.linkedGeminiChatIds?.includes(geminiChatId)
    ) {
      const targetNodeId = conv.rootIds[0]
        ? getDeepestLeaf(conv, conv.rootIds[0])
        : conv.activeNodeId;
      candidates.push({
        conversation: conv,
        targetNodeId,
        hasDirectNodeMatch: false,
      });
    }
  }

  if (candidates.length === 0) return null;
  if (candidates.length === 1) {
    return {
      conversation: candidates[0].conversation,
      targetNodeId: candidates[0].targetNodeId,
    };
  }

  candidates.sort((a, b) => {
    const richness = compareConversationRichness(b.conversation, a.conversation);
    if (richness !== 0) return richness;
    if (a.hasDirectNodeMatch !== b.hasDirectNodeMatch) {
      return a.hasDirectNodeMatch ? -1 : 1;
    }
    return 0;
  });

  return {
    conversation: candidates[0].conversation,
    targetNodeId: candidates[0].targetNodeId,
  };
}

export interface ReconcileDuplicatesResult {
  conversations: Conversation[];
  removedConversationIds: string[];
  changed: boolean;
}

/**
 * Reconciles duplicate conversations that share `geminiChatId`s (for example, a standalone
 * single-branch import of a sub-branch chat colliding with the real multi-branch tree from
 * another device). Folds any extra continuation turns from the duplicate into the canonical
 * owner's matching branch before removing the duplicate. Never removes conversations that
 * have no `geminiChatId`s.
 */
export function reconcileDuplicateGeminiConversations(
  conversations: Conversation[]
): ReconcileDuplicatesResult {
  if (conversations.length <= 1) {
    return { conversations, removedConversationIds: [], changed: false };
  }

  const ownedIdsByConvId = new Map<string, string[]>();
  const ownedIdSetByConvId = new Map<string, Set<string>>();
  for (const conv of conversations) {
    const ids = collectLinkedGeminiChatIds(conv);
    ownedIdsByConvId.set(conv.id, ids);
    ownedIdSetByConvId.set(conv.id, new Set(ids));
  }

  // Rank richest conversations first so canonical multi-branch trees absorb standalone duplicates
  const ranked = [...conversations].sort((a, b) => compareConversationRichness(b, a));
  const canonicalOwners: Conversation[] = [];
  const updatedOwnerById = new Map<string, Conversation>();
  const removedIdSet = new Set<string>();
  const removedConversationIds: string[] = [];
  let anyOwnerModified = false;

  for (const candidate of ranked) {
    const candidateIds = ownedIdsByConvId.get(candidate.id) ?? [];
    if (candidateIds.length === 0) {
      canonicalOwners.push(candidate);
      continue;
    }

    // Find the richest already-accepted owner that owns ALL of candidate's geminiChatIds
    const owner = canonicalOwners.find((existing) => {
      const ownerIdSet = ownedIdSetByConvId.get(existing.id);
      if (!ownerIdSet || ownerIdSet.size === 0) return false;
      return candidateIds.every((id) => ownerIdSet.has(id));
    });

    if (!owner) {
      canonicalOwners.push(candidate);
      continue;
    }

    // Safely fold any extra continuation turns from `candidate` into `owner` per shared geminiChatId
    let workingOwner = updatedOwnerById.get(owner.id) ?? owner;
    const originalActiveNodeId = workingOwner.activeNodeId;
    let ownerChanged = false;

    for (const chatId of candidateIds) {
      const dupBranchNodes = Object.values(candidate.nodes)
        .filter((n) => getNodeGeminiChatId(n) === chatId)
        .sort((a, b) => a.createdAt - b.createdAt);
      const ownerBranchNodes = Object.values(workingOwner.nodes)
        .filter((n) => getNodeGeminiChatId(n) === chatId)
        .sort((a, b) => a.createdAt - b.createdAt);

      if (dupBranchNodes.length === 0) {
        continue;
      }
      if (ownerBranchNodes.length > 0 && dupBranchNodes.length <= ownerBranchNodes.length) {
        continue;
      }

      const lastKnown =
        ownerBranchNodes.length > 0 ? ownerBranchNodes[ownerBranchNodes.length - 1] : null;
      const lastNorm = lastKnown ? normalizeForCompare(lastKnown.content) : '';

      let startIdx = ownerBranchNodes.length;
      if (lastKnown) {
        for (let i = dupBranchNodes.length - 1; i >= 0; i--) {
          if (
            dupBranchNodes[i].role === lastKnown.role &&
            normalizeForCompare(dupBranchNodes[i].content) === lastNorm
          ) {
            startIdx = i + 1;
            break;
          }
        }
      }

      let parentId: string | null =
        lastKnown?.id ??
        (workingOwner.rootIds[0]
          ? getDeepestLeaf(workingOwner, workingOwner.rootIds[0])
          : workingOwner.activeNodeId);
      const baseTime = lastKnown ? lastKnown.createdAt : Date.now();
      for (let i = startIdx; i < dupBranchNodes.length; i++) {
        const extraNode = dupBranchNodes[i];
        if (!extraNode.content.trim()) continue;
        const step = addNode(workingOwner, {
          parentId,
          role: extraNode.role,
          content: extraNode.content,
          tokenCount: extraNode.tokenCount,
          geminiModelLabel: extraNode.geminiModelLabel,
          attachments: extraNode.attachments,
          createdAt: Math.max(extraNode.createdAt, baseTime + i + 1),
        });
        workingOwner = attachGeminiChatIdToNodes(
          step.conversation,
          [step.node.id],
          chatId,
          extraNode.geminiChatUrl
        );
        parentId = step.node.id;
        ownerChanged = true;
      }
    }

    if (ownerChanged) {
      if (originalActiveNodeId && workingOwner.nodes[originalActiveNodeId]) {
        workingOwner = {
          ...workingOwner,
          activeNodeId: originalActiveNodeId,
        };
      }
      updatedOwnerById.set(owner.id, workingOwner);
      anyOwnerModified = true;
    }

    removedIdSet.add(candidate.id);
    removedConversationIds.push(candidate.id);
  }

  if (removedConversationIds.length === 0 && !anyOwnerModified) {
    return { conversations, removedConversationIds: [], changed: false };
  }

  const nextConversations: Conversation[] = [];
  for (const conv of conversations) {
    if (removedIdSet.has(conv.id)) continue;
    nextConversations.push(updatedOwnerById.get(conv.id) ?? conv);
  }

  return {
    conversations: nextConversations,
    removedConversationIds,
    changed: true,
  };
}

function normalizeForCompare(text: string): string {
  return text.replace(/\s+/g, ' ').trim().slice(0, 140).toLowerCase();
}

const GOOGLE_HOSTED_MEDIA_URL_RE =
  /^https?:\/\/([^/]+\.)?(googleusercontent\.com|usercontent\.google\.com|usercontent\.goog|ggpht\.com|google\.com|gstatic\.com)\//i;

export function extractMarkdownImageUrls(markdown: string): string[] {
  const urls: string[] = [];
  const re = /!\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(markdown)) !== null) {
    if (match[1]) urls.push(match[1]);
  }
  return urls;
}

/**
 * Returns true when `scrapedContent` provides refreshed Google-hosted image URLs
 * (e.g. a newly signed `lh3.googleusercontent.com` / `contribution.usercontent.google.com` URL
 * replacing an expired one, or upgrading to a `data:image/` URL), while guaranteeing
 * we never downgrade an already-persisted `data:image/` URL back to an expiring `https://` URL.
 */
export function hasRefreshedGoogleMediaUrls(
  existingContent: string,
  scrapedContent: string
): boolean {
  const existingUrls = extractMarkdownImageUrls(existingContent);
  const scrapedUrls = extractMarkdownImageUrls(scrapedContent);
  if (existingUrls.length === 0 || scrapedUrls.length === 0) return false;

  const existingDataCount = existingUrls.filter((u) => u.startsWith('data:image/')).length;
  const scrapedDataCount = scrapedUrls.filter((u) => u.startsWith('data:image/')).length;
  if (existingDataCount > 0 && scrapedDataCount < existingDataCount) {
    return false;
  }

  for (let i = 0; i < Math.min(existingUrls.length, scrapedUrls.length); i += 1) {
    if (existingUrls[i].startsWith('data:image/') && !scrapedUrls[i].startsWith('data:image/')) {
      return false;
    }
  }

  const existingHasGoogleMedia = existingUrls.some((u) => GOOGLE_HOSTED_MEDIA_URL_RE.test(u));
  if (!existingHasGoogleMedia) return false;

  if (existingUrls.length !== scrapedUrls.length) return true;
  return existingUrls.some((u, idx) => u !== scrapedUrls[idx]);
}

export function cleanDerivedChatTitle(rawTitle?: string | null, fallback = 'Gemini Chat'): string {
  const cleaned = (rawTitle ?? '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/!\[[^\]]*$/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned || fallback;
}

/**
 * Syncs a scraped native Gemini chat into Folio Chat's conversations list:
 * - If `chat.chatId` is already tracked (as root OR as a branch of an existing Folio tree),
 *   appends any new turns that were sent outside Folio Chat and focuses that exact branch!
 * - If `chat.chatId` is NOT tracked yet and has messages, imports it as a new Folio Conversation.
 * - If `chat.chatId` is null (blank /app page), leaves conversations unchanged.
 */
export function syncScrapedGeminiChat(
  conversations: Conversation[],
  scraped: ScrapedGeminiChat
): {
  conversations: Conversation[];
  activeConversationId: string | null;
  activeNodeId: string | null;
  status: 'matched' | 'imported' | 'noop';
} {
  if (!scraped.chatId) {
    return {
      conversations,
      activeConversationId: null,
      activeNodeId: null,
      status: 'noop',
    };
  }

  const existingMatch = findConversationByGeminiChatId(conversations, scraped.chatId);

  if (existingMatch) {
    let updatedConv = existingMatch.conversation;
    let focusNodeId = existingMatch.targetNodeId;

    // Gather existing nodes belonging to this specific Gemini chat
    const branchNodes = Object.values(updatedConv.nodes)
      .filter((n) => getNodeGeminiChatId(n) === scraped.chatId)
      .sort((a, b) => a.createdAt - b.createdAt);

    // Backfill images, citation links/pills, clean KaTeX math, or prompt suggestion chips from live Gemini DOM
    if (branchNodes.length > 0 && scraped.messages.length > 0) {
      const limit = Math.min(branchNodes.length, scraped.messages.length);
      let nextNodes: Record<string, ChatNode> | null = null;
      const countLinks = (s: string) => (s.match(/\]\(https?:\/\//g) ?? []).length;
      const countRealLinks = (s: string) =>
        (s.match(/\]\(https?:\/\/(?!www\.google\.com\/search\?q=)/g) ?? []).length;
      const hasRawBrokenLatex = (s: string) =>
        /\\(frac|cdot|sqrt|pm|times|sum|int|alpha|beta|gamma|delta|leq|geq|neq|approx|infty)\b/.test(s);

      for (let i = 0; i < limit; i++) {
        const existingNode = branchNodes[i];
        const scrapedMsg = scraped.messages[i];
        const hasNewImages =
          scrapedMsg.content.includes('![') && !existingNode.content.includes('![');
        const replacesDeadBlobMedia =
          existingNode.content.includes('](blob:') &&
          !scrapedMsg.content.includes('](blob:') &&
          (scrapedMsg.content.includes('](data:image/') ||
            scrapedMsg.content.includes('](https://'));
        const refreshesExpiredGoogleMedia = hasRefreshedGoogleMediaUrls(
          existingNode.content,
          scrapedMsg.content
        );
        const hasMoreLinks =
          countLinks(scrapedMsg.content) > countLinks(existingNode.content) ||
          countRealLinks(scrapedMsg.content) > countRealLinks(existingNode.content);
        const hasNewPills =
          scrapedMsg.content.includes('__pill__') && !existingNode.content.includes('__pill__');
        const hasNewPromptChips =
          scrapedMsg.content.includes('#folio-prompt:') &&
          !existingNode.content.includes('#folio-prompt:');
        const replacesFakeGoogleSearchPill =
          existingNode.content.includes('google.com/search?q=') &&
          !scrapedMsg.content.includes('google.com/search?q=');
        const scrapedMathCount = countMathExpressions(scrapedMsg.content);
        const existingMathCount = countMathExpressions(existingNode.content);
        const hasRicherMath =
          scrapedMathCount > existingMathCount ||
          (scrapedMathCount > 0 &&
            existingMathCount === 0 &&
            hasRawBrokenLatex(existingNode.content));
        const hasInteractiveAppUpgrade =
          (scrapedMsg.content.includes('```folio-app\n') &&
            (!existingNode.content.includes('```folio-app\n') ||
              (scrapedMsg.content.includes('</html>') && !existingNode.content.includes('</html>')) ||
              (scrapedMsg.content.includes('<!-- folio-frame-url:') &&
                !existingNode.content.includes('<!-- folio-frame-url:')) ||
              scrapedMsg.content.length > existingNode.content.length + 120)) ||
          (scrapedMsg.content.includes('```folio-app-frame\n') &&
            !existingNode.content.includes('```folio-app-frame\n') &&
            !existingNode.content.includes('```folio-app\n')) ||
          (scrapedMsg.content.includes('```folio-app-frame\n') &&
            existingNode.content.includes('```folio-app-frame\n') &&
            scrapedMsg.content.includes('"code":') &&
            (!existingNode.content.includes('"code":') ||
              scrapedMsg.content.length > existingNode.content.length + 40)) ||
          (scrapedMsg.content.includes('```folio-app-loading') &&
            !existingNode.content.includes('```folio-app')) ||
          (existingNode.content.includes('```folio-app-loading') &&
            !scrapedMsg.content.includes('```folio-app-loading'));

        const removesFakePreviewChip =
          existingNode.content.includes('(#folio-prompt:Preview)') &&
          !scrapedMsg.content.includes('(#folio-prompt:Preview)');

        const hasNewRichMedia =
          (scrapedMsg.content.includes('```folio-video') &&
            !existingNode.content.includes('```folio-video')) ||
          (scrapedMsg.content.includes('```folio-youtube') &&
            !existingNode.content.includes('```folio-youtube')) ||
          (scrapedMsg.content.includes('```folio-audio') &&
            !existingNode.content.includes('```folio-audio')) ||
          (scrapedMsg.content.includes('```folio-thoughts') &&
            !existingNode.content.includes('```folio-thoughts'));
        const fixesDuplicatedUserPrompt =
          existingNode.role === 'user' &&
          /^(?:you said|du hast gesagt)\b/i.test(existingNode.content.trim()) &&
          !/^(?:you said|du hast gesagt)\b/i.test(scrapedMsg.content.trim());

        const existingImgUrls = extractMarkdownImageUrls(existingNode.content);
        const scrapedImgUrls = extractMarkdownImageUrls(scrapedMsg.content);
        const existingDataImgCount = existingImgUrls.filter((u) =>
          u.startsWith('data:image/')
        ).length;
        const scrapedDataImgCount = scrapedImgUrls.filter((u) =>
          u.startsWith('data:image/')
        ).length;
        const wouldDowngradePersistedMedia =
          existingDataImgCount > 0 && scrapedDataImgCount < existingDataImgCount;

        const existingHasCompleteApp =
          existingNode.content.includes('```folio-app\n') &&
          existingNode.content.includes('</html>');
        const scrapedHasCompleteApp =
          scrapedMsg.content.includes('```folio-app\n') &&
          scrapedMsg.content.includes('</html>');
        const wouldDowngradeCompleteApp = existingHasCompleteApp && !scrapedHasCompleteApp;

        if (
          existingNode.role === scrapedMsg.role &&
          scrapedMsg.content !== existingNode.content &&
          !wouldDowngradePersistedMedia &&
          !wouldDowngradeCompleteApp &&
          (hasNewImages ||
            replacesDeadBlobMedia ||
            refreshesExpiredGoogleMedia ||
            hasMoreLinks ||
            hasNewPills ||
            hasNewPromptChips ||
            replacesFakeGoogleSearchPill ||
            removesFakePreviewChip ||
            hasRicherMath ||
            hasInteractiveAppUpgrade ||
            hasNewRichMedia ||
            fixesDuplicatedUserPrompt)
        ) {
          if (!nextNodes) nextNodes = { ...updatedConv.nodes };
          nextNodes[existingNode.id] = {
            ...existingNode,
            content: scrapedMsg.content,
            tokenCount: estimateTokens(scrapedMsg.content),
          };
        }
      }
      if (nextNodes) {
        updatedConv = {
          ...updatedConv,
          nodes: nextNodes,
          updatedAt: Date.now(),
        };
      }
    }

    // If the user sent extra messages directly in native Gemini, append them
    if (scraped.messages.length > branchNodes.length && branchNodes.length > 0) {
      // Find where scraped messages diverge/extend beyond our last known node
      const lastKnown = branchNodes[branchNodes.length - 1];
      const lastNorm = normalizeForCompare(lastKnown.content);

      let startIdx = branchNodes.length;
      for (let i = scraped.messages.length - 1; i >= 0; i--) {
        if (
          scraped.messages[i].role === lastKnown.role &&
          normalizeForCompare(scraped.messages[i].content) === lastNorm
        ) {
          startIdx = i + 1;
          break;
        }
      }

      let parentId: string | null = focusNodeId;
      const appendBaseTime = Math.max(Date.now(), lastKnown.createdAt + 1);
      for (let i = startIdx; i < scraped.messages.length; i++) {
        const msg = scraped.messages[i];
        if (!msg.content.trim()) continue;
        const step = addNode(updatedConv, {
          parentId,
          role: msg.role,
          content: msg.content,
          createdAt: appendBaseTime + (i - startIdx),
        });
        updatedConv = attachGeminiChatIdToNodes(
          step.conversation,
          [step.node.id],
          scraped.chatId,
          scraped.chatUrl
        );
        parentId = step.node.id;
        focusNodeId = step.node.id;
      }
    }

    if (focusNodeId) {
      updatedConv = {
        ...updatedConv,
        activeNodeId: focusNodeId,
      };
    }

    const nextConversations = conversations.map((c) =>
      c.id === updatedConv.id ? updatedConv : c
    );

    return {
      conversations: nextConversations,
      activeConversationId: updatedConv.id,
      activeNodeId: focusNodeId,
      status: 'matched',
    };
  }

  // Not yet tracked: import if it has messages and is NOT a Folio-created branch/merge chat
  if (scraped.messages.length === 0) {
    return {
      conversations,
      activeConversationId: null,
      activeNodeId: null,
      status: 'noop',
    };
  }

  const firstUserMsg = scraped.messages.find((m) => m.role === 'user');
  if (firstUserMsg && isFolioBranchContextPrompt(firstUserMsg.content)) {
    return {
      conversations,
      activeConversationId: null,
      activeNodeId: null,
      status: 'noop',
    };
  }

  let fresh = createEmptyConversation(cleanDerivedChatTitle(scraped.title));
  fresh.rootGeminiChatId = scraped.chatId;
  fresh.linkedGeminiChatIds = [scraped.chatId];

  let parentId: string | null = null;
  const baseTime = Date.now() - scraped.messages.length * 1000;
  for (let i = 0; i < scraped.messages.length; i++) {
    const msg = scraped.messages[i];
    if (!msg.content.trim()) continue;
    const step = addNode(fresh, {
      parentId,
      role: msg.role,
      content: msg.content,
      createdAt: baseTime + i * 1000,
    });
    fresh = attachGeminiChatIdToNodes(
      step.conversation,
      [step.node.id],
      scraped.chatId,
      scraped.chatUrl
    );
    parentId = step.node.id;
  }

  return {
    conversations: [fresh, ...conversations],
    activeConversationId: fresh.id,
    activeNodeId: fresh.activeNodeId,
    status: 'imported',
  };
}

/**
 * Formats the prompt sent to a brand-new native Gemini chat when creating a branch.
 * - If `includeSummary` is true (default): includes the concise parent-branch summary + optional quote.
 * - If `includeSummary` is false: omits the ancestor summary for a completely clean branch chat
 *   (still keeping `sourceQuote` if the user explicitly highlighted text).
 */
export function formatBranchPromptForGemini(
  smartContext: SmartContextResult,
  userMessage: string,
  options?: {
    isNewBranch?: boolean;
    sourceQuote?: string;
    branchLabel?: string;
    includeSummary?: boolean;
  }
): string {
  const trimmed = userMessage.trim();
  const includeSummary = options?.includeSummary !== false;

  // Continuing an existing Gemini chat: Gemini already has the chat history natively!
  if (!options?.isNewBranch) {
    if (options?.sourceQuote?.trim()) {
      return `Bezug auf diese Textstelle:\n> "${options.sourceQuote.trim()}"\n\n${trimmed}`;
    }
    return trimmed;
  }

  // Starting a brand-new Gemini chat for a branch:
  const contextSections: string[] = [];

  if (includeSummary) {
    if (smartContext.branchContextSummary?.trim()) {
      contextSections.push(smartContext.branchContextSummary.trim());
    } else if (smartContext.history.length > 0) {
      // Full mode: include verbatim ancestor turns
      const formattedHistory = smartContext.history
        .map((m) => `${m.role === 'user' ? 'Nutzer' : 'Gemini'}: ${m.text}`)
        .join('\n\n');
      contextSections.push(`Bisheriger Verlauf vor diesem Branch:\n${formattedHistory}`);
    }
  }

  if (
    options?.sourceQuote?.trim() &&
    !contextSections.some((s) => s.includes(options.sourceQuote!.trim()))
  ) {
    contextSections.push(`Markierte Bezugsstelle:\n„${options.sourceQuote.trim()}“`);
  }

  if (contextSections.length === 0) {
    return trimmed;
  }

  const branchTitle = options?.branchLabel?.trim()
    ? ` (${options.branchLabel.trim()})`
    : '';

  return [
    `[Folio-Branch Kontext${branchTitle} — bitte direkt auf meine Frage unten antworten]`,
    contextSections.join('\n\n'),
    `---`,
    trimmed,
  ].join('\n\n');
}

import type { ChatNode, Conversation } from '../types/chat';
import type { ScrapedGeminiChat } from '../extension/types';
import { estimateTokens, type SmartContextResult } from './contextBuilder';
import { countMathExpressions } from './mathNormalize';
import {
  addNode,
  createEmptyConversation,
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
    if (node.geminiChatId) {
      survivingNodeChatIds.add(node.geminiChatId);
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

/**
 * Finds the Folio conversation and the deepest leaf node belonging to a given `geminiChatId`.
 */
export function findConversationByGeminiChatId(
  conversations: Conversation[],
  geminiChatId: string
): { conversation: Conversation; targetNodeId: string | null } | null {
  for (const conv of conversations) {
    const matchingNodes = Object.values(conv.nodes)
      .filter((n) => n.geminiChatId === geminiChatId)
      .sort((a, b) => a.createdAt - b.createdAt);

    if (matchingNodes.length > 0) {
      // Pick the latest node with this geminiChatId (usually the leaf of that branch)
      const latest = matchingNodes[matchingNodes.length - 1];
      return {
        conversation: conv,
        targetNodeId: latest.id,
      };
    }

    if (
      conv.rootGeminiChatId === geminiChatId ||
      conv.linkedGeminiChatIds?.includes(geminiChatId)
    ) {
      const targetNodeId = conv.rootIds[0]
        ? getDeepestLeaf(conv, conv.rootIds[0])
        : conv.activeNodeId;
      return { conversation: conv, targetNodeId };
    }
  }
  return null;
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
      .filter((n) => n.geminiChatId === scraped.chatId)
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

        if (
          existingNode.role === scrapedMsg.role &&
          scrapedMsg.content !== existingNode.content &&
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
      for (let i = startIdx; i < scraped.messages.length; i++) {
        const msg = scraped.messages[i];
        if (!msg.content.trim()) continue;
        const step = addNode(updatedConv, {
          parentId,
          role: msg.role,
          content: msg.content,
          createdAt: Date.now() + i,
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

  // Not yet tracked: import if it has messages
  if (scraped.messages.length === 0) {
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

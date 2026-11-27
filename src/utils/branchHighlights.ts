import type {
  ChatNode,
  ChatNoteHighlight,
  Conversation,
  HighlightAnchor,
  QueuedBranchItem,
} from '../types/chat';
import { resolveNodeBranchColor } from './branchColors';
import { deriveBranchLabel, getOutgoingBranchChildren } from './treeOps';

export type TextBranchHighlightKind = 'branch' | 'queued' | 'draft' | 'note';

export interface BranchHighlightVisibility {
  /** Master toggle: show/hide all inline branch text highlights */
  enabled: boolean;
  /** Show highlights for established branches ("Rechts verzweigen" & sent items) */
  showBranches: boolean;
  /** Show highlights for queued items ("Vormerken" / Branch-Merkliste) */
  showQueued: boolean;
  /** Show highlights for Notes highlights & annotations */
  showNotes: boolean;
}

export const DEFAULT_BRANCH_HIGHLIGHT_VISIBILITY: BranchHighlightVisibility = {
  enabled: true,
  showBranches: true,
  showQueued: true,
  showNotes: true,
};

export function isHighlightVisible(
  kind: TextBranchHighlightKind,
  visibility: Partial<BranchHighlightVisibility> = DEFAULT_BRANCH_HIGHLIGHT_VISIBILITY
): boolean {
  const enabled = typeof visibility.enabled === 'boolean' ? visibility.enabled : true;
  if (!enabled) return false;
  switch (kind) {
    case 'branch':
    case 'draft':
      return typeof visibility.showBranches === 'boolean' ? visibility.showBranches : true;
    case 'queued':
      return typeof visibility.showQueued === 'boolean' ? visibility.showQueued : true;
    case 'note':
      return typeof visibility.showNotes === 'boolean' ? visibility.showNotes : true;
  }
}

const HIGHLIGHT_VISIBILITY_STORAGE_KEY = 'folio_branch_highlights_visibility_v1';

export function loadBranchHighlightVisibility(): BranchHighlightVisibility {
  try {
    const raw = window.localStorage.getItem(HIGHLIGHT_VISIBILITY_STORAGE_KEY);
    if (!raw) return DEFAULT_BRANCH_HIGHLIGHT_VISIBILITY;
    const parsed = JSON.parse(raw) as Partial<BranchHighlightVisibility>;
    return {
      enabled: typeof parsed.enabled === 'boolean' ? parsed.enabled : true,
      showBranches: typeof parsed.showBranches === 'boolean' ? parsed.showBranches : true,
      showQueued: typeof parsed.showQueued === 'boolean' ? parsed.showQueued : true,
      showNotes: typeof parsed.showNotes === 'boolean' ? parsed.showNotes : true,
    };
  } catch {
    return DEFAULT_BRANCH_HIGHLIGHT_VISIBILITY;
  }
}

export function saveBranchHighlightVisibility(visibility: BranchHighlightVisibility): void {
  try {
    window.localStorage.setItem(HIGHLIGHT_VISIBILITY_STORAGE_KEY, JSON.stringify(visibility));
  } catch {
    // Ignore storage errors
  }
}

export interface TextBranchHighlight {
  /** Unique identifier: branchNodeId for 'branch', queuedItemId for 'queued', 'draft' for 'draft', noteHighlightId for 'note' */
  id: string;
  kind: TextBranchHighlightKind;
  /** Exact quoted text passage that was used for branching / queuing / note highlighting */
  quote: string;
  /** Human-readable label shown in tooltips and multi-branch picker */
  label: string;
  /** Branch root node ID (for kind === 'branch') */
  branchNodeId?: string;
  /** Queued branch item ID (for kind === 'queued') */
  queuedItemId?: string;
  /** Note highlight ID (for kind === 'note') */
  noteHighlightId?: string;
  /** Optional user comment attached to a note highlight (for kind === 'note') */
  noteComment?: string;
  /** Optional emoji tag attached to a note highlight (for kind === 'note') */
  noteEmoji?: string;
  /** Optional disambiguation anchor for locating repeated quotes accurately */
  anchor?: HighlightAnchor;
  /** Optional custom branch or note highlight color hex */
  color?: string | null;
  /** Whether this branch is currently open/active in the current view */
  isOpen?: boolean;
  /** Whether this branch is a merged branch */
  isMergeBranch?: boolean;
}

/**
 * Collects all text-passage branch & note highlights attached to a given message node:
 * - Outgoing branches created via "Rechts verzweigen" or launched from "Vormerken" (nodes with `sourceQuote`)
 * - Pending items in the "Branch-Merkliste" ("Vormerken") targeting this message
 * - Active draft branch quote currently being composed from this message
 * - Saved note highlights (`ChatNoteHighlight`) attached to this message
 */
export function buildNodeTextBranchHighlights(
  conversation: Conversation,
  nodeId: string,
  options?: {
    queuedBranches?: QueuedBranchItem[];
    draftQuote?: string | null;
    openBranchIds?: ReadonlySet<string>;
    visibility?: BranchHighlightVisibility;
    noteHighlights?: ChatNoteHighlight[];
  }
): TextBranchHighlight[] {
  const visibility = options?.visibility ?? DEFAULT_BRANCH_HIGHLIGHT_VISIBILITY;
  if (!visibility.enabled) {
    return [];
  }

  const highlights: TextBranchHighlight[] = [];
  const outgoing = isHighlightVisible('branch', visibility)
    ? getOutgoingBranchChildren(conversation, nodeId)
    : [];

  for (const branchNode of outgoing) {
    // Only highlight quotes that originated directly from this node
    if (branchNode.parentId !== nodeId) continue;
    const quote = branchNode.sourceQuote?.trim();
    if (!quote) continue;

    const label =
      branchNode.branchLabel?.trim() ||
      deriveBranchLabel(quote, 34) ||
      deriveBranchLabel(branchNode.content, 34);

    const isMergeBranch = Boolean(
      branchNode.mergeParentIds && branchNode.mergeParentIds.length >= 2
    );

    highlights.push({
      id: branchNode.id,
      kind: 'branch',
      quote,
      label,
      branchNodeId: branchNode.id,
      color: resolveNodeBranchColor(conversation, branchNode.id)?.color ?? null,
      isOpen: options?.openBranchIds?.has(branchNode.id) ?? false,
      isMergeBranch,
    });
  }

  if (isHighlightVisible('queued', visibility) && options?.queuedBranches && options.queuedBranches.length > 0) {
    for (const item of options.queuedBranches) {
      if (item.parentNodeId !== nodeId) continue;
      const quote = item.sourceQuote?.trim();
      if (!quote) continue;
      highlights.push({
        id: item.id,
        kind: 'queued',
        quote,
        label: item.prompt.trim() || deriveBranchLabel(quote, 34),
        queuedItemId: item.id,
      });
    }
  }

  const trimmedDraft = isHighlightVisible('draft', visibility) ? options?.draftQuote?.trim() : undefined;
  if (trimmedDraft) {
    highlights.push({
      id: `draft_${nodeId}`,
      kind: 'draft',
      quote: trimmedDraft,
      label: deriveBranchLabel(trimmedDraft, 34),
    });
  }

  const noteHighlights = options?.noteHighlights ?? conversation.notes?.highlights;
  if (isHighlightVisible('note', visibility) && noteHighlights && noteHighlights.length > 0) {
    for (const hl of noteHighlights) {
      if (hl.nodeId !== nodeId) continue;
      const quote = hl.quote?.trim();
      if (!quote) continue;
      highlights.push({
        id: hl.id,
        kind: 'note',
        quote,
        label: hl.note?.trim() || deriveBranchLabel(quote, 34),
        noteHighlightId: hl.id,
        noteComment: hl.note,
        noteEmoji: hl.emoji,
        color: hl.color,
        anchor: hl.anchor,
      });
    }
  }

  return highlights;
}

/**
 * Helper to determine the visual priority of overlapping highlights on the same text segment:
 * established branch > active draft > queued ("Vorgemerkt") > note highlight.
 */
export function getPrimaryHighlight(
  items: TextBranchHighlight[]
): TextBranchHighlight | undefined {
  if (items.length === 0) return undefined;
  return (
    items.find((h) => h.kind === 'branch' && h.isOpen) ??
    items.find((h) => h.kind === 'branch') ??
    items.find((h) => h.kind === 'draft') ??
    items.find((h) => h.kind === 'queued') ??
    items.find((h) => h.kind === 'note') ??
    items[0]
  );
}

// ---------------------------------------------------------------------------
// HAST Rehype Plugin for zero-DOM-mutation ReactMarkdown highlighting
// ---------------------------------------------------------------------------

interface HastTextNode {
  type: 'text';
  value: string;
}

interface HastElementNode {
  type: 'element';
  tagName: string;
  properties?: Record<string, unknown>;
  children: HastNode[];
}

interface HastRootNode {
  type: 'root';
  children: HastNode[];
}

type HastNode = HastTextNode | HastElementNode | HastRootNode | { type: string; children?: HastNode[] };

interface TextNodeRef {
  node: HastTextNode;
  parent: HastElementNode | HastRootNode;
}

interface CharOrigin {
  /** Index into `textNodes`, or -1 for a virtual block-boundary space */
  textNodeIndex: number;
  charStart: number;
  charEnd: number;
}

interface TextSlice {
  startOffset: number;
  endOffset: number;
  highlights: TextBranchHighlight[];
}

const SKIP_TAGS = new Set([
  'pre',
  'script',
  'style',
  'svg',
  'math',
  'button',
  'textarea',
  'input',
  'select',
]);

const BLOCK_TAGS = new Set([
  'p',
  'div',
  'li',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'blockquote',
  'tr',
  'td',
  'th',
  'section',
  'article',
  'header',
  'footer',
  'dt',
  'dd',
  'hr',
  'br',
]);

function hasClass(el: HastElementNode, targetClass: string): boolean {
  const cls = el.properties?.className;
  if (Array.isArray(cls)) {
    return cls.some((c) => String(c) === targetClass);
  }
  if (typeof cls === 'string') {
    return cls.split(/\s+/).includes(targetClass);
  }
  return false;
}

function shouldSkipElement(el: HastElementNode): boolean {
  const tag = el.tagName.toLowerCase();
  if (SKIP_TAGS.has(tag)) return true;
  if (
    hasClass(el, 'katex') ||
    hasClass(el, 'katex-display') ||
    hasClass(el, 'katex-mathml') ||
    hasClass(el, 'katex-html')
  ) {
    return true;
  }
  if (tag === 'a') {
    const href = el.properties?.href;
    if (typeof href === 'string' && href.startsWith('#folio-prompt:')) {
      return true;
    }
  }
  if (tag === 'mark' && el.properties?.['data-folio-branch-mark']) {
    return true;
  }
  return false;
}

export function normalizeQuoteForMatch(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim().toLowerCase();
}

function findAllOccurrences(haystack: string, needle: string): number[] {
  const positions: number[] = [];
  let from = 0;
  while (from <= haystack.length - needle.length) {
    const idx = haystack.indexOf(needle, from);
    if (idx === -1) break;
    positions.push(idx);
    from = idx + 1;
  }
  return positions;
}

function pickAnchoredOccurrence(
  normalizedText: string,
  occurrences: number[],
  matchLength: number,
  anchor?: HighlightAnchor
): number {
  if (occurrences.length === 1 || !anchor) {
    return occurrences[0];
  }

  const normPrefix = anchor.prefix ? normalizeQuoteForMatch(anchor.prefix) : '';
  const normSuffix = anchor.suffix ? normalizeQuoteForMatch(anchor.suffix) : '';
  const targetOccIdx =
    typeof anchor.occurrenceIndex === 'number' &&
    Number.isInteger(anchor.occurrenceIndex) &&
    anchor.occurrenceIndex >= 0
      ? anchor.occurrenceIndex
      : undefined;

  if (normPrefix || normSuffix) {
    let bestPos = -1;
    let bestScore = 0;
    let bestOccDist = Number.POSITIVE_INFINITY;

    for (let i = 0; i < occurrences.length; i += 1) {
      const pos = occurrences[i];
      const beforeSlice = normPrefix
        ? normalizedText.slice(Math.max(0, pos - normPrefix.length - 4), pos).trimEnd()
        : '';
      const afterSlice = normSuffix
        ? normalizedText
            .slice(pos + matchLength, pos + matchLength + normSuffix.length + 4)
            .trimStart()
        : '';

      const prefixMatches = normPrefix.length > 0 && beforeSlice.endsWith(normPrefix);
      const suffixMatches = normSuffix.length > 0 && afterSlice.startsWith(normSuffix);

      let score = 0;
      if (normPrefix && normSuffix) {
        if (prefixMatches && suffixMatches) score = 3;
        else if (prefixMatches || suffixMatches) score = 1;
      } else if (prefixMatches || suffixMatches) {
        score = 2;
      }

      if (score > 0) {
        const occDist = targetOccIdx !== undefined ? Math.abs(i - targetOccIdx) : i;
        if (score > bestScore || (score === bestScore && occDist < bestOccDist)) {
          bestScore = score;
          bestPos = pos;
          bestOccDist = occDist;
        }
      }
    }

    if (bestPos !== -1) {
      return bestPos;
    }
  }

  if (targetOccIdx !== undefined && targetOccIdx < occurrences.length) {
    return occurrences[targetOccIdx];
  }

  return occurrences[0];
}

export function findQuoteRange(
  normalizedText: string,
  quote: string,
  anchor?: HighlightAnchor
): { start: number; end: number } | null {
  const normQuote = normalizeQuoteForMatch(quote || anchor?.exact || '');
  if (normQuote.length < 2) return null;

  const exactOccurrences = findAllOccurrences(normalizedText, normQuote);
  if (exactOccurrences.length > 0) {
    const idx = pickAnchoredOccurrence(normalizedText, exactOccurrences, normQuote.length, anchor);
    return { start: idx, end: idx + normQuote.length };
  }

  // Fallback 1: strip outer quotes/punctuation that browsers sometimes include at selection edges
  const stripped = normQuote.replace(/^[„"“'‘(\[]+|[“"”'’)\]]+$/g, '').trim();
  if (stripped.length >= 4 && stripped !== normQuote) {
    const strippedOccurrences = findAllOccurrences(normalizedText, stripped);
    if (strippedOccurrences.length > 0) {
      const idx = pickAnchoredOccurrence(normalizedText, strippedOccurrences, stripped.length, anchor);
      return { start: idx, end: idx + stripped.length };
    }
  }

  // Fallback 2: if a long quote (> 60 chars) crossed a skipped node (e.g. inline math or <pre>),
  // match from a clean leading prefix to a clean trailing suffix so the entire span stays highlighted.
  if (normQuote.length > 60) {
    const candidateLens = [60, 36, 24];
    let prefixFallback: { start: number; end: number } | null = null;
    for (const prefixLen of candidateLens) {
      const prefix = normQuote.slice(0, prefixLen).trim();
      if (prefix.length < 24) continue;
      const prefixOccurrences = findAllOccurrences(normalizedText, prefix);
      if (prefixOccurrences.length === 0) continue;

      const start = pickAnchoredOccurrence(normalizedText, prefixOccurrences, prefix.length, anchor);
      const minSuffixPos = start + prefix.length;
      const maxEnd = Math.min(normalizedText.length, start + normQuote.length + 128);
      const remainingQuoteLen = normQuote.length - prefix.length;

      for (const suffixLen of candidateLens) {
        if (suffixLen > remainingQuoteLen) continue;
        const suffix = normQuote.slice(-suffixLen).trim();
        if (suffix.length < 24) continue;

        const windowSlice = normalizedText.slice(minSuffixPos, maxEnd);
        const relOccurrences = findAllOccurrences(windowSlice, suffix);
        if (relOccurrences.length > 0) {
          const lastRelPos = relOccurrences[relOccurrences.length - 1];
          return { start, end: minSuffixPos + lastRelPos + suffix.length };
        }
      }

      if (!prefixFallback) {
        prefixFallback = { start, end: start + prefix.length };
      }
    }

    if (prefixFallback) {
      return prefixFallback;
    }
  }

  return null;
}

/**
 * Applies branch/queued text highlights directly onto a HAST tree (in-place).
 * Safe against React reconciliation, KaTeX math, code blocks, and overlapping quotes.
 */
export function applyBranchHighlightsToHast(
  tree: HastRootNode,
  highlights: TextBranchHighlight[]
): void {
  if (!highlights || highlights.length === 0) return;

  const textNodes: TextNodeRef[] = [];
  const normalizedChars: string[] = [];
  const charOrigins: CharOrigin[] = [];

  const appendVirtualSpace = () => {
    if (normalizedChars.length > 0 && normalizedChars[normalizedChars.length - 1] !== ' ') {
      normalizedChars.push(' ');
      charOrigins.push({ textNodeIndex: -1, charStart: 0, charEnd: 0 });
    }
  };

  const walk = (node: HastNode, parent: HastElementNode | HastRootNode | null) => {
    if (node.type === 'text' && parent && typeof (node as HastTextNode).value === 'string') {
      const textNode = node as HastTextNode;
      const value = textNode.value;
      if (value.length === 0) return;

      const textNodeIndex = textNodes.length;
      textNodes.push({ node: textNode, parent });

      let i = 0;
      while (i < value.length) {
        const ch = value[i];
        if (/\s/.test(ch)) {
          const start = i;
          while (i < value.length && /\s/.test(value[i])) {
            i += 1;
          }
          if (normalizedChars.length > 0 && normalizedChars[normalizedChars.length - 1] !== ' ') {
            normalizedChars.push(' ');
            charOrigins.push({ textNodeIndex, charStart: start, charEnd: i });
          }
        } else {
          const code = value.charCodeAt(i);
          const isSurrogatePair =
            code >= 0xd800 &&
            code <= 0xdbff &&
            i + 1 < value.length &&
            value.charCodeAt(i + 1) >= 0xdc00 &&
            value.charCodeAt(i + 1) <= 0xdfff;
          const charEnd = isSurrogatePair ? i + 2 : i + 1;
          const lowered = value.slice(i, charEnd).toLowerCase();
          for (let k = 0; k < lowered.length; k += 1) {
            normalizedChars.push(lowered[k]);
            charOrigins.push({ textNodeIndex, charStart: i, charEnd });
          }
          i = charEnd;
        }
      }
      return;
    }

    if (node.type === 'element') {
      const el = node as HastElementNode;
      if (shouldSkipElement(el)) return;
      const isBlock = BLOCK_TAGS.has(el.tagName.toLowerCase());
      if (isBlock) appendVirtualSpace();
      if (Array.isArray(el.children)) {
        for (const child of el.children) {
          walk(child, el);
        }
      }
      if (isBlock) appendVirtualSpace();
      return;
    }

    if (node.type === 'root' && Array.isArray((node as HastRootNode).children)) {
      const root = node as HastRootNode;
      for (const child of root.children) {
        walk(child, root);
      }
    }
  };

  walk(tree, null);

  if (normalizedChars.length === 0) return;
  const normalizedText = normalizedChars.join('');

  // Find match ranges for every highlight
  const matches: Array<{ start: number; end: number; highlight: TextBranchHighlight }> = [];
  for (const h of highlights) {
    const range = findQuoteRange(normalizedText, h.quote, h.anchor);
    if (range) {
      matches.push({ start: range.start, end: range.end, highlight: h });
    }
  }

  if (matches.length === 0) return;

  // Partition into elementary non-overlapping intervals so overlapping quotes never nest <mark>
  const boundarySet = new Set<number>();
  for (const m of matches) {
    boundarySet.add(m.start);
    boundarySet.add(m.end);
  }
  const boundaries = Array.from(boundarySet).sort((a, b) => a - b);

  // Map each elementary interval back to slices per HAST text node
  const slicesByTextNode = new Map<number, TextSlice[]>();

  for (let b = 0; b < boundaries.length - 1; b += 1) {
    const segStart = boundaries[b];
    const segEnd = boundaries[b + 1];
    if (segStart >= segEnd) continue;

    const covering: TextBranchHighlight[] = [];
    for (const m of matches) {
      if (m.start <= segStart && m.end >= segEnd) {
        covering.push(m.highlight);
      }
    }
    if (covering.length === 0) continue;

    // Group contiguous characters within the same HAST text node
    let curNodeIdx = -1;
    let curStart = -1;
    let curEnd = -1;

    const flush = () => {
      if (curNodeIdx === -1 || curStart < 0 || curEnd <= curStart) return;
      let list = slicesByTextNode.get(curNodeIdx);
      if (!list) {
        list = [];
        slicesByTextNode.set(curNodeIdx, list);
      }
      list.push({ startOffset: curStart, endOffset: curEnd, highlights: covering });
    };

    for (let pos = segStart; pos < segEnd; pos += 1) {
      const origin = charOrigins[pos];
      if (!origin || origin.textNodeIndex === -1) {
        flush();
        curNodeIdx = -1;
        curStart = -1;
        curEnd = -1;
        continue;
      }

      if (origin.textNodeIndex === curNodeIdx && origin.charStart >= curStart) {
        // Extend slice within the same text node (covers collapsed internal whitespace & multi-code-unit origins cleanly)
        curEnd = Math.max(curEnd, origin.charEnd);
      } else {
        flush();
        curNodeIdx = origin.textNodeIndex;
        curStart = origin.charStart;
        curEnd = origin.charEnd;
      }
    }
    flush();
  }

  if (slicesByTextNode.size === 0) return;

  // Group affected text nodes by parent so we can rebuild each parent's children in one clean pass
  const replacementsByParent = new Map<HastElementNode | HastRootNode, Map<HastTextNode, HastNode[]>>();

  for (const [textNodeIndex, slices] of slicesByTextNode.entries()) {
    const { node: textNode, parent } = textNodes[textNodeIndex];
    const value = textNode.value;
    slices.sort((a, b) => a.startOffset - b.startOffset);

    const replacementNodes: HastNode[] = [];
    let cursor = 0;

    for (const slice of slices) {
      const start = Math.max(cursor, slice.startOffset);
      const end = Math.min(value.length, slice.endOffset);
      if (start >= end) continue;

      if (start > cursor) {
        replacementNodes.push({
          type: 'text',
          value: value.slice(cursor, start),
        });
      }

      const primary = getPrimaryHighlight(slice.highlights);
      const primaryKind: TextBranchHighlightKind = primary?.kind ?? 'branch';
      const noteHighlights = slice.highlights.filter((h) => h.kind === 'note');
      const primaryNote = noteHighlights[0];
      const hasNoteComment = noteHighlights.some((h) => Boolean(h.noteComment?.trim()));

      const classNames = ['folio-branch-mark', `folio-branch-mark--${primaryKind}`];
      if (noteHighlights.length > 0 && primaryKind !== 'note') {
        classNames.push('folio-branch-mark--note');
      }

      const markProperties: Record<string, unknown> = {
        className: classNames,
        'data-folio-branch-mark': 'true',
        'data-branch-highlight-ids': slice.highlights.map((h) => h.id).join(','),
        'data-branch-highlight-kind': primaryKind,
        'data-branch-highlight-count': String(slice.highlights.length),
      };

      if (primaryNote) {
        markProperties['data-note-highlight-id'] = primaryNote.noteHighlightId ?? primaryNote.id;
        if (hasNoteComment) {
          markProperties['data-has-note-comment'] = 'true';
        }
      }

      replacementNodes.push({
        type: 'element',
        tagName: 'mark',
        properties: markProperties,
        children: [{ type: 'text', value: value.slice(start, end) }],
      });

      cursor = end;
    }

    if (cursor < value.length) {
      replacementNodes.push({
        type: 'text',
        value: value.slice(cursor),
      });
    }

    let parentMap = replacementsByParent.get(parent);
    if (!parentMap) {
      parentMap = new Map();
      replacementsByParent.set(parent, parentMap);
    }
    parentMap.set(textNode, replacementNodes);
  }

  for (const [parent, nodeMap] of replacementsByParent.entries()) {
    const nextChildren: HastNode[] = [];
    for (const child of parent.children) {
      if (child.type === 'text' && nodeMap.has(child as HastTextNode)) {
        nextChildren.push(...nodeMap.get(child as HastTextNode)!);
      } else {
        nextChildren.push(child);
      }
    }
    parent.children = nextChildren;
  }
}

/**
 * Rehype plugin factory for `react-markdown`.
 */
export function rehypeBranchHighlights(highlights: TextBranchHighlight[]) {
  return function transform(tree: unknown) {
    if (!tree || typeof tree !== 'object') return;
    applyBranchHighlightsToHast(tree as HastRootNode, highlights);
  };
}

/**
 * Returns true if a chat node is currently visible on the active path.
 */
export function collectActivePathBranchIds(
  conversation: Conversation,
  activePath: ChatNode[]
): Set<string> {
  return new Set(activePath.map((n) => n.id));
}

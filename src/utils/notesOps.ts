import type {
  ChatNoteHighlight,
  ConversationNotes,
  HighlightAnchor,
  NoteDocumentBlock,
} from '../types/chat';
import { DEFAULT_HIGHLIGHT_COLOR, getDefaultEmojiForColor } from './branchColors';
import { createId } from './treeOps';

export interface AppendNoteHighlightParams {
  nodeId: string;
  quote: string;
  anchor?: HighlightAnchor;
  color?: string;
  emoji?: string;
  title?: string;
  note?: string;
  sourceBranchLabel?: string;
  id?: string;
  now?: number;
}

export type NoteHighlightPatch = Partial<
  Pick<ChatNoteHighlight, 'color' | 'emoji' | 'title' | 'note' | 'quote' | 'sourceBranchLabel' | 'orphaned'>
>;

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

function normalizeHighlightColor(color?: string): string {
  if (typeof color === 'string') {
    const trimmed = color.trim();
    if (HEX_COLOR_RE.test(trimmed)) {
      return trimmed.toUpperCase();
    }
  }
  return DEFAULT_HIGHLIGHT_COLOR;
}

function resolveHighlightEmoji(emoji: string | undefined, normalizedColor: string): string {
  const trimmed = emoji?.trim();
  return trimmed ? trimmed : getDefaultEmojiForColor(normalizedColor);
}

export function createEmptyNotes(defaultTitle = 'Notizen'): ConversationNotes {
  return {
    docTitle: defaultTitle,
    highlights: [],
    blocks: [],
  };
}

export function appendNoteHighlight(
  notes: ConversationNotes | undefined,
  params: AppendNoteHighlightParams
): { notes: ConversationNotes; highlight: ChatNoteHighlight; block: NoteDocumentBlock } {
  const base = notes ?? createEmptyNotes();
  const color = normalizeHighlightColor(params.color);
  const emoji = resolveHighlightEmoji(params.emoji, color);
  const timestamp = params.now ?? Date.now();
  const highlightId = params.id?.trim() || createId('hl');

  const highlight: ChatNoteHighlight = {
    id: highlightId,
    nodeId: params.nodeId,
    quote: params.quote,
    ...(params.anchor ? { anchor: { ...params.anchor } } : {}),
    color,
    emoji,
    ...(params.title !== undefined ? { title: params.title } : {}),
    note: params.note ?? '',
    ...(params.sourceBranchLabel !== undefined
      ? { sourceBranchLabel: params.sourceBranchLabel }
      : {}),
    createdAt: timestamp,
    updatedAt: timestamp,
  };

  const block: NoteDocumentBlock = {
    id: createId('blk'),
    type: 'callout',
    highlightId: highlight.id,
  };

  return {
    notes: {
      ...base,
      highlights: [...base.highlights, highlight],
      blocks: [...base.blocks, block],
    },
    highlight,
    block,
  };
}

export function updateNoteHighlight(
  notes: ConversationNotes,
  id: string,
  patch: NoteHighlightPatch,
  now = Date.now()
): ConversationNotes {
  const idx = notes.highlights.findIndex((h) => h.id === id);
  if (idx === -1) return notes;

  const existing = notes.highlights[idx];
  const nextColor =
    patch.color !== undefined ? normalizeHighlightColor(patch.color) : existing.color;
  const nextEmoji =
    patch.emoji !== undefined ? resolveHighlightEmoji(patch.emoji, nextColor) : existing.emoji;

  const updated: ChatNoteHighlight = {
    ...existing,
    ...(patch.quote !== undefined ? { quote: patch.quote } : {}),
    ...(patch.title !== undefined ? { title: patch.title } : {}),
    ...(patch.note !== undefined ? { note: patch.note } : {}),
    ...(patch.sourceBranchLabel !== undefined
      ? { sourceBranchLabel: patch.sourceBranchLabel }
      : {}),
    ...(patch.orphaned !== undefined ? { orphaned: patch.orphaned } : {}),
    color: nextColor,
    emoji: nextEmoji,
    updatedAt: now,
  };

  const nextHighlights = notes.highlights.slice();
  nextHighlights[idx] = updated;

  return {
    ...notes,
    highlights: nextHighlights,
  };
}

export function removeHighlightBlockFromDoc(
  notes: ConversationNotes,
  blockId: string
): ConversationNotes {
  const exists = notes.blocks.some((b) => b.id === blockId && b.type === 'callout');
  if (!exists) return notes;

  return {
    ...notes,
    blocks: notes.blocks.filter((b) => !(b.id === blockId && b.type === 'callout')),
  };
}

export function restoreHighlightToDoc(
  notes: ConversationNotes,
  highlightId: string
): ConversationNotes {
  const highlightExists = notes.highlights.some((h) => h.id === highlightId);
  if (!highlightExists) return notes;

  const alreadyInDoc = notes.blocks.some(
    (b) => b.type === 'callout' && b.highlightId === highlightId
  );
  if (alreadyInDoc) return notes;

  const block: NoteDocumentBlock = {
    id: createId('blk'),
    type: 'callout',
    highlightId,
  };

  return {
    ...notes,
    blocks: [...notes.blocks, block],
  };
}

export function deleteNoteHighlight(
  notes: ConversationNotes,
  highlightId: string
): ConversationNotes {
  const hasHighlight = notes.highlights.some((h) => h.id === highlightId);
  const hasBlock = notes.blocks.some((b) => b.type === 'callout' && b.highlightId === highlightId);
  if (!hasHighlight && !hasBlock) return notes;

  return {
    ...notes,
    highlights: notes.highlights.filter((h) => h.id !== highlightId),
    blocks: notes.blocks.filter((b) => !(b.type === 'callout' && b.highlightId === highlightId)),
  };
}

export function insertThoughtBlockAt(
  notes: ConversationNotes,
  index: number,
  content = ''
): { notes: ConversationNotes; blockId: string } {
  const len = notes.blocks.length;
  let clampedIndex: number;
  if (Number.isNaN(index)) {
    clampedIndex = len;
  } else if (index <= 0) {
    clampedIndex = 0;
  } else if (index >= len) {
    clampedIndex = len;
  } else {
    clampedIndex = Math.trunc(index);
  }

  const blockId = createId('blk');
  const block: NoteDocumentBlock = {
    id: blockId,
    type: 'thought',
    content,
  };

  const nextBlocks = [
    ...notes.blocks.slice(0, clampedIndex),
    block,
    ...notes.blocks.slice(clampedIndex),
  ];

  return {
    notes: {
      ...notes,
      blocks: nextBlocks,
    },
    blockId,
  };
}

export function updateThoughtBlock(
  notes: ConversationNotes,
  blockId: string,
  content: string
): ConversationNotes {
  const idx = notes.blocks.findIndex((b) => b.id === blockId && b.type === 'thought');
  if (idx === -1) return notes;

  const existing = notes.blocks[idx];
  if (existing.type !== 'thought' || existing.content === content) return notes;

  const nextBlocks = notes.blocks.slice();
  nextBlocks[idx] = { ...existing, content };

  return {
    ...notes,
    blocks: nextBlocks,
  };
}

export function deleteThoughtBlock(
  notes: ConversationNotes,
  blockId: string
): ConversationNotes {
  const exists = notes.blocks.some((b) => b.id === blockId && b.type === 'thought');
  if (!exists) return notes;

  return {
    ...notes,
    blocks: notes.blocks.filter((b) => !(b.id === blockId && b.type === 'thought')),
  };
}

export function moveNoteBlock(
  notes: ConversationNotes,
  index: number,
  direction: 'up' | 'down'
): ConversationNotes {
  const len = notes.blocks.length;
  if (!Number.isInteger(index) || index < 0 || index >= len) return notes;

  const targetIndex = direction === 'up' ? index - 1 : index + 1;
  if (targetIndex < 0 || targetIndex >= len) return notes;

  const nextBlocks = notes.blocks.slice();
  const temp = nextBlocks[index];
  nextBlocks[index] = nextBlocks[targetIndex];
  nextBlocks[targetIndex] = temp;

  return {
    ...notes,
    blocks: nextBlocks,
  };
}

export function reorderNoteBlock(
  notes: ConversationNotes,
  fromIndex: number,
  toIndex: number
): ConversationNotes {
  const len = notes.blocks.length;
  if (
    !Number.isInteger(fromIndex) ||
    !Number.isInteger(toIndex) ||
    fromIndex < 0 ||
    fromIndex >= len ||
    toIndex < 0 ||
    toIndex >= len ||
    fromIndex === toIndex
  ) {
    return notes;
  }

  const nextBlocks = notes.blocks.slice();
  const [moved] = nextBlocks.splice(fromIndex, 1);
  nextBlocks.splice(toIndex, 0, moved);

  return {
    ...notes,
    blocks: nextBlocks,
  };
}

export function markOrphanedHighlights(
  notes: ConversationNotes,
  existingNodeIds: Set<string> | Iterable<string>
): ConversationNotes {
  const idSet = existingNodeIds instanceof Set ? existingNodeIds : new Set(existingNodeIds);
  let changed = false;

  const nextHighlights = notes.highlights.map((h) => {
    const shouldBeOrphaned = !idSet.has(h.nodeId);
    const currentlyOrphaned = Boolean(h.orphaned);
    if (shouldBeOrphaned === currentlyOrphaned) {
      return h;
    }
    changed = true;
    return {
      ...h,
      orphaned: shouldBeOrphaned,
    };
  });

  if (!changed) return notes;

  return {
    ...notes,
    highlights: nextHighlights,
  };
}

function collapseSingleLine(raw?: string): string {
  return (raw ?? '').replace(/[\r\n]+/g, ' ').trim();
}

export function compileNotesDocumentToMarkdown(
  notes: ConversationNotes,
  convTitle?: string
): string {
  const title = collapseSingleLine(notes.docTitle) || collapseSingleLine(convTitle) || 'Notizen';
  const sections: string[] = [`# ${title}`];

  const highlightById = new Map<string, ChatNoteHighlight>();
  for (const h of notes.highlights) {
    highlightById.set(h.id, h);
  }

  for (const block of notes.blocks) {
    if (block.type === 'thought') {
      const trimmed = block.content.trim();
      if (trimmed) {
        sections.push(trimmed);
      }
      continue;
    }

    const highlight = highlightById.get(block.highlightId);
    if (!highlight) continue;

    const quoteLines = highlight.quote.replace(/\r\n?/g, '\n').split('\n');
    const emojiPrefix = highlight.emoji.trim();
    const highlightTitle = collapseSingleLine(highlight.title);
    const quotedLines: string[] = [];

    if (highlightTitle) {
      quotedLines.push(emojiPrefix ? `> ${emojiPrefix} **${highlightTitle}**` : `> **${highlightTitle}**`);
      quotedLines.push('>');
      for (const line of quoteLines) {
        quotedLines.push(line ? `> ${line}` : '>');
      }
    } else {
      quoteLines.forEach((line, idx) => {
        if (idx === 0 && emojiPrefix) {
          quotedLines.push(line ? `> ${emojiPrefix} ${line}` : `> ${emojiPrefix}`);
        } else {
          quotedLines.push(line ? `> ${line}` : '>');
        }
      });
    }

    const branchLabel = collapseSingleLine(highlight.sourceBranchLabel);
    if (branchLabel) {
      quotedLines.push('>');
      quotedLines.push(`> — *${branchLabel}*`);
    }

    const parts = [quotedLines.join('\n')];
    const noteText = highlight.note.trim();
    if (noteText) {
      parts.push(noteText);
    }

    sections.push(parts.join('\n\n'));
  }

  return sections.join('\n\n');
}

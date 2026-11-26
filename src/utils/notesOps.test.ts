import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ConversationNotes } from '../types/chat';
import { DEFAULT_HIGHLIGHT_COLOR, getDefaultEmojiForColor } from './branchColors';
import {
  appendNoteHighlight,
  compileNotesDocumentToMarkdown,
  createEmptyNotes,
  deleteNoteHighlight,
  deleteThoughtBlock,
  insertThoughtBlockAt,
  markOrphanedHighlights,
  moveNoteBlock,
  removeHighlightBlockFromDoc,
  reorderNoteBlock,
  restoreHighlightToDoc,
  updateNoteHighlight,
  updateThoughtBlock,
} from './notesOps';

function deepFreeze<T>(obj: T): T {
  if (obj && typeof obj === 'object') {
    Object.freeze(obj);
    for (const value of Object.values(obj as Record<string, unknown>)) {
      deepFreeze(value);
    }
  }
  return obj;
}

describe('notesOps utilities', () => {
  it('createEmptyNotes initializes default and custom titles cleanly', () => {
    const def = createEmptyNotes();
    assert.deepEqual(def, {
      docTitle: 'Notizen',
      highlights: [],
      blocks: [],
    });

    const custom = createEmptyNotes('Architektur-Entscheidungen');
    assert.equal(custom.docTitle, 'Architektur-Entscheidungen');
    assert.deepEqual(custom.highlights, []);
    assert.deepEqual(custom.blocks, []);
  });

  it('appendNoteHighlight handles undefined notes, normalizes color/emoji, and appends highlight + callout block immutably', () => {
    const res1 = appendNoteHighlight(undefined, {
      nodeId: 'node_1',
      quote: 'Erstes Zitat',
      now: 1000,
    });

    assert.equal(res1.notes.docTitle, 'Notizen');
    assert.equal(res1.highlight.color, DEFAULT_HIGHLIGHT_COLOR);
    assert.equal(res1.highlight.emoji, getDefaultEmojiForColor(DEFAULT_HIGHLIGHT_COLOR));
    assert.equal(res1.highlight.note, '');
    assert.equal(res1.highlight.createdAt, 1000);
    assert.equal(res1.highlight.updatedAt, 1000);
    assert.equal(res1.notes.highlights.length, 1);
    assert.equal(res1.notes.blocks.length, 1);
    assert.deepEqual(res1.block, {
      id: res1.block.id,
      type: 'callout',
      highlightId: res1.highlight.id,
    });

    // Immutability & custom params + lowercase hex + anchor + invalid color fallback
    const frozen = deepFreeze(res1.notes);
    const res2 = appendNoteHighlight(frozen, {
      id: 'hl_custom',
      nodeId: 'node_2',
      quote: 'Zweites Zitat',
      anchor: { exact: 'Zweites Zitat', prefix: 'vor ', suffix: ' nach', occurrenceIndex: 0 },
      color: ' #dcfce7 ',
      note: 'Wichtige Erkenntnis',
      sourceBranchLabel: 'Performance',
      now: 2000,
    });

    assert.notEqual(res2.notes, frozen);
    assert.equal(frozen.highlights.length, 1);
    assert.equal(frozen.blocks.length, 1);
    assert.equal(res2.highlight.id, 'hl_custom');
    assert.equal(res2.highlight.color, '#DCFCE7');
    assert.equal(res2.highlight.emoji, '✅');
    assert.equal(res2.highlight.note, 'Wichtige Erkenntnis');
    assert.equal(res2.highlight.sourceBranchLabel, 'Performance');
    assert.deepEqual(res2.highlight.anchor, {
      exact: 'Zweites Zitat',
      prefix: 'vor ',
      suffix: ' nach',
      occurrenceIndex: 0,
    });
    assert.equal(res2.notes.highlights.length, 2);
    assert.equal(res2.notes.blocks.length, 2);

    // Invalid color falls back to DEFAULT_HIGHLIGHT_COLOR; explicit emoji is preserved
    const res3 = appendNoteHighlight(res2.notes, {
      nodeId: 'node_3',
      quote: 'Drittes Zitat',
      color: 'not-a-hex',
      emoji: '🔥',
      now: 3000,
    });
    assert.equal(res3.highlight.color, DEFAULT_HIGHLIGHT_COLOR);
    assert.equal(res3.highlight.emoji, '🔥');
  });

  it('updateNoteHighlight patches fields immutably, updates updatedAt, and no-ops for missing IDs', () => {
    const { notes: initial, highlight } = appendNoteHighlight(undefined, {
      id: 'hl_1',
      nodeId: 'n1',
      quote: 'Original',
      color: '#FEF3C7',
      now: 1000,
    });
    const frozen = deepFreeze(initial);

    const noop = updateNoteHighlight(frozen, 'unknown_id', { note: 'X' }, 2000);
    assert.equal(noop, frozen);

    const updated = updateNoteHighlight(
      frozen,
      highlight.id,
      {
        color: '#dbeafe',
        emoji: '📌',
        title: 'Wichtige Erkenntnis',
        note: 'Ergänzt',
        quote: 'Geändert',
        sourceBranchLabel: 'Analyse',
        orphaned: true,
      },
      2500
    );

    assert.notEqual(updated, frozen);
    assert.equal(frozen.highlights[0].quote, 'Original');
    assert.equal(updated.highlights[0].color, '#DBEAFE');
    assert.equal(updated.highlights[0].emoji, '📌');
    assert.equal(updated.highlights[0].title, 'Wichtige Erkenntnis');
    assert.equal(updated.highlights[0].note, 'Ergänzt');
    assert.equal(updated.highlights[0].quote, 'Geändert');
    assert.equal(updated.highlights[0].sourceBranchLabel, 'Analyse');
    assert.equal(updated.highlights[0].orphaned, true);
    assert.equal(updated.highlights[0].createdAt, 1000);
    assert.equal(updated.highlights[0].updatedAt, 2500);

    // Blank emoji falls back to default for the (possibly updated) color
    const resetEmoji = updateNoteHighlight(updated, highlight.id, { color: '#DCFCE7', emoji: '   ' }, 3000);
    assert.equal(resetEmoji.highlights[0].emoji, '✅');
  });

  it('removeHighlightBlockFromDoc removes callout block while preserving highlight, and restoreHighlightToDoc restores it without duplicating', () => {
    const r1 = appendNoteHighlight(undefined, { id: 'hl_1', nodeId: 'n1', quote: 'Q1', now: 100 });
    const r2 = insertThoughtBlockAt(r1.notes, 1, 'Eigener Gedanke');
    const frozen = deepFreeze(r2.notes);

    // Trying to remove a thought block via removeHighlightBlockFromDoc is a no-op
    assert.equal(removeHighlightBlockFromDoc(frozen, r2.blockId), frozen);
    // Unknown blockId is a no-op
    assert.equal(removeHighlightBlockFromDoc(frozen, 'missing'), frozen);

    // Removing the callout block keeps the highlight in highlights
    const removed = removeHighlightBlockFromDoc(frozen, r1.block.id);
    assert.notEqual(removed, frozen);
    assert.equal(removed.highlights.length, 1);
    assert.equal(removed.highlights[0].id, 'hl_1');
    assert.equal(removed.blocks.length, 1);
    assert.equal(removed.blocks[0].type, 'thought');

    // Restoring unknown highlight is a no-op
    assert.equal(restoreHighlightToDoc(removed, 'hl_missing'), removed);

    // Restoring hl_1 appends callout block at the bottom
    const restored = restoreHighlightToDoc(deepFreeze(removed), 'hl_1');
    assert.equal(restored.blocks.length, 2);
    assert.equal(restored.blocks[1].type, 'callout');
    if (restored.blocks[1].type === 'callout') {
      assert.equal(restored.blocks[1].highlightId, 'hl_1');
    }

    // Restoring again when already present is a no-op
    assert.equal(restoreHighlightToDoc(restored, 'hl_1'), restored);
  });

  it('deleteNoteHighlight removes highlight and all associated callout blocks', () => {
    const r1 = appendNoteHighlight(undefined, { id: 'hl_1', nodeId: 'n1', quote: 'Q1', now: 100 });
    const r2 = appendNoteHighlight(r1.notes, { id: 'hl_2', nodeId: 'n2', quote: 'Q2', now: 200 });
    // Simulate a duplicate callout block referencing hl_1 to verify ALL associated blocks are removed
    const withDup: ConversationNotes = {
      ...r2.notes,
      blocks: [...r2.notes.blocks, { id: 'blk_dup', type: 'callout', highlightId: 'hl_1' }],
    };
    const frozen = deepFreeze(withDup);

    assert.equal(deleteNoteHighlight(frozen, 'hl_nonexistent'), frozen);

    const deleted = deleteNoteHighlight(frozen, 'hl_1');
    assert.equal(deleted.highlights.length, 1);
    assert.equal(deleted.highlights[0].id, 'hl_2');
    assert.equal(deleted.blocks.length, 1);
    assert.equal(deleted.blocks[0].type, 'callout');
    if (deleted.blocks[0].type === 'callout') {
      assert.equal(deleted.blocks[0].highlightId, 'hl_2');
    }
  });

  it('insertThoughtBlockAt clamps index into [0, blocks.length], updateThoughtBlock and deleteThoughtBlock operate immutably', () => {
    let notes = createEmptyNotes();
    const r1 = appendNoteHighlight(notes, { id: 'hl_1', nodeId: 'n1', quote: 'Q1', now: 100 });
    notes = r1.notes;

    // Negative index clamps to 0
    const tStart = insertThoughtBlockAt(deepFreeze(notes), -10, 'Ganz oben');
    assert.equal(tStart.notes.blocks[0].id, tStart.blockId);
    assert.deepEqual(tStart.notes.blocks[0], {
      id: tStart.blockId,
      type: 'thought',
      content: 'Ganz oben',
    });

    // Index beyond length clamps to end
    const tEnd = insertThoughtBlockAt(deepFreeze(tStart.notes), 999, 'Ganz unten');
    assert.equal(tEnd.notes.blocks[tEnd.notes.blocks.length - 1].id, tEnd.blockId);

    // Middle index inserts cleanly with default empty content
    const tMid = insertThoughtBlockAt(deepFreeze(tEnd.notes), 1);
    assert.equal(tMid.notes.blocks[1].id, tMid.blockId);
    assert.deepEqual(tMid.notes.blocks[1], {
      id: tMid.blockId,
      type: 'thought',
      content: '',
    });

    // NaN clamps to end
    const tNaN = insertThoughtBlockAt(deepFreeze(tMid.notes), Number.NaN, 'NaN-Ende');
    assert.equal(tNaN.notes.blocks[tNaN.notes.blocks.length - 1].id, tNaN.blockId);

    // updateThoughtBlock updates content, no-ops for same content, missing id, or callout id
    const frozen = deepFreeze(tMid.notes);
    assert.equal(updateThoughtBlock(frozen, 'missing', 'x'), frozen);
    assert.equal(updateThoughtBlock(frozen, r1.block.id, 'x'), frozen);
    assert.equal(updateThoughtBlock(frozen, tMid.blockId, ''), frozen);

    const updated = updateThoughtBlock(frozen, tMid.blockId, 'Zwischenfazit');
    assert.notEqual(updated, frozen);
    assert.deepEqual(updated.blocks[1], {
      id: tMid.blockId,
      type: 'thought',
      content: 'Zwischenfazit',
    });

    // deleteThoughtBlock deletes thought block only (not callouts)
    assert.equal(deleteThoughtBlock(updated, r1.block.id), updated);
    assert.equal(deleteThoughtBlock(updated, 'missing'), updated);
    const deleted = deleteThoughtBlock(deepFreeze(updated), tMid.blockId);
    assert.equal(deleted.blocks.length, 3);
    assert.equal(
      deleted.blocks.some((b) => b.id === tMid.blockId),
      false
    );
  });

  it('moveNoteBlock and reorderNoteBlock reorder blocks immutably and handle out-of-bounds cleanly', () => {
    const base: ConversationNotes = deepFreeze({
      docTitle: 'Order',
      highlights: [],
      blocks: [
        { id: 'b0', type: 'thought', content: '0' },
        { id: 'b1', type: 'thought', content: '1' },
        { id: 'b2', type: 'thought', content: '2' },
      ],
    });

    // Boundary no-ops
    assert.equal(moveNoteBlock(base, 0, 'up'), base);
    assert.equal(moveNoteBlock(base, 2, 'down'), base);
    assert.equal(moveNoteBlock(base, -1, 'down'), base);
    assert.equal(moveNoteBlock(base, 3, 'up'), base);

    const movedDown = moveNoteBlock(base, 0, 'down');
    assert.deepEqual(
      movedDown.blocks.map((b) => b.id),
      ['b1', 'b0', 'b2']
    );

    const movedUp = moveNoteBlock(movedDown, 2, 'up');
    assert.deepEqual(
      movedUp.blocks.map((b) => b.id),
      ['b1', 'b2', 'b0']
    );

    // reorderNoteBlock
    assert.equal(reorderNoteBlock(base, 1, 1), base);
    assert.equal(reorderNoteBlock(base, -1, 1), base);
    assert.equal(reorderNoteBlock(base, 1, 5), base);
    assert.equal(reorderNoteBlock(base, 0.5, 1), base);

    const reorderedForward = reorderNoteBlock(base, 0, 2);
    assert.deepEqual(
      reorderedForward.blocks.map((b) => b.id),
      ['b1', 'b2', 'b0']
    );

    const reorderedBack = reorderNoteBlock(reorderedForward, 2, 0);
    assert.deepEqual(
      reorderedBack.blocks.map((b) => b.id),
      ['b0', 'b1', 'b2']
    );
  });

  it('markOrphanedHighlights marks missing nodes as orphaned, clears recovered nodes, and preserves reference when unchanged', () => {
    const r1 = appendNoteHighlight(undefined, { id: 'hl_1', nodeId: 'n1', quote: 'Q1', now: 100 });
    const r2 = appendNoteHighlight(r1.notes, { id: 'hl_2', nodeId: 'n2', quote: 'Q2', now: 200 });
    const initial = deepFreeze(r2.notes);

    // All nodes exist -> unchanged reference
    const same1 = markOrphanedHighlights(initial, new Set(['n1', 'n2']));
    assert.equal(same1, initial);

    // n2 removed -> hl_2 becomes orphaned, hl_1 keeps same object reference
    const orphaned = markOrphanedHighlights(initial, ['n1']);
    assert.notEqual(orphaned, initial);
    assert.equal(orphaned.highlights[0], initial.highlights[0]);
    assert.equal(orphaned.highlights[1].orphaned, true);

    // Re-running with same set -> unchanged reference
    const same2 = markOrphanedHighlights(orphaned, new Set(['n1']));
    assert.equal(same2, orphaned);

    // n2 restored -> orphaned set back to false
    const recovered = markOrphanedHighlights(deepFreeze(orphaned), new Set(['n1', 'n2']));
    assert.notEqual(recovered, orphaned);
    assert.equal(recovered.highlights[1].orphaned, false);
  });

  it('compileNotesDocumentToMarkdown compiles title, thoughts, and callouts (with multiline quote, branch, note) in block order', () => {
    let notes = createEmptyNotes('Systemdesign');
    const t1 = insertThoughtBlockAt(notes, 0, 'Einleitung zum Thema.');
    notes = t1.notes;

    const h1 = appendNoteHighlight(notes, {
      id: 'hl_1',
      nodeId: 'n1',
      quote: 'Zeile 1\nZeile 2',
      color: '#DBEAFE',
      emoji: '🔖',
      sourceBranchLabel: 'Caching-Strategie',
      note: 'Redis als L2-Cache prüfen.',
      now: 100,
    });
    notes = h1.notes;

    const tEmpty = insertThoughtBlockAt(notes, 2, '   ');
    notes = tEmpty.notes;

    const h2 = appendNoteHighlight(notes, {
      id: 'hl_2',
      nodeId: 'n2',
      quote: 'Nur ein Zitat ohne Notiz',
      color: '#DCFCE7',
      now: 200,
    });
    notes = h2.notes;

    // Add a dangling callout pointing to a non-existent highlight (should be skipped cleanly)
    notes = {
      ...notes,
      blocks: [...notes.blocks, { id: 'blk_dangling', type: 'callout', highlightId: 'hl_ghost' }],
    };

    const md = compileNotesDocumentToMarkdown(notes, 'Fallback-Chat-Titel');
    const expected = [
      '# Systemdesign',
      'Einleitung zum Thema.',
      '> 🔖 Zeile 1\n> Zeile 2\n>\n> — *Caching-Strategie*\n\nRedis als L2-Cache prüfen.',
      '> ✅ Nur ein Zitat ohne Notiz',
    ].join('\n\n');

    assert.equal(md, expected);

    // Falls back to convTitle when docTitle is blank, and to 'Notizen' when both are blank
    const blankTitleNotes = createEmptyNotes('   ');
    assert.equal(compileNotesDocumentToMarkdown(blankTitleNotes, 'Chat-Titel'), '# Chat-Titel');
    assert.equal(compileNotesDocumentToMarkdown(blankTitleNotes), '# Notizen');

    // Includes highlight title in blockquote header when set
    const titled = appendNoteHighlight(createEmptyNotes('Doku'), {
      id: 'hl_titled',
      nodeId: 'n3',
      quote: 'Type Hinting hilft MyPy.',
      emoji: '💡',
      title: 'Type Hinting',
      now: 300,
    });
    assert.equal(
      compileNotesDocumentToMarkdown(titled.notes),
      '# Doku\n\n> 💡 **Type Hinting**\n>\n> Type Hinting hilft MyPy.'
    );
  });
});

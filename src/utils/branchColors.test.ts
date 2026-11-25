import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  CLEAR_COLOR_SENTINEL,
  createDefaultColorPrefs,
  darkenHex,
  DEFAULT_HIGHLIGHT_COLOR,
  DEFAULT_PASTEL_COLORS,
  getDefaultEmojiForColor,
  getLastUsedHighlightColor,
  getNoteHighlightCssVars,
  getQuickFiveColors,
  hexToRgba,
  recordUsedColor,
  recordUsedHighlightColor,
  removeSavedColor,
  resolveNodeBranchColor,
  sanitizeColorPrefs,
} from './branchColors';
import { addNode, createEmptyConversation, updateNode } from './treeOps';

describe('branchColors utilities', () => {
  it('starts with 5 default pastel colors, tracks 5 most recent, supports save vs one-time and delete', () => {
    let prefs = createDefaultColorPrefs();
    assert.equal(prefs.savedColors.length, 5);
    assert.deepEqual(getQuickFiveColors(prefs), DEFAULT_PASTEL_COLORS);

    // Using the 5th default moves it to position 0 of quickFive
    prefs = recordUsedColor(prefs, DEFAULT_PASTEL_COLORS[4], false);
    assert.equal(getQuickFiveColors(prefs)[0], DEFAULT_PASTEL_COLORS[4]);

    // One-time custom color does NOT get added to savedColors
    const oneTimePrefs = recordUsedColor(prefs, '#AAFFCC', false);
    assert.equal(oneTimePrefs.savedColors.includes('#AAFFCC'), false);

    // Saved custom color DOES get added to savedColors and moves to front of quickFive
    prefs = recordUsedColor(prefs, '#AAFFCC', true);
    assert.equal(prefs.savedColors.length, 6);
    assert.equal(prefs.savedColors.includes('#AAFFCC'), true);
    assert.equal(getQuickFiveColors(prefs)[0], '#AAFFCC');
    assert.equal(getQuickFiveColors(prefs).length, 5);

    // Deleting a default color removes it from savedColors and quickFive
    prefs = removeSavedColor(prefs, DEFAULT_PASTEL_COLORS[0]);
    assert.equal(prefs.savedColors.includes(DEFAULT_PASTEL_COLORS[0]), false);
    assert.equal(getQuickFiveColors(prefs).includes(DEFAULT_PASTEL_COLORS[0]), false);
  });

  it('respects subtree vs single-branch color inheritance accurately', () => {
    let conv = createEmptyConversation('Farb-Test');
    const u1 = addNode(conv, { parentId: null, role: 'user', content: 'Root', createdAt: 100 });
    const m1 = addNode(u1.conversation, { parentId: u1.node.id, role: 'model', content: 'Antwort', createdAt: 101 });

    // Branch A (with 2 turns in same linear branch)
    const a1 = addNode(m1.conversation, {
      parentId: m1.node.id,
      role: 'user',
      content: 'Branch A',
      isBranchStart: true,
      createdAt: 200,
    });
    const a2 = addNode(a1.conversation, {
      parentId: a1.node.id,
      role: 'model',
      content: 'Branch A Antwort',
      createdAt: 201,
    });

    // Sub-branch B under Branch A
    const b1 = addNode(a2.conversation, {
      parentId: a2.node.id,
      role: 'user',
      content: 'Sub-Branch B',
      isBranchStart: true,
      createdAt: 300,
    });
    conv = b1.conversation;

    // 1. Color Branch A with scope = 'subtree' -> both A2 and Sub-Branch B inherit it
    conv = updateNode(conv, a1.node.id, {
      branchColor: '#DCFCE7',
      branchColorScope: 'subtree',
    });

    assert.equal(resolveNodeBranchColor(conv, a1.node.id)?.color, '#DCFCE7');
    assert.equal(resolveNodeBranchColor(conv, a2.node.id)?.color, '#DCFCE7');
    const subInherited = resolveNodeBranchColor(conv, b1.node.id);
    assert.equal(subInherited?.color, '#DCFCE7');
    assert.equal(subInherited?.isInherited, true);

    // 2. Switch Branch A to scope = 'branch' ("Nur diese Kachel") -> ONLY A1 is colored, A2 & B1 are NOT!
    conv = updateNode(conv, a1.node.id, {
      branchColorScope: 'branch',
    });

    assert.equal(resolveNodeBranchColor(conv, a1.node.id)?.color, '#DCFCE7');
    assert.equal(resolveNodeBranchColor(conv, a2.node.id), null);
    assert.equal(resolveNodeBranchColor(conv, b1.node.id), null);

    // 3. Re-enable 'subtree' on A1 and add a brand-new sub-tile C1 -> automatically inherits!
    conv = updateNode(conv, a1.node.id, { branchColorScope: 'subtree' });
    const c1 = addNode(conv, {
      parentId: b1.node.id,
      role: 'model',
      content: 'Neu hinzugefügte Sub-Kachel',
      createdAt: 400,
    });
    conv = c1.conversation;
    assert.equal(resolveNodeBranchColor(conv, c1.node.id)?.color, '#DCFCE7');

    // 4. Clearing color on B1 via CLEAR_COLOR_SENTINEL resets back to default
    conv = updateNode(conv, b1.node.id, {
      branchColor: CLEAR_COLOR_SENTINEL,
      branchColorScope: 'subtree',
    });
    assert.equal(resolveNodeBranchColor(conv, b1.node.id), null);
    assert.equal(resolveNodeBranchColor(conv, c1.node.id), null);
  });

  it('sanitizes, reads, and records lastUsedHighlightColor with DEFAULT_HIGHLIGHT_COLOR fallback', () => {
    assert.equal(DEFAULT_HIGHLIGHT_COLOR, '#FEF3C7');

    const defaults = createDefaultColorPrefs();
    assert.equal(defaults.lastUsedHighlightColor, undefined);
    assert.equal(getLastUsedHighlightColor(defaults), DEFAULT_HIGHLIGHT_COLOR);

    const sanitizedValid = sanitizeColorPrefs({
      ...defaults,
      lastUsedHighlightColor: ' #dcfce7 ',
    });
    assert.equal(sanitizedValid.lastUsedHighlightColor, '#DCFCE7');
    assert.equal(getLastUsedHighlightColor(sanitizedValid), '#DCFCE7');

    const sanitizedInvalid = sanitizeColorPrefs({
      ...defaults,
      lastUsedHighlightColor: 'not-a-hex',
    });
    assert.equal(sanitizedInvalid.lastUsedHighlightColor, undefined);
    assert.equal(getLastUsedHighlightColor(sanitizedInvalid), DEFAULT_HIGHLIGHT_COLOR);

    // Direct invalid value on prefs object falls back safely
    assert.equal(
      getLastUsedHighlightColor({ ...defaults, lastUsedHighlightColor: '#123' }),
      DEFAULT_HIGHLIGHT_COLOR
    );

    const updated = recordUsedHighlightColor(defaults, ' #ede9fe ');
    assert.equal(updated.lastUsedHighlightColor, '#EDE9FE');
    assert.equal(getLastUsedHighlightColor(updated), '#EDE9FE');
    // Original prefs remain untouched
    assert.equal(defaults.lastUsedHighlightColor, undefined);
  });

  it('maps default pastel colors to default emojis and falls back to 💡', () => {
    assert.equal(getDefaultEmojiForColor('#FEF3C7'), '💡');
    assert.equal(getDefaultEmojiForColor(' #dbeafe '), '🔖');
    assert.equal(getDefaultEmojiForColor('#dcfce7'), '✅');
    assert.equal(getDefaultEmojiForColor('#FCE7F3'), '⚡');
    assert.equal(getDefaultEmojiForColor('#EDE9FE'), '🎯');
    // Custom valid hex and invalid strings both fall back to 💡
    assert.equal(getDefaultEmojiForColor('#AAFFCC'), '💡');
    assert.equal(getDefaultEmojiForColor('invalid'), '💡');
  });

  it('generates distinct light and dark CSS variables for note highlights', () => {
    const lightVars = getNoteHighlightCssVars('#fef3c7', false);
    assert.deepEqual(lightVars, {
      '--note-hl-bg': hexToRgba('#FEF3C7', 0.55),
      '--note-hl-bg-hover': hexToRgba('#FEF3C7', 0.82),
      '--note-hl-border': darkenHex('#FEF3C7', 0.72),
      '--note-hl-accent': darkenHex('#FEF3C7', 0.48),
      '--note-hl-solid': '#FEF3C7',
    });

    const darkVars = getNoteHighlightCssVars('#fef3c7', true);
    assert.deepEqual(darkVars, {
      '--note-hl-bg': hexToRgba('#FEF3C7', 0.22),
      '--note-hl-bg-hover': hexToRgba('#FEF3C7', 0.34),
      '--note-hl-border': hexToRgba('#FEF3C7', 0.55),
      '--note-hl-accent': '#FEF3C7',
      '--note-hl-solid': '#FEF3C7',
    });
  });
});

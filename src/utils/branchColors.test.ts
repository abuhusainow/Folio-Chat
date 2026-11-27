import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  applyMultiNodeBranchColor,
  applySingleNodeBranchColor,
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

  it('multi-selection coloring colors only selected tiles and never bleeds into unselected siblings or descendants', () => {
    let conv = createEmptyConversation('Multi-Color-Test');
    const r = addNode(conv, { parentId: null, role: 'user', content: 'Root', createdAt: 100 });
    const a = addNode(r.conversation, { parentId: r.node.id, role: 'model', content: 'A', createdAt: 101 });
    const b = addNode(a.conversation, { parentId: a.node.id, role: 'user', content: 'B', createdAt: 102 });
    const c = addNode(b.conversation, { parentId: b.node.id, role: 'model', content: 'C', createdAt: 103 });
    // Unselected child below last selected tile
    const d = addNode(c.conversation, { parentId: c.node.id, role: 'user', content: 'D', createdAt: 104 });
    // Unselected sibling branch off A and sub-branch off B
    const sibA = addNode(d.conversation, { parentId: a.node.id, role: 'user', content: 'SibA', isBranchStart: true, createdAt: 105 });
    const sibB = addNode(sibA.conversation, { parentId: b.node.id, role: 'model', content: 'SibB', isBranchStart: true, createdAt: 106 });
    conv = sibB.conversation;

    const updatedNodes = applyMultiNodeBranchColor(
      conv.nodes,
      [a.node.id, b.node.id, c.node.id],
      '#DBEAFE'
    );
    conv = { ...conv, nodes: updatedNodes };

    // Selected tiles get the color with 'branch' scope
    for (const id of [a.node.id, b.node.id, c.node.id]) {
      assert.equal(conv.nodes[id].branchColor, '#DBEAFE');
      assert.equal(conv.nodes[id].branchColorScope, 'branch');
      assert.equal(resolveNodeBranchColor(conv, id)?.color, '#DBEAFE');
    }

    // Unselected root, sibling branches, and descendant below C stay neutral
    assert.equal(resolveNodeBranchColor(conv, r.node.id), null);
    assert.equal(resolveNodeBranchColor(conv, d.node.id), null);
    assert.equal(resolveNodeBranchColor(conv, sibA.node.id), null);
    assert.equal(resolveNodeBranchColor(conv, sibB.node.id), null);
  });

  it('multi-selection reset under neutral ancestors clears branchColor and branchColorScope to undefined', () => {
    let conv = createEmptyConversation('Multi-Reset-Neutral');
    const r = addNode(conv, { parentId: null, role: 'user', content: 'Root', createdAt: 100 });
    const a = addNode(r.conversation, { parentId: r.node.id, role: 'model', content: 'A', createdAt: 101 });
    const b = addNode(a.conversation, { parentId: a.node.id, role: 'user', content: 'B', createdAt: 102 });
    conv = b.conversation;

    // Color A as subtree and B as branch
    conv = {
      ...conv,
      nodes: applySingleNodeBranchColor(conv.nodes, a.node.id, '#DCFCE7', 'subtree'),
    };
    conv = {
      ...conv,
      nodes: applySingleNodeBranchColor(conv.nodes, b.node.id, '#FEF3C7', 'branch'),
    };

    // Reset both A and B together (neither has an unselected colored ancestor)
    conv = {
      ...conv,
      nodes: applyMultiNodeBranchColor(conv.nodes, [a.node.id, b.node.id], null),
    };

    assert.equal(conv.nodes[a.node.id].branchColor, undefined);
    assert.equal(conv.nodes[a.node.id].branchColorScope, undefined);
    assert.equal(conv.nodes[b.node.id].branchColor, undefined);
    assert.equal(conv.nodes[b.node.id].branchColorScope, undefined);
    assert.equal(resolveNodeBranchColor(conv, a.node.id), null);
    assert.equal(resolveNodeBranchColor(conv, b.node.id), null);
  });

  it('multi-selection reset under a subtree-colored unselected ancestor neutralizes only selected tiles while unselected descendants still inherit', () => {
    let conv = createEmptyConversation('Multi-Reset-Inherited');
    const ancestor = addNode(conv, { parentId: null, role: 'user', content: 'Ancestor', createdAt: 100 });
    const n1 = addNode(ancestor.conversation, { parentId: ancestor.node.id, role: 'model', content: 'N1', createdAt: 101 });
    const n2 = addNode(n1.conversation, { parentId: n1.node.id, role: 'user', content: 'N2', createdAt: 102 });
    const child = addNode(n2.conversation, { parentId: n2.node.id, role: 'model', content: 'Child', createdAt: 103 });
    conv = child.conversation;

    // Ancestor has subtree color; N1 has its own override
    conv = {
      ...conv,
      nodes: applySingleNodeBranchColor(conv.nodes, ancestor.node.id, '#DCFCE7', 'subtree'),
    };
    conv = {
      ...conv,
      nodes: applySingleNodeBranchColor(conv.nodes, n1.node.id, '#FCE7F3', 'branch'),
    };

    // Reset N1 and N2 together
    conv = {
      ...conv,
      nodes: applyMultiNodeBranchColor(conv.nodes, [n1.node.id, n2.node.id], null),
    };

    // Selected nodes get CLEAR_COLOR_SENTINEL with 'branch' scope and resolve to null
    for (const id of [n1.node.id, n2.node.id]) {
      assert.equal(conv.nodes[id].branchColor, CLEAR_COLOR_SENTINEL);
      assert.equal(conv.nodes[id].branchColorScope, 'branch');
      assert.equal(resolveNodeBranchColor(conv, id), null);
    }

    // Unselected descendant below N2 STILL inherits Ancestor's subtree color!
    const childResolved = resolveNodeBranchColor(conv, child.node.id);
    assert.equal(childResolved?.color, '#DCFCE7');
    assert.equal(childResolved?.isInherited, true);
    assert.equal(childResolved?.sourceNodeId, ancestor.node.id);
  });

  it('single-tile branch override under a subtree-colored parent overrides only that tile without affecting children', () => {
    let conv = createEmptyConversation('Single-Override');
    const parent = addNode(conv, { parentId: null, role: 'user', content: 'Parent', createdAt: 100 });
    const mid = addNode(parent.conversation, { parentId: parent.node.id, role: 'model', content: 'Mid', createdAt: 101 });
    const child = addNode(mid.conversation, { parentId: mid.node.id, role: 'user', content: 'Child', createdAt: 102 });
    conv = child.conversation;

    conv = {
      ...conv,
      nodes: applySingleNodeBranchColor(conv.nodes, parent.node.id, '#DBEAFE', 'subtree'),
    };
    conv = {
      ...conv,
      nodes: applySingleNodeBranchColor(conv.nodes, mid.node.id, '#FEF3C7', 'branch'),
    };

    assert.equal(resolveNodeBranchColor(conv, parent.node.id)?.color, '#DBEAFE');
    assert.equal(resolveNodeBranchColor(conv, mid.node.id)?.color, '#FEF3C7');
    assert.equal(resolveNodeBranchColor(conv, mid.node.id)?.isInherited, false);
    // Child still inherits Parent's subtree color
    const childResolved = resolveNodeBranchColor(conv, child.node.id);
    assert.equal(childResolved?.color, '#DBEAFE');
    assert.equal(childResolved?.isInherited, true);
  });

  it('single-tile clear under a subtree-colored parent resets immediately on 1st click while children still inherit', () => {
    let conv = createEmptyConversation('Single-Clear-Inherited');
    const parent = addNode(conv, { parentId: null, role: 'user', content: 'Parent', createdAt: 100 });
    const mid = addNode(parent.conversation, { parentId: parent.node.id, role: 'model', content: 'Mid', createdAt: 101 });
    const child = addNode(mid.conversation, { parentId: mid.node.id, role: 'user', content: 'Child', createdAt: 102 });
    conv = child.conversation;

    // Parent has subtree color; Mid has its own explicit color override
    conv = {
      ...conv,
      nodes: applySingleNodeBranchColor(conv.nodes, parent.node.id, '#DBEAFE', 'subtree'),
    };
    conv = {
      ...conv,
      nodes: applySingleNodeBranchColor(conv.nodes, mid.node.id, '#FCE7F3', 'branch'),
    };
    assert.equal(resolveNodeBranchColor(conv, mid.node.id)?.color, '#FCE7F3');

    // 1st click clear on Mid with 'branch' scope -> must immediately resolve to null while Child still inherits Parent!
    conv = {
      ...conv,
      nodes: applySingleNodeBranchColor(conv.nodes, mid.node.id, null, 'branch'),
    };
    assert.equal(conv.nodes[mid.node.id].branchColor, CLEAR_COLOR_SENTINEL);
    assert.equal(conv.nodes[mid.node.id].branchColorScope, 'branch');
    assert.equal(resolveNodeBranchColor(conv, mid.node.id), null);

    // Child still inherits Parent's subtree color
    const childResolved = resolveNodeBranchColor(conv, child.node.id);
    assert.equal(childResolved?.color, '#DBEAFE');
    assert.equal(childResolved?.isInherited, true);

    // Re-applying subtree color on Parent overwrites older descendant overrides with the latest color
    conv = {
      ...conv,
      nodes: applySingleNodeBranchColor(conv.nodes, parent.node.id, '#DCFCE7', 'subtree'),
    };
    assert.equal(resolveNodeBranchColor(conv, parent.node.id)?.color, '#DCFCE7');
    assert.equal(resolveNodeBranchColor(conv, mid.node.id)?.color, '#DCFCE7');
    assert.equal(resolveNodeBranchColor(conv, child.node.id)?.color, '#DCFCE7');

    // Clearing Mid with 'subtree' scope neutralizes Mid AND Child while Parent keeps its color
    conv = {
      ...conv,
      nodes: applySingleNodeBranchColor(conv.nodes, mid.node.id, null, 'subtree'),
    };
    assert.equal(resolveNodeBranchColor(conv, parent.node.id)?.color, '#DCFCE7');
    assert.equal(resolveNodeBranchColor(conv, mid.node.id), null);
    assert.equal(resolveNodeBranchColor(conv, child.node.id), null);

    // Clearing Parent with 'subtree' scope clears Parent and all descendants completely
    conv = {
      ...conv,
      nodes: applySingleNodeBranchColor(conv.nodes, parent.node.id, null, 'subtree'),
    };
    assert.equal(conv.nodes[parent.node.id].branchColor, undefined);
    assert.equal(conv.nodes[parent.node.id].branchColorScope, undefined);
    assert.equal(resolveNodeBranchColor(conv, parent.node.id), null);
    assert.equal(resolveNodeBranchColor(conv, mid.node.id), null);
    assert.equal(resolveNodeBranchColor(conv, child.node.id), null);
  });

  it('pairedHiddenUserId keeps hidden user node in sync without bleeding into sibling model branches', () => {
    let conv = createEmptyConversation('Hidden-User-Pair');
    const u0 = addNode(conv, { parentId: null, role: 'user', content: 'U0', createdAt: 100 });
    const m0 = addNode(u0.conversation, { parentId: u0.node.id, role: 'model', content: 'M0', createdAt: 101 });
    const u1 = addNode(m0.conversation, { parentId: m0.node.id, role: 'user', content: 'U1', createdAt: 102 });
    const m1 = addNode(u1.conversation, { parentId: u1.node.id, role: 'model', content: 'M1', createdAt: 103 });
    const m1Sib = addNode(m1.conversation, { parentId: u1.node.id, role: 'model', content: 'M1-Sibling', isBranchStart: true, createdAt: 104 });
    const u2 = addNode(m1Sib.conversation, { parentId: m1.node.id, role: 'user', content: 'U2', createdAt: 105 });
    const m2 = addNode(u2.conversation, { parentId: u2.node.id, role: 'model', content: 'M2', createdAt: 106 });
    conv = m2.conversation;

    // 1. Subtree color on M1 with pairedHiddenUserId = U1
    conv = {
      ...conv,
      nodes: applySingleNodeBranchColor(conv.nodes, m1.node.id, '#EDE9FE', 'subtree', u1.node.id),
    };
    assert.equal(conv.nodes[m1.node.id].branchColor, '#EDE9FE');
    assert.equal(conv.nodes[m1.node.id].branchColorScope, 'subtree');
    assert.equal(conv.nodes[u1.node.id].branchColor, '#EDE9FE');
    assert.equal(conv.nodes[u1.node.id].branchColorScope, 'branch');
    assert.equal(resolveNodeBranchColor(conv, u1.node.id)?.color, '#EDE9FE');
    assert.equal(resolveNodeBranchColor(conv, m1.node.id)?.color, '#EDE9FE');
    // Descendant of M1 inherits M1's subtree color
    assert.equal(resolveNodeBranchColor(conv, m2.node.id)?.color, '#EDE9FE');
    // Sibling model branch under shared U1 is NOT colored!
    assert.equal(resolveNodeBranchColor(conv, m1Sib.node.id), null);

    // 2. Branch-only color on M1 under a subtree-colored M0
    conv = {
      ...conv,
      nodes: applySingleNodeBranchColor(conv.nodes, m0.node.id, '#DBEAFE', 'subtree'),
    };
    conv = {
      ...conv,
      nodes: applySingleNodeBranchColor(conv.nodes, m1.node.id, '#FEF3C7', 'branch', u1.node.id),
    };
    assert.equal(resolveNodeBranchColor(conv, u1.node.id)?.color, '#FEF3C7');
    assert.equal(resolveNodeBranchColor(conv, m1.node.id)?.color, '#FEF3C7');
    // Sibling M1Sib and descendant M2 still inherit M0's subtree color
    assert.equal(resolveNodeBranchColor(conv, m1Sib.node.id)?.color, '#DBEAFE');
    assert.equal(resolveNodeBranchColor(conv, m2.node.id)?.color, '#DBEAFE');

    // 3. Clearing M1 with pairedHiddenUserId = U1 under subtree-colored M0
    conv = {
      ...conv,
      nodes: applySingleNodeBranchColor(conv.nodes, m1.node.id, null, 'branch', u1.node.id),
    };
    assert.equal(conv.nodes[m1.node.id].branchColor, CLEAR_COLOR_SENTINEL);
    assert.equal(conv.nodes[m1.node.id].branchColorScope, 'branch');
    assert.equal(conv.nodes[u1.node.id].branchColor, CLEAR_COLOR_SENTINEL);
    assert.equal(conv.nodes[u1.node.id].branchColorScope, 'branch');
    assert.equal(resolveNodeBranchColor(conv, m1.node.id), null);
    assert.equal(resolveNodeBranchColor(conv, u1.node.id), null);
    // Sibling M1Sib and descendant M2 STILL inherit M0's subtree color!
    assert.equal(resolveNodeBranchColor(conv, m1Sib.node.id)?.color, '#DBEAFE');
    assert.equal(resolveNodeBranchColor(conv, m2.node.id)?.color, '#DBEAFE');
  });

  it('sanitizes corrupt/duplicate color prefs and handles missing/cyclic nodes safely', () => {
    const fromNull = sanitizeColorPrefs(null);
    assert.deepEqual(fromNull.savedColors, DEFAULT_PASTEL_COLORS);

    const fromCorrupt = sanitizeColorPrefs({
      savedColors: ['#dcfce7', '#DCFCE7', 'not-hex', '#123', 42],
      recentColors: ['#dcfce7', 'bad'],
      lastUsedHighlightColor: '#BAD',
    });
    assert.deepEqual(fromCorrupt.savedColors, ['#DCFCE7']);
    assert.deepEqual(fromCorrupt.recentColors, ['#DCFCE7']);
    assert.equal(fromCorrupt.lastUsedHighlightColor, undefined);

    const conv = createEmptyConversation('Cyclic Color');
    const cyclicConv = {
      ...conv,
      nodes: {
        a: { id: 'a', parentId: 'b', role: 'user' as const, content: 'A', createdAt: 1 },
        b: { id: 'b', parentId: 'a', role: 'model' as const, content: 'B', createdAt: 2 },
      },
    };
    assert.equal(resolveNodeBranchColor(cyclicConv, 'missing'), null);
    assert.equal(resolveNodeBranchColor(cyclicConv, 'a'), null);
  });
});

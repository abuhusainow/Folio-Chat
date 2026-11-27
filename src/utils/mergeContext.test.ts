import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildMergedBranchContext,
  countVisibleSelectedTiles,
  getBranchTotalTokens,
  getHierarchicalRangeNodeIds,
  getNodeTokenCount,
  getRangeFromNearestSelectedAncestor,
  getTileProvenance,
  resolveMergeEndpoints,
} from './mergeContext';
import { computeTreeLayout } from './treeLayout';
import { addNode, createEmptyConversation, getOutgoingBranchChildren } from './treeOps';

describe('mergeContext & token tracking', () => {
  it('tracks per-tile and per-branch token counts accurately', () => {
    let conv = createEmptyConversation('Tokens');
    const u1 = addNode(conv, { parentId: null, role: 'user', content: 'Hallo Welt 1234', createdAt: 100 });
    const m1 = addNode(u1.conversation, {
      parentId: u1.node.id,
      role: 'model',
      content: 'Dies ist eine etwas längere Antwort mit genauem Inhalt.',
      createdAt: 101,
    });
    conv = m1.conversation;

    const uTokens = getNodeTokenCount(u1.node);
    const mTokens = getNodeTokenCount(m1.node);
    assert.ok(uTokens > 0);
    assert.ok(mTokens > uTokens);
    assert.equal(getBranchTotalTokens(conv, u1.node.id), uTokens + mTokens);
  });

  it('selects hierarchical ranges across nested sub-branches (Chat B -> Chat B.2.C3) and finds convergence endpoints', () => {
    let conv = createEmptyConversation('Multi-Branch');
    const a1 = addNode(conv, { parentId: null, role: 'user', content: 'Root A', createdAt: 100 });
    const a2 = addNode(a1.conversation, { parentId: a1.node.id, role: 'model', content: 'Antwort A', createdAt: 101 });

    // Branch B
    const b1 = addNode(a2.conversation, { parentId: a2.node.id, role: 'user', content: 'Chat B', isBranchStart: true, createdAt: 200 });
    const b2 = addNode(b1.conversation, { parentId: b1.node.id, role: 'model', content: 'Chat B.2', createdAt: 201 });

    // Sub-branch C under B.2
    const c1 = addNode(b2.conversation, { parentId: b2.node.id, role: 'user', content: 'C1', isBranchStart: true, createdAt: 300 });
    const c2 = addNode(c1.conversation, { parentId: c1.node.id, role: 'model', content: 'C2', createdAt: 301 });
    const c3 = addNode(c2.conversation, { parentId: c2.node.id, role: 'user', content: 'C3', isBranchStart: false, createdAt: 302 });

    // Sibling Branch D under A2
    const d1 = addNode(c3.conversation, { parentId: a2.node.id, role: 'user', content: 'Chat D', isBranchStart: true, createdAt: 400 });
    conv = d1.conversation;

    // Range from Chat B (b1) down to C3 spans b1 -> b2 -> c1 -> c2 -> c3!
    const range = getHierarchicalRangeNodeIds(conv, b1.node.id, c3.node.id);
    assert.deepEqual(range, [b1.node.id, b2.node.id, c1.node.id, c2.node.id, c3.node.id]);

    // Combining that range (b1 -> b2 -> c1 -> c2 -> c3) + sibling Chat D [d1]
    // keeps ONLY the deepest selected leaves with no selected descendants: [c3, d1]!
    const allSelected = [...(range ?? []), d1.node.id];
    const endpoints = resolveMergeEndpoints(conv, allSelected);
    assert.deepEqual(endpoints, [c3.node.id, d1.node.id]);

    // Adding a merged node with mergeParentIds = [c3, d1] and mergeSourceNodeIds = allSelected
    // produces 2 clean convergence edges in 2D layout + full clickable links & provenance on all selected tiles!
    const mergedStep = addNode(conv, {
      parentId: d1.node.id,
      role: 'user',
      content: 'Fasse B, C3 und D zusammen',
      isBranchStart: true,
      mergeParentIds: endpoints,
      mergeSourceNodeIds: allSelected,
      createdAt: 500,
    });
    const layout = computeTreeLayout(mergedStep.conversation, 'vertical');
    const mergeEdges = layout.edges.filter((e) => e.targetId === mergedStep.node.id);
    assert.equal(mergeEdges.length, 2);
    assert.ok(mergeEdges.every((e) => e.isMergeEdge === true));

    // Shift+Click on a second branch leaf automatically finds the nearest already-selected ancestor!
    const d2 = addNode(conv, { parentId: d1.node.id, role: 'model', content: 'Chat D.2', createdAt: 401 });
    const d3 = addNode(d2.conversation, { parentId: d2.node.id, role: 'user', content: 'Chat D.3', createdAt: 402 });
    const alreadySelected = new Set([a1.node.id, a2.node.id, b1.node.id, b2.node.id]);
    const secondBranchRange = getRangeFromNearestSelectedAncestor(
      d3.conversation,
      d3.node.id,
      alreadySelected
    );
    assert.deepEqual(secondBranchRange, [a2.node.id, d1.node.id, d2.node.id, d3.node.id]);

    // Provenance on merged node returns ALL exact selected source tiles
    const mergedProv = getTileProvenance(mergedStep.conversation, mergedStep.node.id);
    assert.ok(mergedProv);
    assert.equal(mergedProv.isMergedBranch, true);
    assert.equal(mergedProv.sourceNodeIds.size, allSelected.length);
    for (const id of allSelected) {
      assert.ok(mergedProv.sourceNodeIds.has(id));
    }

    // Outgoing provenance on a source tile (d1) knows it leads to mergedStep.node.id!
    const sourceProv = getTileProvenance(mergedStep.conversation, d1.node.id);
    assert.ok(sourceProv);
    assert.ok(sourceProv.outgoingNodeIds.has(mergedStep.node.id));

    // EVERY selected source tile (even non-parentId ones like b1, b2, c2, c3) lists the merged branch
    // in getOutgoingBranchChildren so clickable branch pills appear in Flow, Split, and Spalten!
    for (const srcId of allSelected) {
      const outgoing = getOutgoingBranchChildren(mergedStep.conversation, srcId);
      assert.ok(
        outgoing.some((n) => n.id === mergedStep.node.id),
        `Expected merged branch to appear as clickable outgoing branch on source tile ${srcId}`
      );
    }
  });

  it('auto-summarizes per branch when selected tiles exceed 50% of context window', () => {
    let conv = createEmptyConversation('Großer Kontext');
    const u1 = addNode(conv, { parentId: null, role: 'user', content: 'A'.repeat(4000), createdAt: 100 });
    const m1 = addNode(u1.conversation, { parentId: u1.node.id, role: 'model', content: 'B'.repeat(4000), createdAt: 101 });
    conv = m1.conversation;

    // With a small test window of 2000 tokens (50% = 1000), 8000 chars = ~2000 tokens -> exceeds 50%!
    const res = buildMergedBranchContext(conv, [u1.node.id, m1.node.id], 'Was ist das Fazit?', {
      includeSummary: true,
      contextWindowMaxTokens: 2000,
    });

    assert.equal(res.exceedsHalfContext, true);
    assert.match(res.promptText, /automatisch zusammengefasste Zweig-Summaries/);
    assert.match(res.promptText, /Was ist das Fazit\?/);

    // Clean branch with no summary produces prompt only
    const clean = buildMergedBranchContext(conv, [u1.node.id, m1.node.id], 'Frische Frage', {
      includeSummary: false,
      contextWindowMaxTokens: 2000,
    });
    assert.equal(clean.promptText, 'Frische Frage');

    // When < 50% of context window, sends FULL uncut chat content (no summaries!)
    const full = buildMergedBranchContext(conv, [u1.node.id, m1.node.id], 'Vergleiche alles', {
      includeSummary: true,
      contextWindowMaxTokens: 128_000,
    });
    assert.equal(full.exceedsHalfContext, false);
    assert.equal(full.forceSummaryAll, false);
    assert.match(full.promptText, /vollständiger zusammengeführter Chat-Verlauf/);
    assert.match(full.promptText, /< 50% Kontextfenster/);
    assert.ok(full.promptText.includes('A'.repeat(4000)));
    assert.ok(full.promptText.includes('B'.repeat(4000)));
  });

  it('enforces >= 50% auto-summary at the exact 50% boundary without flip-flop and overrides entryModes', () => {
    let conv = createEmptyConversation('Exact 50%');
    // 2000 chars = 500 tokens each -> 1000 raw tokens total
    const u1 = addNode(conv, { parentId: null, role: 'user', content: 'U'.repeat(2000), createdAt: 100 });
    const m1 = addNode(u1.conversation, { parentId: u1.node.id, role: 'model', content: 'M'.repeat(2000), createdAt: 101 });
    conv = m1.conversation;

    const branchEntryId = `branch:${u1.node.id}`;
    // Exact 50%: rawTotalTokens (1000) * 2 === maxWindow (2000)
    const atHalf = buildMergedBranchContext(conv, [u1.node.id, m1.node.id], 'Frage bei 50%', {
      contextWindowMaxTokens: 2000,
      entryModes: { [branchEntryId]: 'full' },
    });

    assert.equal(atHalf.rawTotalTokens, 1000);
    assert.equal(atHalf.rawContextUsagePercent, 50);
    assert.equal(atHalf.forceSummaryAll, true);
    assert.equal(atHalf.exceedsHalfContext, true);
    assert.equal(atHalf.entries.length, 1);
    assert.equal(atHalf.entries[0].effectiveMode, 'summary');
    assert.ok(atHalf.effectiveTotalTokens < atHalf.rawTotalTokens);
    assert.ok(atHalf.effectiveContextUsagePercent < 50);
    assert.match(atHalf.contextBody, /≥ 50% Kontextfenster/);

    // Just below 50%: rawTotalTokens (1000) * 2 < maxWindow (2001)
    const belowHalf = buildMergedBranchContext(conv, [u1.node.id, m1.node.id], 'Frage unter 50%', {
      contextWindowMaxTokens: 2001,
      entryModes: { [branchEntryId]: 'full' },
    });

    assert.equal(belowHalf.forceSummaryAll, false);
    assert.equal(belowHalf.exceedsHalfContext, false);
    assert.equal(belowHalf.entries[0].effectiveMode, 'full');
    assert.equal(belowHalf.effectiveTotalTokens, belowHalf.rawTotalTokens);
    assert.ok(belowHalf.contextBody.includes('U'.repeat(2000)));
  });

  it('supports mixed full + summary entries in a single merge below 50%', () => {
    let conv = createEmptyConversation('Mixed Mode');
    const a1 = addNode(conv, { parentId: null, role: 'user', content: 'Alpha '.repeat(250), createdAt: 100 });
    const a2 = addNode(a1.conversation, { parentId: a1.node.id, role: 'model', content: 'AntwortA '.repeat(250), createdAt: 101 });
    const b1 = addNode(a2.conversation, { parentId: a2.node.id, role: 'user', content: 'Beta '.repeat(250), isBranchStart: true, createdAt: 200 });
    const b2 = addNode(b1.conversation, { parentId: b1.node.id, role: 'model', content: 'AntwortB '.repeat(250), createdAt: 201 });
    conv = b2.conversation;

    const entryA = `branch:${a1.node.id}`;
    const entryB = `branch:${b1.node.id}`;

    const res = buildMergedBranchContext(
      conv,
      [a1.node.id, a2.node.id, b1.node.id, b2.node.id],
      'Vergleiche Alpha und Beta',
      {
        contextWindowMaxTokens: 128_000,
        entryModes: {
          [entryA]: 'full',
          [entryB]: 'summary',
        },
      }
    );

    assert.equal(res.forceSummaryAll, false);
    assert.equal(res.entries.length, 2);
    assert.equal(res.entries[0].entryId, entryA);
    assert.equal(res.entries[0].effectiveMode, 'full');
    assert.equal(res.entries[1].entryId, entryB);
    assert.equal(res.entries[1].effectiveMode, 'summary');
    assert.ok(res.effectiveTotalTokens < res.rawTotalTokens);

    // Full entry contains full transcript; summary entry is compressed
    assert.ok(res.contextBody.includes('Alpha '.repeat(250).trim()));
    assert.ok(!res.contextBody.includes('AntwortB '.repeat(250).trim()));
    assert.match(res.contextBody, /### Zweig \(Gesamter Chat\):/);
    assert.match(res.contextBody, /### Zweig-Summary:/);
    assert.match(res.contextBody, /gemischter Kontext/);
  });

  it('classifies whole branches vs single tiles accurately for showUserTiles true and false', () => {
    let conv = createEmptyConversation('Branch vs Tile');
    const u1 = addNode(conv, { parentId: null, role: 'user', content: 'Frage 1', createdAt: 100 });
    const m1 = addNode(u1.conversation, { parentId: u1.node.id, role: 'model', content: 'Antwort 1', createdAt: 101 });
    const u2 = addNode(m1.conversation, { parentId: m1.node.id, role: 'user', content: 'Frage 2', createdAt: 102 });
    const m2 = addNode(u2.conversation, { parentId: u2.node.id, role: 'model', content: 'Antwort 2', createdAt: 103 });
    conv = m2.conversation;

    // 1) Whole branch selected -> kind: 'branch'
    const whole = buildMergedBranchContext(conv, [u1.node.id, m1.node.id, u2.node.id, m2.node.id], 'Q', {
      showUserTiles: false,
    });
    assert.equal(whole.entries.length, 1);
    assert.equal(whole.entries[0].kind, 'branch');
    assert.equal(whole.entries[0].entryId, `branch:${u1.node.id}`);
    assert.equal(whole.entries[0].displayTileCount, 2);
    assert.equal(whole.entries[0].messageCount, 4);

    // 2) Single model tile selected with showUserTiles: true -> kind: 'tile'
    const singleShowUsers = buildMergedBranchContext(conv, [m1.node.id], 'Q', {
      showUserTiles: true,
    });
    assert.equal(singleShowUsers.entries.length, 1);
    assert.equal(singleShowUsers.entries[0].kind, 'tile');
    assert.equal(singleShowUsers.entries[0].entryId, `tile:${m1.node.id}`);
    assert.equal(singleShowUsers.entries[0].displayTileCount, 1);
    assert.deepEqual(singleShowUsers.entries[0].nodeIds, [m1.node.id]);

    // 3) Single model tile + hidden parent user selected with showUserTiles: false
    //    -> 1 'tile' entry with displayTileCount: 1 (not 'branch' in a 2-turn branch, and not 2 tiles!)
    const singleHiddenUser = buildMergedBranchContext(conv, [u1.node.id, m1.node.id], 'Q', {
      showUserTiles: false,
    });
    assert.equal(singleHiddenUser.entries.length, 1);
    assert.equal(singleHiddenUser.entries[0].kind, 'tile');
    assert.equal(singleHiddenUser.entries[0].entryId, `tile:${m1.node.id}`);
    assert.equal(singleHiddenUser.entries[0].displayTileCount, 1);
    assert.equal(singleHiddenUser.entries[0].messageCount, 2);
    assert.deepEqual(singleHiddenUser.entries[0].nodeIds, [u1.node.id, m1.node.id]);

    // 4) Two separate tiles in a 4-tile branch (showUserTiles: true) -> 2 'tile' entries with independent entryIds
    const twoTiles = buildMergedBranchContext(conv, [m1.node.id, m2.node.id], 'Q', {
      showUserTiles: true,
    });
    assert.equal(twoTiles.entries.length, 2);
    assert.equal(twoTiles.entries[0].kind, 'tile');
    assert.equal(twoTiles.entries[1].kind, 'tile');
    assert.equal(twoTiles.entries[0].entryId, `tile:${m1.node.id}`);
    assert.equal(twoTiles.entries[1].entryId, `tile:${m2.node.id}`);
    assert.notEqual(twoTiles.entries[0].entryId, twoTiles.entries[1].entryId);
  });

  it('counts visible selected tiles accurately with showUserTiles true vs false', () => {
    let conv = createEmptyConversation('Visible Count');
    const u1 = addNode(conv, { parentId: null, role: 'user', content: 'Q1', createdAt: 100 });
    const m1 = addNode(u1.conversation, { parentId: u1.node.id, role: 'model', content: 'A1', createdAt: 101 });
    const u2 = addNode(m1.conversation, { parentId: m1.node.id, role: 'user', content: 'Q2', createdAt: 102 });
    const m2 = addNode(u2.conversation, { parentId: u2.node.id, role: 'model', content: 'A2', createdAt: 103 });
    conv = m2.conversation;

    assert.equal(countVisibleSelectedTiles(conv, [u1.node.id, m1.node.id], true), 2);
    assert.equal(countVisibleSelectedTiles(conv, [u1.node.id, m1.node.id], false), 1);
    assert.equal(countVisibleSelectedTiles(conv, [u1.node.id, m1.node.id, u2.node.id, m2.node.id], false), 2);
    assert.equal(countVisibleSelectedTiles(conv, [u1.node.id, m1.node.id, m2.node.id], false), 2);
    assert.equal(countVisibleSelectedTiles(conv, [], false), 0);
  });

  it('falls back to text estimation when cached tokenCount is 0 on non-empty content', () => {
    let conv = createEmptyConversation('Zero TokenCount');
    const nonEmpty = addNode(conv, {
      parentId: null,
      role: 'model',
      content: 'Dies ist eine echte Antwort mit Inhalt.',
      createdAt: 100,
    });
    const nodeWithZero = { ...nonEmpty.node, tokenCount: 0 };
    assert.ok(getNodeTokenCount(nodeWithZero) > 0);

    const emptyNode = { ...nonEmpty.node, content: '   ', tokenCount: 0 };
    assert.equal(getNodeTokenCount(emptyNode), 0);
  });

  it('exposes contextBody without the user question while promptText includes it', () => {
    let conv = createEmptyConversation('ContextBody');
    const u1 = addNode(conv, { parentId: null, role: 'user', content: 'Basis-Info', createdAt: 100 });
    const m1 = addNode(u1.conversation, { parentId: u1.node.id, role: 'model', content: 'Basis-Antwort', createdAt: 101 });
    conv = m1.conversation;

    const question = 'Meine einzigartige Abschlussfrage 98765';
    const res = buildMergedBranchContext(conv, [u1.node.id, m1.node.id], question);

    assert.ok(res.contextBody.length > 0);
    assert.ok(!res.contextBody.includes(question));
    assert.ok(res.promptText.includes(res.contextBody));
    assert.ok(res.promptText.endsWith(question));

    const clean = buildMergedBranchContext(conv, [u1.node.id, m1.node.id], question, {
      includeSummary: false,
    });
    assert.equal(clean.contextBody, '');
    assert.equal(clean.promptText, question);
  });

  it('guarantees zero overlapping tiles in 2D layout even with multiple merge nodes at the same depth', () => {
    let conv = createEmptyConversation('Overlap Check');
    const r1 = addNode(conv, { parentId: null, role: 'user', content: 'Root', createdAt: 100 });
    const r2 = addNode(r1.conversation, { parentId: r1.node.id, role: 'model', content: 'Root M', createdAt: 101 });
    const b1 = addNode(r2.conversation, { parentId: r2.node.id, role: 'user', content: 'B1', isBranchStart: true, createdAt: 200 });
    const b2 = addNode(b1.conversation, { parentId: b1.node.id, role: 'model', content: 'B1 M', createdAt: 201 });
    const c1 = addNode(b2.conversation, { parentId: r2.node.id, role: 'user', content: 'C1', isBranchStart: true, createdAt: 210 });
    const c2 = addNode(c1.conversation, { parentId: c1.node.id, role: 'model', content: 'C1 M', createdAt: 211 });

    // Create TWO merge nodes from the same parents (exact overlap scenario)
    const m1 = addNode(c2.conversation, {
      parentId: b2.node.id,
      role: 'user',
      content: 'Merge 1',
      isBranchStart: true,
      mergeParentIds: [b2.node.id, c2.node.id],
      createdAt: 300,
    });
    const m2 = addNode(m1.conversation, {
      parentId: c2.node.id,
      role: 'user',
      content: 'Merge 2',
      isBranchStart: true,
      mergeParentIds: [b2.node.id, c2.node.id],
      createdAt: 310,
    });

    const layout = computeTreeLayout(m2.conversation, 'vertical');
    for (let i = 0; i < layout.nodes.length; i++) {
      for (let j = i + 1; j < layout.nodes.length; j++) {
        const a = layout.nodes[i];
        const b = layout.nodes[j];
        const overlapsX = a.x < b.x + b.width && a.x + a.width > b.x;
        const overlapsY = a.y < b.y + b.height && a.y + a.height > b.y;
        assert.equal(overlapsX && overlapsY, false, `Tiles ${a.node.id} and ${b.node.id} overlapped!`);
      }
    }
  });

  it('handles empty selections, unknown nodes in provenance, and no-selected-ancestor ranges gracefully', () => {
    let conv = createEmptyConversation('Empty Edge');
    const u1 = addNode(conv, { id: 'u1', parentId: null, role: 'user', content: 'Root', createdAt: 100 });
    const m1 = addNode(u1.conversation, { id: 'm1', parentId: 'u1', role: 'model', content: 'Reply', createdAt: 101 });
    conv = m1.conversation;

    const emptyRes = buildMergedBranchContext(conv, [], 'Frage');
    assert.equal(emptyRes.entries.length, 0);
    assert.equal(emptyRes.rawTotalTokens, 0);
    assert.equal(emptyRes.effectiveTotalTokens, 0);

    assert.equal(getTileProvenance(conv, 'missing_node'), null);
    assert.equal(getRangeFromNearestSelectedAncestor(conv, 'm1', new Set()), null);
  });
});

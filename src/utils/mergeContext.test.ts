import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildMergedBranchContext,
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

    // When <= 50% of context window, sends FULL uncut chat content (no summaries!)
    const full = buildMergedBranchContext(conv, [u1.node.id, m1.node.id], 'Vergleiche alles', {
      includeSummary: true,
      contextWindowMaxTokens: 128_000,
    });
    assert.equal(full.exceedsHalfContext, false);
    assert.match(full.promptText, /vollständiger zusammengeführter Chat-Verlauf/);
    assert.ok(full.promptText.includes('A'.repeat(4000)));
    assert.ok(full.promptText.includes('B'.repeat(4000)));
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
});

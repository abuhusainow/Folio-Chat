import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildBranchOutline,
  computeEntryPointsLayout,
  searchConversationNodes,
  type BranchEntry,
} from './branchOutline';
import { addNode, createEmptyConversation, updateNode } from './treeOps';

describe('branchOutline & fuzzy search', () => {
  it('builds indented branch entry points (only branch starts, never intermediate turns)', () => {
    let conv = createEmptyConversation('Mechatronik');
    const u1 = addNode(conv, { parentId: null, role: 'user', content: 'Was ist Mechatronik?', createdAt: 100 });
    const m1 = addNode(u1.conversation, { parentId: u1.node.id, role: 'model', content: 'Schnittstelle aus Mechanik und Elektronik.', createdAt: 101 });
    const u2 = addNode(m1.conversation, { parentId: m1.node.id, role: 'user', content: 'Erkläre Regelungstechnik', isBranchStart: false, createdAt: 102 });
    const m2 = addNode(u2.conversation, { parentId: u2.node.id, role: 'model', content: 'PID-Regler halten Systeme stabil.', createdAt: 103 });

    // Depth 1 branch: Robotik
    const b1u = addNode(m2.conversation, {
      parentId: m1.node.id,
      role: 'user',
      content: 'Erzähle mehr über Cobots',
      branchLabel: 'Robotik & Cobots',
      isBranchStart: true,
      createdAt: 200,
    });
    const b1m = addNode(b1u.conversation, {
      parentId: b1u.node.id,
      role: 'model',
      content: 'Kollaborative Roboter nutzen Drehmomentsensoren.',
      createdAt: 201,
    });

    // Depth 2 sub-branch under Robotik: Sensorik
    const b2u = addNode(b1m.conversation, {
      parentId: b1m.node.id,
      role: 'user',
      content: 'Wie funktionieren Dehnungsmessstreifen?',
      isBranchStart: true,
      createdAt: 300,
    });
    conv = b2u.conversation;

    const outline = buildBranchOutline(conv);
    // 3 branch entries total (Hauptchat, Robotik, Dehnungsmessstreifen), NOT 7 individual messages!
    assert.equal(outline.length, 3);
    assert.equal(outline[0].depth, 0);
    assert.equal(outline[0].messageCount, 4);
    assert.equal(outline[1].depth, 1);
    assert.equal(outline[1].title, 'Robotik & Cobots');
    assert.equal(outline[2].depth, 2);
    assert.match(outline[2].title, /Dehnungsmess/);

    const layout = computeEntryPointsLayout(outline, 'vertical', outline[1].rootNodeId);
    assert.equal(layout.nodes.length, 3);
    assert.equal(layout.edges.length, 2);
  });

  it('ranks exact matches above approximate matches and respects current vs all branch scope', () => {
    let conv = createEmptyConversation('Mechatronik');
    const u1 = addNode(conv, { parentId: null, role: 'user', content: 'Start', createdAt: 100 });
    const m1 = addNode(u1.conversation, {
      parentId: u1.node.id,
      role: 'model',
      content: 'Hier geht es um Mikrocontroller und Regelungstechnik.',
      createdAt: 101,
    });
    const b1u = addNode(m1.conversation, {
      parentId: m1.node.id,
      role: 'user',
      content: 'Wie arbeitet ein Sensor?',
      branchLabel: 'Sensorik',
      isBranchStart: true,
      createdAt: 200,
    });
    const b1m = addNode(b1u.conversation, {
      parentId: b1u.node.id,
      role: 'model',
      content: 'Ein Mikrokontroler (Tippfehler) misst Signale.',
      createdAt: 201,
    });
    conv = b1m.conversation;

    // Searching "Mikrocontroller" across ALL branches finds exact match (m1) BEFORE fuzzy match (b1m)
    const allHits = searchConversationNodes(conv, 'Mikrocontroller', 'all', b1m.node.id);
    assert.equal(allHits.length, 2);
    assert.equal(allHits[0].nodeId, m1.node.id);
    assert.equal(allHits[0].matchQuality, 'exact');
    assert.equal(allHits[1].nodeId, b1m.node.id);
    assert.equal(allHits[1].matchQuality, 'similar');
    assert.ok(allHits[0].score > allHits[1].score);

    // Searching in CURRENT branch (b1m = Sensorik branch) ONLY returns b1m, NOT m1!
    const currentHits = searchConversationNodes(conv, 'Mikrocontroller', 'current', b1m.node.id);
    assert.equal(currentHits.length, 1);
    assert.equal(currentHits[0].nodeId, b1m.node.id);
  });

  it('deduplicates merged outgoing branches so childBranchCount is never inflated', () => {
    let conv = createEmptyConversation('Merge Dedup');
    const u1 = addNode(conv, { id: 'u1', parentId: null, role: 'user', content: 'Root Q', createdAt: 100 });
    const m1 = addNode(u1.conversation, { id: 'm1', parentId: 'u1', role: 'model', content: 'Root A', createdAt: 101 });
    // Merged branch referencing BOTH u1 and m1 in the same thread
    const mergeU = addNode(m1.conversation, {
      id: 'mergeU',
      parentId: 'm1',
      role: 'user',
      content: 'Zusammenfassung',
      isBranchStart: true,
      mergeParentIds: ['m1'],
      mergeSourceNodeIds: ['u1', 'm1'],
      createdAt: 200,
    });
    conv = mergeU.conversation;

    const outline = buildBranchOutline(conv);
    assert.equal(outline.length, 2);
    assert.equal(outline[0].rootNodeId, 'u1');
    assert.equal(outline[0].childBranchCount, 1);
  });

  it('guards computeEntryPointsLayout against self-parents and cycles without dropping nodes', () => {
    const makeEntry = (rootNodeId: string, parentBranchRootId: string | null): BranchEntry => ({
      rootNodeId,
      parentBranchRootId,
      mergeParentBranchRootIds: [],
      depth: 0,
      title: rootNodeId,
      threadNodes: [],
      leafNodeId: rootNodeId,
      messageCount: 1,
      totalTokens: 10,
      childBranchCount: 0,
      color: null,
      isAbandoned: false,
    });

    const entries: BranchEntry[] = [
      makeEntry('self', 'self'),
      makeEntry('cycA', 'cycB'),
      makeEntry('cycB', 'cycA'),
    ];

    const layout = computeEntryPointsLayout(entries, 'vertical', 'cycA');
    assert.equal(layout.nodes.length, 3);
    assert.deepEqual(
      layout.nodes.map((n) => n.entry.rootNodeId).sort(),
      ['cycA', 'cycB', 'self']
    );
  });

  it('maps matchIndex through leading whitespace/newlines in search snippets and handles empty queries', () => {
    let conv = createEmptyConversation('Whitespace Snippet');
    const u1 = addNode(conv, {
      id: 'u1',
      parentId: null,
      role: 'user',
      content: '\n\n\n     \t   \n\n   Kernaussage: Quantencomputer nutzen Qubits.',
      createdAt: 100,
    });
    conv = u1.conversation;

    const hits = searchConversationNodes(conv, 'Quantencomputer', 'all', 'u1');
    assert.equal(hits.length, 1);
    assert.ok(hits[0].snippet.includes('Quantencomputer'), `Snippet missed match: "${hits[0].snippet}"`);

    assert.deepEqual(searchConversationNodes(conv, '   ', 'all', 'u1'), []);
    assert.deepEqual(buildBranchOutline(createEmptyConversation('Leer')), []);
  });

  it('validates cached tokenCount in buildBranchOutline (rejecting NaN, negative, and stale 0 on non-empty content)', () => {
    let conv = createEmptyConversation('Tokens');
    const u1 = addNode(conv, { id: 'u1', parentId: null, role: 'user', content: 'Erster Text mit Inhalt', createdAt: 100 });
    const m1 = addNode(u1.conversation, { id: 'm1', parentId: 'u1', role: 'model', content: 'Zweiter Text mit Inhalt', createdAt: 101 });
    const u2 = addNode(m1.conversation, { id: 'u2', parentId: 'm1', role: 'user', content: 'Dritter Text mit Inhalt', createdAt: 102 });
    const m2 = addNode(u2.conversation, { id: 'm2', parentId: 'u2', role: 'model', content: '   ', createdAt: 103 });
    conv = m2.conversation;
    conv = updateNode(conv, 'u1', { tokenCount: Number.NaN });
    conv = updateNode(conv, 'm1', { tokenCount: -50 });
    conv = updateNode(conv, 'u2', { tokenCount: 0 });
    conv = updateNode(conv, 'm2', { tokenCount: 0 });

    const outline = buildBranchOutline(conv);
    assert.equal(outline.length, 1);
    assert.ok(Number.isFinite(outline[0].totalTokens));
    assert.ok(outline[0].totalTokens > 0);
  });
});

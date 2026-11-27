import test from 'node:test';
import assert from 'node:assert/strict';
import { computeTreeLayout, NODE_HEIGHT, NODE_WIDTH } from './treeLayout';
import { createSeedConversations } from '../data/seedChats';
import { addNode, createEmptyConversation } from './treeOps';

function rectsOverlap(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number }
): boolean {
  return (
    a.x < b.x + b.width &&
    a.x + a.width > b.x &&
    a.y < b.y + b.height &&
    a.y + a.height > b.y
  );
}

test('empty conversation yields empty layout', () => {
  const conv = createEmptyConversation();
  const layout = computeTreeLayout(conv, 'vertical');
  assert.equal(layout.nodes.length, 0);
  assert.equal(layout.edges.length, 0);
});

test('vertical 2D layout places all multi-level branch nodes without collisions', () => {
  const [seed] = createSeedConversations();
  const layout = computeTreeLayout(seed, 'vertical');

  assert.equal(layout.nodes.length, 12);
  assert.equal(layout.edges.length, 11);

  for (let i = 0; i < layout.nodes.length; i++) {
    for (let j = i + 1; j < layout.nodes.length; j++) {
      assert.equal(
        rectsOverlap(layout.nodes[i], layout.nodes[j]),
        false,
        `Nodes ${layout.nodes[i].node.id} and ${layout.nodes[j].node.id} overlap in vertical layout`
      );
    }
  }

  // Children must be strictly below parents in vertical mode
  const byId = new Map(layout.nodes.map((n) => [n.node.id, n]));
  for (const edge of layout.edges) {
    const parent = byId.get(edge.sourceId)!;
    const child = byId.get(edge.targetId)!;
    assert.ok(child.y >= parent.y + NODE_HEIGHT, `Child ${child.node.id} not below parent ${parent.node.id}`);
  }

  // Active path edges are highlighted
  const activeEdges = layout.edges.filter((e) => e.isOnActivePath);
  assert.equal(activeEdges.length, 5);
});

test('horizontal 2D layout places all nodes left-to-right without collisions', () => {
  const [seed] = createSeedConversations();
  const layout = computeTreeLayout(seed, 'horizontal');

  assert.equal(layout.nodes.length, 12);
  assert.equal(layout.edges.length, 11);

  for (let i = 0; i < layout.nodes.length; i++) {
    for (let j = i + 1; j < layout.nodes.length; j++) {
      assert.equal(
        rectsOverlap(layout.nodes[i], layout.nodes[j]),
        false,
        `Nodes ${layout.nodes[i].node.id} and ${layout.nodes[j].node.id} overlap in horizontal layout`
      );
    }
  }

  const byId = new Map(layout.nodes.map((n) => [n.node.id, n]));
  for (const edge of layout.edges) {
    const parent = byId.get(edge.sourceId)!;
    const child = byId.get(edge.targetId)!;
    assert.ok(child.x >= parent.x + NODE_WIDTH, `Child ${child.node.id} not right of parent ${parent.node.id}`);
  }
});

test('all 3 layout styles center direct continuations directly underneath parent and avoid collisions', () => {
  let conv = createEmptyConversation('Layout Test');
  const u1 = addNode(conv, { parentId: null, role: 'user', content: 'Root Frage' });
  conv = u1.conversation;
  const m1 = addNode(conv, { parentId: u1.node.id, role: 'model', content: 'Antwort 1' });
  conv = m1.conversation;

  // Direct continuation inside same branch (not a new branch)
  const u2 = addNode(conv, { parentId: m1.node.id, role: 'user', content: 'Direkte Rückfrage', isBranchStart: false });
  conv = u2.conversation;
  const m2 = addNode(conv, { parentId: u2.node.id, role: 'model', content: 'Antwort 2' });
  conv = m2.conversation;

  // Two explicit outgoing branches from m1
  const b1 = addNode(conv, { parentId: m1.node.id, role: 'user', content: 'Branch 1', isBranchStart: true, branchLabel: 'Branch 1' });
  conv = b1.conversation;
  const b2 = addNode(conv, { parentId: m1.node.id, role: 'user', content: 'Branch 2', isBranchStart: true, branchLabel: 'Branch 2' });
  conv = b2.conversation;

  for (const style of ['spine', 'symmetric', 'column'] as const) {
    const layout = computeTreeLayout(conv, 'vertical', { layoutStyle: style });
    const byId = new Map(layout.nodes.map((n) => [n.node.id, n]));

    // Zero collisions
    for (let i = 0; i < layout.nodes.length; i++) {
      for (let j = i + 1; j < layout.nodes.length; j++) {
        assert.equal(rectsOverlap(layout.nodes[i], layout.nodes[j]), false, `Overlap in style ${style}`);
      }
    }

    const posM1 = byId.get(m1.node.id)!;
    const posU2 = byId.get(u2.node.id)!;
    const posM2 = byId.get(m2.node.id)!;
    const posB1 = byId.get(b1.node.id)!;
    const posB2 = byId.get(b2.node.id)!;

    // Direct continuation u2 and its reply m2 must be EXACTLY centered below m1
    assert.equal(posU2.x, posM1.x, `u2 should be centered directly below m1 in ${style}`);
    assert.equal(posM2.x, posM1.x, `m2 should be centered directly below m1 in ${style}`);

    if (style === 'spine') {
      assert.ok(posB1.x > posU2.x, 'spine: branch 1 should be right of continuation');
      assert.ok(posB2.x > posB1.x, 'spine: branch 2 should be right of branch 1');
      assert.equal(layout.threadGroups.length, 0);
    } else if (style === 'symmetric') {
      assert.ok(posB1.x > posU2.x, 'symmetric: branch 1 should be right of continuation');
      assert.ok(posB2.x < posU2.x, 'symmetric: branch 2 should be left of continuation');
      assert.equal(layout.threadGroups.length, 0);
    } else if (style === 'column') {
      assert.ok(posB1.x > posU2.x, 'column: branch 1 should be right of continuation');
      assert.ok(posU2.y - (posM1.y + NODE_HEIGHT) < posB1.y - (posM1.y + NODE_HEIGHT), 'column: continuation uses tighter spacing');
      assert.equal(layout.threadGroups.length, 3, 'column: emits 3 grouped thread containers (root + 2 branches)');
    }
  }
});


// ---------------------------------------------------------------------------
// Phase 2 expansion: GRAPH-5 / GRAPH-24 / GRAPH-25 + horizontal / abandoned / bounds
// ---------------------------------------------------------------------------

import type { ChatNode, Conversation } from '../types/chat';

let tick = 1000;
function mkNode(
  id: string,
  parentId: string | null,
  role: 'user' | 'model',
  extra: Partial<ChatNode> = {}
): ChatNode {
  return { id, parentId, role, content: `content ${id}`, createdAt: tick++, ...extra } as ChatNode;
}

function mkConv(nodes: ChatNode[], rootIds: string[], activeNodeId: string | null = null): Conversation {
  const base = createEmptyConversation('Edge');
  return {
    ...base,
    rootIds,
    nodes: Object.fromEntries(nodes.map((n) => [n.id, n])),
    activeNodeId,
  };
}

function assertNoOverlap(layout: ReturnType<typeof computeTreeLayout>, label: string) {
  for (let i = 0; i < layout.nodes.length; i++) {
    for (let j = i + 1; j < layout.nodes.length; j++) {
      assert.equal(
        rectsOverlap(layout.nodes[i], layout.nodes[j]),
        false,
        `${label}: ${layout.nodes[i].node.id} overlaps ${layout.nodes[j].node.id}`
      );
    }
  }
}

function assertFinite(layout: ReturnType<typeof computeTreeLayout>, label: string) {
  for (const n of layout.nodes) {
    assert.ok(Number.isFinite(n.x) && Number.isFinite(n.y), `${label}: non-finite coords for ${n.node.id}`);
  }
  for (const v of Object.values(layout.bounds)) assert.ok(Number.isFinite(v), `${label}: non-finite bounds`);
}

const ALL_STYLES = ['spine', 'symmetric', 'column'] as const;
const ORIENTATIONS = ['vertical', 'horizontal'] as const;

test('GRAPH-5: duplicate rootIds yield each root exactly once', () => {
  const conv = mkConv([mkNode('a', null, 'user'), mkNode('b', 'a', 'model')], ['a', 'a', 'a']);
  for (const orientation of ORIENTATIONS) {
    const layout = computeTreeLayout(conv, orientation);
    assert.equal(layout.nodes.length, 2);
    assert.equal(new Set(layout.nodes.map((n) => n.node.id)).size, 2);
    assert.equal(layout.edges.length, 1);
    assertNoOverlap(layout, orientation);
  }
});

test('GRAPH-5: unlisted roots (parentId null but absent from rootIds) are recovered', () => {
  const conv = mkConv(
    [mkNode('a', null, 'user'), mkNode('b', 'a', 'model'), mkNode('lost', null, 'user'), mkNode('lostReply', 'lost', 'model')],
    ['a']
  );
  for (const style of ALL_STYLES) {
    const layout = computeTreeLayout(conv, 'vertical', { layoutStyle: style });
    const ids = layout.nodes.map((n) => n.node.id).sort();
    assert.deepEqual(ids, ['a', 'b', 'lost', 'lostReply']);
    assertNoOverlap(layout, style);
    assertFinite(layout, style);
  }
});

test('GRAPH-5: orphans whose parentId points to a missing node are recovered', () => {
  const conv = mkConv(
    [mkNode('a', null, 'user'), mkNode('orphan', 'ghost', 'model'), mkNode('orphanKid', 'orphan', 'user')],
    ['a']
  );
  for (const orientation of ORIENTATIONS) {
    const layout = computeTreeLayout(conv, orientation);
    assert.deepEqual(layout.nodes.map((n) => n.node.id).sort(), ['a', 'orphan', 'orphanKid']);
    assertNoOverlap(layout, orientation);
    assertFinite(layout, orientation);
  }
});

test('GRAPH-5: empty rootIds but present nodes still lays out (no data loss)', () => {
  const conv = mkConv([mkNode('a', null, 'user'), mkNode('b', 'a', 'model')], []);
  const layout = computeTreeLayout(conv, 'vertical');
  assert.equal(layout.nodes.length, 2);
});

test('GRAPH-5: disconnected parent cycles terminate and every node is placed once', () => {
  const x = mkNode('x', 'y', 'user');
  const y = mkNode('y', 'x', 'model');
  const root = mkNode('r', null, 'user');
  const conv = mkConv([root, x, y], ['r']);
  for (const hide of [false, true]) {
    for (const orientation of ORIENTATIONS) {
      for (const style of ALL_STYLES) {
        const label = `cycle hide=${hide} ${orientation} ${style}`;
        const layout = computeTreeLayout(conv, orientation, { hideUserNodes: hide, layoutStyle: style });
        const ids = layout.nodes.map((n) => n.node.id);
        assert.equal(new Set(ids).size, ids.length, `${label}: duplicate positioned nodes`);
        assert.ok(ids.includes('r'), label);
        assert.ok(ids.includes('y'), `${label}: cycle member y missing`);
        assertNoOverlap(layout, label);
        assertFinite(layout, label);
      }
    }
  }
});

test('GRAPH-5: self-parent and back-edge cycles inside a rooted tree do not hang or duplicate', () => {
  // r -> a -> b, and r's parent is set to b (cycle through declared root)
  const r = mkNode('r', 'b', 'user');
  const a = mkNode('a', 'r', 'model');
  const b = mkNode('b', 'a', 'user');
  const self = mkNode('s', 's', 'user');
  const conv = mkConv([r, a, b, self], ['r']);
  for (const hide of [false, true]) {
    const layout = computeTreeLayout(conv, 'vertical', { hideUserNodes: hide });
    const ids = layout.nodes.map((n) => n.node.id);
    assert.equal(new Set(ids).size, ids.length);
    assertNoOverlap(layout, `backedge hide=${hide}`);
    assertFinite(layout, `backedge hide=${hide}`);
    // Every emitted edge references positioned nodes and no edge is duplicated
    const keys = layout.edges.map((e) => e.id);
    assert.equal(new Set(keys).size, keys.length);
    for (const e of layout.edges) {
      assert.ok(ids.includes(e.sourceId) && ids.includes(e.targetId));
    }
  }
});

test('multi-root layout places every root side by side without overlap', () => {
  const conv = mkConv(
    [
      mkNode('a', null, 'user'),
      mkNode('a2', 'a', 'model'),
      mkNode('b', null, 'user'),
      mkNode('b2', 'b', 'model'),
      mkNode('c', null, 'user'),
    ],
    ['a', 'b', 'c']
  );
  for (const orientation of ORIENTATIONS) {
    for (const style of ALL_STYLES) {
      const layout = computeTreeLayout(conv, orientation, { layoutStyle: style });
      assert.equal(layout.nodes.length, 5);
      assertNoOverlap(layout, `${orientation} ${style}`);
    }
  }
});

test('hideUserNodes: user tiles with children are skipped and model replies connect to ancestor', () => {
  const conv = mkConv(
    [
      mkNode('u1', null, 'user'),
      mkNode('m1', 'u1', 'model'),
      mkNode('u2', 'm1', 'user'),
      mkNode('m2', 'u2', 'model'),
      mkNode('uLeaf', 'm2', 'user'),
    ],
    ['u1'],
    'm2'
  );
  const layout = computeTreeLayout(conv, 'vertical', { hideUserNodes: true });
  const ids = layout.nodes.map((n) => n.node.id).sort();
  assert.deepEqual(ids, ['m1', 'm2', 'uLeaf']);
  const edgePairs = layout.edges.map((e) => `${e.sourceId}->${e.targetId}`).sort();
  assert.deepEqual(edgePairs, ['m1->m2', 'm2->uLeaf']);
  assertNoOverlap(layout, 'hideUserNodes');
});

test('isAbandoned propagates to all descendants only', () => {
  const conv = mkConv(
    [
      mkNode('u1', null, 'user'),
      mkNode('m1', 'u1', 'model'),
      mkNode('bad', 'm1', 'user', { isBranchStart: true, status: 'abandoned' }),
      mkNode('badKid', 'bad', 'model'),
      mkNode('good', 'm1', 'user', { isBranchStart: true }),
    ],
    ['u1']
  );
  for (const orientation of ORIENTATIONS) {
    const layout = computeTreeLayout(conv, orientation);
    const byId = new Map(layout.nodes.map((n) => [n.node.id, n]));
    assert.equal(byId.get('bad')!.isAbandoned, true);
    assert.equal(byId.get('badKid')!.isAbandoned, true);
    assert.equal(byId.get('good')!.isAbandoned, false);
    assert.equal(byId.get('m1')!.isAbandoned, false);
    const edge = layout.edges.find((e) => e.targetId === 'badKid')!;
    assert.equal(edge.isAbandoned, true);
  }
});

test('bounds enclose every node and thread group, in all style/orientation combos', () => {
  const [seed] = createSeedConversations();
  for (const orientation of ORIENTATIONS) {
    for (const style of ALL_STYLES) {
      const layout = computeTreeLayout(seed, orientation, { layoutStyle: style });
      const { bounds } = layout;
      assert.equal(bounds.width, bounds.maxX - bounds.minX);
      assert.equal(bounds.height, bounds.maxY - bounds.minY);
      for (const n of layout.nodes) {
        assert.ok(n.x >= bounds.minX && n.x + n.width <= bounds.maxX, `${orientation} ${style} x`);
        assert.ok(n.y >= bounds.minY && n.y + n.height <= bounds.maxY, `${orientation} ${style} y`);
      }
      for (const g of layout.threadGroups) {
        assert.ok(g.x >= bounds.minX && g.x + g.width <= bounds.maxX);
        assert.ok(g.y >= bounds.minY && g.y + g.height <= bounds.maxY);
      }
      assertNoOverlap(layout, `seed ${orientation} ${style}`);
    }
  }
});

function buildMergeConv(): { conv: Conversation; ids: Record<string, string> } {
  const nodes = [
    mkNode('u1', null, 'user'),
    mkNode('m1', 'u1', 'model'),
    mkNode('bA', 'm1', 'user', { isBranchStart: true, branchLabel: 'A' }),
    mkNode('aR', 'bA', 'model'),
    mkNode('bB', 'm1', 'user', { isBranchStart: true, branchLabel: 'B' }),
    mkNode('bR', 'bB', 'model'),
    mkNode('bC', 'm1', 'user', { isBranchStart: true, branchLabel: 'C' }),
    mkNode('cR', 'bC', 'model'),
    // Merge #1 converges A + B replies
    mkNode('mg1', 'aR', 'user', { isBranchStart: true, mergeParentIds: ['aR', 'bR'] }),
    mkNode('mg1R', 'mg1', 'model'),
    // Chained merge #2 converges merge #1 reply + C reply
    mkNode('mg2', 'mg1R', 'user', { isBranchStart: true, mergeParentIds: ['mg1R', 'cR'] }),
    mkNode('mg2R', 'mg2', 'model'),
  ];
  return { conv: mkConv(nodes, ['u1'], 'mg2R'), ids: {} };
}

test('GRAPH-24: chained merge nodes sit below ALL converging parents (depth-sorted repositioning)', () => {
  const { conv } = buildMergeConv();
  for (const hide of [false, true]) {
    const layout = computeTreeLayout(conv, 'vertical', { hideUserNodes: hide });
    const byId = new Map(layout.nodes.map((n) => [n.node.id, n]));
    const mergeTargets = hide ? ['mg1R', 'mg2R'] : ['mg1', 'mg2'];
    const parents: Record<string, string[]> = hide
      ? { mg1R: ['aR', 'bR'], mg2R: ['mg1R', 'cR'] }
      : { mg1: ['aR', 'bR'], mg2: ['mg1R', 'cR'] };
    for (const t of mergeTargets) {
      const tn = byId.get(t)!;
      for (const p of parents[t]) {
        const pn = byId.get(p)!;
        assert.ok(tn.y >= pn.y + NODE_HEIGHT, `hide=${hide}: ${t} must be below parent ${p}`);
      }
    }
    // Chain ordering: second merge strictly below first
    const first = byId.get(mergeTargets[0])!;
    const second = byId.get(mergeTargets[1])!;
    assert.ok(second.y > first.y, `hide=${hide}: chained merge not below earlier merge`);
    const mergeEdges = layout.edges.filter((e) => e.isMergeEdge);
    assert.ok(mergeEdges.length >= 4, `hide=${hide}: expected >=4 merge edges, got ${mergeEdges.length}`);
    assertNoOverlap(layout, `merge hide=${hide}`);
  }
});

test('GRAPH-24: chained merge nodes in horizontal mode sit right of all converging parents', () => {
  const { conv } = buildMergeConv();
  const layout = computeTreeLayout(conv, 'horizontal');
  const byId = new Map(layout.nodes.map((n) => [n.node.id, n]));
  for (const [t, ps] of [['mg1', ['aR', 'bR']], ['mg2', ['mg1R', 'cR']]] as const) {
    for (const p of ps) {
      assert.ok(byId.get(t)!.x >= byId.get(p)!.x + NODE_WIDTH, `${t} right of ${p}`);
    }
  }
  assertNoOverlap(layout, 'merge horizontal');
});

test('GRAPH-25: collision pass resolves overlaps for all styles/orientations on a wide, merge-heavy tree', () => {
  const { conv } = buildMergeConv();
  for (const orientation of ORIENTATIONS) {
    for (const style of ALL_STYLES) {
      const layout = computeTreeLayout(conv, orientation, { layoutStyle: style });
      assertNoOverlap(layout, `${orientation} ${style}`);
      assertFinite(layout, `${orientation} ${style}`);
    }
  }
});

test("GRAPH-25: 'column' style keeps each continuation chain vertically aligned after collision shifts", () => {
  const { conv } = buildMergeConv();
  const layout = computeTreeLayout(conv, 'vertical', { layoutStyle: 'column' });
  const byId = new Map(layout.nodes.map((n) => [n.node.id, n]));
  // Plain continuation pairs (non-branch, non-merge edges) must share the same x
  for (const e of layout.edges) {
    if (e.isBranchEdge || e.isMergeEdge) continue;
    assert.equal(byId.get(e.targetId)!.x, byId.get(e.sourceId)!.x, `column chain broken ${e.sourceId}->${e.targetId}`);
  }
  // Thread groups must contain all their nodes
  for (const g of layout.threadGroups) assert.ok(g.width > 0 && g.height > 0);
});

test("GRAPH-25: 'column' horizontal chains stay on one row", () => {
  const { conv } = buildMergeConv();
  const layout = computeTreeLayout(conv, 'horizontal', { layoutStyle: 'column' });
  const byId = new Map(layout.nodes.map((n) => [n.node.id, n]));
  for (const e of layout.edges) {
    if (e.isBranchEdge || e.isMergeEdge) continue;
    assert.equal(byId.get(e.targetId)!.y, byId.get(e.sourceId)!.y, `row chain broken ${e.sourceId}->${e.targetId}`);
  }
});

test('GRAPH-25: layout is deterministic for identical input', () => {
  const { conv } = buildMergeConv();
  const a = computeTreeLayout(conv, 'vertical', { layoutStyle: 'symmetric' });
  const b = computeTreeLayout(conv, 'vertical', { layoutStyle: 'symmetric' });
  assert.deepEqual(
    a.nodes.map((n) => [n.node.id, n.x, n.y]),
    b.nodes.map((n) => [n.node.id, n.x, n.y])
  );
});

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

import test from 'node:test';
import assert from 'node:assert/strict';
import { computeTreeLayout, NODE_HEIGHT, NODE_WIDTH } from './treeLayout';
import { createSeedConversations } from '../data/seedChats';
import { createEmptyConversation } from './treeOps';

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

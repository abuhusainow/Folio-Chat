import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  expandIdsWithHiddenUser,
  findIntersectingBoxes,
  getEntryBranchRange,
  getHierarchicalSelectionRange,
  screenRectToWorldRect,
  toggleSingleTileSelection,
  type EntryBranchRangeItem,
  type TreeSelectionNode,
} from './treeSelection';

function makeTree(): Record<string, TreeSelectionNode> {
  //        u1
  //        |
  //        m1
  //       /  \
  //     u2    u3
  //     |     |
  //     m2    m3
  //     |     |
  //    u2a   u3a
  //     |
  //    m2a
  //
  // Disjoint root:
  //        r2
  return {
    u1: { id: 'u1', parentId: null, role: 'user' },
    m1: { id: 'm1', parentId: 'u1', role: 'model' },
    u2: { id: 'u2', parentId: 'm1', role: 'user' },
    m2: { id: 'm2', parentId: 'u2', role: 'model' },
    u2a: { id: 'u2a', parentId: 'm2', role: 'user' },
    m2a: { id: 'm2a', parentId: 'u2a', role: 'model' },
    u3: { id: 'u3', parentId: 'm1', role: 'user' },
    m3: { id: 'm3', parentId: 'u3', role: 'model' },
    u3a: { id: 'u3a', parentId: 'm3', role: 'user' },
    r2: { id: 'r2', parentId: null, role: 'user' },
  };
}

describe('getHierarchicalSelectionRange', () => {
  it('returns single node when anchor and target are the same', () => {
    const nodes = makeTree();
    assert.deepEqual(getHierarchicalSelectionRange(nodes, 'm2', 'm2'), ['m2']);
  });

  it('returns inclusive top-down path when anchor is an ancestor of target', () => {
    const nodes = makeTree();
    assert.deepEqual(getHierarchicalSelectionRange(nodes, 'm1', 'm2a'), [
      'm1',
      'u2',
      'm2',
      'u2a',
      'm2a',
    ]);
  });

  it('returns inclusive top-down path when target is an ancestor of anchor', () => {
    const nodes = makeTree();
    assert.deepEqual(getHierarchicalSelectionRange(nodes, 'm2a', 'm1'), [
      'm1',
      'u2',
      'm2',
      'u2a',
      'm2a',
    ]);
  });

  it('returns LCA plus both branch paths in hierarchical order when anchor and target diverge', () => {
    const nodes = makeTree();
    assert.deepEqual(getHierarchicalSelectionRange(nodes, 'm2a', 'u3a'), [
      'm1',
      'u2',
      'm2',
      'u2a',
      'm2a',
      'u3',
      'm3',
      'u3a',
    ]);
  });

  it('returns deduplicated [anchorId, targetId] for disjoint roots with no LCA', () => {
    const nodes = makeTree();
    assert.deepEqual(getHierarchicalSelectionRange(nodes, 'm2', 'r2'), ['m2', 'r2']);
  });

  it('handles missing node IDs gracefully', () => {
    const nodes = makeTree();
    assert.deepEqual(getHierarchicalSelectionRange(nodes, 'missing1', 'missing2'), []);
    assert.deepEqual(getHierarchicalSelectionRange(nodes, 'missing1', 'm1'), ['m1']);
    assert.deepEqual(getHierarchicalSelectionRange(nodes, 'm1', 'missing2'), ['m1']);
  });

  it('guards against cycles in parent pointers', () => {
    const cyclic: Record<string, TreeSelectionNode> = {
      a: { id: 'a', parentId: 'b', role: 'user' },
      b: { id: 'b', parentId: 'a', role: 'model' },
    };
    const res = getHierarchicalSelectionRange(cyclic, 'a', 'b');
    assert.ok(res.includes('a'));
    assert.ok(res.includes('b'));
  });
});

describe('getEntryBranchRange', () => {
  const entries: EntryBranchRangeItem[] = [
    { rootNodeId: 'root', parentBranchRootId: null, threadNodeIds: ['u1', 'm1'] },
    { rootNodeId: 'b1', parentBranchRootId: 'root', threadNodeIds: ['u2', 'm2'] },
    { rootNodeId: 'b1a', parentBranchRootId: 'b1', threadNodeIds: ['u2a', 'm2a'] },
    { rootNodeId: 'b2', parentBranchRootId: 'root', threadNodeIds: ['u3', 'm3'] },
    { rootNodeId: 'otherRoot', parentBranchRootId: null, threadNodeIds: ['r2'] },
  ];

  it('returns threadNodeIds of a single entry when anchor equals target', () => {
    assert.deepEqual(getEntryBranchRange(entries, 'b1', 'b1'), ['u2', 'm2']);
  });

  it('returns union of threadNodeIds along ancestor-to-descendant branch path', () => {
    assert.deepEqual(getEntryBranchRange(entries, 'root', 'b1a'), [
      'u1',
      'm1',
      'u2',
      'm2',
      'u2a',
      'm2a',
    ]);
    assert.deepEqual(getEntryBranchRange(entries, 'b1a', 'root'), [
      'u1',
      'm1',
      'u2',
      'm2',
      'u2a',
      'm2a',
    ]);
  });

  it('returns LCA entry plus both branch paths for sibling/cousin entries', () => {
    assert.deepEqual(getEntryBranchRange(entries, 'b1a', 'b2'), [
      'u1',
      'm1',
      'u2',
      'm2',
      'u2a',
      'm2a',
      'u3',
      'm3',
    ]);
  });

  it('returns union of both entries for disjoint root entries', () => {
    assert.deepEqual(getEntryBranchRange(entries, 'b1', 'otherRoot'), ['u2', 'm2', 'r2']);
  });

  it('handles missing entry IDs gracefully', () => {
    assert.deepEqual(getEntryBranchRange(entries, 'none1', 'none2'), []);
    assert.deepEqual(getEntryBranchRange(entries, 'none1', 'b2'), ['u3', 'm3']);
  });

  it('guards against cycles in parentBranchRootId pointers', () => {
    const cyclicEntries: EntryBranchRangeItem[] = [
      { rootNodeId: 'e1', parentBranchRootId: 'e2', threadNodeIds: ['n1'] },
      { rootNodeId: 'e2', parentBranchRootId: 'e1', threadNodeIds: ['n2'] },
    ];
    const res = getEntryBranchRange(cyclicEntries, 'e1', 'e2');
    assert.ok(res.includes('n1'));
    assert.ok(res.includes('n2'));
  });
});

describe('toggleSingleTileSelection & expandIdsWithHiddenUser', () => {
  it('toggles only the clicked tile when showUserTiles is true', () => {
    const nodes = makeTree();
    const added = toggleSingleTileSelection(['u1'], 'm1', nodes, true);
    assert.equal(added.added, true);
    assert.deepEqual(added.nextIds, ['u1', 'm1']);

    const removed = toggleSingleTileSelection(['u1', 'm1', 'm2'], 'm1', nodes, true);
    assert.equal(removed.added, false);
    assert.deepEqual(removed.nextIds, ['u1', 'm2']);
  });

  it('includes hidden user parent on add and removes it on remove when unshared', () => {
    const nodes = makeTree();
    const added = toggleSingleTileSelection([], 'm2', nodes, false);
    assert.equal(added.added, true);
    assert.deepEqual(added.nextIds, ['u2', 'm2']);

    const removed = toggleSingleTileSelection(added.nextIds, 'm2', nodes, false);
    assert.equal(removed.added, false);
    assert.deepEqual(removed.nextIds, []);
  });

  it('keeps hidden user parent on remove if another remaining selected tile shares that parent', () => {
    const nodes: Record<string, TreeSelectionNode> = {
      u1: { id: 'u1', parentId: null, role: 'user' },
      m1a: { id: 'm1a', parentId: 'u1', role: 'model' },
      m1b: { id: 'm1b', parentId: 'u1', role: 'model' },
    };

    const step1 = toggleSingleTileSelection([], 'm1a', nodes, false);
    const step2 = toggleSingleTileSelection(step1.nextIds, 'm1b', nodes, false);
    assert.deepEqual(step2.nextIds, ['u1', 'm1a', 'm1b']);

    // Removing m1a must NOT remove u1 because m1b still depends on u1
    const step3 = toggleSingleTileSelection(step2.nextIds, 'm1a', nodes, false);
    assert.equal(step3.added, false);
    assert.deepEqual(step3.nextIds, ['u1', 'm1b']);

    // Removing m1b now removes u1 as well
    const step4 = toggleSingleTileSelection(step3.nextIds, 'm1b', nodes, false);
    assert.equal(step4.added, false);
    assert.deepEqual(step4.nextIds, []);
  });

  it('expandIdsWithHiddenUser expands only when showUserTiles is false', () => {
    const nodes = makeTree();
    assert.deepEqual(expandIdsWithHiddenUser(['m2', 'm3'], nodes, true), ['m2', 'm3']);
    assert.deepEqual(expandIdsWithHiddenUser(['m2', 'm3'], nodes, false), [
      'm2',
      'm3',
      'u2',
      'u3',
    ]);
  });
});

describe('screenRectToWorldRect & findIntersectingBoxes', () => {
  it('converts screen coordinates to normalized world rect under pan and zoom', () => {
    const containerRect = { left: 100, top: 50 };
    const transform = { x: 40, y: 20, scale: 0.5 };

    // Forward drag: (140, 70) -> (240, 170)
    // Local: (40, 20) -> (140, 120)
    // World: (0, 0) -> (200, 200)
    const rect = screenRectToWorldRect(
      { x: 140, y: 70 },
      { x: 240, y: 170 },
      containerRect,
      transform
    );
    assert.deepEqual(rect, { minX: 0, minY: 0, maxX: 200, maxY: 200 });

    // Reverse drag produces identical normalized bounds
    const reversed = screenRectToWorldRect(
      { x: 240, y: 170 },
      { x: 140, y: 70 },
      containerRect,
      transform
    );
    assert.deepEqual(reversed, { minX: 0, minY: 0, maxX: 200, maxY: 200 });
  });

  it('finds AABB-overlapping boxes and excludes touching-only or outside boxes', () => {
    const boxes = [
      { id: 'inside', x: 20, y: 20, width: 50, height: 40 },
      { id: 'partial', x: 180, y: 190, width: 60, height: 40 },
      { id: 'touchingRight', x: 200, y: 50, width: 40, height: 40 },
      { id: 'touchingBottom', x: 50, y: 200, width: 40, height: 40 },
      { id: 'outside', x: 300, y: 300, width: 40, height: 40 },
    ];

    const hits = findIntersectingBoxes({ minX: 0, minY: 0, maxX: 200, maxY: 200 }, boxes);
    assert.deepEqual(
      hits.map((b) => b.id),
      ['inside', 'partial']
    );
  });
});

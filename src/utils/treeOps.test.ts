import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addNode,
  buildApiHistory,
  createEmptyConversation,
  deleteSubtree,
  findBranchRootForNode,
  getActiveBranchBreadcrumb,
  getBranchStats,
  getChildren,
  getDeepestLeaf,
  getLinearBranchLeaf,
  getLinearBranchThread,
  getPathToNode,
  getSiblingInfo,
  isBranchEntryNode,
  isChildBranchStart,
  splitPathIntoBranchColumns,
  toggleBranchAbandoned,
  updateNode,
} from './treeOps';
import { buildBranchOutline } from './branchOutline';
import { createSeedConversations } from '../data/seedChats';

test('creates multi-level branches and isolates API history per branch', () => {
  let conv = createEmptyConversation();

  const r1 = addNode(conv, { id: 'u1', parentId: null, role: 'user', content: 'Hallo Gemini' });
  conv = r1.conversation;
  assert.equal(conv.title, 'Hallo Gemini');

  const m1 = addNode(conv, { id: 'm1', parentId: 'u1', role: 'model', content: 'Antwort 1' });
  conv = m1.conversation;

  // Branch A off m1
  const b1u = addNode(conv, {
    id: 'b1u',
    parentId: 'm1',
    role: 'user',
    content: 'Pfad A vertiefen',
    branchLabel: 'Pfad A',
  });
  conv = b1u.conversation;
  const b1m = addNode(conv, { id: 'b1m', parentId: 'b1u', role: 'model', content: 'Antwort A' });
  conv = b1m.conversation;

  // Branch B off m1 (sibling of Branch A)
  const b2u = addNode(conv, {
    id: 'b2u',
    parentId: 'm1',
    role: 'user',
    content: 'Pfad B testen',
    branchLabel: 'Pfad B',
  });
  conv = b2u.conversation;

  // Sub-branch A1 off b1m
  const b1a = addNode(conv, {
    id: 'b1a',
    parentId: 'b1m',
    role: 'user',
    content: 'Sub-Branch A1',
    branchLabel: 'Sub A1',
  });
  conv = b1a.conversation;

  // Verify branch isolation: API history for Branch B must NOT contain Branch A messages
  const historyB = buildApiHistory(conv, 'b2u');
  assert.deepEqual(
    historyB.map((m) => m.text),
    ['Hallo Gemini', 'Antwort 1', 'Pfad B testen']
  );

  // Verify path for Sub-Branch A1
  const pathA1 = getPathToNode(conv, 'b1a');
  assert.deepEqual(
    pathA1.map((n) => n.id),
    ['u1', 'm1', 'b1u', 'b1m', 'b1a']
  );

  // Sibling info at fork point
  const siblingInfo = getSiblingInfo(conv, 'b2u');
  assert.equal(siblingInfo.total, 2);
  assert.equal(siblingInfo.index, 1);

  // Breadcrumb reflects nested branch path
  const crumb = getActiveBranchBreadcrumb(conv, 'b1a');
  assert.deepEqual(crumb, ['Hauptpfad', 'Pfad A', 'Sub A1']);
});

test('toggles abandoned branch status and reports branch statistics accurately', () => {
  const [seed] = createSeedConversations();
  const stats = getBranchStats(seed);

  assert.equal(stats.totalNodes, 12);
  assert.equal(stats.branchCount, 4); // Sub1A, Sub1B, Branch2, Branch3
  assert.equal(stats.maxDepth, 6);
  assert.equal(stats.abandonedCount, 1); // n_b3_m is abandoned
  assert.equal(stats.forkCount, 2); // n_root_m1 (3 children) and n_b1_m (2 children)

  const resumed = toggleBranchAbandoned(seed, 'n_b3_m');
  assert.equal(resumed.nodes['n_b3_m'].status, 'active');
  assert.equal(getBranchStats(resumed).abandonedCount, 0);

  const reAbandoned = toggleBranchAbandoned(resumed, 'n_b3_m');
  assert.equal(reAbandoned.nodes['n_b3_m'].status, 'abandoned');
});

test('deletes a subtree cleanly and recovers activeNodeId safely', () => {
  const [seed] = createSeedConversations();
  // Active node is n_b1_sub1_m (inside Branch 1 -> Sub-Branch 1A)
  assert.equal(seed.activeNodeId, 'n_b1_sub1_m');

  // Delete Sub-Branch 1A root (n_b1_sub1_u); should remove n_b1_sub1_u and n_b1_sub1_m
  const updated = deleteSubtree(seed, 'n_b1_sub1_u');
  assert.equal(updated.nodes['n_b1_sub1_u'], undefined);
  assert.equal(updated.nodes['n_b1_sub1_m'], undefined);
  assert.ok(updated.nodes['n_b1_sub2_m']);
  // Active node should fall back cleanly to remaining sibling leaf n_b1_sub2_m
  assert.equal(updated.activeNodeId, 'n_b1_sub2_m');

  // Deepest leaf helper from Branch 1 root reaches n_b1_sub2_m
  assert.equal(getDeepestLeaf(updated, 'n_b1_u'), 'n_b1_sub2_m');
});

test('splits active path into side-by-side Folio branch columns', () => {
  const [seed] = createSeedConversations();
  const cols = splitPathIntoBranchColumns(seed, seed.activeNodeId);

  assert.equal(cols.length, 3);
  assert.equal(cols[0].title, 'Hauptchat');
  assert.deepEqual(
    cols[0].nodes.map((n) => n.id),
    ['n_root_u1', 'n_root_m1']
  );

  assert.equal(cols[1].title, 'Pendler-Kompass');
  assert.equal(cols[1].originNodeId, 'n_root_m1');
  assert.equal(cols[1].siblingInfo.total, 3);

  assert.equal(cols[2].title, 'GTFS-RT & Daten');
  assert.equal(cols[2].originNodeId, 'n_b1_m');
  assert.equal(cols[2].siblingInfo.total, 2);

  // Adding a regular continuation keeps it inside column 3
  const followUp = addNode(seed, {
    id: 'u_follow',
    parentId: 'n_b1_sub1_m',
    role: 'user',
    content: 'Noch ein Detail zu Redis?',
  });
  const colsWithFollowUp = splitPathIntoBranchColumns(followUp.conversation, 'u_follow');
  assert.equal(colsWithFollowUp.length, 3);
  assert.equal(colsWithFollowUp[2].nodes.length, 3);

  // Creating an explicit text-selection branch spawns a new 4th column even as first child
  const quotedBranch = addNode(seed, {
    id: 'u_quote',
    parentId: 'n_b1_sub1_m',
    role: 'user',
    content: 'Erkläre OpenTripPlanner genauer',
    sourceQuote: 'OpenTripPlanner 2 / Motis',
    isBranchStart: true,
  });
  const colsWithQuote = splitPathIntoBranchColumns(quotedBranch.conversation, 'u_quote');
  assert.equal(colsWithQuote.length, 4);
  assert.equal(colsWithQuote[3].sourceQuote, 'OpenTripPlanner 2 / Motis');
  assert.equal(colsWithQuote[3].originNodeId, 'n_b1_sub1_m');
});

test('isBranchEntryNode matches the exact 1:1 set of 2D-tree Einstiegspunkte (never intermediate prompts or outputs)', () => {
  let conv = createEmptyConversation('Mechatronics');
  const u1 = addNode(conv, { id: 'u1', parentId: null, role: 'user', content: 'Root prompt', createdAt: 100 });
  const m1 = addNode(u1.conversation, { id: 'm1', parentId: 'u1', role: 'model', content: 'Root reply 1', createdAt: 101 });
  // Continuation turn inside Hauptchat (NOT a branch entry point!)
  const u2 = addNode(m1.conversation, { id: 'u2', parentId: 'm1', role: 'user', content: 'Follow-up in Hauptchat', createdAt: 102 });
  const m2 = addNode(u2.conversation, { id: 'm2', parentId: 'u2', role: 'model', content: 'Root reply 2', createdAt: 103 });
  // Branch 1 off m1
  const b1u1 = addNode(m2.conversation, { id: 'b1u1', parentId: 'm1', role: 'user', content: 'Branch 1 start', isBranchStart: true, createdAt: 200 });
  const b1m1 = addNode(b1u1.conversation, { id: 'b1m1', parentId: 'b1u1', role: 'model', content: 'Branch 1 reply 1', createdAt: 201 });
  // Continuation inside Branch 1 (NOT a branch entry point!)
  const b1u2 = addNode(b1m1.conversation, { id: 'b1u2', parentId: 'b1m1', role: 'user', content: 'Branch 1 follow-up', createdAt: 202 });
  const b1m2 = addNode(b1u2.conversation, { id: 'b1m2', parentId: 'b1u2', role: 'model', content: 'Branch 1 reply 2', createdAt: 203 });
  // Sub-branch off b1m2
  const b1sub = addNode(b1m2.conversation, { id: 'b1sub', parentId: 'b1m2', role: 'user', content: 'Sub-branch start', isBranchStart: true, createdAt: 300 });
  const b1subm = addNode(b1sub.conversation, { id: 'b1subm', parentId: 'b1sub', role: 'model', content: 'Sub-branch reply', createdAt: 301 });
  // Merge branch from m2 + b1m2
  const mergeU = addNode(b1subm.conversation, {
    id: 'mergeU',
    parentId: 'm2',
    role: 'user',
    content: 'Merge synthesis',
    isBranchStart: true,
    mergeParentIds: ['m2', 'b1m2'],
    mergeSourceNodeIds: ['m2', 'b1m2'],
    createdAt: 400,
  });
  const mergeM = addNode(mergeU.conversation, { id: 'mergeM', parentId: 'mergeU', role: 'model', content: 'Merged reply', createdAt: 401 });
  conv = mergeM.conversation;

  const outlineEntryIds = new Set(buildBranchOutline(conv).map((e) => e.rootNodeId));
  const deletableIds = new Set(
    Object.keys(conv.nodes).filter((id) => isBranchEntryNode(conv, id))
  );

  assert.deepEqual(deletableIds, outlineEntryIds);
  assert.deepEqual(
    Array.from(deletableIds).sort(),
    ['b1sub', 'b1u1', 'mergeU', 'u1']
  );

  // Intermediate user prompts and ALL model outputs must NOT be deletable
  for (const nonEntryId of ['m1', 'u2', 'm2', 'b1m1', 'b1u2', 'b1m2', 'b1subm', 'mergeM']) {
    assert.equal(isBranchEntryNode(conv, nonEntryId), false, `${nonEntryId} must not be deletable`);
  }

  // Deleting b1u1 cleans dangling references in mergeU.mergeParentIds / mergeSourceNodeIds
  const afterDel = deleteSubtree(conv, 'b1u1');
  assert.deepEqual(afterDel.nodes['mergeU']?.mergeParentIds, ['m2']);
  assert.deepEqual(afterDel.nodes['mergeU']?.mergeSourceNodeIds, ['m2']);
});

test('findBranchRootForNode and getLinearBranchLeaf keep continuations inside their parent branch even when branches fork off', () => {
  let conv = createEmptyConversation('Continuation Root Test');
  conv = addNode(conv, { id: 'u1', parentId: null, role: 'user', content: 'Root prompt' }).conversation;
  conv = addNode(conv, { id: 'm1', parentId: 'u1', role: 'model', content: 'Reply 1' }).conversation;
  // Continuation turn directly in Hauptchat
  conv = addNode(conv, { id: 'u2', parentId: 'm1', role: 'user', content: 'Follow-up in main', isBranchStart: false }).conversation;
  conv = addNode(conv, { id: 'm2', parentId: 'u2', role: 'model', content: 'Reply 2' }).conversation;
  // Separate branch forked from m1
  conv = addNode(conv, { id: 'b1', parentId: 'm1', role: 'user', content: 'Side branch', isBranchStart: true, branchLabel: 'Side' }).conversation;
  conv = addNode(conv, { id: 'b1m', parentId: 'b1', role: 'model', content: 'Side reply' }).conversation;

  // u2 & m2 belong to Hauptchat ('u1'), NOT a fake separate branch!
  assert.equal(findBranchRootForNode(conv, 'u2'), 'u1');
  assert.equal(findBranchRootForNode(conv, 'm2'), 'u1');
  assert.equal(findBranchRootForNode(conv, 'b1'), 'b1');
  assert.equal(findBranchRootForNode(conv, 'b1m'), 'b1');

  // getLinearBranchLeaf from m1 walks to m2 (not into b1m!)
  assert.equal(getLinearBranchLeaf(conv, 'm1'), 'm2');
  assert.equal(getLinearBranchLeaf(conv, 'b1'), 'b1m');
});

test('assigning a custom title (branchLabel) to an in-branch continuation tile never turns it into a new branch', () => {
  let conv = createEmptyConversation('Title Regression Test');
  conv = addNode(conv, { id: 'u1', parentId: null, role: 'user', content: 'Root prompt', createdAt: 100 }).conversation;
  conv = addNode(conv, { id: 'm1', parentId: 'u1', role: 'model', content: 'Reply 1', createdAt: 101 }).conversation;
  // Side branch off m1
  conv = addNode(conv, { id: 'b1u1', parentId: 'm1', role: 'user', content: 'Polymorphe Daten', isBranchStart: true, branchLabel: 'Polymorphe Daten', createdAt: 200 }).conversation;
  conv = addNode(conv, { id: 'b1m1', parentId: 'b1u1', role: 'model', content: 'Erklärung Polymorphie', createdAt: 201 }).conversation;
  // Normal continuation inside Branch 1
  conv = addNode(conv, { id: 'b1u2', parentId: 'b1m1', role: 'user', content: 'Nachfrage zur Schnittstelle', createdAt: 202 }).conversation;
  conv = addNode(conv, { id: 'b1m2', parentId: 'b1u2', role: 'model', content: 'Fast richtig erkannt', createdAt: 203 }).conversation;
  // A sub-branch forked off b1m1 alongside the continuation b1u2
  conv = addNode(conv, { id: 'sub1u', parentId: 'b1m1', role: 'user', content: 'Nebenfrage', isBranchStart: true, createdAt: 210 }).conversation;
  conv = addNode(conv, { id: 'sub1m', parentId: 'sub1u', role: 'model', content: 'Nebenantwort', createdAt: 211 }).conversation;

  // Give the continuation tile b1u2 a custom display title
  const titled = updateNode(conv, 'b1u2', { branchLabel: 'Dieselbe Schnittstelle' });

  // b1u2 must NOT become a new branch!
  assert.equal(isChildBranchStart(titled, titled.nodes['b1u2']), false);
  assert.equal(isBranchEntryNode(titled, 'b1u2'), false);
  assert.equal(findBranchRootForNode(titled, 'b1u2'), 'b1u1');
  assert.equal(findBranchRootForNode(titled, 'b1m2'), 'b1u1');

  // Linear thread of b1u1 still contains b1u2 and b1m2
  assert.deepEqual(
    getLinearBranchThread(titled, 'b1u1').map((n) => n.id),
    ['b1u1', 'b1m1', 'b1u2', 'b1m2']
  );

  // Branch columns along b1m2 stay at 2 (Hauptchat + Polymorphe Daten), NOT 3!
  const cols = splitPathIntoBranchColumns(titled, 'b1m2');
  assert.equal(cols.length, 2);
  assert.deepEqual(
    cols[1].nodes.map((n) => n.id),
    ['b1u1', 'b1m1', 'b1u2', 'b1m2']
  );

  // Outline still has only 3 branch entries (u1, b1u1, sub1u)
  assert.deepEqual(
    buildBranchOutline(titled).map((e) => e.rootNodeId).sort(),
    ['b1u1', 'sub1u', 'u1']
  );
});

test('guards addNode against self-parenting and duplicate rootIds, and deduplicates getChildren(conv, null)', () => {
  let conv = createEmptyConversation('Guards');
  // Self-parenting must be neutralized to a root (no self-cycle)
  const selfRes = addNode(conv, { id: 'n1', parentId: 'n1', role: 'user', content: 'Self' });
  conv = selfRes.conversation;
  assert.equal(conv.nodes['n1'].parentId, null);
  assert.deepEqual(conv.rootIds, ['n1']);

  // Re-adding the same root ID must not duplicate rootIds
  const dupRes = addNode(conv, { id: 'n1', parentId: null, role: 'user', content: 'Updated Root' });
  conv = dupRes.conversation;
  assert.deepEqual(conv.rootIds, ['n1']);

  // Even if rootIds has duplicates externally, getChildren(conv, null) and getBranchStats deduplicate
  const dirtyConv = {
    ...conv,
    rootIds: ['n1', 'n1', 'dangling_root'],
  };
  assert.deepEqual(
    getChildren(dirtyConv, null).map((n) => n.id),
    ['n1']
  );
  assert.equal(getBranchStats(dirtyConv).forkCount, 0);
});

test('deleteSubtree filters dangling rootIds and recovers activeNodeId safely including empty tree', () => {
  let conv = createEmptyConversation('Delete Recovery');
  conv = addNode(conv, { id: 'r1', parentId: null, role: 'user', content: 'R1', createdAt: 100 }).conversation;
  conv = addNode(conv, { id: 'r2', parentId: null, role: 'user', content: 'R2', createdAt: 200 }).conversation;

  // Corrupt state: dangling rootId + dangling activeNodeId
  const corrupt = {
    ...conv,
    rootIds: ['r1', 'r2', 'ghost_root'],
    activeNodeId: 'ghost_active',
  };

  const afterDelR2 = deleteSubtree(corrupt, 'r2');
  assert.deepEqual(afterDelR2.rootIds, ['r1']);
  assert.equal(afterDelR2.activeNodeId, 'r1');

  // Deleting the last remaining root leaves rootIds empty and activeNodeId null
  const afterDelAll = deleteSubtree(afterDelR2, 'r1');
  assert.deepEqual(afterDelAll.rootIds, []);
  assert.equal(afterDelAll.activeNodeId, null);
});

test('findBranchRootForNode preserves highest reachable node on broken or cyclic parent chains', () => {
  let conv = createEmptyConversation('Broken Chain');
  conv = addNode(conv, { id: 'r1', parentId: null, role: 'user', content: 'Root 1', createdAt: 100 }).conversation;
  // Orphaned chain: orphanChild -> orphanTop -> missingParent (not connected to r1)
  conv = {
    ...conv,
    nodes: {
      ...conv.nodes,
      orphanTop: {
        id: 'orphanTop',
        parentId: 'missingParent',
        role: 'user',
        content: 'Orphan Top',
        createdAt: 200,
      },
      orphanChild: {
        id: 'orphanChild',
        parentId: 'orphanTop',
        role: 'model',
        content: 'Orphan Child',
        createdAt: 201,
      },
      cyc1: {
        id: 'cyc1',
        parentId: 'cyc2',
        role: 'user',
        content: 'Cycle 1',
        createdAt: 300,
      },
      cyc2: {
        id: 'cyc2',
        parentId: 'cyc1',
        role: 'model',
        content: 'Cycle 2',
        createdAt: 301,
      },
    },
  };

  // Orphan chain returns its highest reachable valid node (orphanTop), NOT unrelated r1
  assert.equal(findBranchRootForNode(conv, 'orphanChild'), 'orphanTop');
  // Cycle terminates and stays inside the cycle
  const cycRoot = findBranchRootForNode(conv, 'cyc1');
  assert.ok(cycRoot === 'cyc1' || cycRoot === 'cyc2');
  // Null or missing nodeId still falls back to conv.rootIds[0]
  assert.equal(findBranchRootForNode(conv, null), 'r1');
  assert.equal(findBranchRootForNode(conv, 'does_not_exist'), 'r1');
});


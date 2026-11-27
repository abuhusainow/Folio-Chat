import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSmartBranchContext, estimateTokens } from './contextBuilder';
import { createSeedConversations } from '../data/seedChats';
import { resolveIntelligencePreset } from '../types/chat';
import { addNode, createEmptyConversation, updateNode } from './treeOps';

test('compact branch context significantly reduces tokens compared to full history', () => {
  const [seed] = createSeedConversations();
  // Active node is deep inside Branch 1 -> Sub-Branch 1A (6 messages deep)
  const fullCtx = buildSmartBranchContext(seed, seed.activeNodeId, {
    mode: 'full',
    nextUserMessage: 'Wie skalieren wir Redis?',
  });

  const compactCtx = buildSmartBranchContext(seed, seed.activeNodeId, {
    mode: 'compact',
    nextUserMessage: 'Wie skalieren wir Redis?',
  });

  assert.equal(fullCtx.history.length, 6);
  assert.equal(compactCtx.history.length, 2); // Only current sub-branch verbatim
  assert.ok(compactCtx.branchContextSummary?.includes('Kurzes Summary vor diesem Branch'));
  assert.ok(compactCtx.branchContextSummary?.includes('Abzweigungspunkt (GTFS-RT & Daten)'));
  assert.ok(
    compactCtx.estimatedTokens < fullCtx.estimatedTokens,
    `Expected compact tokens (${compactCtx.estimatedTokens}) < full tokens (${fullCtx.estimatedTokens})`
  );
  // Sibling branches must NEVER leak into summary or history
  assert.equal(compactCtx.branchContextSummary?.includes('DATEV'), false);
  assert.equal(compactCtx.branchContextSummary?.includes('Telematik-Boxen'), false);
});

test('starting a new branch with a highlighted quote sends summary + exact quote instead of full chat', () => {
  const [seed] = createSeedConversations();
  const branchCtx = buildSmartBranchContext(seed, 'n_b1_sub1_m', {
    mode: 'compact',
    isStartingNewBranch: true,
    sourceQuote: 'OpenTripPlanner 2 / Motis',
    nextUserMessage: 'Vergleiche beide kurz.',
  });

  assert.equal(branchCtx.history.length, 0);
  assert.equal(branchCtx.isBranched, true);
  assert.ok(branchCtx.branchContextSummary?.includes('Kurzes Summary des bisherigen Verlaufs'));
  assert.ok(branchCtx.branchContextSummary?.includes('Markierte Bezugsstelle'));
  assert.ok(branchCtx.branchContextSummary?.includes('OpenTripPlanner 2 / Motis'));
  assert.ok(branchCtx.estimatedTokens < 350);
});

test('resolves intelligence presets including legacy stored model IDs', () => {
  assert.equal(resolveIntelligencePreset(undefined, 'gemini-4-hydrogen').id, 'flash-fast');
  assert.equal(resolveIntelligencePreset(undefined, 'gemini-4-hydrogen').thinkingLevel, 'LOW');
  assert.equal(
    resolveIntelligencePreset(undefined, 'gemini-3.1-flash-lite').id,
    'flash-lite-instant'
  );
  assert.equal(
    resolveIntelligencePreset(undefined, 'gemini-3.1-flash-lite').thinkingLevel,
    'MINIMAL'
  );
  assert.equal(resolveIntelligencePreset('flash-max').thinkingLevel, 'XHIGH');
  assert.ok(estimateTokens('Hallo Welt') >= 2);
  assert.equal(estimateTokens(''), 0);
  assert.equal(estimateTokens('   \n\t '), 0);
});

test('handles empty/null parentNodeId and skips error/empty nodes in full and compact modes', () => {
  let conv = createEmptyConversation('Edge Context');
  const emptyRes = buildSmartBranchContext(conv, null, { nextUserMessage: 'Hallo' });
  assert.deepEqual(emptyRes.history, []);
  assert.equal(emptyRes.isBranched, false);
  assert.equal(emptyRes.omittedMessagesCount, 0);
  assert.equal(emptyRes.estimatedTokens, estimateTokens('Hallo'));

  const u1 = addNode(conv, { id: 'u1', parentId: null, role: 'user', content: 'A'.repeat(400), createdAt: 100 });
  const errNode = addNode(u1.conversation, {
    id: 'm_err',
    parentId: 'u1',
    role: 'model',
    content: 'Fehlerhafte Antwort',
    createdAt: 101,
  });
  const withErr = updateNode(errNode.conversation, 'm_err', { error: 'Network error' });
  const m1 = addNode(withErr, {
    id: 'm1',
    parentId: 'm_err',
    role: 'model',
    content: 'B'.repeat(400),
    createdAt: 102,
  });
  conv = m1.conversation;

  const fullRes = buildSmartBranchContext(conv, 'm1', { mode: 'full', nextUserMessage: 'C'.repeat(40) });
  assert.equal(fullRes.history.length, 2);
  // 400 + 400 + 40 = 840 chars -> Math.ceil(840 / 4) = 210 tokens
  assert.equal(fullRes.estimatedTokens, 210);
});

test('compact mode keeps at most 4 recent verbatim turns and truncates very long verbatim messages', () => {
  let conv = createEmptyConversation('Long Branch');
  let parentId: string | null = null;
  for (let i = 1; i <= 6; i++) {
    const res = addNode(conv, {
      id: `n${i}`,
      parentId,
      role: i % 2 === 1 ? 'user' : 'model',
      content: i === 6 ? 'L'.repeat(1500) : `Nachricht ${i}`,
      createdAt: 100 + i,
    });
    conv = res.conversation;
    parentId = res.node.id;
  }

  const compactRes = buildSmartBranchContext(conv, 'n6', { mode: 'compact' });
  assert.equal(compactRes.history.length, 4);
  assert.equal(compactRes.omittedMessagesCount, 2);
  assert.ok(compactRes.history[3].text.endsWith('… [gekürzt]'));
  assert.ok(compactRes.history[3].text.length <= 1100);
});

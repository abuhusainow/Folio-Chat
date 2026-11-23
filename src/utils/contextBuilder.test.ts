import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSmartBranchContext, estimateTokens } from './contextBuilder';
import { createSeedConversations } from '../data/seedChats';
import { resolveIntelligencePreset } from '../types/chat';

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
});

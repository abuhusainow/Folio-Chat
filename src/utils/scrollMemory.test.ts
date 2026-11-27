import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  clearScrollMemoryForTests,
  consumeFreshJump,
  getOpenColumns,
  getScrollPosition,
  saveOpenColumns,
  saveScrollPosition,
} from './scrollMemory';

describe('scrollMemory & stale-jump protection', () => {
  it('saves and restores exact scroll offsets per view/column key', () => {
    clearScrollMemoryForTests();
    saveScrollPosition('chat:conv-1', 420);
    saveScrollPosition('column-y:conv-1:root-a', 315);
    saveScrollPosition('columns-x:conv-1', 600);

    assert.equal(getScrollPosition('chat:conv-1'), 420);
    assert.equal(getScrollPosition('column-y:conv-1:root-a'), 315);
    assert.equal(getScrollPosition('columns-x:conv-1'), 600);
    assert.equal(getScrollPosition('chat:unknown'), undefined);
  });

  it('preserves open Spalten windows across remounts', () => {
    clearScrollMemoryForTests();
    saveOpenColumns('conv-1', ['root-1', 'branch-2', 'branch-3']);
    assert.deepEqual(getOpenColumns('conv-1'), ['root-1', 'branch-2', 'branch-3']);
  });

  it('consumes each jump event at most once so remounting never replays scroll animations', () => {
    clearScrollMemoryForTests();
    assert.equal(consumeFreshJump('spalten', 1000), true);
    // Remounting with the same stale timestamp MUST return false!
    assert.equal(consumeFreshJump('spalten', 1000), false);
    assert.equal(consumeFreshJump('spalten', 999), false);
    // A brand-new click timestamp succeeds once
    assert.equal(consumeFreshJump('spalten', 2000), true);
    assert.equal(consumeFreshJump('spalten', 2000), false);
  });

  it('returns defensive copies from getOpenColumns and ignores non-finite/negative values', () => {
    clearScrollMemoryForTests();
    const input = ['root-1', 'branch-2'];
    saveOpenColumns('conv-copy', input);
    input.push('mutated-input');

    const loaded = getOpenColumns('conv-copy');
    assert.deepEqual(loaded, ['root-1', 'branch-2']);
    loaded?.push('mutated-output');
    assert.deepEqual(getOpenColumns('conv-copy'), ['root-1', 'branch-2']);

    saveScrollPosition('bad-neg', -10);
    saveScrollPosition('bad-nan', Number.NaN);
    saveScrollPosition('bad-inf', Number.POSITIVE_INFINITY);
    assert.equal(getScrollPosition('bad-neg'), undefined);
    assert.equal(getScrollPosition('bad-nan'), undefined);
    assert.equal(getScrollPosition('bad-inf'), undefined);

    // Non-finite or empty timestamps must return false and NEVER permanently lock the scope
    assert.equal(consumeFreshJump('scope-inf', undefined), false);
    assert.equal(consumeFreshJump('scope-inf', 0), false);
    assert.equal(consumeFreshJump('scope-inf', Number.NaN), false);
    assert.equal(consumeFreshJump('scope-inf', Number.POSITIVE_INFINITY), false);
    assert.equal(consumeFreshJump('scope-inf', 1000), true);
  });

  it('enforces MAX_ENTRIES (300) LRU eviction across scroll positions, open columns, and jump scopes', () => {
    clearScrollMemoryForTests();
    for (let i = 0; i < 305; i++) {
      saveScrollPosition(`k-${i}`, i);
      saveOpenColumns(`c-${i}`, [`r-${i}`]);
      consumeFreshJump(`s-${i}`, 1000 + i);
    }

    // Oldest 5 entries (0..4) evicted; newest (5..304) retained
    assert.equal(getScrollPosition('k-0'), undefined);
    assert.equal(getScrollPosition('k-4'), undefined);
    assert.equal(getScrollPosition('k-5'), 5);
    assert.equal(getScrollPosition('k-304'), 304);

    assert.equal(getOpenColumns('c-0'), undefined);
    assert.deepEqual(getOpenColumns('c-304'), ['r-304']);

    // Evicted jump scope s-0 accepts timestamp 1000 again, whereas retained s-304 rejects 1304
    assert.equal(consumeFreshJump('s-0', 1000), true);
    assert.equal(consumeFreshJump('s-304', 1304), false);
  });
});

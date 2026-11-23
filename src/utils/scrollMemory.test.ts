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
});

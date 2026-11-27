/**
 * Lightweight in-memory scroll & view-state restoration store.
 * Preserves exact scroll positions (vertical + horizontal) and open Spalten windows
 * across view switches (Flow <-> Spalten <-> Split <-> 2D-Baum) so views restore
 * synchronously in `useLayoutEffect` with zero motion or scroll-replay jank.
 */

const MAX_ENTRIES = 300;
const scrollPositions = new Map<string, number>();
const openColumnsByConv = new Map<string, string[]>();
const consumedJumpTimestamps = new Map<string, number>();

function setBounded<T>(map: Map<string, T>, key: string, value: T): void {
  if (map.has(key)) {
    map.delete(key);
  }
  map.set(key, value);
  if (map.size > MAX_ENTRIES) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
}

export function saveScrollPosition(key: string, offset: number): void {
  if (!Number.isFinite(offset) || offset < 0) return;
  setBounded(scrollPositions, key, offset);
}

export function getScrollPosition(key: string): number | undefined {
  return scrollPositions.get(key);
}

export function saveOpenColumns(convId: string, rootIds: string[]): void {
  setBounded(openColumnsByConv, convId, [...rootIds]);
}

export function getOpenColumns(convId: string): string[] | undefined {
  const cols = openColumnsByConv.get(convId);
  return cols ? [...cols] : undefined;
}

/**
 * Returns true ONLY if `triggeredAt` is strictly newer than the last jump event
 * already handled for `scope` (prevents stale jump events from replaying on remount).
 */
export function consumeFreshJump(scope: string, triggeredAt: number | undefined): boolean {
  if (!triggeredAt || !Number.isFinite(triggeredAt)) return false;
  const last = consumedJumpTimestamps.get(scope) ?? 0;
  if (triggeredAt <= last) return false;
  setBounded(consumedJumpTimestamps, scope, triggeredAt);
  return true;
}

export function clearScrollMemoryForTests(): void {
  scrollPositions.clear();
  openColumnsByConv.clear();
  consumedJumpTimestamps.clear();
}

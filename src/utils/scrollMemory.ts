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

export function saveScrollPosition(key: string, offset: number): void {
  if (!Number.isFinite(offset) || offset < 0) return;
  if (scrollPositions.has(key)) {
    scrollPositions.delete(key);
  }
  scrollPositions.set(key, offset);
  if (scrollPositions.size > MAX_ENTRIES) {
    const oldest = scrollPositions.keys().next().value;
    if (oldest !== undefined) scrollPositions.delete(oldest);
  }
}

export function getScrollPosition(key: string): number | undefined {
  return scrollPositions.get(key);
}

export function saveOpenColumns(convId: string, rootIds: string[]): void {
  openColumnsByConv.set(convId, [...rootIds]);
}

export function getOpenColumns(convId: string): string[] | undefined {
  return openColumnsByConv.get(convId);
}

/**
 * Returns true ONLY if `triggeredAt` is strictly newer than the last jump event
 * already handled for `scope` (prevents stale jump events from replaying on remount).
 */
export function consumeFreshJump(scope: string, triggeredAt: number | undefined): boolean {
  if (!triggeredAt) return false;
  const last = consumedJumpTimestamps.get(scope) ?? 0;
  if (triggeredAt <= last) return false;
  consumedJumpTimestamps.set(scope, triggeredAt);
  return true;
}

export function clearScrollMemoryForTests(): void {
  scrollPositions.clear();
  openColumnsByConv.clear();
  consumedJumpTimestamps.clear();
}

import type { BranchColorScope, ChatNode, Conversation } from '../types/chat';
import { hasChromeStorage, storageGet, storageSet } from '../extension/chromeApi';
import { CHROME_STORAGE_KEYS } from '../extension/types';
import { getPathToNode } from './treeOps';

/** Sentinel value meaning this tile explicitly cleared an inherited color back to default */
export const CLEAR_COLOR_SENTINEL = 'none';

export const DEFAULT_HIGHLIGHT_COLOR = '#FEF3C7';

export const DEFAULT_PASTEL_COLORS: string[] = [
  '#DBEAFE', // Pastell-Blau
  '#DCFCE7', // Pastell-Grün
  '#FEF3C7', // Pastell-Gelb
  '#FCE7F3', // Pastell-Rosa
  '#EDE9FE', // Pastell-Lila
];

export interface BranchColorPrefs {
  savedColors: string[];
  recentColors: string[];
  defaultScope: BranchColorScope;
  lastUsedHighlightColor?: string;
}

const LOCAL_STORAGE_KEY = CHROME_STORAGE_KEYS.COLOR_PREFS;

export function normalizeHexColor(hex: string): string {
  const cleaned = hex.trim().toUpperCase();
  if (/^#[0-9A-F]{6}$/.test(cleaned)) return cleaned;
  return '#DBEAFE';
}

export function createDefaultColorPrefs(): BranchColorPrefs {
  return {
    savedColors: [...DEFAULT_PASTEL_COLORS],
    recentColors: [...DEFAULT_PASTEL_COLORS],
    defaultScope: 'subtree',
  };
}

export function sanitizeColorPrefs(raw: unknown): BranchColorPrefs {
  if (!raw || typeof raw !== 'object') return createDefaultColorPrefs();
  const obj = raw as Partial<BranchColorPrefs>;

  const savedColors = Array.isArray(obj.savedColors)
    ? Array.from(
        new Set(
          obj.savedColors
            .filter((c): c is string => typeof c === 'string' && /^#[0-9a-fA-F]{6}$/.test(c.trim()))
            .map(normalizeHexColor)
        )
      )
    : [...DEFAULT_PASTEL_COLORS];

  const recentColors = Array.isArray(obj.recentColors)
    ? Array.from(
        new Set(
          obj.recentColors
            .filter((c): c is string => typeof c === 'string' && /^#[0-9a-fA-F]{6}$/.test(c.trim()))
            .map(normalizeHexColor)
        )
      )
    : [...savedColors.slice(0, 5)];

  const defaultScope: BranchColorScope = obj.defaultScope === 'branch' ? 'branch' : 'subtree';

  const lastUsedHighlightColor =
    typeof obj.lastUsedHighlightColor === 'string' &&
    /^#[0-9a-fA-F]{6}$/.test(obj.lastUsedHighlightColor.trim())
      ? normalizeHexColor(obj.lastUsedHighlightColor)
      : undefined;

  return {
    savedColors,
    recentColors,
    defaultScope,
    ...(lastUsedHighlightColor ? { lastUsedHighlightColor } : {}),
  };
}

export function loadColorPrefsSync(): BranchColorPrefs {
  try {
    const raw = window.localStorage.getItem(LOCAL_STORAGE_KEY);
    if (raw) {
      return sanitizeColorPrefs(JSON.parse(raw));
    }
  } catch {
    // Fall back to defaults
  }
  return createDefaultColorPrefs();
}

export async function loadColorPrefsAsync(): Promise<BranchColorPrefs> {
  if (hasChromeStorage()) {
    const stored = await storageGet<unknown>(CHROME_STORAGE_KEYS.COLOR_PREFS);
    if (stored) {
      return sanitizeColorPrefs(stored);
    }
  }
  return loadColorPrefsSync();
}

export function saveColorPrefs(prefs: BranchColorPrefs): void {
  try {
    window.localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore quota errors
  }
  if (hasChromeStorage()) {
    void storageSet(CHROME_STORAGE_KEYS.COLOR_PREFS, prefs);
  }
}

/**
 * Returns up to 5 colors for the quick-select row in the tile popup:
 * prioritizes the most recently used saved/default colors, then pads from savedColors.
 */
export function getQuickFiveColors(prefs: BranchColorPrefs): string[] {
  const savedSet = new Set(prefs.savedColors);
  const result: string[] = [];

  for (const c of prefs.recentColors) {
    if (savedSet.has(c) && !result.includes(c)) {
      result.push(c);
      if (result.length === 5) return result;
    }
  }

  for (const c of prefs.savedColors) {
    if (!result.includes(c)) {
      result.push(c);
      if (result.length === 5) return result;
    }
  }

  return result;
}

/**
 * Records a color as most-recently-used (if it's in `savedColors`) and optionally
 * adds it to `savedColors` when `persistAsDefault` is true.
 */
export function recordUsedColor(
  prefs: BranchColorPrefs,
  rawHex: string,
  persistAsDefault: boolean
): BranchColorPrefs {
  const hex = normalizeHexColor(rawHex);
  const savedColors =
    persistAsDefault && !prefs.savedColors.includes(hex)
      ? [...prefs.savedColors, hex]
      : prefs.savedColors;

  const isSaved = savedColors.includes(hex);
  const recentColors = isSaved
    ? [hex, ...prefs.recentColors.filter((c) => c !== hex)].slice(0, 12)
    : prefs.recentColors;

  return {
    ...prefs,
    savedColors,
    recentColors,
  };
}

export function removeSavedColor(prefs: BranchColorPrefs, rawHex: string): BranchColorPrefs {
  const hex = normalizeHexColor(rawHex);
  return {
    ...prefs,
    savedColors: prefs.savedColors.filter((c) => c !== hex),
    recentColors: prefs.recentColors.filter((c) => c !== hex),
  };
}

export function getLastUsedHighlightColor(prefs: BranchColorPrefs): string {
  if (
    typeof prefs.lastUsedHighlightColor === 'string' &&
    /^#[0-9a-fA-F]{6}$/.test(prefs.lastUsedHighlightColor.trim())
  ) {
    return normalizeHexColor(prefs.lastUsedHighlightColor);
  }
  return DEFAULT_HIGHLIGHT_COLOR;
}

export function recordUsedHighlightColor(
  prefs: BranchColorPrefs,
  rawHex: string
): BranchColorPrefs {
  return {
    ...prefs,
    lastUsedHighlightColor: normalizeHexColor(rawHex),
  };
}

const DEFAULT_HIGHLIGHT_EMOJI_BY_COLOR: Record<string, string> = {
  '#FEF3C7': '💡',
  '#DBEAFE': '🔖',
  '#DCFCE7': '✅',
  '#FCE7F3': '⚡',
  '#EDE9FE': '🎯',
};

export function getDefaultEmojiForColor(hex: string): string {
  const cleaned = hex.trim().toUpperCase();
  return DEFAULT_HIGHLIGHT_EMOJI_BY_COLOR[cleaned] ?? '💡';
}

export interface ResolvedBranchColor {
  color: string;
  scope: BranchColorScope;
  sourceNodeId: string;
  isInherited: boolean;
}

/**
 * Resolves the effective color for a specific tile (`nodeId`):
 * 1. If `nodeId` itself has `branchColor`:
 *    - If `branchColor === 'none'` (explicitly reset to default), returns `null`.
 *    - Otherwise returns `{ color, scope, sourceNodeId: nodeId, isInherited: false }`.
 * 2. Otherwise walks UP ancestors along `parentId`:
 *    - If an ancestor has `branchColor` with `scope === 'subtree'` ("Kachel + Sub-Kacheln"):
 *      - If `ancestor.branchColor === 'none'`, stops inheritance and returns `null`.
 *      - Otherwise returns that ancestor's color (`isInherited: true`).
 *    - If an ancestor has `scope === 'branch'` ("Nur diese Kachel"), skips it so it only colors that single tile!
 *
 * Because this is resolved dynamically from the tree, any new tiles or sub-branches added
 * under a `'subtree'`-colored tile automatically inherit its color until overridden.
 */
export function resolveNodeBranchColor(
  conv: Conversation,
  nodeId: string
): ResolvedBranchColor | null {
  const node = conv.nodes[nodeId];
  if (!node) return null;

  if (node.branchColor) {
    if (node.branchColor === CLEAR_COLOR_SENTINEL) {
      return null;
    }
    return {
      color: node.branchColor,
      scope: node.branchColorScope ?? 'subtree',
      sourceNodeId: node.id,
      isInherited: false,
    };
  }

  // Walk ancestors strictly above `nodeId`
  const path = getPathToNode(conv, nodeId);
  for (let i = path.length - 2; i >= 0; i--) {
    const ancestor = path[i];
    if (!ancestor.branchColor) continue;
    const ancestorScope = ancestor.branchColorScope ?? 'subtree';
    if (ancestorScope === 'subtree') {
      if (ancestor.branchColor === CLEAR_COLOR_SENTINEL) {
        return null;
      }
      return {
        color: ancestor.branchColor,
        scope: 'subtree',
        sourceNodeId: ancestor.id,
        isInherited: true,
      };
    }
  }

  return null;
}

/**
 * Checks whether any ancestor strictly above `nodeId` (excluding any IDs in `ignoredIds`)
 * provides an active `'subtree'` branch color. Mirrors the ancestor-walk rules of
 * `resolveNodeBranchColor`, including stopping when a `'subtree'`-scoped `CLEAR_COLOR_SENTINEL`
 * is encountered and skipping `'branch'`-scoped ancestors.
 */
function hasActiveSubtreeAncestor(
  nodes: Record<string, ChatNode>,
  nodeId: string,
  ignoredIds?: ReadonlySet<string>
): boolean {
  const start = nodes[nodeId];
  if (!start) return false;

  const visited = new Set<string>([nodeId]);
  let currentId = start.parentId;

  while (currentId && nodes[currentId] && !visited.has(currentId)) {
    visited.add(currentId);
    const ancestor = nodes[currentId];
    if (!ignoredIds?.has(currentId) && ancestor.branchColor) {
      const ancestorScope = ancestor.branchColorScope ?? 'subtree';
      if (ancestorScope === 'subtree') {
        return ancestor.branchColor !== CLEAR_COLOR_SENTINEL;
      }
    }
    currentId = ancestor.parentId;
  }

  return false;
}

/**
 * Collects all strict descendant IDs below `rootId` (walking `parentId` links).
 */
function collectDescendantIds(nodes: Record<string, ChatNode>, rootId: string): string[] {
  const childrenByParent = new Map<string, string[]>();
  for (const node of Object.values(nodes)) {
    if (!node.parentId) continue;
    const list = childrenByParent.get(node.parentId);
    if (list) {
      list.push(node.id);
    } else {
      childrenByParent.set(node.parentId, [node.id]);
    }
  }

  const descendants: string[] = [];
  const visited = new Set<string>([rootId]);
  const queue = [...(childrenByParent.get(rootId) ?? [])];

  while (queue.length > 0) {
    const id = queue.shift()!;
    if (visited.has(id)) continue;
    visited.add(id);
    descendants.push(id);
    const children = childrenByParent.get(id);
    if (children) {
      for (const childId of children) {
        if (!visited.has(childId)) queue.push(childId);
      }
    }
  }

  return descendants;
}

/**
 * Pure mutation helper for setting or clearing the branch color on a single tile
 * (and optionally its paired hidden user node when `showUserTiles=false`).
 *
 * - Assigning (`color: string`):
 *   - Sets `{ branchColor: color, branchColorScope: scope }` on `nodeId`.
 *   - If `scope === 'subtree'`, also clears any older explicit `branchColor` / `CLEAR_COLOR_SENTINEL`
 *     overrides on strict descendants of `nodeId` so the entire subtree immediately receives the
 *     latest color (while any later single-tile edit on a descendant can override it again).
 *   - If `pairedHiddenUserId` is provided, sets `{ branchColor: color, branchColorScope: 'branch' }`
 *     on the hidden user node so Entries/Columns views stay in sync without bleeding into
 *     sibling model branches under the same user node.
 * - Clearing (`color: null`):
 *   - If `scope === 'subtree'`, clears all strict descendants to `undefined` and sets `nodeId` to
 *     `{ branchColor: CLEAR_COLOR_SENTINEL, branchColorScope: 'subtree' }` if an unselected ancestor
 *     provides an active `'subtree'` color (neutralizing `nodeId` and its whole subtree), or
 *     `undefined` otherwise.
 *   - If `scope === 'branch'`, neutralizes only `nodeId` (and `pairedHiddenUserId`) with
 *     `{ branchColor: CLEAR_COLOR_SENTINEL, branchColorScope: 'branch' }` when inherited, leaving
 *     descendants untouched.
 */
export function applySingleNodeBranchColor(
  nodes: Record<string, ChatNode>,
  nodeId: string,
  color: string | null,
  scope: BranchColorScope,
  pairedHiddenUserId?: string
): Record<string, ChatNode> {
  const target = nodes[nodeId];
  if (!target) return nodes;

  const validPairedId =
    pairedHiddenUserId && pairedHiddenUserId !== nodeId && nodes[pairedHiddenUserId]
      ? pairedHiddenUserId
      : undefined;

  const nextNodes: Record<string, ChatNode> = { ...nodes };

  if (color === null) {
    const ignoredIds = new Set<string>([nodeId]);
    if (validPairedId) ignoredIds.add(validPairedId);

    const targetHasAncestor = hasActiveSubtreeAncestor(nodes, nodeId, ignoredIds);
    nextNodes[nodeId] = targetHasAncestor
      ? {
          ...target,
          branchColor: CLEAR_COLOR_SENTINEL,
          branchColorScope: scope === 'subtree' ? 'subtree' : 'branch',
        }
      : { ...target, branchColor: undefined, branchColorScope: undefined };

    if (scope === 'subtree') {
      for (const descId of collectDescendantIds(nodes, nodeId)) {
        const desc = nodes[descId];
        if (desc && (desc.branchColor !== undefined || desc.branchColorScope !== undefined)) {
          nextNodes[descId] = {
            ...desc,
            branchColor: undefined,
            branchColorScope: undefined,
          };
        }
      }
    }

    if (validPairedId) {
      const pairedNode = nodes[validPairedId];
      const pairedHasAncestor = hasActiveSubtreeAncestor(nodes, validPairedId, ignoredIds);
      nextNodes[validPairedId] = pairedHasAncestor
        ? { ...pairedNode, branchColor: CLEAR_COLOR_SENTINEL, branchColorScope: 'branch' }
        : { ...pairedNode, branchColor: undefined, branchColorScope: undefined };
    }

    return nextNodes;
  }

  nextNodes[nodeId] = {
    ...target,
    branchColor: color,
    branchColorScope: scope,
  };

  if (scope === 'subtree') {
    for (const descId of collectDescendantIds(nodes, nodeId)) {
      const desc = nodes[descId];
      if (desc && (desc.branchColor !== undefined || desc.branchColorScope !== undefined)) {
        nextNodes[descId] = {
          ...desc,
          branchColor: undefined,
          branchColorScope: undefined,
        };
      }
    }
  }

  if (validPairedId) {
    nextNodes[validPairedId] = {
      ...nodes[validPairedId],
      branchColor: color,
      branchColorScope: 'branch',
    };
  }

  return nextNodes;
}

/**
 * Pure mutation helper for setting or clearing the branch color across multiple selected tiles.
 *
 * - Assigning (`color: string`):
 *   Always applies `{ branchColor: color, branchColorScope: 'branch' }` to every valid node in
 *   `nodeIds`, never `'subtree'`, so unselected sibling branches and unselected descendants are
 *   never accidentally colored.
 * - Clearing (`color: null`):
 *   Treats all `nodeIds` as cleared, then for each node checks whether any unselected ancestor
 *   provides an active `'subtree'` color. If so, sets
 *   `{ branchColor: CLEAR_COLOR_SENTINEL, branchColorScope: 'branch' }` so only the selected
 *   tile is neutralized while unselected descendants still inherit the ancestor's `'subtree'` color.
 *   Otherwise clears to `{ branchColor: undefined, branchColorScope: undefined }`.
 */
export function applyMultiNodeBranchColor(
  nodes: Record<string, ChatNode>,
  nodeIds: string[],
  color: string | null
): Record<string, ChatNode> {
  if (nodeIds.length === 0) return nodes;

  const targetIds = Array.from(new Set(nodeIds.filter((id) => Boolean(nodes[id]))));
  if (targetIds.length === 0) return nodes;

  const nextNodes: Record<string, ChatNode> = { ...nodes };

  if (color !== null) {
    for (const id of targetIds) {
      nextNodes[id] = {
        ...nodes[id],
        branchColor: color,
        branchColorScope: 'branch',
      };
    }
    return nextNodes;
  }

  const selectedSet = new Set<string>(targetIds);
  for (const id of targetIds) {
    const inheritedFromUnselected = hasActiveSubtreeAncestor(nodes, id, selectedSet);
    nextNodes[id] = inheritedFromUnselected
      ? { ...nodes[id], branchColor: CLEAR_COLOR_SENTINEL, branchColorScope: 'branch' }
      : { ...nodes[id], branchColor: undefined, branchColorScope: undefined };
  }

  return nextNodes;
}

function parseHexRgb(hex: string): [number, number, number] {
  const clean = normalizeHexColor(hex).slice(1);
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

export function hexToRgba(hex: string, alpha: number): string {
  const [r, g, b] = parseHexRgb(hex);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/**
 * Produces a darker, crisp accent color from a pastel hex (great for borders & SVG edges).
 */
export function darkenHex(hex: string, factor = 0.62): string {
  const [r, g, b] = parseHexRgb(hex);
  const dr = Math.max(0, Math.min(255, Math.round(r * factor)));
  const dg = Math.max(0, Math.min(255, Math.round(g * factor)));
  const db = Math.max(0, Math.min(255, Math.round(b * factor)));
  return `#${dr.toString(16).padStart(2, '0')}${dg.toString(16).padStart(2, '0')}${db.toString(16).padStart(2, '0')}`;
}

export function getNoteHighlightCssVars(hex: string, isDark: boolean): Record<string, string> {
  const base = normalizeHexColor(hex);
  if (isDark) {
    return {
      '--note-hl-bg': hexToRgba(base, 0.22),
      '--note-hl-bg-hover': hexToRgba(base, 0.34),
      '--note-hl-border': hexToRgba(base, 0.55),
      '--note-hl-accent': base,
      '--note-hl-solid': base,
    };
  }
  return {
    '--note-hl-bg': hexToRgba(base, 0.55),
    '--note-hl-bg-hover': hexToRgba(base, 0.82),
    '--note-hl-border': darkenHex(base, 0.72),
    '--note-hl-accent': darkenHex(base, 0.48),
    '--note-hl-solid': base,
  };
}

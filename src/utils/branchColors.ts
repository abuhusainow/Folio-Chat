import type { BranchColorScope, Conversation } from '../types/chat';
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

export type ShortcutActionId =
  | 'queueBranch'
  | 'highlightSelection'
  | 'prevColumn'
  | 'nextColumn'
  | 'toggleOverlay';

export interface ShortcutBinding {
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  meta: boolean;
  /** Normalized key: lowercase ASCII letter/digit ('b', 'y', '1') or key name ('ArrowLeft', 'F2', etc.) */
  key: string;
}

export type ShortcutMap = Record<ShortcutActionId, ShortcutBinding>;

export interface ShortcutActionMeta {
  id: ShortcutActionId;
  label: string;
  description: string;
}

export const SHORTCUT_STORAGE_KEY = 'folio_chat_shortcuts_v1';

export const SHORTCUT_ACTIONS: readonly ShortcutActionMeta[] = [
  {
    id: 'queueBranch',
    label: 'Vormerken',
    description: 'Markierten Text (oder aktuelle Antwort) in der Branch-Merkliste vormerken',
  },
  {
    id: 'highlightSelection',
    label: 'Markieren',
    description: 'Ausgewählte Textstelle farbig markieren und in Notes sammeln',
  },
  {
    id: 'prevColumn',
    label: 'Linkes Fenster',
    description: 'In der Spaltenansicht zum vorherigen Fenster wechseln',
  },
  {
    id: 'nextColumn',
    label: 'Rechtes Fenster',
    description: 'In der Spaltenansicht zum nächsten Fenster wechseln',
  },
  {
    id: 'toggleOverlay',
    label: 'Folio Chat umschalten',
    description: 'Folio-Chat-Overlay über Gemini ein- oder ausblenden',
  },
] as const;

export interface PlatformNavigatorLike {
  userAgentData?: { platform?: string };
  platform?: string;
  userAgent?: string;
}

/**
 * Detects whether the current device is running Windows.
 */
export function isWindowsPlatform(nav?: PlatformNavigatorLike): boolean {
  const target: PlatformNavigatorLike | undefined =
    nav ?? (typeof navigator !== 'undefined' ? (navigator as unknown as PlatformNavigatorLike) : undefined);
  if (!target) return false;
  const raw =
    target.userAgentData?.platform ||
    target.platform ||
    target.userAgent ||
    '';
  return /win/i.test(raw);
}

/**
 * Returns OS-appropriate default keyboard shortcuts.
 * On Windows, Ctrl (Strg) is used instead of Alt, with Strg+B for Vormerken and Strg+Y for Markieren.
 */
export function getDefaultShortcuts(isWindows: boolean = isWindowsPlatform()): ShortcutMap {
  if (isWindows) {
    return {
      queueBranch: { ctrl: true, alt: false, shift: false, meta: false, key: 'b' },
      highlightSelection: { ctrl: true, alt: false, shift: false, meta: false, key: 'y' },
      prevColumn: { ctrl: true, alt: false, shift: false, meta: false, key: 'ArrowLeft' },
      nextColumn: { ctrl: true, alt: false, shift: false, meta: false, key: 'ArrowRight' },
      toggleOverlay: { ctrl: true, alt: false, shift: true, meta: false, key: 'f' },
    };
  }
  return {
    queueBranch: { ctrl: false, alt: true, shift: false, meta: false, key: 'b' },
    highlightSelection: { ctrl: false, alt: true, shift: false, meta: false, key: 'h' },
    prevColumn: { ctrl: false, alt: true, shift: false, meta: false, key: 'ArrowLeft' },
    nextColumn: { ctrl: false, alt: true, shift: false, meta: false, key: 'ArrowRight' },
    toggleOverlay: { ctrl: false, alt: true, shift: false, meta: false, key: 'f' },
  };
}

const MODIFIER_ONLY_KEYS = new Set([
  'Control',
  'Alt',
  'Shift',
  'Meta',
  'AltGraph',
  'OS',
  'CapsLock',
  'NumLock',
  'ScrollLock',
]);

export function isValidShortcutBinding(value: unknown): value is ShortcutBinding {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Record<string, unknown>;
  if (
    typeof candidate.ctrl !== 'boolean' ||
    typeof candidate.alt !== 'boolean' ||
    typeof candidate.shift !== 'boolean' ||
    typeof candidate.meta !== 'boolean' ||
    typeof candidate.key !== 'string'
  ) {
    return false;
  }
  const trimmed = candidate.key.trim();
  if (!trimmed || MODIFIER_ONLY_KEYS.has(trimmed)) return false;
  const isFnKey = /^F([1-9]|1[0-2])$/i.test(trimmed);
  const hasPrimaryModifier = candidate.ctrl || candidate.alt || candidate.meta;
  return isFnKey || hasPrimaryModifier;
}

export function normalizeShortcuts(
  raw: unknown,
  isWindows: boolean = isWindowsPlatform()
): ShortcutMap {
  const defaults = getDefaultShortcuts(isWindows);
  if (!raw || typeof raw !== 'object') return defaults;
  const record = raw as Record<string, unknown>;
  const result: ShortcutMap = { ...defaults };
  for (const action of SHORTCUT_ACTIONS) {
    const candidate = record[action.id];
    if (isValidShortcutBinding(candidate)) {
      result[action.id] = {
        ctrl: candidate.ctrl,
        alt: candidate.alt,
        shift: candidate.shift,
        meta: candidate.meta,
        key: normalizeKeyName(candidate.key),
      };
    }
  }
  return result;
}

function normalizeKeyName(key: string): string {
  const trimmed = key.trim();
  if (trimmed.length === 1 && /^[a-z0-9]$/i.test(trimmed)) {
    return trimmed.toLowerCase();
  }
  if (/^F([1-9]|1[0-2])$/i.test(trimmed)) {
    return trimmed.toUpperCase();
  }
  return trimmed;
}

export function loadShortcutsFromLocalStorage(
  isWindows: boolean = isWindowsPlatform()
): ShortcutMap {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return getDefaultShortcuts(isWindows);
    }
    const raw = window.localStorage.getItem(SHORTCUT_STORAGE_KEY);
    if (!raw) return getDefaultShortcuts(isWindows);
    return normalizeShortcuts(JSON.parse(raw), isWindows);
  } catch {
    return getDefaultShortcuts(isWindows);
  }
}

export function saveShortcutsToLocalStorage(shortcuts: ShortcutMap): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(SHORTCUT_STORAGE_KEY, JSON.stringify(shortcuts));
    }
  } catch {
    // Ignore storage quota / privacy errors
  }
}

export interface KeyboardEventLike {
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
  key: string;
  code?: string;
}

/**
 * Checks whether a KeyboardEvent matches a ShortcutBinding.
 * Respects keyboard layouts (e.g., German QWERTZ Ctrl+Y vs Ctrl+Z) while
 * still handling macOS Option+letter dead/special characters via `event.code`.
 */
export function matchesShortcut(
  event: KeyboardEventLike,
  binding: ShortcutBinding
): boolean {
  if (
    Boolean(event.ctrlKey) !== binding.ctrl ||
    Boolean(event.altKey) !== binding.alt ||
    Boolean(event.shiftKey) !== binding.shift ||
    Boolean(event.metaKey) !== binding.meta
  ) {
    return false;
  }

  const target = binding.key.toLowerCase();
  const evKey = (event.key || '').toLowerCase();

  if (evKey === target) {
    return true;
  }

  // On macOS, Option+letter produces special symbols (e.g., Option+B -> '∫', Option+H -> 'ª').
  // Fall back to `event.code` ONLY when Alt is active and `event.key` is not a plain ASCII letter/digit,
  // so QWERTZ Ctrl+Z (key='z', code='KeyY') never falsely triggers Ctrl+Y.
  if (binding.alt && !/^[a-z0-9]$/.test(evKey) && event.code) {
    if (target.length === 1 && /^[a-z]$/.test(target)) {
      return event.code === `Key${target.toUpperCase()}`;
    }
    if (target.length === 1 && /^[0-9]$/.test(target)) {
      return event.code === `Digit${target}`;
    }
  }

  return false;
}

const ALLOWED_SPECIAL_KEYS = new Set([
  'ArrowLeft',
  'ArrowRight',
  'ArrowUp',
  'ArrowDown',
]);

/**
 * Captures a new ShortcutBinding from a user keydown event inside the shortcut recorder.
 * Returns `null` if the pressed key is modifier-only or not valid as a shortcut.
 */
export function captureShortcutFromEvent(
  event: KeyboardEventLike
): ShortcutBinding | null {
  if (!event.key || MODIFIER_ONLY_KEYS.has(event.key)) {
    return null;
  }

  let normalizedKey: string | null = null;

  if (event.key.length === 1 && /^[a-z0-9]$/i.test(event.key)) {
    normalizedKey = event.key.toLowerCase();
  } else if (event.altKey && event.code && /^Key[A-Z]$/.test(event.code)) {
    normalizedKey = event.code.slice(3).toLowerCase();
  } else if (event.altKey && event.code && /^Digit[0-9]$/.test(event.code)) {
    normalizedKey = event.code.slice(5);
  } else if (ALLOWED_SPECIAL_KEYS.has(event.key)) {
    normalizedKey = event.key;
  } else if (/^F([1-9]|1[0-2])$/i.test(event.key)) {
    normalizedKey = event.key.toUpperCase();
  }

  if (!normalizedKey) return null;

  const isFnKey = /^F([1-9]|1[0-2])$/.test(normalizedKey);
  const hasPrimaryModifier = Boolean(event.ctrlKey || event.altKey || event.metaKey);
  if (!isFnKey && !hasPrimaryModifier) {
    return null;
  }

  return {
    ctrl: Boolean(event.ctrlKey),
    alt: Boolean(event.altKey),
    shift: Boolean(event.shiftKey),
    meta: Boolean(event.metaKey),
    key: normalizedKey,
  };
}

/**
 * Formats a ShortcutBinding for UI display (badges, tooltips, settings).
 * Uses German "Strg" on Windows and "Ctrl" on non-Windows.
 */
export function formatShortcut(
  binding: ShortcutBinding,
  isWindows: boolean = isWindowsPlatform()
): string {
  const parts: string[] = [];
  if (binding.ctrl) parts.push(isWindows ? 'Strg' : 'Ctrl');
  if (binding.alt) parts.push('Alt');
  if (binding.shift) parts.push('Shift');
  if (binding.meta) parts.push(isWindows ? 'Win' : '⌘');

  let keyLabel = binding.key;
  if (binding.key === 'ArrowLeft') keyLabel = '←';
  else if (binding.key === 'ArrowRight') keyLabel = '→';
  else if (binding.key === 'ArrowUp') keyLabel = '↑';
  else if (binding.key === 'ArrowDown') keyLabel = '↓';
  else if (binding.key.length === 1) keyLabel = binding.key.toUpperCase();

  parts.push(keyLabel);
  return parts.join('+');
}

export function shortcutsEqual(a: ShortcutBinding, b: ShortcutBinding): boolean {
  return (
    a.ctrl === b.ctrl &&
    a.alt === b.alt &&
    a.shift === b.shift &&
    a.meta === b.meta &&
    a.key.toLowerCase() === b.key.toLowerCase()
  );
}

export function isShortcutMapDefault(
  map: ShortcutMap,
  isWindows: boolean = isWindowsPlatform()
): boolean {
  const defaults = getDefaultShortcuts(isWindows);
  return SHORTCUT_ACTIONS.every((action) =>
    shortcutsEqual(map[action.id], defaults[action.id])
  );
}

/**
 * Finds another action that already uses the same shortcut binding, if any.
 */
export function findConflictingAction(
  map: ShortcutMap,
  actionId: ShortcutActionId,
  candidate: ShortcutBinding
): ShortcutActionId | null {
  for (const action of SHORTCUT_ACTIONS) {
    if (action.id === actionId) continue;
    if (shortcutsEqual(map[action.id], candidate)) {
      return action.id;
    }
  }
  return null;
}

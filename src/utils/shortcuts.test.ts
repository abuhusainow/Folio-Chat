import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  captureShortcutFromEvent,
  findConflictingAction,
  formatShortcut,
  getDefaultShortcuts,
  isShortcutMapDefault,
  isValidShortcutBinding,
  isWindowsPlatform,
  matchesShortcut,
  normalizeShortcuts,
} from './shortcuts';

describe('shortcuts utility', () => {
  it('detects Windows vs macOS platforms accurately', () => {
    assert.equal(isWindowsPlatform({ platform: 'Win32' }), true);
    assert.equal(isWindowsPlatform({ userAgentData: { platform: 'Windows' } }), true);
    assert.equal(isWindowsPlatform({ userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' }), true);
    assert.equal(isWindowsPlatform({ platform: 'MacIntel' }), false);
    assert.equal(isWindowsPlatform({ userAgentData: { platform: 'macOS' } }), false);
    assert.equal(isWindowsPlatform({ platform: 'Linux x86_64' }), false);
  });

  it('provides Strg+B and Strg+Y defaults on Windows and Alt+B / Alt+H on macOS', () => {
    const win = getDefaultShortcuts(true);
    assert.equal(formatShortcut(win.queueBranch, true), 'Strg+B');
    assert.equal(formatShortcut(win.highlightSelection, true), 'Strg+Y');
    assert.equal(formatShortcut(win.prevColumn, true), 'Strg+←');
    assert.equal(formatShortcut(win.nextColumn, true), 'Strg+→');
    assert.equal(formatShortcut(win.toggleOverlay, true), 'Strg+Shift+F');

    const mac = getDefaultShortcuts(false);
    assert.equal(formatShortcut(mac.queueBranch, false), 'Alt+B');
    assert.equal(formatShortcut(mac.highlightSelection, false), 'Alt+H');
    assert.equal(formatShortcut(mac.prevColumn, false), 'Alt+←');
    assert.equal(formatShortcut(mac.nextColumn, false), 'Alt+→');
    assert.equal(formatShortcut(mac.toggleOverlay, false), 'Alt+F');
  });

  it('matches Windows Ctrl+Y on German QWERTZ without hijacking Ctrl+Z', () => {
    const win = getDefaultShortcuts(true);
    // On German QWERTZ, pressing Ctrl+Y sends key='y', code='KeyZ'
    assert.equal(
      matchesShortcut(
        { ctrlKey: true, altKey: false, shiftKey: false, metaKey: false, key: 'y', code: 'KeyZ' },
        win.highlightSelection
      ),
      true
    );
    // On German QWERTZ, pressing Ctrl+Z sends key='z', code='KeyY' — must NOT match Ctrl+Y
    assert.equal(
      matchesShortcut(
        { ctrlKey: true, altKey: false, shiftKey: false, metaKey: false, key: 'z', code: 'KeyY' },
        win.highlightSelection
      ),
      false
    );
  });

  it('matches macOS Option+B special character via event.code fallback', () => {
    const mac = getDefaultShortcuts(false);
    assert.equal(
      matchesShortcut(
        { ctrlKey: false, altKey: true, shiftKey: false, metaKey: false, key: '∫', code: 'KeyB' },
        mac.queueBranch
      ),
      true
    );
    assert.equal(
      matchesShortcut(
        { ctrlKey: false, altKey: true, shiftKey: false, metaKey: false, key: 'ª', code: 'KeyH' },
        mac.highlightSelection
      ),
      true
    );
  });

  it('captures valid shortcuts and rejects bare letters or modifier-only events', () => {
    assert.equal(
      captureShortcutFromEvent({ ctrlKey: true, altKey: false, shiftKey: false, metaKey: false, key: 'Control' }),
      null
    );
    assert.equal(
      captureShortcutFromEvent({ ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, key: 'b' }),
      null
    );
    assert.equal(
      captureShortcutFromEvent({ ctrlKey: false, altKey: false, shiftKey: true, metaKey: false, key: 'B' }),
      null
    );
    assert.deepEqual(
      captureShortcutFromEvent({ ctrlKey: true, altKey: false, shiftKey: false, metaKey: false, key: 'K', code: 'KeyK' }),
      { ctrl: true, alt: false, shift: false, meta: false, key: 'k' }
    );
    assert.deepEqual(
      captureShortcutFromEvent({ ctrlKey: false, altKey: true, shiftKey: false, metaKey: false, key: '∫', code: 'KeyB' }),
      { ctrl: false, alt: true, shift: false, meta: false, key: 'b' }
    );
  });

  it('normalizes partial/invalid stored configs and detects conflicts', () => {
    const normalized = normalizeShortcuts(
      {
        queueBranch: { ctrl: true, alt: false, shift: false, meta: false, key: 'Q' },
        highlightSelection: { invalid: true },
      },
      true
    );
    assert.equal(formatShortcut(normalized.queueBranch, true), 'Strg+Q');
    assert.equal(formatShortcut(normalized.highlightSelection, true), 'Strg+Y');
    assert.equal(isShortcutMapDefault(normalized, true), false);
    assert.equal(isShortcutMapDefault(getDefaultShortcuts(true), true), true);

    assert.equal(
      findConflictingAction(normalized, 'highlightSelection', normalized.queueBranch),
      'queueBranch'
    );
    assert.equal(
      findConflictingAction(normalized, 'queueBranch', normalized.queueBranch),
      null
    );
  });

  it('rejects modifier-only keys in isValidShortcutBinding, trims stored keys, and supports bare F-keys', () => {
    assert.equal(
      isValidShortcutBinding({ ctrl: true, alt: false, shift: false, meta: false, key: 'Control' }),
      false
    );
    assert.equal(
      isValidShortcutBinding({ ctrl: false, alt: true, shift: false, meta: false, key: '  Shift  ' }),
      false
    );
    assert.equal(
      isValidShortcutBinding({ ctrl: false, alt: false, shift: false, meta: false, key: 'F2' }),
      true
    );

    const normalized = normalizeShortcuts(
      {
        queueBranch: { ctrl: true, alt: false, shift: false, meta: false, key: '  K  ' },
        highlightSelection: { ctrl: true, alt: false, shift: false, meta: false, key: 'Control' },
      },
      true
    );
    assert.equal(normalized.queueBranch.key, 'k');
    assert.equal(
      matchesShortcut(
        { ctrlKey: true, altKey: false, shiftKey: false, metaKey: false, key: 'k', code: 'KeyK' },
        normalized.queueBranch
      ),
      true
    );
    // Extra modifier must NOT match
    assert.equal(
      matchesShortcut(
        { ctrlKey: true, altKey: false, shiftKey: true, metaKey: false, key: 'k', code: 'KeyK' },
        normalized.queueBranch
      ),
      false
    );
    // Modifier-only key fell back to Windows default (Strg+Y)
    assert.equal(formatShortcut(normalized.highlightSelection, true), 'Strg+Y');
  });
});

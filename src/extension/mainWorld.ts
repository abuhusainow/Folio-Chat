/**
 * Folio Chat — MAIN World Helper Script (`world: "MAIN"`, `run_at: "document_start"`)
 *
 * Runs inside https://gemini.google.com's MAIN JS world BEFORE Gemini's scripts execute:
 * 1. Intercepts `URL.createObjectURL` & `URL.revokeObjectURL` so short-lived AI-generated
 *    `blob:` images, animated GIFs, videos, and `blob:` HTML mini-app frames are captured
 *    losslessly before Gemini can revoke them.
 * 2. Reads complete, untruncated source code directly from CodeMirror 6 (`cmView.view.state.doc`),
 *    CodeMirror 5, and Monaco editors inside Gemini Canvas / Mini-App panels (eliminating
 *    virtualized-scroll truncation).
 *
 * Communicates with the isolated content script via `CustomEvent` (`folio-main-req` / `folio-main-res`).
 */

(() => {
  const GUARD_KEY = '__folioMainWorldInstalled_v1__';
  const win = window as unknown as Record<string, unknown>;
  if (win[GUARD_KEY]) return;
  win[GUARD_KEY] = true;

  const MAX_BLOB_BYTES = 25 * 1024 * 1024;
  const MAX_BLOB_ENTRIES = 120;
  const REVOKE_GRACE_MS = 60_000;

  interface StoredBlobEntry {
    blob: Blob;
    mime: string;
    createdAt: number;
  }

  const blobStore = new Map<string, StoredBlobEntry>();
  const pendingRevokeTimers = new Map<string, number>();

  interface CapturedHtmlEntry {
    html: string;
    title: string;
    createdAt: number;
  }
  const capturedHtmlDocs: CapturedHtmlEntry[] = [];
  const MAX_CAPTURED_HTML = 16;

  function looksLikeCompleteHtmlDoc(str: string): boolean {
    if (typeof str !== 'string') return false;
    const len = str.length;
    if (len < 120 || len > 2_000_000) return false;
    return (
      (/<!doctype\s+html/i.test(str) || /<html[\s>]/i.test(str)) &&
      /<\/html>/i.test(str)
    );
  }

  function rememberCapturedHtml(raw: string): void {
    const html = raw.trim();
    if (!looksLikeCompleteHtmlDoc(html)) return;
    const titleMatch = html.match(/<title[^>]*>([^<]{1,120})<\/title>/i);
    const h1Match = html.match(/<h1[^>]*>([^<]{1,100})<\/h1>/i);
    const title = (titleMatch?.[1] || h1Match?.[1] || '').trim();
    const existingIdx = capturedHtmlDocs.findIndex((d) => d.html === html);
    if (existingIdx !== -1) {
      capturedHtmlDocs.splice(existingIdx, 1);
    }
    capturedHtmlDocs.push({ html, title, createdAt: Date.now() });
    if (capturedHtmlDocs.length > MAX_CAPTURED_HTML) {
      capturedHtmlDocs.shift();
    }
  }

  function scanValueForHtml(val: unknown, depth = 0, visited?: WeakSet<object>): void {
    if (depth > 8 || val == null) return;
    if (typeof val === 'string') {
      if (val.length >= 120 && val.includes('<')) {
        rememberCapturedHtml(val);
        // Handle JSON-encoded RPC / MessagePort envelopes containing HTML
        const first = val.trimStart()[0];
        if (
          depth < 6 &&
          (first === '{' || first === '[') &&
          (/<!doctype\s+html|<html[\s>]/i.test(val) || /\\u003c/i.test(val))
        ) {
          try {
            const parsed: unknown = JSON.parse(val);
            scanValueForHtml(parsed, depth + 1, visited);
          } catch {
            // Not valid JSON
          }
        }
      }
      return;
    }
    if (typeof val !== 'object') return;
    if (val instanceof Node || val === window) return;
    const seen = visited ?? new WeakSet<object>();
    if (seen.has(val)) return;
    seen.add(val);

    if (Array.isArray(val)) {
      const limit = Math.min(val.length, 48);
      for (let i = 0; i < limit; i++) {
        scanValueForHtml(val[i], depth + 1, seen);
      }
      return;
    }
    try {
      const keys = Object.keys(val as Record<string, unknown>);
      const limit = Math.min(keys.length, 48);
      for (let i = 0; i < limit; i++) {
        scanValueForHtml((val as Record<string, unknown>)[keys[i]], depth + 1, seen);
      }
    } catch {
      // Ignore exotic host objects
    }
  }

  // Capture complete HTML assigned to any iframe.srcdoc (property or setAttribute)
  // or sent over MessagePort.postMessage (Gemini Canvas / Mini-App bootstrap to *.scf.usercontent.goog)
  try {
    const srcdocDesc = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, 'srcdoc');
    if (srcdocDesc?.set && srcdocDesc.configurable) {
      Object.defineProperty(HTMLIFrameElement.prototype, 'srcdoc', {
        ...srcdocDesc,
        set(value: string) {
          try {
            if (typeof value === 'string') rememberCapturedHtml(value);
          } catch {
            // Never disrupt Gemini
          }
          srcdocDesc.set!.call(this, value);
        },
      });
    }
  } catch {
    // Ignore if non-configurable
  }

  try {
    const origSetAttribute = Element.prototype.setAttribute;
    Element.prototype.setAttribute = function patchedSetAttribute(name: string, value: string) {
      try {
        if (typeof name === 'string' && name.toLowerCase() === 'srcdoc' && typeof value === 'string') {
          rememberCapturedHtml(value);
        }
      } catch {
        // Never disrupt Gemini
      }
      return origSetAttribute.call(this, name, value);
    };
  } catch {
    // Ignore if non-writable
  }

  try {
    const origPortPostMessage = MessagePort.prototype.postMessage;
    MessagePort.prototype.postMessage = function patchedPortPostMessage(
      message: unknown,
      ...rest: unknown[]
    ) {
      try {
        scanValueForHtml(message, 0);
      } catch {
        // Never disrupt Gemini messaging
      }
      return (origPortPostMessage as (...a: unknown[]) => void).apply(this, [message, ...rest]);
    };
  } catch {
    // Ignore if non-writable
  }

  try {
    const origWinPostMessage = Window.prototype.postMessage;
    Window.prototype.postMessage = function patchedWinPostMessage(
      message: unknown,
      ...rest: unknown[]
    ) {
      try {
        scanValueForHtml(message, 0);
      } catch {
        // Never disrupt Gemini window messaging
      }
      return (origWinPostMessage as (...a: unknown[]) => void).apply(this, [message, ...rest]);
    };
  } catch {
    // Ignore if non-writable
  }

  const origCreateObjectURL = URL.createObjectURL.bind(URL);
  const origRevokeObjectURL = URL.revokeObjectURL.bind(URL);

  function rememberBlob(url: string, blob: Blob): void {
    if (!url.startsWith('blob:') || blob.size <= 0 || blob.size > MAX_BLOB_BYTES) return;
    if (blobStore.has(url)) {
      blobStore.delete(url);
    } else if (blobStore.size >= MAX_BLOB_ENTRIES) {
      const oldestKey = blobStore.keys().next().value;
      if (oldestKey) {
        blobStore.delete(oldestKey);
        const oldTimer = pendingRevokeTimers.get(oldestKey);
        if (oldTimer !== undefined) {
          window.clearTimeout(oldTimer);
          pendingRevokeTimers.delete(oldestKey);
          try {
            origRevokeObjectURL(oldestKey);
          } catch {
            // Ignore
          }
        }
      }
    }
    blobStore.set(url, {
      blob,
      mime: blob.type || '',
      createdAt: Date.now(),
    });
  }

  try {
    URL.createObjectURL = function patchedCreateObjectURL(obj: Blob | MediaSource): string {
      const url = origCreateObjectURL(obj);
      try {
        if (obj instanceof Blob) {
          rememberBlob(url, obj);
        }
      } catch {
        // Never disrupt Gemini's native URL creation
      }
      return url;
    };

    URL.revokeObjectURL = function patchedRevokeObjectURL(url: string): void {
      if (typeof url === 'string' && blobStore.has(url)) {
        // Delay native revocation so content-script fetches / <img> decodes stay valid,
        // while keeping the original Blob object in `blobStore` even after revocation.
        if (!pendingRevokeTimers.has(url)) {
          const timerId = window.setTimeout(() => {
            pendingRevokeTimers.delete(url);
            try {
              origRevokeObjectURL(url);
            } catch {
              // Ignore
            }
          }, REVOKE_GRACE_MS);
          pendingRevokeTimers.set(url, timerId);
        }
        return;
      }
      origRevokeObjectURL(url);
    };
  } catch {
    // Graceful degradation if URL methods are non-writable
  }

  function blobToDataUrl(blob: Blob): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => {
        if (typeof reader.result === 'string' && reader.result.startsWith('data:')) {
          resolve(reader.result);
        } else {
          reject(new Error('FileReader result empty'));
        }
      };
      reader.onerror = () => reject(new Error('FileReader failed'));
      reader.readAsDataURL(blob);
    });
  }

  function queryDeepAll(root: ParentNode, selector: string): Element[] {
    const out: Element[] = [];
    const visit = (node: ParentNode) => {
      try {
        out.push(...Array.from(node.querySelectorAll(selector)));
        for (const el of Array.from(node.querySelectorAll('*'))) {
          if (el.shadowRoot) visit(el.shadowRoot);
        }
      } catch {
        // Ignore invalid selector or closed shadow
      }
    };
    const rootShadow = (root as { shadowRoot?: ShadowRoot | null }).shadowRoot;
    if (rootShadow) visit(rootShadow);
    visit(root);
    return out;
  }

  function readCodeMirror6Doc(el: Element): string {
    const anyEl = el as unknown as Record<string, unknown>;
    const tryExtractDoc = (obj: unknown, depth = 0): string => {
      if (!obj || typeof obj !== 'object' || depth > 2) return '';
      const rec = obj as Record<string, unknown>;
      try {
        const directDoc = (rec.state as { doc?: { toString?: () => string } } | undefined)?.doc?.toString?.();
        if (typeof directDoc === 'string' && directDoc.trim().length >= 40) return directDoc;
      } catch {
        // Ignore
      }
      try {
        const viewDoc = (
          rec.view as { state?: { doc?: { toString?: () => string } } } | undefined
        )?.state?.doc?.toString?.();
        if (typeof viewDoc === 'string' && viewDoc.trim().length >= 40) return viewDoc;
      } catch {
        // Ignore
      }
      try {
        const rootViewDoc = (
          rec.rootView as { view?: { state?: { doc?: { toString?: () => string } } } } | undefined
        )?.view?.state?.doc?.toString?.();
        if (typeof rootViewDoc === 'string' && rootViewDoc.trim().length >= 40) return rootViewDoc;
      } catch {
        // Ignore
      }
      try {
        const ownDoc = (rec.doc as { toString?: () => string } | undefined)?.toString?.();
        if (typeof ownDoc === 'string' && ownDoc.trim().length >= 40) return ownDoc;
      } catch {
        // Ignore
      }
      return '';
    };

    const fromCmView = tryExtractDoc(anyEl.cmView);
    if (fromCmView) return fromCmView;

    try {
      const doc5 = (anyEl.CodeMirror as { getValue?: () => string } | undefined)?.getValue?.();
      if (typeof doc5 === 'string' && doc5.trim().length >= 40) {
        return doc5;
      }
    } catch {
      // Ignore
    }

    // Fallback for Closure-renamed own properties on CodeMirror/editor DOM nodes
    try {
      const ownKeys = Object.keys(anyEl);
      for (const k of ownKeys) {
        if (k.startsWith('__') && !k.includes('cm')) continue;
        const found = tryExtractDoc(anyEl[k], 1);
        if (found) return found;
      }
    } catch {
      // Ignore
    }
    return '';
  }

  function looksLikeInteractiveSource(str: string): boolean {
    if (looksLikeCompleteHtmlDoc(str)) return true;
    const len = str.length;
    if (len < 120 || len > 2_000_000) return false;
    return (
      /\bimport\s+[\s\S]{1,120}\s+from\s+['"](react|lucide-react|recharts|framer-motion|three|@)/i.test(
        str
      ) || /\bexport\s+default\s+(function|class|const)\b/.test(str)
    );
  }

  function extractCodeFromAngularContext(root: ParentNode): string {
    const startEls: Element[] = [];
    if (root instanceof Element) {
      startEls.push(root);
      let curr = root.parentElement;
      for (let i = 0; i < 3 && curr && curr !== document.body && curr !== document.documentElement; i++) {
        startEls.push(curr);
        curr = curr.parentElement;
      }
    }
    const inner = queryDeepAll(
      root,
      'code-immersive-panel, immersive-panel, immersive-artifact, immersive-editor, extended-response-panel, canvas-panel, web-preview, mini-app, genui-sandbox, dynamic-view, generative-ui, code-editor, immersive-entry-chip, iframe'
    );
    for (const el of inner) {
      if (startEls.length >= 24) break;
      if (!startEls.includes(el)) startEls.push(el);
    }

    const visited = new WeakSet<object>();
    const queue: Array<{ val: unknown; depth: number }> = [];
    for (const el of startEls) {
      const rec = el as unknown as Record<string, unknown>;
      const ngCtx = rec.__ngContext__;
      if (ngCtx && typeof ngCtx === 'object') {
        queue.push({ val: ngCtx, depth: 0 });
      }
    }

    let bestHtml = '';
    let bestJsx = '';
    let processed = 0;
    const MAX_OBJECTS = 220;

    while (queue.length > 0 && processed < MAX_OBJECTS) {
      const current = queue.shift()!;
      const { val, depth } = current;
      if (val == null || depth > 5) continue;

      if (typeof val === 'string') {
        const trimmed = val.trim();
        if (looksLikeCompleteHtmlDoc(trimmed)) {
          if (trimmed.length > bestHtml.length) bestHtml = trimmed;
        } else if (looksLikeInteractiveSource(trimmed)) {
          if (trimmed.length > bestJsx.length) bestJsx = trimmed;
        }
        continue;
      }

      // Safely read zero-arg Angular Signal getters (they carry internal SIGNAL symbol)
      if (typeof val === 'function') {
        try {
          if (val.length === 0) {
            const syms = Object.getOwnPropertySymbols(val);
            const hasSignalSym = syms.some((s) =>
              String(s.description ?? s.toString()).toLowerCase().includes('signal')
            );
            if (hasSignalSym) {
              const sigVal = (val as () => unknown)();
              if (sigVal != null) {
                queue.push({ val: sigVal, depth: depth + 1 });
              }
            }
          }
        } catch {
          // Never throw on signal read
        }
        continue;
      }

      if (typeof val !== 'object') continue;
      if (val instanceof Node || val === window || val instanceof RegExp || val instanceof Date) {
        continue;
      }
      if (visited.has(val)) continue;
      visited.add(val);
      processed += 1;

      if (Array.isArray(val)) {
        const limit = Math.min(val.length, 64);
        for (let i = 0; i < limit; i++) {
          const item = val[i];
          if (item != null && !(item instanceof Node)) {
            queue.push({ val: item, depth: depth + 1 });
          }
        }
        continue;
      }

      try {
        const keys = Object.keys(val as Record<string, unknown>);
        const limit = Math.min(keys.length, 48);
        for (let i = 0; i < limit; i++) {
          const k = keys[i];
          if (k === 'parent' || k === 'window' || k === 'document' || k === 'nativeElement') {
            continue;
          }
          const child = (val as Record<string, unknown>)[k];
          if (child != null && !(child instanceof Node)) {
            queue.push({ val: child, depth: depth + 1 });
          }
        }
      } catch {
        // Ignore exotic objects
      }
    }

    return bestHtml || bestJsx;
  }

  function extractCodeFromRoot(root: ParentNode): { code: string; source: string } {
    // 1. CodeMirror 6 / 5 internal doc state (100% complete & untruncated!)
    const cmCandidates = queryDeepAll(root, '.cm-content, .cm-editor, .cm-line, .CodeMirror');
    if (root instanceof Element) cmCandidates.unshift(root);
    for (const el of cmCandidates) {
      const text = readCodeMirror6Doc(el);
      if (text.trim().length >= 40) {
        return { code: text, source: 'codemirror' };
      }
    }

    // 2. Monaco editor models
    try {
      const monaco = (
        window as unknown as {
          monaco?: {
            editor?: {
              getModels?: () => Array<{ getValue?: () => string; getLanguageId?: () => string }>;
            };
          };
        }
      ).monaco;
      const models = monaco?.editor?.getModels?.() ?? [];
      let bestModelCode = '';
      for (const model of models) {
        const val = model.getValue?.() ?? '';
        if (val.trim().length > bestModelCode.length) {
          bestModelCode = val;
        }
      }
      if (bestModelCode.trim().length >= 40) {
        return { code: bestModelCode, source: 'monaco' };
      }
    } catch {
      // Ignore
    }

    // 3. Direct non-virtualized <textarea> or <pre><code>
    const textareas = queryDeepAll(root, 'textarea');
    for (const ta of textareas) {
      const val = (ta as HTMLTextAreaElement).value ?? '';
      if (val.trim().length >= 60 && /<[a-z!/]|export\s+default|import\s+/i.test(val)) {
        return { code: val, source: 'textarea' };
      }
    }

    // 4. Angular Ivy component state (`__ngContext__` + Signals) — extracts complete HTML/JSX
    //    even while Gemini Canvas is in Preview mode with no code editor mounted!
    const fromAngular = extractCodeFromAngularContext(root);
    if (fromAngular) {
      return { code: fromAngular, source: 'angular' };
    }

    return { code: '', source: '' };
  }

  interface MainWorldRequestDetail {
    reqId: string;
    action:
      | 'GET_BLOB_DATA_URL'
      | 'GET_BLOB_TEXT'
      | 'EXTRACT_EDITOR_CODE'
      | 'GET_CAPTURED_HTML'
      | 'CLEAR_CAPTURED_HTML'
      | 'PING';
    url?: string;
    targetId?: string;
    titleHint?: string;
  }

  function sendResponse(detail: Record<string, unknown>): void {
    window.dispatchEvent(new CustomEvent('folio-main-res', { detail }));
  }

  window.addEventListener('folio-main-req', (event: Event) => {
    const detail = (event as CustomEvent<MainWorldRequestDetail>).detail;
    if (!detail || typeof detail !== 'object' || !detail.reqId) return;

    const { reqId, action } = detail;

    if (action === 'PING') {
      sendResponse({ reqId, ok: true, blobCount: blobStore.size });
      return;
    }

    if (action === 'GET_BLOB_DATA_URL' && typeof detail.url === 'string') {
      const entry = blobStore.get(detail.url);
      if (!entry) {
        sendResponse({ reqId, ok: false, error: 'blob_not_cached' });
        return;
      }
      void blobToDataUrl(entry.blob)
        .then((dataUrl) => {
          sendResponse({
            reqId,
            ok: true,
            dataUrl,
            mimeType: entry.mime || entry.blob.type || 'application/octet-stream',
            size: entry.blob.size,
          });
        })
        .catch(() => {
          sendResponse({ reqId, ok: false, error: 'blob_read_failed' });
        });
      return;
    }

    if (action === 'GET_BLOB_TEXT' && typeof detail.url === 'string') {
      const entry = blobStore.get(detail.url);
      if (!entry) {
        sendResponse({ reqId, ok: false, error: 'blob_not_cached' });
        return;
      }
      void entry.blob
        .text()
        .then((text) => {
          sendResponse({
            reqId,
            ok: true,
            text,
            mimeType: entry.mime || entry.blob.type || 'text/html',
          });
        })
        .catch(() => {
          sendResponse({ reqId, ok: false, error: 'blob_text_failed' });
        });
      return;
    }

    if (action === 'CLEAR_CAPTURED_HTML') {
      capturedHtmlDocs.length = 0;
      sendResponse({ reqId, ok: true });
      return;
    }

    if (action === 'GET_CAPTURED_HTML') {
      const hint = (detail.titleHint ?? '').trim().toLowerCase();
      const hasSpecificHint = Boolean(
        hint &&
          hint !== 'interaktive visualisierung' &&
          hint !== 'interaktive canvas-app' &&
          hint !== 'interactive visualization'
      );
      let matched: CapturedHtmlEntry | undefined;
      if (hasSpecificHint) {
        for (let i = capturedHtmlDocs.length - 1; i >= 0; i--) {
          const entry = capturedHtmlDocs[i];
          const entryTitle = entry.title.trim().toLowerCase();
          if (
            (entryTitle && (entryTitle.includes(hint) || hint.includes(entryTitle))) ||
            entry.html.toLowerCase().includes(hint)
          ) {
            matched = entry;
            break;
          }
        }
      }
      if (!matched && !hasSpecificHint && capturedHtmlDocs.length > 0) {
        matched = capturedHtmlDocs[capturedHtmlDocs.length - 1];
      }
      sendResponse({
        reqId,
        ok: Boolean(matched),
        code: matched?.html ?? '',
        source: 'captured-html',
      });
      return;
    }

    if (action === 'EXTRACT_EDITOR_CODE') {
      let scope: ParentNode | null = null;
      if (detail.targetId) {
        scope = document.querySelector(`[data-folio-extract-target="${CSS.escape(detail.targetId)}"]`);
      }
      if (scope) {
        const found = extractCodeFromRoot(scope);
        if (found.code) {
          sendResponse({ reqId, ok: true, code: found.code, source: found.source });
          return;
        }
      }
      // Fallback: inspect open Canvas / immersive / mini-app panels across document
      const panels = queryDeepAll(
        document,
        'code-immersive-panel, immersive-panel, code-editor, mini-app, web-preview'
      );
      for (const panel of panels) {
        const found = extractCodeFromRoot(panel);
        if (found.code) {
          sendResponse({ reqId, ok: true, code: found.code, source: found.source });
          return;
        }
      }
      sendResponse({ reqId, ok: false, code: '' });
    }
  });
})();

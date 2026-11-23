import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  attrMatchesGeminiChatId,
  discoverGeminiToolsFromDrawer,
  elementToMarkdown,
  extractMathTex,
  extractTextFromTurn,
  extractUrlFromJslog,
  extractYouTubeVideoId,
  findEditButtonOnUserTurn,
  findGeminiToolsDrawerButton,
  findModifyResponseButtonOnTurn,
  findRegenerateButtonOnTurn,
  findRegenerateMenuOption,
  findRegenerateRefreshMenuOption,
  hasGeneratingMedia,
  hasGeneratingMiniApp,
  hasUnhydratedMiniAppInDocument,
  hydrateMiniAppCodesInTurn,
  isCitationElement,
  mergeEditorLineSlices,
  querySidebarChatElement,
  resetCachedGeminiUiState,
  resolveImageSrc,
  scrapeGeminiUiState,
  syncOrSelectGeminiModel,
  toggleGeminiToolByLabel,
} from '../extension/geminiDom';
import { computePortalGeometry } from './portalGeometry';
import { GeminiComposer } from '../components/GeminiComposer';
import { GeminiHoverLink } from '../components/GeminiHoverLink';
import { StreamingText } from '../components/StreamingText';
import { folioUrlTransform } from '../components/MarkdownRenderers';
import {
  isCompleteHtmlDocument,
  isInteractiveHtmlDocument,
  parseFolioAppBlock,
  parseFolioAppFrameBlock,
} from '../components/InteractiveAppCard';
import { syncScrapedGeminiChat } from './geminiSync';

// Minimal DOM node mock sufficient to exercise elementToMarkdown / extractMathTex / querySidebarChatElement in Node
if (typeof (globalThis as { Node?: unknown }).Node === 'undefined') {
  (globalThis as unknown as { Node: Record<string, number> }).Node = {
    ELEMENT_NODE: 1,
    TEXT_NODE: 3,
  };
}

interface MockNode {
  nodeType: number;
  textContent: string | null;
}

class MockText implements MockNode {
  nodeType = 3;
  constructor(public textContent: string) {}
}

class MockElement implements MockNode {
  nodeType = 1;
  tagName: string;
  attrs: Record<string, string>;
  classes: Set<string>;
  childNodes: MockNode[];
  shadowRoot: MockElement | null = null;
  parentElement: MockElement | null = null;

  constructor(
    tagName: string,
    attrs: Record<string, string> = {},
    children: Array<MockNode | string> = []
  ) {
    this.tagName = tagName.toUpperCase();
    this.attrs = { ...attrs };
    this.classes = new Set((attrs.class ?? '').split(/\s+/).filter(Boolean));
    this.childNodes = children.map((c) => {
      if (typeof c === 'string') return new MockText(c);
      if (c instanceof MockElement) c.parentElement = this;
      return c;
    });
  }

  get className(): string {
    return Array.from(this.classes).join(' ');
  }

  get classList() {
    return {
      contains: (cls: string) => this.classes.has(cls),
    };
  }

  get children(): MockElement[] {
    return this.childNodes.filter((n): n is MockElement => n instanceof MockElement);
  }

  get textContent(): string {
    return this.childNodes.map((n) => n.textContent ?? '').join('');
  }

  getAttribute(name: string): string | null {
    return name in this.attrs ? this.attrs[name] : null;
  }

  setAttribute(name: string, value: string): void {
    this.attrs[name] = value;
  }

  hasAttribute(name: string): boolean {
    return name in this.attrs;
  }

  matchesCompound(sel: string): boolean {
    const trimmed = sel.trim();
    if (trimmed === '*') return true;
    const parts = trimmed.match(/([a-zA-Z0-9_-]+|\.[a-zA-Z0-9_-]+|#[a-zA-Z0-9_-]+|\[[^\]]+\])/g) ?? [];
    if (parts.length === 0) return false;
    for (const part of parts) {
      if (part.startsWith('.')) {
        if (!this.classes.has(part.slice(1))) return false;
      } else if (part.startsWith('#')) {
        if (this.getAttribute('id') !== part.slice(1)) return false;
      } else if (part.startsWith('[')) {
        const m = part.match(/^\[([a-zA-Z0-9_-]+)(?:(\*?=)"([^"]*)"(?:\s+i)?)?\]$/);
        if (!m) return false;
        const [, attrName, op, expected] = m;
        const val = this.getAttribute(attrName);
        if (val === null) return false;
        const caseInsensitive = /\s+i\]$/.test(part);
        const cmpVal = caseInsensitive ? val.toLowerCase() : val;
        const cmpExp = caseInsensitive && expected !== undefined ? expected.toLowerCase() : expected;
        if (op === '=' && cmpVal !== cmpExp) return false;
        if (op === '*=' && !cmpVal.includes(cmpExp)) return false;
      } else {
        if (this.tagName.toLowerCase() !== part.toLowerCase()) return false;
      }
    }
    return true;
  }

  matchesSingle(sel: string): boolean {
    const tokens = sel.trim().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) return false;
    if (!this.matchesCompound(tokens[tokens.length - 1])) return false;
    if (tokens.length === 1) return true;
    let ancestor = this.parentElement;
    for (let i = tokens.length - 2; i >= 0; i--) {
      while (ancestor && !ancestor.matchesCompound(tokens[i])) {
        ancestor = ancestor.parentElement;
      }
      if (!ancestor) return false;
      ancestor = ancestor.parentElement;
    }
    return true;
  }

  getBoundingClientRect(): { width: number; height: number; left: number; top: number; right: number; bottom: number } {
    return { width: 100, height: 32, left: 0, top: 0, right: 100, bottom: 32 };
  }

  removeAttribute(name: string): void {
    delete this.attrs[name];
  }

  matches(selector: string): boolean {
    return selector.split(',').some((s) => this.matchesSingle(s));
  }

  querySelectorAll(selector: string): MockElement[] {
    const results: MockElement[] = [];
    const visit = (el: MockElement) => {
      for (const child of el.children) {
        if (child.matches(selector)) results.push(child);
        visit(child);
      }
    };
    visit(this);
    return results;
  }

  querySelector(selector: string): MockElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  cloneNode(deep = false): MockElement {
    const clonedChildren = deep
      ? this.childNodes.map((n) =>
          n instanceof MockElement ? n.cloneNode(true) : new MockText(n.textContent ?? '')
        )
      : [];
    return new MockElement(this.tagName, { ...this.attrs }, clonedChildren);
  }

  remove(): void {
    if (!this.parentElement) return;
    this.parentElement.childNodes = this.parentElement.childNodes.filter((n) => n !== this);
    this.parentElement = null;
  }

  closest(selector: string): MockElement | null {
    let curr: MockElement | null = this;
    while (curr) {
      if (curr.matches(selector)) return curr;
      curr = curr.parentElement;
    }
    return null;
  }

  contains(target: MockNode | null): boolean {
    if (!target) return false;
    if (target === this) return true;
    for (const child of this.childNodes) {
      if (child === target) return true;
      if (child instanceof MockElement && child.contains(target)) return true;
    }
    return false;
  }

  appendChild(child: MockNode): void {
    if (child instanceof MockElement) child.parentElement = this;
    this.childNodes.push(child);
  }

  onClick?: () => void;

  click(): void {
    this.onClick?.();
  }
}

describe('geminiDom math extraction & sidebar chat matching', () => {
  it('matches Gemini chat IDs accurately in hrefs, data-conversation-id, and modern jslog attributes', () => {
    assert.equal(
      attrMatchesGeminiChatId('/app/a1b2c3d4e5f6', 'a1b2c3d4e5f6'),
      true
    );
    assert.equal(
      attrMatchesGeminiChatId('/u/1/app/a1b2c3d4e5f6?hl=de', 'a1b2c3d4e5f6'),
      true
    );
    assert.equal(
      attrMatchesGeminiChatId(
        '185089;track:click;BardVeMetadataKey:[null,null,null,null,null,null,null,["c_a1b2c3d4e5f6",null,0]]',
        'a1b2c3d4e5f6'
      ),
      true
    );
    // Must NOT match longer IDs sharing a prefix
    assert.equal(
      attrMatchesGeminiChatId('["c_a1b2c3d4e5f6999"]', 'a1b2c3d4e5f6'),
      false
    );
  });

  it('finds sidebar chat items via both classic <a href> and modern jslog <div data-test-id="conversation">', () => {
    const sidebar = new MockElement('bard-sidenav', {}, [
      new MockElement('div', { class: 'conversation-items-container' }, [
        new MockElement(
          'div',
          {
            'data-test-id': 'conversation',
            class: 'conversation',
            jslog: '185089;track:click;BardVeMetadataKey:[null,["c_branch998877"]]',
          },
          ['Branch E1 Title']
        ),
      ]),
      new MockElement('div', { class: 'conversation-items-container' }, [
        new MockElement(
          'a',
          {
            'data-test-id': 'conversation',
            href: '/u/0/app/root112233',
          },
          ['Hauptchat Title']
        ),
      ]),
    ]);

    const branchEl = querySidebarChatElement(
      'branch998877',
      sidebar as unknown as ParentNode
    );
    assert.ok(branchEl);
    assert.equal(branchEl.textContent, 'Branch E1 Title');

    const rootEl = querySidebarChatElement(
      'root112233',
      sidebar as unknown as ParentNode
    );
    assert.ok(rootEl);
    assert.equal(rootEl.textContent, 'Hauptchat Title');

    assert.equal(
      querySidebarChatElement('nonexistent999', sidebar as unknown as ParentNode),
      null
    );
  });

  it('extracts clean inline & display LaTeX from Gemini KaTeX DOM without duplicating MathML + TeX', () => {
    const makeKatexSpan = (renderedMathmlText: string, tex: string) =>
      new MockElement('span', { class: 'katex' }, [
        new MockElement('span', { class: 'katex-mathml' }, [
          new MockElement('math', {}, [
            new MockElement('semantics', {}, [
              new MockElement('mrow', {}, [renderedMathmlText]),
              new MockElement('annotation', { encoding: 'application/x-tex' }, [tex]),
            ]),
          ]),
        ]),
        new MockElement('span', { class: 'katex-html', 'aria-hidden': 'true' }, [
          renderedMathmlText,
        ]),
      ]);

    const responseDom = new MockElement('div', { class: 'markdown-main-panel' }, [
      new MockElement('p', {}, [
        'Gleichungen der Form ',
        new MockElement('span', { class: 'math-inline', 'data-math': 'x^2 + bx + c = 0' }, [
          makeKatexSpan('x2+bx+c=0', 'x^2 + bx + c = 0'),
        ]),
        ', oder ',
        new MockElement('span', { class: 'math-inline' }, [makeKatexSpan('p', 'p')]),
        '-',
        new MockElement('span', { class: 'math-inline' }, [makeKatexSpan('q', 'q')]),
        '-Formel.',
      ]),
      new MockElement('ul', {}, [
        new MockElement('li', {}, [
          new MockElement('strong', {}, ['Summe: ']),
          makeKatexSpan('x1+x2=-b', 'x_1 + x_2 = -b'),
        ]),
      ]),
      new MockElement('div', { class: 'math-block', 'data-math': 'x = -\\frac{b}{2} \\pm u' }, [
        new MockElement('span', { class: 'katex-display' }, [
          makeKatexSpan('x=-b2±u', 'x = -\\frac{b}{2} \\pm u'),
        ]),
      ]),
    ]);

    const md = elementToMarkdown(responseDom as unknown as Element);

    assert.ok(md.includes('$x^2 + bx + c = 0$'), `expected inline equation in: ${md}`);
    assert.ok(md.includes('$p$-$q$-Formel'), `expected $p$-$q$-Formel in: ${md}`);
    assert.ok(md.includes('- **Summe:** $x_1 + x_2 = -b$'), `expected spaced bold + math in: ${md}`);
    assert.ok(md.includes('$$\nx = -\\frac{b}{2} \\pm u\n$$'), `expected display math block in: ${md}`);

    // Must NEVER contain duplicated MathML+TeX artifacts!
    assert.ok(!md.includes('x2+bx+c=0'));
    assert.ok(!md.includes('pp-qq'));
    assert.ok(!md.includes('x1+x2=-b'));
    assert.ok(!md.includes('x=-b2'));
  });

  it('extracts LaTeX from open ShadowRoot math components and strips accidental outer delimiters', () => {
    const customMath = new MockElement('math-inline');
    customMath.shadowRoot = new MockElement('div', {}, [
      new MockElement('span', { class: 'katex' }, [
        new MockElement('annotation', { encoding: 'application/x-tex' }, ['$a^2 + b^2 = c^2$']),
      ]),
    ]);
    assert.equal(extractMathTex(customMath as unknown as Element), 'a^2 + b^2 = c^2');
  });

  it('distinguishes real web links, Luminous citation pills (with jslog URL), and prompt suggestion chips ("↪ Yes")', () => {
    const arxivMetaB64 = Buffer.from(
      JSON.stringify([null, ['https://arxiv.org/pdf/1910.06709']])
    ).toString('base64');

    const citationBtn = new MockElement(
      'button',
      {
        class: 'button multiple-button ng-star-inserted',
        'aria-haspopup': 'dialog',
        'aria-label': 'Genaue Quellenangaben für Zitat aus arXiv ansehen.',
        jslog: `262206;track:generic_click,impression;BardVeMetadataKey:${arxivMetaB64}`,
      },
      [
        new MockElement('div', { class: 'source-label-container' }, [
          new MockElement('span', { class: 'source-title' }, ['arXiv']),
          new MockElement('span', { class: 'source-count' }, ['+ 2']),
        ]),
      ]
    );

    const citationWrapper = new MockElement('sources-carousel-inline', {}, [
      new MockElement('source-inline-chip', {}, [
        new MockElement(
          'div',
          { class: 'source-inline-chip-container luminous-sources hide-from-message-actions' },
          [citationBtn]
        ),
      ]),
    ]);

    const webLinkEl = new MockElement('response-element', { class: 'no-md' }, [
      new MockElement('link-block', {}, [
        new MockElement(
          'a',
          {
            target: '_blank',
            rel: 'noopener',
            externallink: '',
            href: 'https://poshenloh.com/quadraticdetail',
          },
          [new MockElement('span', { class: 'citation-354' }, ["Po-Shen Loh's Quadratic Method"])]
        ),
      ]),
    ]);

    const yesPromptBtn = new MockElement(
      'button',
      {
        class: 'follow-up-chip-btn',
        'aria-label': 'Send suggested prompt: Yes',
      },
      [
        new MockElement('mat-icon', { fonticon: 'subdirectory_arrow_right' }, [
          'subdirectory_arrow_right',
        ]),
        new MockElement('span', {}, ['Yes']),
      ]
    );

    assert.equal(isCitationElement(citationBtn as unknown as Element), true);
    assert.equal(isCitationElement(yesPromptBtn as unknown as Element), false);
    assert.equal(
      extractUrlFromJslog(citationBtn as unknown as Element),
      'https://arxiv.org/pdf/1910.06709'
    );

    const panel = new MockElement('div', { class: 'markdown-main-panel' }, [
      new MockElement('p', {}, ['Siehe Papier ', citationWrapper, ' und ', webLinkEl, '.']),
      new MockElement('p', {}, ['Soll ich dir mehr zeigen?']),
      yesPromptBtn,
    ]);

    const md = elementToMarkdown(panel as unknown as Element);

    // 1. Citation pill resolves real arXiv URL (NOT google.com/search!)
    assert.ok(
      md.includes('[arXiv](https://arxiv.org/pdf/1910.06709 "__pill__|||arXiv")'),
      `expected real arXiv citation pill in: ${md}`
    );
    // 2. Web link stays a normal external Markdown link (NOT a pill, NOT a prompt chip)
    assert.ok(
      md.includes("[Po-Shen Loh's Quadratic Method](https://poshenloh.com/quadraticdetail)"),
      `expected normal web link in: ${md}`
    );
    // 3. "↪ Yes" becomes a #folio-prompt chip (NEVER a google.com/search pill!)
    assert.ok(md.includes('[Yes](#folio-prompt:Yes)'), `expected #folio-prompt:Yes in: ${md}`);
    assert.ok(!md.includes('google.com/search'), `must NEVER fabricate google.com/search in: ${md}`);

    // 4. GeminiHoverLink renders BOTH #folio-prompt:Yes and legacy cached google.com/search?q=Yes pills as prompt chips
    const promptChipHtml = renderToStaticMarkup(
      React.createElement(GeminiHoverLink, { href: '#folio-prompt:Yes' }, 'Yes')
    );
    assert.ok(promptChipHtml.includes('gemini-prompt-suggestion-chip'));

    const legacyChipHtml = renderToStaticMarkup(
      React.createElement(
        GeminiHoverLink,
        { href: 'https://www.google.com/search?q=Yes', title: '__pill__|||Yes' },
        'Yes'
      )
    );
    assert.ok(legacyChipHtml.includes('gemini-prompt-suggestion-chip'));
  });

  it('scrapes Gemini Luminous <follow-up>, <br> inside list steps, and <sup> cleanly', () => {
    const panel = new MockElement('div', { class: 'markdown-main-panel' }, [
      new MockElement('ol', {}, [
        new MockElement('li', {}, [
          new MockElement('p', {}, [
            new MockElement('strong', {}, ['Mittelwert bestimmen:']),
            new MockElement('br'),
            'Die Summe der Nullstellen muss ',
            new MockElement('span', { class: 'math-inline', 'data-math': '-b = 8' }, ['-b=8']),
            ' sein.',
          ]),
          new MockElement('div', { class: 'math-block', 'data-math': 'm = -\\frac{b}{2} = 4' }, [
            'm=-b/2=4',
          ]),
        ]),
      ]),
      new MockElement('response-element', { class: 'no-md' }, [
        new MockElement('follow-up', { class: 'lm-enabled' }, [
          new MockElement('div', { class: 'follow-up-container' }, [
            new MockElement('div', { class: 'follow-up-text gds-headline-s' }, [
              'Möchtest du sehen, warum ',
              new MockElement('span', {}, ['m', new MockElement('sup', {}, ['2']), ' - u', new MockElement('sup', {}, ['2']), ' = c']),
              ' gilt?',
            ]),
            new MockElement('div', { class: 'follow-up-button-container' }, [
              new MockElement('button', { class: 'follow-up-button' }, [
                new MockElement('mat-icon', { fonticon: 'prompt_suggestion' }, ['prompt_suggestion']),
                new MockElement('span', { class: 'gds-body-m' }, ['Ja']),
              ]),
            ]),
          ]),
        ]),
      ]),
    ]);

    const md = elementToMarkdown(panel as unknown as Element);
    assert.ok(md.includes('**Mittelwert bestimmen:**  \n'), `expected hard break in: ${md}`);
    assert.ok(md.includes('**Möchtest du sehen, warum m² - u² = c gilt?**'), `expected bold follow-up with superscripts in: ${md}`);
    assert.ok(md.includes('[Ja](#folio-prompt:Ja)'), `expected #folio-prompt:Ja in: ${md}`);

    // StreamingText renders right-aligned prompt chip row and KaTeX HTML
    const rendered = renderToStaticMarkup(
      React.createElement(StreamingText, { text: md, isStreaming: false })
    );
    assert.ok(rendered.includes('data-testid="gemini-prompt-chip-row"'));
    assert.ok(rendered.includes('katex-display'));
    assert.ok(rendered.includes('<br/>'));
  });

  it('scrapes Gemini <mini-app> in loading, srcdoc/extracted-code, and cross-origin iframe states', () => {
    // 1. Generating / loading state
    const loadingTurn = new MockElement('model-response', {}, [
      new MockElement('div', { class: 'markdown-main-panel' }, [
        new MockElement('mini-app', {}, [
          new MockElement('div', { class: 'opt-in-luminous-container' }, [
            new MockElement('div', { class: 'opt-in-luminous-spinner' }),
            new MockElement('div', { class: 'main-text' }, ['Interaktives visuelles Element wird generiert…']),
            new MockElement('div', { class: 'secondary-text' }, ['Code wird strukturiert, dies kann eine Minute dauern']),
          ]),
        ]),
      ]),
    ]);

    assert.equal(hasGeneratingMiniApp(loadingTurn as unknown as Element), true);
    const loadingMd = elementToMarkdown(loadingTurn as unknown as Element);
    assert.ok(loadingMd.includes('```folio-app-loading'));
    assert.ok(loadingMd.includes('Interaktives visuelles Element wird generiert'));

    // 2. Completed with srcdoc HTML
    const sampleHtml = '<!DOCTYPE html><html><head><title>Po-Shen-Loh</title></head><body><canvas id="c"></canvas><script>console.log(1)</script></body></html>';
    const srcdocTurn = new MockElement('model-response', {}, [
      new MockElement('div', { class: 'markdown-main-panel' }, [
        new MockElement('mini-app', {}, [
          new MockElement('div', { class: 'mini-app-container' }, [
            new MockElement('div', { class: 'mini-app-header' }, [
              new MockElement('h2', {}, ['Interaktive Po-Shen-Loh-Visualisierung']),
            ]),
            new MockElement('web-preview', {}, [
              new MockElement('iframe', { srcdoc: sampleHtml }),
            ]),
          ]),
        ]),
      ]),
    ]);

    assert.equal(hasGeneratingMiniApp(srcdocTurn as unknown as Element), false);
    const appMd = elementToMarkdown(srcdocTurn as unknown as Element);
    assert.ok(appMd.includes('```folio-app\n<!-- folio-title: Interaktive Po-Shen-Loh-Visualisierung -->'));
    assert.ok(appMd.includes('<canvas id="c"></canvas>'));

    // 3. Completed with cross-origin iframe src fallback
    const frameTurn = new MockElement('model-response', {}, [
      new MockElement('div', { class: 'markdown-main-panel' }, [
        new MockElement('mini-app', {}, [
          new MockElement('div', { class: 'mini-app-header' }, [
            new MockElement('span', { class: 'mini-app-title' }, ['Parabel-Explorer']),
          ]),
          new MockElement('iframe', { src: 'https://sandbox.googleusercontent.com/app/123' }),
        ]),
      ]),
    ]);

    assert.equal(hasGeneratingMiniApp(frameTurn as unknown as Element), false);
    const frameMd = elementToMarkdown(frameTurn as unknown as Element);
    assert.ok(frameMd.includes('```folio-app-frame'));
    assert.ok(frameMd.includes('https://sandbox.googleusercontent.com/app/123'));

    // 4. StreamingText renders InteractiveAppCard cleanly for all 3 + direct ```html interactive docs
    const renderedApp = renderToStaticMarkup(
      React.createElement(StreamingText, { text: appMd, isStreaming: false })
    );
    assert.ok(renderedApp.includes('data-testid="interactive-app-card"'));
    assert.ok(renderedApp.includes('Interaktive Po-Shen-Loh-Visualisierung'));
    assert.ok(renderedApp.includes('data-testid="interactive-app-tab-code"'));
    assert.ok(renderedApp.includes('data-testid="interactive-app-tab-preview"'));
    assert.ok(renderedApp.includes('data-testid="interactive-app-export"'));

    const renderedLoading = renderToStaticMarkup(
      React.createElement(StreamingText, { text: loadingMd, isStreaming: false })
    );
    assert.ok(renderedLoading.includes('data-testid="interactive-app-loading-card"'));

    const renderedFrame = renderToStaticMarkup(
      React.createElement(StreamingText, { text: frameMd, isStreaming: false })
    );
    assert.ok(renderedFrame.includes('https://sandbox.googleusercontent.com/app/123'));

    // 5. Parser helpers
    const parsed = parseFolioAppBlock(`<!-- folio-title: Test App -->\n${sampleHtml}`);
    assert.equal(parsed.title, 'Test App');
    assert.equal(parsed.html, sampleHtml);
    assert.deepEqual(
      parseFolioAppFrameBlock('{"title":"Graph","src":"https://example.com/app"}'),
      { title: 'Graph', src: 'https://example.com/app' }
    );
    assert.equal(isInteractiveHtmlDocument(sampleHtml), true);
    assert.equal(isInteractiveHtmlDocument('<div>short snippet</div>'), false);
    assert.equal(isCompleteHtmlDocument(sampleHtml), true);
    assert.equal(isCompleteHtmlDocument('<!DOCTYPE html><html><body>partial...'), false);

    // 6. syncScrapedGeminiChat upgrades cached loading card to completed folio-app
    const imported = syncScrapedGeminiChat([], {
      chatId: 'miniapp1234',
      chatUrl: 'https://gemini.google.com/app/miniapp1234',
      title: 'Po-Shen-Loh',
      messages: [
        { role: 'user', content: 'Erstelle eine interaktive Visualisierung' },
        { role: 'model', content: loadingMd },
      ],
      scrapedAt: Date.now(),
    });
    assert.equal(imported.status, 'imported');

    const upgraded = syncScrapedGeminiChat(imported.conversations, {
      chatId: 'miniapp1234',
      chatUrl: 'https://gemini.google.com/app/miniapp1234',
      title: 'Po-Shen-Loh',
      messages: [
        { role: 'user', content: 'Erstelle eine interaktive Visualisierung' },
        { role: 'model', content: appMd },
      ],
      scrapedAt: Date.now() + 1000,
    });
    const modelNode = Object.values(upgraded.conversations[0].nodes).find((n) => n.role === 'model');
    assert.ok(modelNode?.content.includes('```folio-app\n<!-- folio-title:'));
    assert.ok(!modelNode?.content.includes('folio-app-loading'));
  });

  it('preserves newlines in CodeMirror 6 .cm-line extraction, stitches virtualized slices, and captures sibling <mini-app> outside .markdown-main-panel', () => {
    // 1. Virtualized slice stitching
    const stitched = mergeEditorLineSlices([
      ['<!DOCTYPE html>', '<html>', '<body>', '// Draw parabola'],
      ['<body>', '// Draw parabola', '<canvas id="g"></canvas>', '<script>const x = 1;</script>'],
      ['<script>const x = 1;</script>', '</body>', '</html>'],
    ]);
    assert.equal(
      stitched,
      '<!DOCTYPE html>\n<html>\n<body>\n// Draw parabola\n<canvas id="g"></canvas>\n<script>const x = 1;</script>\n</body>\n</html>'
    );

    // 2. Sibling <mini-app> outside .markdown-main-panel with CodeMirror .cm-line nodes
    const cmTurn = new MockElement('model-response', {}, [
      new MockElement('mini-app', {}, [
        new MockElement('div', { class: 'mini-app-header' }, [
          new MockElement('span', { class: 'mini-app-title' }, ['Po-Shen-Loh Canvas']),
        ]),
        new MockElement('div', { class: 'cm-content' }, [
          new MockElement('div', { class: 'cm-line' }, ['<!DOCTYPE html>']),
          new MockElement('div', { class: 'cm-line' }, ['<html><body><canvas id="c"></canvas>']),
          new MockElement('div', { class: 'cm-line' }, ['<script>']),
          new MockElement('div', { class: 'cm-line' }, ['// inline comment must stay on its own line']),
          new MockElement('div', { class: 'cm-line' }, ['const ok = true;']),
          new MockElement('div', { class: 'cm-line' }, ['</script></body></html>']),
        ]),
      ]),
      new MockElement('div', { class: 'markdown-main-panel' }, [
        new MockElement('p', {}, ['Erforsche die Parabel direkt oben.']),
      ]),
    ]);
    (cmTurn as unknown as { contains: (n: unknown) => boolean }).contains = () => false;
    const mdRoot = cmTurn.querySelector('.markdown-main-panel')!;
    (mdRoot as unknown as { contains: (n: unknown) => boolean }).contains = () => false;

    const extracted = extractTextFromTurn('model', cmTurn as unknown as Element);
    assert.ok(extracted.includes('```folio-app\n<!-- folio-title: Po-Shen-Loh Canvas -->'));
    assert.ok(
      extracted.includes('// inline comment must stay on its own line\nconst ok = true;'),
      `expected preserved newline after // comment in: ${extracted}`
    );
    assert.ok(extracted.includes('Erforsche die Parabel direkt oben.'));
  });

  it('locates Gemini native Regenerate button, exact Refresh popover menu item (skipping Länger/Kürzer), and Edit prompt button', () => {
    const modelTurn = new MockElement('model-response', {}, [
      new MockElement('message-actions', {}, [
        new MockElement('regenerate-button', {}, [
          new MockElement('gem-icon-button', { 'data-test-id': 'regenerate-button' }, [
            new MockElement('button', { 'aria-label': 'Wiederholen' }, [
              new MockElement('mat-icon', { fonticon: 'refresh' }, ['refresh']),
            ]),
          ]),
          new MockElement('div', { class: 'cdk-overlay-popover' }, [
            new MockElement('gem-menu', { role: 'menu', 'data-visible': 'true' }, [
              new MockElement(
                'gem-menu-item',
                { role: 'menuitem', 'data-test-id': 'regenerate-option' },
                [
                  new MockElement('mat-icon', { fonticon: 'expand' }, ['expand']),
                  new MockElement('span', { class: 'label' }, ['Länger']),
                ]
              ),
              new MockElement(
                'gem-menu-item',
                { role: 'menuitem', 'data-test-id': 'regenerate-option' },
                [
                  new MockElement('mat-icon', { fonticon: 'compress' }, ['compress']),
                  new MockElement('span', { class: 'label' }, ['Kürzer']),
                ]
              ),
              new MockElement(
                'gem-menu-item',
                { role: 'menuitem', 'data-test-id': 'regenerate-option' },
                [
                  new MockElement('mat-icon', { fonticon: 'refresh' }, ['refresh']),
                  new MockElement('span', { class: 'label' }, ['Wiederholen']),
                ]
              ),
            ]),
          ]),
        ]),
      ]),
    ]);

    const regenBtn = findRegenerateButtonOnTurn(modelTurn as unknown as Element);
    assert.ok(regenBtn);
    assert.equal(regenBtn.getAttribute('aria-label'), 'Wiederholen');

    const refreshOption = findRegenerateRefreshMenuOption(modelTurn as unknown as ParentNode);
    assert.ok(refreshOption);
    assert.ok(refreshOption.textContent?.includes('Wiederholen'));
    assert.ok(!refreshOption.textContent?.includes('Länger'));
    assert.ok(!refreshOption.textContent?.includes('Kürzer'));

    const userTurn = new MockElement('user-query', {}, [
      new MockElement('div', { class: 'luminous-actions-container' }, [
        new MockElement('gem-icon-button', { 'data-test-id': 'prompt-copy-button' }, [
          new MockElement('button', { 'aria-label': 'Prompt kopieren' }, [
            new MockElement('mat-icon', { fonticon: 'copy' }, ['copy']),
          ]),
        ]),
        new MockElement('gem-icon-button', { 'data-test-id': 'prompt-edit-button' }, [
          new MockElement('button', { 'aria-label': 'Bearbeiten' }, [
            new MockElement('mat-icon', { fonticon: 'edit' }, ['edit']),
          ]),
        ]),
      ]),
    ]);

    const editBtn = findEditButtonOnUserTurn(userTurn as unknown as Element);
    assert.ok(editBtn);
    assert.equal(editBtn.getAttribute('aria-label'), 'Bearbeiten');

    // Also verify Länger / Kürzer options on the same regenerate popover menu
    const longerOpt = findRegenerateMenuOption(modelTurn as unknown as ParentNode, 'longer');
    const shorterOpt = findRegenerateMenuOption(modelTurn as unknown as ParentNode, 'shorter');
    assert.ok(longerOpt?.textContent?.includes('Länger'));
    assert.ok(shorterOpt?.textContent?.includes('Kürzer'));
  });

  it('scrapes and renders Gemini rich media (AI video, YouTube, audio, code-block) and cleans duplicated "You said" user prompts', () => {
    // 1. User turn with ".cdk-visually-hidden" ("You said") + duplicated prompt text
    const noisyUserTurn = new MockElement('user-query', {}, [
      new MockElement('div', { class: 'query-text' }, [
        new MockElement('span', { class: 'cdk-visually-hidden' }, ['You said ']),
        'animate this image into a GIF animate this image into a GIF',
      ]),
    ]);
    assert.equal(
      extractTextFromTurn('user', noisyUserTurn as unknown as Element),
      'animate this image into a GIF'
    );

    // 2. YouTube ID extraction across watch, youtu.be, shorts, and embed URLs
    assert.equal(extractYouTubeVideoId('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
    assert.equal(extractYouTubeVideoId('https://youtu.be/dQw4w9WgXcQ?t=12'), 'dQw4w9WgXcQ');
    assert.equal(extractYouTubeVideoId('https://www.youtube.com/embed/dQw4w9WgXcQ'), 'dQw4w9WgXcQ');

    // 3. Model turn with <generated-video>, <youtube-video>, <audio>, and <code-block>
    const mediaPanel = new MockElement('div', { class: 'markdown-main-panel' }, [
      new MockElement('generated-video', {}, [
        new MockElement('video', {
          src: 'https://lh3.googleusercontent.com/veo/sample.mp4',
          loop: '',
          muted: '',
        }),
      ]),
      new MockElement('youtube-video', {}, [
        new MockElement('a', { href: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', title: 'Demo Video' }, [
          new MockElement('span', { class: 'video-title' }, ['Demo Video']),
        ]),
      ]),
      new MockElement('audio', {
        src: 'https://lh3.googleusercontent.com/audio/overview.mp3',
        title: 'Audio Overview',
      }),
      new MockElement('code-block', {}, [
        new MockElement('div', { class: 'code-block-decoration' }, [
          new MockElement('span', {}, ['python']),
        ]),
        new MockElement('pre', {}, [new MockElement('code', {}, ['print("Hallo Folio")'])]),
      ]),
    ]);

    const md = elementToMarkdown(mediaPanel as unknown as Element);
    assert.ok(md.includes('```folio-video'), `expected folio-video in: ${md}`);
    assert.ok(md.includes('```folio-youtube'), `expected folio-youtube in: ${md}`);
    assert.ok(md.includes('```folio-audio'), `expected folio-audio in: ${md}`);
    assert.ok(md.includes('```python\nprint("Hallo Folio")\n```'), `expected python code block in: ${md}`);

    const html = renderToStaticMarkup(
      React.createElement(StreamingText, { text: md, isStreaming: false })
    );
    assert.ok(html.includes('data-testid="gemini-video-card"'));
    assert.ok(html.includes('data-testid="gemini-youtube-card"'));
    assert.ok(html.includes('data-testid="gemini-audio-card"'));
    assert.ok(html.includes('data-testid="gemini-code-block"'));
  });

  it('prefers persisted data: URL over short-lived blob: URL when scraping AI images', () => {
    const persisted = 'data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=';
    const img = new MockElement('img', {
      src: 'blob:https://gemini.google.com/e89d1a0a-dead-beef',
      alt: 'AI generated',
      'data-folio-persisted-src': persisted,
    });
    assert.equal(resolveImageSrc(img as unknown as HTMLImageElement), persisted);

    const panel = new MockElement('div', { class: 'markdown-main-panel' }, [img]);
    const md = elementToMarkdown(panel as unknown as Element);
    assert.ok(md.includes(`![KI-generiertes Bild](${persisted})`), `expected persisted data URL in: ${md}`);
    assert.ok(!md.includes('blob:https://gemini.google.com/'));
  });

  it('hydrates mini-app HTML code when [Code | Preview] toggle lives on an enclosing card wrapper outside <web-preview>', async () => {
    const sampleHtml =
      '<!DOCTYPE html><html><head><title>Po-Shen-Loh</title></head><body><canvas id="c"></canvas><script>console.log(1)</script></body></html>';

    const codeContainer = new MockElement('div', { class: 'code-view-slot' }, []);
    const codeBtn = new MockElement('button', { type: 'button' }, ['Code']);
    const previewBtn = new MockElement('button', { type: 'button' }, ['Preview']);

    let clickedCode = false;
    let clickedPreview = false;
    codeBtn.onClick = () => {
      clickedCode = true;
      codeContainer.appendChild(new MockElement('pre', {}, [new MockElement('code', {}, [sampleHtml])]));
    };
    previewBtn.onClick = () => {
      clickedPreview = true;
    };

    const webPreview = new MockElement('web-preview', {}, [
      new MockElement('iframe', { src: 'https://abc123.usercontent.goog/preview' }),
    ]);
    // Outer card wrapper holds both the [Code | Preview] header and the <web-preview>
    const cardWrapper = new MockElement('div', { class: 'interactive-card-shell' }, [
      new MockElement('div', { class: 'card-toolbar' }, [codeBtn, previewBtn]),
      webPreview,
      codeContainer,
    ]);
    const turn = new MockElement('model-response', {}, [cardWrapper]);

    const hydrated = await hydrateMiniAppCodesInTurn(turn as unknown as Element);
    assert.equal(hydrated, true);
    assert.equal(clickedCode, true);
    assert.equal(clickedPreview, true);
    assert.equal(webPreview.getAttribute('data-folio-extracted-code'), sampleHtml);

    const md = elementToMarkdown(turn as unknown as Element);
    assert.ok(md.includes('```folio-app\n'), `expected folio-app markdown after hydration, got: ${md}`);
    assert.ok(md.includes(sampleHtml));
    assert.ok(!md.includes('```folio-app-frame'));
  });

  it('computes native Gemini portal viewport clipping accurately across scroll, sidebar, offscreen, and fullscreen states', () => {
    const viewport = { width: 1280, height: 800 };
    const chatClip = { left: 260, top: 64, right: 1260, bottom: 700 };

    // 1. Fully inside chat scroller
    const normal = computePortalGeometry(
      { left: 320, top: 140, width: 680, height: 500 },
      chatClip,
      viewport
    );
    assert.deepEqual(normal, {
      visible: true,
      clipLeft: 320,
      clipTop: 140,
      clipWidth: 680,
      clipHeight: 500,
      iframeLeft: 0,
      iframeTop: 0,
      iframeWidth: 680,
      iframeHeight: 500,
    });

    // 2. Scrolled partially behind top header (top = 14 < clip.top = 64)
    const clippedTop = computePortalGeometry(
      { left: 320, top: 14, width: 680, height: 500 },
      chatClip,
      viewport
    );
    assert.equal(clippedTop.visible, true);
    assert.equal(clippedTop.clipTop, 64);
    assert.equal(clippedTop.clipHeight, 450);
    assert.equal(clippedTop.iframeTop, -50);

    // 3. Scrolled partially behind bottom composer (bottom = 820 > clip.bottom = 700)
    const clippedBottom = computePortalGeometry(
      { left: 320, top: 320, width: 680, height: 500 },
      chatClip,
      viewport
    );
    assert.equal(clippedBottom.visible, true);
    assert.equal(clippedBottom.clipTop, 320);
    assert.equal(clippedBottom.clipHeight, 380);
    assert.equal(clippedBottom.iframeTop, 0);

    // 4. Completely scrolled above the viewport -> hidden
    const offscreen = computePortalGeometry(
      { left: 320, top: -600, width: 680, height: 500 },
      chatClip,
      viewport
    );
    assert.equal(offscreen.visible, false);

    // 5. Fullscreen mode (no scroll clip) with overlay offset
    const fullscreen = computePortalGeometry(
      { left: 40, top: 80, width: 1200, height: 660 },
      null,
      viewport,
      { left: 0, top: 0 }
    );
    assert.equal(fullscreen.visible, true);
    assert.equal(fullscreen.clipWidth, 1200);
    assert.equal(fullscreen.clipHeight, 660);
  });

  it('never turns Canvas <immersive-entry-chip> Preview button into a fake prompt chip and emits a loadable Canvas card', () => {
    const previewBtn = new MockElement('button', { type: 'button' }, ['Preview']);
    const chip = new MockElement('immersive-entry-chip', {}, [
      new MockElement('div', { class: 'title' }, ['Po-Shen Loh Methode Interaktiv']),
      previewBtn,
    ]);
    const panel = new MockElement('div', { class: 'markdown-main-panel' }, [
      new MockElement('p', {}, ['Hier ist deine App:']),
      chip,
    ]);
    const turn = new MockElement('model-response', {}, [panel]);

    const md = extractTextFromTurn('model', turn as unknown as Element);
    assert.ok(!md.includes('#folio-prompt:Preview'), `must not scrape Preview as prompt chip: ${md}`);
    assert.ok(md.includes('```folio-app-loading'), `expected loadable Canvas card in: ${md}`);
    assert.ok(md.includes('Po-Shen Loh Methode Interaktiv'));
  });

  it('preserves both complete HTML and live frameUrl for dual Sandbox/Live interactive apps, and falls back to folio-app-frame with code for JSX/truncated HTML', () => {
    const completeHtml =
      '<!DOCTYPE html><html><head><title>Po-Shen Loh</title></head><body><h1>Po-Shen Loh</h1><script>console.log(42)</script></body></html>';
    const frameUrl = 'https://xyz.scf.usercontent.goog/preview';

    const completeApp = new MockElement(
      'web-preview',
      { 'data-folio-extracted-code': completeHtml, 'data-folio-frame-url': frameUrl },
      []
    );
    const mdComplete = elementToMarkdown(completeApp as unknown as Element);
    assert.ok(mdComplete.includes('```folio-app\n'));
    assert.ok(mdComplete.includes(`<!-- folio-frame-url: ${frameUrl} -->`));

    const innerMatch = mdComplete.match(/```folio-app\n([\s\S]+?)\n```/);
    assert.ok(innerMatch);
    const parsed = parseFolioAppBlock(innerMatch[1]);
    assert.equal(parsed.title, 'Po-Shen Loh');
    assert.equal(parsed.frameUrl, frameUrl);
    assert.equal(parsed.html, completeHtml);

    // Truncated HTML (missing </html>) with live frameUrl must prefer folio-app-frame (Native Portal) while preserving raw code
    const truncatedHtml = '<!DOCTYPE html><html><head></head><body><h1>Only header</h1><button>Tab 1</button>';
    const truncatedApp = new MockElement(
      'web-preview',
      { 'data-folio-extracted-code': truncatedHtml, 'data-folio-frame-url': frameUrl },
      []
    );
    const mdTrunc = elementToMarkdown(truncatedApp as unknown as Element);
    assert.ok(mdTrunc.includes('```folio-app-frame\n'), `expected folio-app-frame for truncated HTML, got: ${mdTrunc}`);
    const frameMatch = mdTrunc.match(/```folio-app-frame\n([\s\S]+?)\n```/);
    assert.ok(frameMatch);
    const parsedFrame = parseFolioAppFrameBlock(frameMatch[1]);
    assert.equal(parsedFrame?.src, frameUrl);
    assert.equal(parsedFrame?.code, truncatedHtml);
  });

  it('scrapes Gemini <model-thoughts> and renders a collapsible Gedankenprozess block', () => {
    const thoughts = new MockElement('model-thoughts', {}, [
      new MockElement('button', {}, ['Gedanken anzeigen']),
      new MockElement('div', { class: 'thoughts-content' }, [
        'Zuerst prüfen wir die Diskriminante und nutzen die Po-Shen-Loh-Zerlegung.',
      ]),
    ]);
    const mdPanel = new MockElement('div', { class: 'markdown-main-panel' }, [
      new MockElement('p', {}, ['Die Lösungen sind x = 2 und x = 4.']),
    ]);
    const turn = new MockElement('model-response', {}, [thoughts, mdPanel]);

    const md = extractTextFromTurn('model', turn as unknown as Element);
    assert.ok(md.includes('```folio-thoughts\n'), `expected folio-thoughts block in: ${md}`);
    assert.ok(md.includes('Po-Shen-Loh-Zerlegung'));

    const html = renderToStaticMarkup(
      React.createElement(StreamingText, { text: md, isStreaming: false })
    );
    assert.ok(html.includes('data-testid="gemini-thoughts-block"'));
    assert.ok(html.includes('Gedankenprozess'));
  });

  it('detects generating AI media and locates all 6 Gemini Regenerate/Modify modes', () => {
    const pendingGenImg = new MockElement('generated-image', {}, [
      new MockElement('mat-progress-spinner', {}, []),
    ]);
    const turn = new MockElement('model-response', {}, [pendingGenImg]);
    assert.equal(hasGeneratingMedia(turn as unknown as Element), true);

    const modifyBtn = new MockElement('modify-response-button', {}, [
      new MockElement('button', { 'aria-label': 'Antwort anpassen' }, [
        new MockElement('mat-icon', { fonticon: 'tune' }, []),
      ]),
    ]);
    const modifyTurn = new MockElement('model-response', {}, [modifyBtn]);
    assert.ok(findModifyResponseButtonOnTurn(modifyTurn as unknown as Element));

    const menu = new MockElement('gem-menu', { 'data-visible': 'true' }, [
      new MockElement('gem-menu-item', { role: 'menuitem' }, ['Einfacher']),
      new MockElement('gem-menu-item', { role: 'menuitem' }, ['Lockerer']),
      new MockElement('gem-menu-item', { role: 'menuitem' }, ['Professioneller']),
    ]);
    assert.ok(findRegenerateMenuOption(menu as unknown as ParentNode, 'simpler'));
    assert.ok(findRegenerateMenuOption(menu as unknown as ParentNode, 'casual'));
    assert.ok(findRegenerateMenuOption(menu as unknown as ParentNode, 'professional'));
  });

  it('preserves data:image/* and blob: image URLs in ReactMarkdown via folioUrlTransform while blocking unsafe schemes', () => {
    const dataImg = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
    const blobImg = 'blob:https://gemini.google.com/abc-123';

    assert.equal(folioUrlTransform(dataImg, 'src'), dataImg);
    assert.equal(folioUrlTransform(blobImg, 'src'), blobImg);
    assert.equal(folioUrlTransform('#folio-prompt:Ja', 'href'), '#folio-prompt:Ja');
    assert.equal(folioUrlTransform('javascript:alert(1)', 'href'), '');
    assert.equal(folioUrlTransform('data:text/html,<script>alert(1)</script>', 'src'), '');

    const html = renderToStaticMarkup(
      React.createElement(StreamingText, {
        text: `Hier ist dein Bild:\n\n![KI-generiertes Bild](${dataImg})`,
        isStreaming: false,
      })
    );
    assert.ok(html.includes(`src="${dataImg}"`), `expected rendered img with data:image src, got: ${html}`);
    assert.ok(!html.includes('gemini-media-image-error'), 'must not render image error fallback for valid data:image URL');
  });

  it('extracts React/JSX Canvas code without <div> and treats it as already hydrated so Code/Preview tabs do not re-toggle', async () => {
    const jsxWithoutDiv =
      "import React, { useState } from 'react';\nexport default function App() {\n  const [n, setN] = useState(0);\n  return <main><section><h1>Counter {n}</h1><button onClick={() => setN(n + 1)}>+</button></section></main>;\n}";
    const frameUrl = 'https://jsx.scf.usercontent.goog/preview';

    let codeTabClicks = 0;
    let previewTabClicks = 0;
    const codeBtn = new MockElement('button', { type: 'button' }, ['Code']);
    const previewBtn = new MockElement('button', { type: 'button' }, ['Preview']);
    codeBtn.onClick = () => {
      codeTabClicks++;
    };
    previewBtn.onClick = () => {
      previewTabClicks++;
    };

    const webPreview = new MockElement(
      'web-preview',
      { 'data-folio-extracted-code': jsxWithoutDiv, 'data-folio-frame-url': frameUrl },
      [new MockElement('iframe', { src: frameUrl })]
    );
    const cardWrapper = new MockElement('div', { class: 'interactive-card-shell' }, [
      new MockElement('div', { class: 'card-toolbar' }, [codeBtn, previewBtn]),
      webPreview,
    ]);
    const body = new MockElement('body', {}, [new MockElement('model-response', {}, [cardWrapper])]);

    // 1. elementToMarkdown emits folio-app-frame WITH React/JSX "code" even though JSX has no <div>
    const md = elementToMarkdown(body as unknown as Element);
    assert.ok(md.includes('```folio-app-frame\n'), `expected folio-app-frame in: ${md}`);
    const frameMatch = md.match(/```folio-app-frame\n([\s\S]+?)\n```/);
    assert.ok(frameMatch);
    const parsed = parseFolioAppFrameBlock(frameMatch[1]);
    assert.equal(parsed?.src, frameUrl);
    assert.equal(parsed?.code, jsxWithoutDiv);

    // 2. hydrateMiniAppCodesInTurn treats cached React/JSX as already hydrated (0 tab toggles!)
    const hydratedAgain = await hydrateMiniAppCodesInTurn(body as unknown as Element);
    assert.equal(hydratedAgain, false);
    assert.equal(codeTabClicks, 0);
    assert.equal(previewTabClicks, 0);

    // 3. hasUnhydratedMiniAppInDocument returns false when React/JSX is already cached
    const prevDoc = (globalThis as { document?: unknown }).document;
    (globalThis as { document: unknown }).document = { body };
    try {
      assert.equal(hasUnhydratedMiniAppInDocument(), false);
    } finally {
      if (prevDoc === undefined) {
        delete (globalThis as { document?: unknown }).document;
      } else {
        (globalThis as { document: unknown }).document = prevDoc;
      }
    }
  });

  it('discovers composer Tools from Gemini drawer button, tracks active state, and renders composer-tools-btn', async () => {
    resetCachedGeminiUiState();

    const overlayContainer = new MockElement('div', { class: 'cdk-overlay-container' }, []);
    let canvasActive = false;

    const mountOverlayDrawer = () => {
      overlayContainer.childNodes = [];
      const backdrop = new MockElement('div', { class: 'cdk-overlay-backdrop-showing' }, []);
      backdrop.onClick = () => {
        overlayContainer.childNodes = [];
      };
      const canvasItem = new MockElement(
        'button',
        {
          role: 'menuitemcheckbox',
          'aria-checked': canvasActive ? 'true' : 'false',
        },
        ['Canvas']
      );
      canvasItem.onClick = () => {
        canvasActive = !canvasActive;
        overlayContainer.childNodes = [];
      };
      const deepResearchItem = new MockElement(
        'button',
        { role: 'menuitemcheckbox', 'aria-checked': 'false' },
        ['Deep Research']
      );
      const imageItem = new MockElement(
        'button',
        { role: 'menuitemcheckbox', 'aria-checked': 'false' },
        ['Bild erstellen']
      );
      overlayContainer.appendChild(backdrop);
      overlayContainer.appendChild(canvasItem);
      overlayContainer.appendChild(deepResearchItem);
      overlayContainer.appendChild(imageItem);
    };

    const drawerBtn = new MockElement('button', { 'aria-label': 'Werkzeuge' }, ['Werkzeuge']);
    drawerBtn.onClick = mountOverlayDrawer;

    const modelBtn = new MockElement('button', { class: 'gds-mode-switch-button' }, ['Pro']);
    modelBtn.onClick = () => {
      overlayContainer.childNodes = [];
      const backdrop = new MockElement('div', { class: 'cdk-overlay-backdrop-showing' }, []);
      backdrop.onClick = () => {
        overlayContainer.childNodes = [];
      };
      overlayContainer.appendChild(backdrop);
      overlayContainer.appendChild(
        new MockElement('button', { role: 'menuitemradio', 'aria-checked': 'true' }, [
          new MockElement('span', { class: 'mode-title' }, ['Pro']),
        ])
      );
      overlayContainer.appendChild(
        new MockElement('button', { role: 'menuitemradio', 'aria-checked': 'false' }, [
          new MockElement('span', { class: 'mode-title' }, ['Thinking']),
        ])
      );
    };

    const inputArea = new MockElement('input-area-v2', {}, [
      new MockElement('bard-mode-switcher', {}, [modelBtn]),
      new MockElement('toolbox-drawer', {}, [drawerBtn]),
    ]);
    const body = new MockElement('body', {}, [inputArea, overlayContainer]);

    const mockDocument = {
      body,
      querySelector: (sel: string) => body.querySelector(sel),
      querySelectorAll: (sel: string) => body.querySelectorAll(sel),
    };

    const prevDoc = (globalThis as { document?: unknown }).document;
    (globalThis as { document: unknown }).document = mockDocument;
    try {
      // 1. Initial scrape before opening drawer: tools is empty, but hasToolsDrawer is true!
      assert.ok(findGeminiToolsDrawerButton(inputArea as unknown as ParentNode));
      const initial = scrapeGeminiUiState();
      assert.equal(initial.tools.length, 0);
      assert.equal(initial.hasToolsDrawer, true);
      assert.equal(initial.activeModelLabel, 'Pro');

      // 2. GeminiComposer unifies Tools into the Gemini-style `+` button (aria-haspopup="menu") and renders the inline model switcher
      const composerHtml = renderToStaticMarkup(
        React.createElement(GeminiComposer, {
          value: '',
          onChange: () => {},
          onSubmit: () => {},
          geminiTools: [],
          hasGeminiToolsDrawer: true,
          onToggleGeminiTool: () => {},
          onRequestGeminiTools: () => {},
          isExtensionMode: true,
          geminiUiState: initial,
          onSelectGeminiModel: () => {},
        })
      );
      assert.ok(
        composerHtml.includes('data-testid="composer-attach-btn"') &&
          composerHtml.includes('aria-haspopup="menu"'),
        'expected unified + menu trigger when hasGeminiToolsDrawer is true'
      );
      assert.ok(
        !composerHtml.includes('data-testid="composer-tools-btn"'),
        'expected no redundant separate composer-tools-btn'
      );
      assert.ok(
        composerHtml.includes('data-testid="composer-model-switcher"') &&
          composerHtml.includes('Pro'),
        'expected inline Gemini model switcher inside composer'
      );

      // 3. discoverGeminiToolsFromDrawer discovers tools without pre-sleep delay and closes menu cleanly
      const discovered = await discoverGeminiToolsFromDrawer();
      assert.deepEqual(
        discovered.tools.map((t) => t.label),
        ['Canvas', 'Deep Research', 'Bild erstellen']
      );
      assert.equal(discovered.tools.find((t) => t.label === 'Canvas')?.active, false);
      assert.equal(overlayContainer.childNodes.length, 0, 'drawer overlay should be closed cleanly');

      // 4. toggleGeminiToolByLabel toggles Canvas ON and persists active: true in cached state
      const afterEnable = await toggleGeminiToolByLabel('Canvas');
      assert.equal(afterEnable.tools.find((t) => t.label === 'Canvas')?.active, true);

      // 5. Toggling Canvas again turns it OFF accurately
      const afterDisable = await toggleGeminiToolByLabel('Canvas');
      assert.equal(afterDisable.tools.find((t) => t.label === 'Canvas')?.active, false);

      // 6. syncOrSelectGeminiModel discovers models immediately when mounted synchronously
      const modelState = await syncOrSelectGeminiModel();
      assert.deepEqual(
        modelState.models.map((m) => m.label),
        ['Pro', 'Thinking']
      );
    } finally {
      resetCachedGeminiUiState();
      if (prevDoc === undefined) {
        delete (globalThis as { document?: unknown }).document;
      } else {
        (globalThis as { document: unknown }).document = prevDoc;
      }
    }
  });
});

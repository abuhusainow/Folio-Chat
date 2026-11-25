import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ReactMarkdown from 'react-markdown';
import {
  DEFAULT_BRANCH_HIGHLIGHT_VISIBILITY,
  applyBranchHighlightsToHast,
  buildNodeTextBranchHighlights,
  findQuoteRange,
  isHighlightVisible,
  loadBranchHighlightVisibility,
  normalizeQuoteForMatch,
  rehypeBranchHighlights,
  type TextBranchHighlight,
} from './branchHighlights';
import { StreamingText } from '../components/StreamingText';
import { addNode, createEmptyConversation, updateNode } from './treeOps';
import type { ChatNoteHighlight, QueuedBranchItem } from '../types/chat';

describe('branchHighlights utilities & HAST rehype plugin', () => {
  it('collects branch, queued (Vormerken), and active draft highlights for a node', () => {
    let conv = createEmptyConversation('Test');
    const u1 = addNode(conv, { parentId: null, role: 'user', content: 'Erkläre React' });
    conv = u1.conversation;
    const m1 = addNode(conv, {
      parentId: u1.node.id,
      role: 'model',
      content: 'React nutzt Virtual DOM und Hooks für reaktive Benutzeroberflächen.',
    });
    conv = m1.conversation;

    const b1 = addNode(conv, {
      parentId: m1.node.id,
      role: 'user',
      content: 'Wie funktioniert der Virtual DOM genau?',
      sourceQuote: 'Virtual DOM',
      isBranchStart: true,
      branchLabel: 'Virtual DOM Deep-Dive',
    });
    conv = updateNode(b1.conversation, b1.node.id, { branchColor: '#BFDBFE' });

    // A continuation without sourceQuote should NOT create a text highlight
    const cont = addNode(conv, {
      parentId: m1.node.id,
      role: 'user',
      content: 'Danke, weiter im Text',
      isBranchStart: false,
    });
    conv = cont.conversation;

    const queued: QueuedBranchItem[] = [
      {
        id: 'q_1',
        conversationId: conv.id,
        parentNodeId: m1.node.id,
        sourceQuote: 'Hooks für reaktive',
        prompt: 'Beispiele für Custom Hooks',
        includeSummary: true,
        createdAt: Date.now(),
      },
      {
        id: 'q_unquoted',
        conversationId: conv.id,
        parentNodeId: m1.node.id,
        prompt: 'Allgemeine Frage ohne Markierung',
        includeSummary: true,
        createdAt: Date.now(),
      },
      {
        id: 'q_other',
        conversationId: conv.id,
        parentNodeId: 'some-other-node',
        sourceQuote: 'Ignoriert',
        prompt: '',
        includeSummary: true,
        createdAt: Date.now(),
      },
    ];

    const highlights = buildNodeTextBranchHighlights(conv, m1.node.id, {
      queuedBranches: queued,
      draftQuote: 'Benutzeroberflächen',
      openBranchIds: new Set([b1.node.id]),
    });

    assert.equal(highlights.length, 3);

    const branchHl = highlights.find((h) => h.kind === 'branch');
    assert.ok(branchHl);
    assert.equal(branchHl.branchNodeId, b1.node.id);
    assert.equal(branchHl.label, 'Virtual DOM Deep-Dive');
    assert.equal(branchHl.color, '#BFDBFE');
    assert.equal(branchHl.isOpen, true);

    const queuedHl = highlights.find((h) => h.kind === 'queued');
    assert.ok(queuedHl);
    assert.equal(queuedHl.queuedItemId, 'q_1');
    assert.equal(queuedHl.quote, 'Hooks für reaktive');
    assert.equal(queuedHl.label, 'Beispiele für Custom Hooks');

    const draftHl = highlights.find((h) => h.kind === 'draft');
    assert.ok(draftHl);
    assert.equal(draftHl.quote, 'Benutzeroberflächen');
  });

  it('highlights passages spanning bold, italic, and inline code without breaking markup', () => {
    const markdown = 'Verwende **React Server Components** und `useEffect` für *Zustände* im Client.';
    const highlights: TextBranchHighlight[] = [
      {
        id: 'branch_1',
        kind: 'branch',
        quote: 'React Server Components und useEffect',
        label: 'RSC & useEffect',
        branchNodeId: 'branch_1',
      },
    ];

    const html = renderToStaticMarkup(
      createElement(
        ReactMarkdown,
        {
          rehypePlugins: [() => rehypeBranchHighlights(highlights)],
        },
        markdown
      )
    );

    assert.ok(html.includes('data-folio-branch-mark="true"'));
    assert.ok(html.includes('data-branch-highlight-ids="branch_1"'));
    assert.ok(html.includes('<strong><mark'));
    assert.ok(html.includes('<code><mark'));
    assert.ok(html.includes('<em>Zustände</em>'));
  });

  it('partitions overlapping branch and queued highlights into non-nested marks', () => {
    const markdown = 'Die moderne Architektur nutzt Event Sourcing und CQRS.';
    const highlights: TextBranchHighlight[] = [
      {
        id: 'branch_es',
        kind: 'branch',
        quote: 'Event Sourcing und CQRS',
        label: 'Event Sourcing',
        branchNodeId: 'branch_es',
      },
      {
        id: 'queue_cqrs',
        kind: 'queued',
        quote: 'CQRS',
        label: 'CQRS Details',
        queuedItemId: 'queue_cqrs',
      },
    ];

    const html = renderToStaticMarkup(
      createElement(
        ReactMarkdown,
        {
          rehypePlugins: [() => rehypeBranchHighlights(highlights)],
        },
        markdown
      )
    );

    // First segment only has branch_es; overlapping segment has both branch_es,queue_cqrs
    assert.ok(html.includes('data-branch-highlight-ids="branch_es"'));
    assert.ok(html.includes('data-branch-highlight-ids="branch_es,queue_cqrs"'));
    assert.ok(html.includes('data-branch-highlight-count="2"'));
    // Ensure no nested <mark> inside <mark>
    assert.equal(/<mark[^>]*>[^<]*<mark/.test(html), false);
  });

  it('skips fenced code blocks, KaTeX containers, and prompt chips safely', () => {
    const tree = {
      type: 'root' as const,
      children: [
        {
          type: 'element' as const,
          tagName: 'pre',
          properties: {},
          children: [
            {
              type: 'element' as const,
              tagName: 'code',
              properties: {},
              children: [{ type: 'text' as const, value: 'const target = 42;' }],
            },
          ],
        },
        {
          type: 'element' as const,
          tagName: 'span',
          properties: { className: ['katex'] },
          children: [{ type: 'text' as const, value: 'target' }],
        },
        {
          type: 'element' as const,
          tagName: 'p',
          properties: {},
          children: [
            {
              type: 'element' as const,
              tagName: 'a',
              properties: { href: '#folio-prompt:target' },
              children: [{ type: 'text' as const, value: 'target' }],
            },
          ],
        },
        {
          type: 'element' as const,
          tagName: 'p',
          properties: {},
          children: [{ type: 'text' as const, value: 'Visible prose target here.' }],
        },
      ],
    };

    applyBranchHighlightsToHast(tree, [
      {
        id: 'b_target',
        kind: 'branch',
        quote: 'target',
        label: 'Target',
        branchNodeId: 'b_target',
      },
    ]);

    // pre, katex, and #folio-prompt should remain completely untouched
    const preCode = (tree.children[0].children[0] as { children: Array<{ type: string }> }).children;
    assert.equal(preCode[0].type, 'text');
    assert.equal(tree.children[1].children[0].type, 'text');
    assert.equal(
      (tree.children[2].children[0] as { children: Array<{ type: string }> }).children[0].type,
      'text'
    );

    // Visible prose paragraph should have the mark
    const proseChildren = tree.children[3].children;
    assert.equal(proseChildren.length, 3);
    assert.equal(proseChildren[1].type, 'element');
    assert.equal((proseChildren[1] as { tagName: string }).tagName, 'mark');
  });

  it('renders interactive branch & queued marks inside StreamingText with view-aware tooltips', () => {
    const html = renderToStaticMarkup(
      createElement(StreamingText, {
        text: 'Nutze **GraphQL** für flexible Abfragen und *WebSockets* für Live-Updates.',
        isStreaming: false,
        viewMode: 'columns',
        branchHighlights: [
          {
            id: 'b_gql',
            kind: 'branch',
            quote: 'GraphQL für flexible Abfragen',
            label: 'GraphQL Details',
            branchNodeId: 'b_gql',
            color: '#BFDBFE',
            isOpen: false,
          },
          {
            id: 'q_ws',
            kind: 'queued',
            quote: 'WebSockets',
            label: 'WebSocket Skalierung',
            queuedItemId: 'q_ws',
          },
        ],
      })
    );

    assert.ok(html.includes('folio-branch-mark--branch'));
    assert.ok(html.includes('folio-branch-mark--custom'));
    assert.ok(html.includes('folio-branch-mark--queued'));
    assert.ok(html.includes('Branch „GraphQL Details“ als Spalte öffnen'));
    assert.ok(html.includes('Vorgemerkt: „WebSocket Skalierung“'));
  });

  it('respects highlight visibility settings (master toggle, branches only, queued only)', () => {
    let conv = createEmptyConversation('Visibility');
    const u1 = addNode(conv, { parentId: null, role: 'user', content: 'Hi' });
    conv = u1.conversation;
    const m1 = addNode(conv, { parentId: u1.node.id, role: 'model', content: 'Alpha und Beta.' });
    conv = m1.conversation;
    const b1 = addNode(conv, {
      parentId: m1.node.id,
      role: 'user',
      content: 'Mehr zu Alpha',
      sourceQuote: 'Alpha',
      isBranchStart: true,
    });
    conv = b1.conversation;

    const queued: QueuedBranchItem[] = [
      {
        id: 'q_beta',
        conversationId: conv.id,
        parentNodeId: m1.node.id,
        sourceQuote: 'Beta',
        prompt: '',
        includeSummary: true,
        createdAt: Date.now(),
      },
    ];

    // Master off -> empty
    assert.equal(
      buildNodeTextBranchHighlights(conv, m1.node.id, {
        queuedBranches: queued,
        draftQuote: 'Alpha',
        visibility: { enabled: false, showBranches: true, showQueued: true, showNotes: true },
      }).length,
      0
    );

    // Only branches
    const branchesOnly = buildNodeTextBranchHighlights(conv, m1.node.id, {
      queuedBranches: queued,
      visibility: { enabled: true, showBranches: true, showQueued: false, showNotes: false },
    });
    assert.equal(branchesOnly.length, 1);
    assert.equal(branchesOnly[0].kind, 'branch');

    // Only queued
    const queuedOnly = buildNodeTextBranchHighlights(conv, m1.node.id, {
      queuedBranches: queued,
      visibility: { enabled: true, showBranches: false, showQueued: true, showNotes: false },
    });
    assert.equal(queuedOnly.length, 1);
    assert.equal(queuedOnly[0].kind, 'queued');
  });

  it('defaults showNotes to true and keeps loadBranchHighlightVisibility backwards compatible', () => {
    assert.equal(DEFAULT_BRANCH_HIGHLIGHT_VISIBILITY.showNotes, true);
    assert.equal(isHighlightVisible('note', DEFAULT_BRANCH_HIGHLIGHT_VISIBILITY), true);
    assert.equal(
      isHighlightVisible('note', { enabled: true, showBranches: true, showQueued: true, showNotes: false }),
      false
    );
    assert.equal(
      isHighlightVisible('note', { enabled: false, showBranches: true, showQueued: true, showNotes: true }),
      false
    );

    const originalWindow = (globalThis as { window?: unknown }).window;
    const store = new Map<string, string>();
    (globalThis as { window?: unknown }).window = {
      localStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, val: string) => {
          store.set(key, val);
        },
      },
    };

    try {
      // Legacy persisted visibility without showNotes
      store.set(
        'folio_branch_highlights_visibility_v1',
        JSON.stringify({ enabled: true, showBranches: false, showQueued: true })
      );
      const loadedLegacy = loadBranchHighlightVisibility();
      assert.deepEqual(loadedLegacy, {
        enabled: true,
        showBranches: false,
        showQueued: true,
        showNotes: true,
      });

      // Persisted visibility with explicit showNotes: false
      store.set(
        'folio_branch_highlights_visibility_v1',
        JSON.stringify({ enabled: true, showBranches: true, showQueued: true, showNotes: false })
      );
      const loadedExplicit = loadBranchHighlightVisibility();
      assert.deepEqual(loadedExplicit, {
        enabled: true,
        showBranches: true,
        showQueued: true,
        showNotes: false,
      });
    } finally {
      if (originalWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = originalWindow;
      }
    }
  });

  it('disambiguates repeated passages in findQuoteRange using HighlightAnchor', () => {
    const rawText = 'Erster Kontext: Fokus liegt hier. Zweiter Kontext: Fokus bleibt stabil. Dritter Kontext: Fokus am Ende.';
    const normalized = normalizeQuoteForMatch(rawText);

    const first = findQuoteRange(normalized, 'Fokus');
    const byPrefix = findQuoteRange(normalized, 'Fokus', {
      exact: 'Fokus',
      prefix: 'Zweiter Kontext:',
    });
    const bySuffix = findQuoteRange(normalized, 'Fokus', {
      exact: 'Fokus',
      suffix: 'am Ende',
    });
    const byPrefixAndSuffix = findQuoteRange(normalized, 'Fokus', {
      exact: 'Fokus',
      prefix: 'Zweiter Kontext:',
      suffix: 'bleibt stabil',
    });
    const byOccurrenceIndex = findQuoteRange(normalized, 'Fokus', {
      exact: 'Fokus',
      occurrenceIndex: 2,
    });
    const byFallbackOccurrenceWhenContextStale = findQuoteRange(normalized, 'Fokus', {
      exact: 'Fokus',
      prefix: 'nicht mehr vorhanden',
      occurrenceIndex: 1,
    });

    assert.ok(first && byPrefix && bySuffix && byPrefixAndSuffix && byOccurrenceIndex && byFallbackOccurrenceWhenContextStale);
    assert.equal(normalized.slice(first.start, first.end), 'fokus');
    assert.ok(byPrefix.start > first.start);
    assert.equal(byPrefix.start, byPrefixAndSuffix.start);
    assert.equal(byPrefix.start, byFallbackOccurrenceWhenContextStale.start);
    assert.ok(bySuffix.start > byPrefix.start);
    assert.equal(bySuffix.start, byOccurrenceIndex.start);
  });

  it('builds note highlights from options.noteHighlights and respects showNotes visibility', () => {
    let conv = createEmptyConversation('Notes Test');
    const u1 = addNode(conv, { parentId: null, role: 'user', content: 'Erkläre Caching' });
    conv = u1.conversation;
    const m1 = addNode(conv, {
      parentId: u1.node.id,
      role: 'model',
      content: 'Cache-Invalidierung ist schwer, aber TTL hilft bei der Begrenzung.',
    });
    conv = m1.conversation;

    const noteHighlights: ChatNoteHighlight[] = [
      {
        id: 'note_1',
        nodeId: m1.node.id,
        quote: 'Cache-Invalidierung',
        anchor: { exact: 'Cache-Invalidierung', suffix: 'ist schwer', occurrenceIndex: 0 },
        color: '#FEF08A',
        emoji: '💡',
        note: 'Wichtig für Distributed Systems',
        createdAt: 1000,
        updatedAt: 1000,
      },
      {
        id: 'note_no_comment',
        nodeId: m1.node.id,
        quote: 'TTL hilft',
        color: '#BBF7D0',
        emoji: '📌',
        note: '   ',
        createdAt: 1001,
        updatedAt: 1001,
      },
      {
        id: 'note_other_node',
        nodeId: 'other-node',
        quote: 'Ignoriert',
        color: '#FEF08A',
        emoji: '📝',
        note: 'Nicht für diesen Node',
        createdAt: 1002,
        updatedAt: 1002,
      },
    ];

    const built = buildNodeTextBranchHighlights(conv, m1.node.id, { noteHighlights });
    assert.equal(built.length, 2);

    const hl1 = built.find((h) => h.id === 'note_1');
    assert.ok(hl1);
    assert.equal(hl1.kind, 'note');
    assert.equal(hl1.noteHighlightId, 'note_1');
    assert.equal(hl1.noteComment, 'Wichtig für Distributed Systems');
    assert.equal(hl1.noteEmoji, '💡');
    assert.equal(hl1.color, '#FEF08A');
    assert.equal(hl1.quote, 'Cache-Invalidierung');
    assert.equal(hl1.label, 'Wichtig für Distributed Systems');
    assert.deepEqual(hl1.anchor, {
      exact: 'Cache-Invalidierung',
      suffix: 'ist schwer',
      occurrenceIndex: 0,
    });

    const hl2 = built.find((h) => h.id === 'note_no_comment');
    assert.ok(hl2);
    assert.equal(hl2.kind, 'note');
    assert.equal(hl2.label, 'TTL hilft');

    // Hidden when showNotes is false
    const hidden = buildNodeTextBranchHighlights(conv, m1.node.id, {
      noteHighlights,
      visibility: { enabled: true, showBranches: true, showQueued: true, showNotes: false },
    });
    assert.equal(hidden.length, 0);
  });

  it('applies note highlights alone and overlapping with branch/queued without nested marks', () => {
    const markdown = 'System nutzt Event Sourcing und Event Sourcing mit CQRS für Skalierung.';
    const highlights: TextBranchHighlight[] = [
      {
        id: 'note_commented',
        kind: 'note',
        quote: 'Event Sourcing',
        label: 'Kommentierte Stelle',
        noteHighlightId: 'note_commented',
        noteComment: 'Merken für Architekturentscheidung',
        noteEmoji: '💡',
        color: '#FEF08A',
        anchor: {
          exact: 'Event Sourcing',
          prefix: 'und',
          suffix: 'mit CQRS',
          occurrenceIndex: 1,
        },
      },
      {
        id: 'note_plain',
        kind: 'note',
        quote: 'Skalierung',
        label: 'Skalierung',
        noteHighlightId: 'note_plain',
        noteComment: '',
        noteEmoji: '📌',
        color: '#BBF7D0',
      },
      {
        id: 'branch_es',
        kind: 'branch',
        quote: 'Event Sourcing mit CQRS',
        label: 'ES + CQRS Branch',
        branchNodeId: 'branch_es',
      },
      {
        id: 'queue_cqrs',
        kind: 'queued',
        quote: 'CQRS',
        label: 'CQRS Details',
        queuedItemId: 'queue_cqrs',
      },
    ];

    const html = renderToStaticMarkup(
      createElement(
        ReactMarkdown,
        {
          rehypePlugins: [() => rehypeBranchHighlights(highlights)],
        },
        markdown
      )
    );

    // No nested <mark>
    assert.equal(/<mark[^>]*>[^<]*<mark/.test(html), false);

    // First "Event Sourcing" before "und" was NOT highlighted (anchor targeted the 2nd occurrence)
    assert.ok(html.startsWith('<p>System nutzt Event Sourcing und <mark'));

    // Overlapping segment ("Event Sourcing") has both branch and note attributes & classes
    assert.ok(html.includes('data-branch-highlight-ids="note_commented,branch_es"'));
    assert.ok(html.includes('data-branch-highlight-kind="branch"'));
    assert.ok(html.includes('data-note-highlight-id="note_commented"'));
    assert.ok(html.includes('data-has-note-comment="true"'));
    assert.ok(html.includes('folio-branch-mark--branch folio-branch-mark--note'));

    // Queued + branch overlapping segment ("CQRS") has no note attributes
    assert.ok(html.includes('data-branch-highlight-ids="branch_es,queue_cqrs"'));

    // Standalone note without comment ("Skalierung") has note kind, note id, class, and NO data-has-note-comment
    const plainMarkMatch = html.match(/<mark[^>]*data-note-highlight-id="note_plain"[^>]*>Skalierung<\/mark>/);
    assert.ok(plainMarkMatch);
    assert.ok(plainMarkMatch[0].includes('data-branch-highlight-kind="note"'));
    assert.ok(plainMarkMatch[0].includes('folio-branch-mark--note'));
    assert.equal(plainMarkMatch[0].includes('data-has-note-comment'), false);
  });
});

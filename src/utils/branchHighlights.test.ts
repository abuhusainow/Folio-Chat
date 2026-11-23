import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ReactMarkdown from 'react-markdown';
import {
  applyBranchHighlightsToHast,
  buildNodeTextBranchHighlights,
  rehypeBranchHighlights,
  type TextBranchHighlight,
} from './branchHighlights';
import { StreamingText } from '../components/StreamingText';
import { addNode, createEmptyConversation, updateNode } from './treeOps';
import type { QueuedBranchItem } from '../types/chat';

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
        visibility: { enabled: false, showBranches: true, showQueued: true },
      }).length,
      0
    );

    // Only branches
    const branchesOnly = buildNodeTextBranchHighlights(conv, m1.node.id, {
      queuedBranches: queued,
      visibility: { enabled: true, showBranches: true, showQueued: false },
    });
    assert.equal(branchesOnly.length, 1);
    assert.equal(branchesOnly[0].kind, 'branch');

    // Only queued
    const queuedOnly = buildNodeTextBranchHighlights(conv, m1.node.id, {
      queuedBranches: queued,
      visibility: { enabled: true, showBranches: false, showQueued: true },
    });
    assert.equal(queuedOnly.length, 1);
    assert.equal(queuedOnly[0].kind, 'queued');
  });
});

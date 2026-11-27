import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { getNodeModelBadgeLabel } from '../types/chat';
import { buildSmartBranchContext } from './contextBuilder';
import {
  attachGeminiChatIdToNodes,
  buildGeminiBaseAppUrl,
  buildGeminiChatUrl,
  cleanDerivedChatTitle,
  collectLinkedGeminiChatIds,
  extractGeminiChatId,
  extractMarkdownImageUrls,
  findBranchGeminiChatId,
  findConversationByGeminiChatId,
  formatBranchPromptForGemini,
  hasRefreshedGoogleMediaUrls,
  isFolioBranchContextPrompt,
  pruneDeletedSubtreeGeminiChats,
  reconcileDuplicateGeminiConversations,
  resolveGeminiBranchTarget,
  syncScrapedGeminiChat,
} from './geminiSync';
import {
  addNode,
  createEmptyConversation,
  deleteSubtree,
  getLinearBranchThread,
  getOutgoingBranchChildren,
} from './treeOps';

describe('geminiSync utilities', () => {
  it('extracts Gemini chat IDs from standard and multi-account URLs', () => {
    assert.equal(extractGeminiChatId('https://gemini.google.com/app/a1b2c3d4e5f6'), 'a1b2c3d4e5f6');
    assert.equal(extractGeminiChatId('https://gemini.google.com/u/1/app/xyz987654?hl=de'), 'xyz987654');
    assert.equal(extractGeminiChatId('https://gemini.google.com/app'), null);
    assert.equal(extractGeminiChatId('https://gemini.google.com/app/'), null);
  });

  it('continues existing Gemini chat on leaf, but starts new Gemini chat on branch or fork', () => {
    let conv = createEmptyConversation('Test');
    const u1 = addNode(conv, { parentId: null, role: 'user', content: 'Hallo', createdAt: 100 });
    const m1 = addNode(u1.conversation, { parentId: u1.node.id, role: 'model', content: 'Hi!', createdAt: 101 });
    conv = attachGeminiChatIdToNodes(m1.conversation, [u1.node.id, m1.node.id], 'chat_root_123');

    // Replying to leaf m1 continues chat_root_123
    const cont = resolveGeminiBranchTarget(conv, m1.node.id, false);
    assert.deepEqual(cont, { isNewBranch: false, targetGeminiChatId: 'chat_root_123' });

    // Explicit branch from m1 starts a brand-new Gemini chat
    const explicitBranch = resolveGeminiBranchTarget(conv, m1.node.id, true);
    assert.deepEqual(explicitBranch, { isNewBranch: true, targetGeminiChatId: null });

    // Add an outgoing branch (isBranchStart: true) on m1
    const b1 = addNode(conv, {
      parentId: m1.node.id,
      role: 'user',
      content: 'Abzweigung Frage',
      isBranchStart: true,
      createdAt: 102,
    });
    conv = attachGeminiChatIdToNodes(b1.conversation, [b1.node.id], 'chat_branch_456');

    // Continuing in the left window (isExplicitBranch: false) STILL continues chat_root_123!
    const continueLeftWhileBranchOpen = resolveGeminiBranchTarget(conv, m1.node.id, false);
    assert.deepEqual(continueLeftWhileBranchOpen, {
      isNewBranch: false,
      targetGeminiChatId: 'chat_root_123',
    });

    // Add second continuation turn on main thread, then verify linear thread separates main vs branch
    const u2 = addNode(conv, {
      parentId: m1.node.id,
      role: 'user',
      content: 'Weiter im Hauptchat',
      isBranchStart: false,
      createdAt: 103,
    });
    conv = attachGeminiChatIdToNodes(u2.conversation, [u2.node.id], 'chat_root_123');

    const mainThread = getLinearBranchThread(conv, u1.node.id);
    assert.deepEqual(
      mainThread.map((n) => n.id),
      [u1.node.id, m1.node.id, u2.node.id]
    );
    const outgoing = getOutgoingBranchChildren(conv, m1.node.id);
    assert.deepEqual(
      outgoing.map((n) => n.id),
      [b1.node.id]
    );

    // Forking mid-thread (m1 now already has continuation child u2) starts a new chat
    const forkFromEarlier = resolveGeminiBranchTarget(conv, m1.node.id, false);
    assert.deepEqual(forkFromEarlier, { isNewBranch: true, targetGeminiChatId: null });
  });

  it('tracks multiple linked Gemini chats (root + branch) and finds the exact branch by chatId', () => {
    let conv = createEmptyConversation('Architektur');
    const u1 = addNode(conv, { parentId: null, role: 'user', content: 'Root Frage', createdAt: 100 });
    const m1 = addNode(u1.conversation, { parentId: u1.node.id, role: 'model', content: 'Root Antwort', createdAt: 101 });
    conv = attachGeminiChatIdToNodes(m1.conversation, [u1.node.id, m1.node.id], 'chat_main_001');

    const b1u = addNode(conv, {
      parentId: m1.node.id,
      role: 'user',
      content: 'Branch Frage',
      isBranchStart: true,
      branchLabel: 'Option B',
      createdAt: 200,
    });
    const b1m = addNode(b1u.conversation, {
      parentId: b1u.node.id,
      role: 'model',
      content: 'Branch Antwort',
      createdAt: 201,
    });
    conv = attachGeminiChatIdToNodes(b1m.conversation, [b1u.node.id, b1m.node.id], 'chat_branch_002');

    assert.deepEqual(collectLinkedGeminiChatIds(conv).sort(), ['chat_branch_002', 'chat_main_001']);

    const foundBranch = findConversationByGeminiChatId([conv], 'chat_branch_002');
    assert.ok(foundBranch);
    assert.equal(foundBranch.conversation.id, conv.id);
    assert.equal(foundBranch.targetNodeId, b1m.node.id);
  });

  it('imports untracked Gemini chats and syncs extra turns on tracked branch chats', () => {
    // 1. Import an untracked Gemini chat
    const imported = syncScrapedGeminiChat([], {
      chatId: 'gemini_xyz_99',
      chatUrl: 'https://gemini.google.com/app/gemini_xyz_99',
      title: 'Neues Thema',
      messages: [
        { role: 'user', content: 'Erkläre Rust' },
        { role: 'model', content: 'Rust ist eine Systemprogrammiersprache.' },
      ],
      scrapedAt: Date.now(),
    });

    assert.equal(imported.status, 'imported');
    assert.equal(imported.conversations.length, 1);
    assert.equal(imported.conversations[0].rootGeminiChatId, 'gemini_xyz_99');

    // 2. User sends an extra turn in normal Gemini, then re-opens Folio Chat
    const synced = syncScrapedGeminiChat(imported.conversations, {
      chatId: 'gemini_xyz_99',
      chatUrl: 'https://gemini.google.com/app/gemini_xyz_99',
      title: 'Neues Thema',
      messages: [
        { role: 'user', content: 'Erkläre Rust' },
        { role: 'model', content: 'Rust ist eine Systemprogrammiersprache.' },
        { role: 'user', content: 'Was ist Ownership?' },
        { role: 'model', content: 'Ownership garantiert Speichersicherheit ohne GC.' },
      ],
      scrapedAt: Date.now(),
    });

    assert.equal(synced.status, 'matched');
    assert.equal(Object.keys(synced.conversations[0].nodes).length, 4);
  });

  it('formats branch prompt with compact parent context only when starting a new Gemini branch chat', () => {
    let conv = createEmptyConversation('Kontext');
    const u1 = addNode(conv, { parentId: null, role: 'user', content: 'Wie baue ich ein Caching-System?', createdAt: 100 });
    const m1 = addNode(u1.conversation, { parentId: u1.node.id, role: 'model', content: 'Man kann Redis oder In-Memory LRU nutzen.', createdAt: 101 });
    conv = m1.conversation;

    const smartCtx = buildSmartBranchContext(conv, m1.node.id, {
      mode: 'compact',
      isStartingNewBranch: true,
      sourceQuote: 'In-Memory LRU',
      nextUserMessage: 'Wie verhält sich das bei Multi-Node?',
    });

    const newBranchPrompt = formatBranchPromptForGemini(smartCtx, 'Wie verhält sich das bei Multi-Node?', {
      isNewBranch: true,
      sourceQuote: 'In-Memory LRU',
      branchLabel: 'LRU Details',
      includeSummary: true,
    });
    assert.match(newBranchPrompt, /\[Folio-Branch Kontext \(LRU Details\)/);
    assert.match(newBranchPrompt, /Bezugspunkt/);
    assert.match(newBranchPrompt, /In-Memory LRU/);
    assert.match(newBranchPrompt, /Wie verhält sich das bei Multi-Node\?/);

    // When user unchecks the summary checkbox (includeSummary: false), omit ancestor summary
    const cleanBranchWithQuote = formatBranchPromptForGemini(
      smartCtx,
      'Wie verhält sich das bei Multi-Node?',
      {
        isNewBranch: true,
        sourceQuote: 'In-Memory LRU',
        branchLabel: 'LRU Details',
        includeSummary: false,
      }
    );
    assert.doesNotMatch(cleanBranchWithQuote, /Bezugspunkt/);
    assert.match(cleanBranchWithQuote, /In-Memory LRU/);
    assert.match(cleanBranchWithQuote, /Wie verhält sich das bei Multi-Node\?/);

    // Clean branch with no summary and no quote -> pure user question only
    const pureCleanBranch = formatBranchPromptForGemini(smartCtx, 'Frische Frage', {
      isNewBranch: true,
      includeSummary: false,
    });
    assert.equal(pureCleanBranch, 'Frische Frage');

    const continuationPrompt = formatBranchPromptForGemini(smartCtx, 'Und wie groß ist der RAM-Bedarf?', {
      isNewBranch: false,
    });
    assert.equal(continuationPrompt, 'Und wie groß ist der RAM-Bedarf?');
  });

  it('prunes and reports orphaned Gemini chat IDs when deleting a branch subtree vs keeping surviving chats', () => {
    let conv = createEmptyConversation('Lösch-Test');
    const u1 = addNode(conv, { parentId: null, role: 'user', content: 'Root', createdAt: 100 });
    const m1 = addNode(u1.conversation, { parentId: u1.node.id, role: 'model', content: 'Antwort', createdAt: 101 });
    conv = attachGeminiChatIdToNodes(m1.conversation, [u1.node.id, m1.node.id], 'chat_A');

    const b1 = addNode(conv, { parentId: m1.node.id, role: 'user', content: 'Branch B', isBranchStart: true, createdAt: 200 });
    conv = attachGeminiChatIdToNodes(b1.conversation, [b1.node.id], 'chat_B');

    const b2 = addNode(conv, { parentId: m1.node.id, role: 'user', content: 'Branch D (Leaf)', isBranchStart: true, createdAt: 250 });
    conv = attachGeminiChatIdToNodes(b2.conversation, [b2.node.id], 'chat_D');

    const c1 = addNode(conv, { parentId: b1.node.id, role: 'user', content: 'Sub-Branch C', isBranchStart: true, createdAt: 300 });
    conv = attachGeminiChatIdToNodes(c1.conversation, [c1.node.id], 'chat_C');

    // 1. Deleting a leaf branch (Branch D) deletes ONLY chat_D (preserving Hauptchat + sibling branches)
    const afterLeafDelete = deleteSubtree(conv, b2.node.id);
    const prunedLeaf = pruneDeletedSubtreeGeminiChats(conv, afterLeafDelete);
    assert.deepEqual(prunedLeaf.deletedChatIds, ['chat_D']);
    assert.deepEqual(prunedLeaf.conversation.linkedGeminiChatIds?.sort(), ['chat_A', 'chat_B', 'chat_C']);

    // 2. Deleting Branch B deletes chat_B and its sub-branch chat_C, while preserving chat_A & chat_D!
    const afterBranchDelete = deleteSubtree(conv, b1.node.id);
    const pruned = pruneDeletedSubtreeGeminiChats(conv, afterBranchDelete);
    assert.deepEqual(pruned.deletedChatIds.sort(), ['chat_B', 'chat_C']);
    assert.deepEqual(pruned.conversation.linkedGeminiChatIds?.sort(), ['chat_A', 'chat_D']);
    assert.equal(pruned.conversation.rootGeminiChatId, 'chat_A');

    // 3. Deleting the entire Hauptchat collects ALL linked Gemini chat IDs (Hauptchat + all sub-branches)
    assert.deepEqual(collectLinkedGeminiChatIds(conv).sort(), ['chat_A', 'chat_B', 'chat_C', 'chat_D']);
  });

  it('backfills clean KaTeX math into previously cached turns that had un-delimited broken math', () => {
    // Previously cached chat with broken duplicated MathML+TeX text
    let conv = createEmptyConversation('Po-Shen-Loh');
    const u1 = addNode(conv, { parentId: null, role: 'user', content: 'Erkläre Po-Shen-Loh', createdAt: 100 });
    const m1 = addNode(u1.conversation, {
      parentId: u1.node.id,
      role: 'model',
      content: 'Gleichung x2+bx+c=0x^2 + bx + c = 0, Mittelwert -b2-\\frac{b}{2}.',
      createdAt: 101,
    });
    conv = attachGeminiChatIdToNodes(m1.conversation, [u1.node.id, m1.node.id], 'chat_math_01');

    // Re-sync with freshly scraped clean KaTeX Markdown
    const cleanContent = 'Gleichung $x^2 + bx + c = 0$, Mittelwert $-\\frac{b}{2}$.';
    const synced = syncScrapedGeminiChat([conv], {
      chatId: 'chat_math_01',
      chatUrl: 'https://gemini.google.com/app/chat_math_01',
      title: 'Po-Shen-Loh',
      messages: [
        { role: 'user', content: 'Erkläre Po-Shen-Loh' },
        { role: 'model', content: cleanContent },
      ],
      scrapedAt: Date.now(),
    });

    assert.equal(synced.status, 'matched');
    assert.equal(synced.conversations[0].nodes[m1.node.id].content, cleanContent);
  });

  it('replaces legacy google.com/search prompt pills with #folio-prompt chips on sync', () => {
    let conv = createEmptyConversation('Prompt-Chip');
    const u1 = addNode(conv, { parentId: null, role: 'user', content: 'Hallo', createdAt: 100 });
    const m1 = addNode(u1.conversation, {
      parentId: u1.node.id,
      role: 'model',
      content: 'Soll ich dir mehr zeigen? [Yes](https://www.google.com/search?q=Yes "__pill__|||Yes")',
      createdAt: 101,
    });
    conv = attachGeminiChatIdToNodes(m1.conversation, [u1.node.id, m1.node.id], 'chat_chip_01');

    const cleanContent = 'Soll ich dir mehr zeigen?\n\n[Yes](#folio-prompt:Yes)';
    const synced = syncScrapedGeminiChat([conv], {
      chatId: 'chat_chip_01',
      chatUrl: 'https://gemini.google.com/app/chat_chip_01',
      title: 'Prompt-Chip',
      messages: [
        { role: 'user', content: 'Hallo' },
        { role: 'model', content: cleanContent },
      ],
      scrapedAt: Date.now(),
    });

    assert.equal(synced.status, 'matched');
    assert.equal(synced.conversations[0].nodes[m1.node.id].content, cleanContent);
  });

  it('replaces dead blob: image URLs with persisted data: URLs when re-syncing a tracked chat', () => {
    let conv = createEmptyConversation('KI-Bild');
    const u1 = addNode(conv, { parentId: null, role: 'user', content: 'Erstelle eine Grafik', createdAt: 100 });
    const m1 = addNode(u1.conversation, {
      parentId: u1.node.id,
      role: 'model',
      content: 'Hier ist das Bild:\n\n![KI-generiertes Bild](blob:https://gemini.google.com/expired-uuid)',
      createdAt: 101,
    });
    conv = attachGeminiChatIdToNodes(m1.conversation, [u1.node.id, m1.node.id], 'chat_blob_img_01');

    const persistedContent =
      'Hier ist das Bild:\n\n![KI-generiertes Bild](data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=)';
    const synced = syncScrapedGeminiChat([conv], {
      chatId: 'chat_blob_img_01',
      chatUrl: 'https://gemini.google.com/app/chat_blob_img_01',
      title: 'KI-Bild',
      messages: [
        { role: 'user', content: 'Erstelle eine Grafik' },
        { role: 'model', content: persistedContent },
      ],
      scrapedAt: Date.now(),
    });

    assert.equal(synced.status, 'matched');
    assert.equal(synced.conversations[0].nodes[m1.node.id].content, persistedContent);
  });

  it('upgrades existing folio-app-frame nodes when async hydration attaches React/JSX code or fuller code', () => {
    let conv = createEmptyConversation('React Canvas');
    const u1 = addNode(conv, { parentId: null, role: 'user', content: 'Baue eine React App', createdAt: 100 });
    const initialFrame =
      'Hier ist die App:\n\n```folio-app-frame\n{"title":"Quiz App","src":"https://xyz.scf.usercontent.goog/preview"}\n```';
    const m1 = addNode(u1.conversation, {
      parentId: u1.node.id,
      role: 'model',
      content: initialFrame,
      createdAt: 101,
    });
    conv = attachGeminiChatIdToNodes(m1.conversation, [u1.node.id, m1.node.id], 'chat_jsx_01');

    const jsxCode =
      "import React from 'react';\nexport default function App() { return <main><section><h1>Quiz</h1></section></main>; }";
    const hydratedFrame = `Hier ist die App:\n\n\`\`\`folio-app-frame\n${JSON.stringify({
      title: 'Quiz App',
      src: 'https://xyz.scf.usercontent.goog/preview',
      code: jsxCode,
    })}\n\`\`\``;

    const synced = syncScrapedGeminiChat([conv], {
      chatId: 'chat_jsx_01',
      chatUrl: 'https://gemini.google.com/app/chat_jsx_01',
      title: 'React Canvas',
      messages: [
        { role: 'user', content: 'Baue eine React App' },
        { role: 'model', content: hydratedFrame },
      ],
      scrapedAt: Date.now(),
    });

    assert.equal(synced.status, 'matched');
    assert.equal(synced.conversations[0].nodes[m1.node.id].content, hydratedFrame);

    // Also upgrade if a subsequent hydration captures a significantly fuller version of the source (> +40 chars)
    const fullerJsx = `${jsxCode}\n// Additional interactive scoring state and keyboard navigation handlers for accessibility`;
    const fullerFrame = `Hier ist die App:\n\n\`\`\`folio-app-frame\n${JSON.stringify({
      title: 'Quiz App',
      src: 'https://xyz.scf.usercontent.goog/preview',
      code: fullerJsx,
    })}\n\`\`\``;

    const syncedFuller = syncScrapedGeminiChat(synced.conversations, {
      chatId: 'chat_jsx_01',
      chatUrl: 'https://gemini.google.com/app/chat_jsx_01',
      title: 'React Canvas',
      messages: [
        { role: 'user', content: 'Baue eine React App' },
        { role: 'model', content: fullerFrame },
      ],
      scrapedAt: Date.now() + 500,
    });

    assert.equal(syncedFuller.conversations[0].nodes[m1.node.id].content, fullerFrame);
  });

  it('resolves accurate model badge labels for extension native models vs standalone presets', () => {
    assert.equal(getNodeModelBadgeLabel({ geminiModelLabel: 'Pro' }), 'Pro');
    assert.equal(
      getNodeModelBadgeLabel({
        geminiModelLabel: 'Thinking',
        model: 'gemini-3.1-flash-lite',
        presetId: 'flash-lite-instant',
      }),
      'Thinking'
    );
    assert.equal(
      getNodeModelBadgeLabel({ model: 'gemini-3.1-flash-lite', presetId: 'flash-lite-instant' }),
      'Sofort · Flash Lite'
    );
    assert.equal(getNodeModelBadgeLabel({}), null);
  });

  it('refreshes expired Google-hosted image URLs on sync without downgrading persisted data:image/ URLs', () => {
    let conv = createEmptyConversation('FPGA Lernplan');
    const oldUrl = 'https://lh3.googleusercontent.com/gg/EXPIRED_TOKEN_DAY_1=s0';
    const freshUrl = 'https://lh3.googleusercontent.com/gg/FRESH_TOKEN_DAY_5=s0';
    const u1 = addNode(conv, {
      parentId: null,
      role: 'user',
      content: `![Vorschau des hochgeladenen Bildes](${oldUrl})\n\nJust take a look at it.`,
      createdAt: 100,
    });
    const m1 = addNode(u1.conversation, {
      parentId: u1.node.id,
      role: 'model',
      content: 'Here is a summary.',
      createdAt: 101,
    });
    conv = attachGeminiChatIdToNodes(m1.conversation, [u1.node.id, m1.node.id], 'chat_img_refresh_01');

    const freshUserContent = `![Vorschau des hochgeladenen Bildes](${freshUrl})\n\nJust take a look at it.`;
    const synced = syncScrapedGeminiChat([conv], {
      chatId: 'chat_img_refresh_01',
      chatUrl: 'https://gemini.google.com/app/chat_img_refresh_01',
      title: 'FPGA Lernplan',
      messages: [
        { role: 'user', content: freshUserContent },
        { role: 'model', content: 'Here is a summary.' },
      ],
      scrapedAt: Date.now(),
    });

    assert.equal(synced.status, 'matched');
    assert.equal(synced.conversations[0].nodes[u1.node.id].content, freshUserContent);

    // Must NEVER downgrade a persisted data:image/ URL back to an expiring https:// URL
    const dataUrlContent =
      '![Vorschau des hochgeladenen Bildes](data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=)\n\nJust take a look at it.';
    assert.equal(hasRefreshedGoogleMediaUrls(dataUrlContent, freshUserContent), false);

    // Identical Google URLs should not trigger redundant rewrites
    assert.equal(hasRefreshedGoogleMediaUrls(freshUserContent, freshUserContent), false);
  });

  it('strips raw markdown image syntax from derived imported chat titles', () => {
    assert.equal(
      cleanDerivedChatTitle('![Vorschau des hochgeladenen Bildes](https://lh3.googleusercontent.com/abc) FPGA Plan'),
      'FPGA Plan'
    );
    assert.equal(cleanDerivedChatTitle('![Vorschau des hochgeladene...'), 'Gemini Chat');
    assert.equal(cleanDerivedChatTitle('Normale Unterhaltung'), 'Normale Unterhaltung');
  });

  it('forwards large (>800 char) multi-element sourceQuotes completely untruncated to the next chat', () => {
    const longQuote = [
      'Schnittstellen & Abstraktion: Eine abstrakte Klasse definiert gemeinsame Verträge und kann sowohl konkrete Hilfsmethoden als auch abstrakte Methoden enthalten.',
      'Unterklassen erben diese Struktur mit extends und überschreiben (override) diese Methoden gezielt, um spezialisiertes Verhalten bereitzustellen.',
      'Bei Verwendung von interface und implements werden mehrere Fähigkeiten sauber kombiniert, ohne starre Vererbungshierarchien aufzubauen.',
      'Polymorphie zur Laufzeit: Aufrufer arbeiten gegen den Basistyp Shape oder Renderer und rufen einheitlich render() auf, während die konkrete Implementierung dynamisch aufgelöst wird.',
      'Dadurch bleiben neue Varianten wie VectorRenderer oder CanvasRenderer erweiterbar, ohne bestehenden Client-Code anfassen zu müssen.',
      'Abschließender Punkt über Dependency Injection, Testbarkeit mit Mocks und klare Modulgrenzen bis zum allerletzten Wort.',
    ].join(' ');

    assert.ok(longQuote.length > 800, `Expected >800 chars, got ${longQuote.length}`);

    let conv = createEmptyConversation('OOP Deep Dive');
    const u1 = addNode(conv, { parentId: null, role: 'user', content: 'Erkläre OOP Konzepte', createdAt: 100 });
    const m1 = addNode(u1.conversation, {
      parentId: u1.node.id,
      role: 'model',
      content: longQuote,
      createdAt: 101,
    });
    conv = m1.conversation;

    // 1. Compact mode + includeSummary: true
    const compactCtx = buildSmartBranchContext(conv, m1.node.id, {
      mode: 'compact',
      isStartingNewBranch: true,
      sourceQuote: longQuote,
      nextUserMessage: 'Gib mir ein TypeScript-Beispiel dazu.',
    });
    assert.ok(compactCtx.branchContextSummary?.includes(longQuote));

    const compactPrompt = formatBranchPromptForGemini(
      compactCtx,
      'Gib mir ein TypeScript-Beispiel dazu.',
      {
        isNewBranch: true,
        sourceQuote: longQuote,
        includeSummary: true,
      }
    );
    assert.ok(compactPrompt.includes(longQuote));
    assert.ok(compactPrompt.includes('bis zum allerletzten Wort.'));

    // 2. Clean branch (includeSummary: false) still forwards the complete quote
    const cleanBranchPrompt = formatBranchPromptForGemini(
      compactCtx,
      'Gib mir ein TypeScript-Beispiel dazu.',
      {
        isNewBranch: true,
        sourceQuote: longQuote,
        includeSummary: false,
      }
    );
    assert.ok(cleanBranchPrompt.includes(longQuote));
    assert.ok(cleanBranchPrompt.includes('bis zum allerletzten Wort.'));

    // 3. Full mode
    const fullCtx = buildSmartBranchContext(conv, m1.node.id, {
      mode: 'full',
      isStartingNewBranch: true,
      sourceQuote: longQuote,
      nextUserMessage: 'Erkläre Polymorphie genauer.',
    });
    const fullPrompt = formatBranchPromptForGemini(fullCtx, 'Erkläre Polymorphie genauer.', {
      isNewBranch: true,
      sourceQuote: longQuote,
      includeSummary: true,
    });
    assert.ok(fullPrompt.includes(longQuote));

    // 4. Inline quote continuation (isNewBranch: false)
    const inlineQuotePrompt = formatBranchPromptForGemini(
      compactCtx,
      'Was bedeutet das für Tests?',
      {
        isNewBranch: false,
        sourceQuote: longQuote,
      }
    );
    assert.ok(inlineQuotePrompt.includes(longQuote));
  });

  it('detects Folio branch and merge context prompt prefixes via isFolioBranchContextPrompt', () => {
    assert.equal(
      isFolioBranchContextPrompt(
        '[Folio-Branch Kontext (Python) — bitte direkt auf meine Frage unten antworten]\n\n---\nWas sind Generatoren?'
      ),
      true
    );
    assert.equal(
      isFolioBranchContextPrompt(
        '   [folio-merge kontext — vollständiger zusammengeführter Chat-Verlauf]\n\n---\nFasse zusammen'
      ),
      true
    );
    assert.equal(isFolioBranchContextPrompt('Erkläre Python Generatoren'), false);
    assert.equal(isFolioBranchContextPrompt(''), false);
  });

  it('skips auto-importing unmatched Folio branch/merge context chats in syncScrapedGeminiChat', () => {
    const existing = createEmptyConversation('Hauptchat');
    const branchScraped = {
      chatId: 'branch_untracked_01',
      chatUrl: 'https://gemini.google.com/app/branch_untracked_01',
      title: 'Python-Konzepte-Vertiefung',
      messages: [
        {
          role: 'user' as const,
          content:
            '[Folio-Branch Kontext (Python) — bitte direkt auf meine Frage unten antworten]\n\nBezugspunkt: Listen\n\n---\nWie funktionieren Generatoren?',
        },
        { role: 'model' as const, content: 'Generatoren nutzen yield für lazy evaluation.' },
      ],
      scrapedAt: Date.now(),
    };

    const resBranch = syncScrapedGeminiChat([existing], branchScraped);
    assert.equal(resBranch.status, 'noop');
    assert.equal(resBranch.conversations.length, 1);
    assert.equal(resBranch.conversations[0].id, existing.id);

    const mergeScraped = {
      ...branchScraped,
      chatId: 'merge_untracked_02',
      messages: [
        {
          role: 'user' as const,
          content:
            '[Folio-Merge Kontext (Vergleich) — automatisch zusammengefasste Zweig-Summaries]\n\n---\nVergleiche A und B',
        },
        { role: 'model' as const, content: 'Hier ist der Vergleich.' },
      ],
    };

    const resMerge = syncScrapedGeminiChat([existing], mergeScraped);
    assert.equal(resMerge.status, 'noop');
    assert.equal(resMerge.conversations.length, 1);
  });

  it('findConversationByGeminiChatId supports geminiChatUrl fallback and prefers multi-branch trees over standalone duplicates', () => {
    // 1. geminiChatUrl fallback when node.geminiChatId is missing
    let urlOnlyConv = createEmptyConversation('URL Fallback');
    const u1 = addNode(urlOnlyConv, { parentId: null, role: 'user', content: 'Hi', createdAt: 100 });
    urlOnlyConv = {
      ...u1.conversation,
      nodes: {
        ...u1.conversation.nodes,
        [u1.node.id]: {
          ...u1.node,
          geminiChatUrl: 'https://gemini.google.com/u/1/app/url_only_chat_99?hl=de',
        },
      },
    };
    const foundViaUrl = findConversationByGeminiChatId([urlOnlyConv], 'url_only_chat_99');
    assert.ok(foundViaUrl);
    assert.equal(foundViaUrl.conversation.id, urlOnlyConv.id);
    assert.equal(foundViaUrl.targetNodeId, u1.node.id);

    // 2. Multi-branch canonical tree beats a prepended standalone duplicate with newer updatedAt
    let realTree = createEmptyConversation('Python Lernen');
    const rU = addNode(realTree, { parentId: null, role: 'user', content: 'Root', createdAt: 100 });
    const rM = addNode(rU.conversation, { parentId: rU.node.id, role: 'model', content: 'Root Reply', createdAt: 101 });
    realTree = attachGeminiChatIdToNodes(rM.conversation, [rU.node.id, rM.node.id], 'gem_root_1');
    const bU = addNode(realTree, {
      parentId: rM.node.id,
      role: 'user',
      content: 'Sub-branch question',
      isBranchStart: true,
      createdAt: 200,
    });
    const bM = addNode(bU.conversation, { parentId: bU.node.id, role: 'model', content: 'Sub-branch reply', createdAt: 201 });
    realTree = attachGeminiChatIdToNodes(bM.conversation, [bU.node.id, bM.node.id], 'gem_sub_1');
    realTree = { ...realTree, updatedAt: 500 };

    let standaloneDup = createEmptyConversation('Python-Konzepte-Dup');
    const dU = addNode(standaloneDup, { parentId: null, role: 'user', content: 'Sub-branch question', createdAt: 200 });
    const dM = addNode(dU.conversation, { parentId: dU.node.id, role: 'model', content: 'Sub-branch reply', createdAt: 201 });
    standaloneDup = attachGeminiChatIdToNodes(dM.conversation, [dU.node.id, dM.node.id], 'gem_sub_1');
    standaloneDup = { ...standaloneDup, updatedAt: 9999 };

    // Even when standaloneDup appears first in the array, realTree must win!
    const match = findConversationByGeminiChatId([standaloneDup, realTree], 'gem_sub_1');
    assert.ok(match);
    assert.equal(match.conversation.id, realTree.id);
    assert.equal(match.targetNodeId, bM.node.id);
  });

  it('reconcileDuplicateGeminiConversations removes standalone sub-branch duplicates, folds newer turns, and preserves ID-less chats', () => {
    // Real multi-branch tree from Device B
    let realTree = createEmptyConversation('Python Grundlagen');
    const rU = addNode(realTree, { parentId: null, role: 'user', content: 'Was ist Python?', createdAt: 100 });
    const rM = addNode(rU.conversation, { parentId: rU.node.id, role: 'model', content: 'Eine Sprache.', createdAt: 101 });
    realTree = attachGeminiChatIdToNodes(rM.conversation, [rU.node.id, rM.node.id], 'gem_root_A');

    const bU = addNode(realTree, {
      parentId: rM.node.id,
      role: 'user',
      content: 'Erkläre Generatoren',
      isBranchStart: true,
      createdAt: 200,
    });
    const bM = addNode(bU.conversation, { parentId: bU.node.id, role: 'model', content: 'Nutzen yield.', createdAt: 201 });
    realTree = attachGeminiChatIdToNodes(bM.conversation, [bU.node.id, bM.node.id], 'gem_sub_A');

    // Premature standalone import of the sub-branch on Device A (with 1 extra turn added!)
    let dupSub = createEmptyConversation('Python-Konzepte-Generatoren');
    const dU1 = addNode(dupSub, { parentId: null, role: 'user', content: 'Erkläre Generatoren', createdAt: 200 });
    const dM1 = addNode(dU1.conversation, { parentId: dU1.node.id, role: 'model', content: 'Nutzen yield.', createdAt: 201 });
    const dU2 = addNode(dM1.conversation, { parentId: dM1.node.id, role: 'user', content: 'Gib ein Beispiel', createdAt: 300 });
    const dM2 = addNode(dU2.conversation, { parentId: dU2.node.id, role: 'model', content: 'def gen(): yield 1', createdAt: 301 });
    dupSub = attachGeminiChatIdToNodes(
      dM2.conversation,
      [dU1.node.id, dM1.node.id, dU2.node.id, dM2.node.id],
      'gem_sub_A'
    );

    // Local ID-less conversation (e.g. empty or standalone web chat) must NEVER be removed
    const idLessConv = createEmptyConversation('Lokaler Entwurf');

    const reconciled = reconcileDuplicateGeminiConversations([dupSub, realTree, idLessConv]);
    assert.equal(reconciled.changed, true);
    assert.deepEqual(reconciled.removedConversationIds, [dupSub.id]);
    assert.equal(reconciled.conversations.length, 2);
    assert.deepEqual(
      reconciled.conversations.map((c) => c.id),
      [realTree.id, idLessConv.id]
    );

    // Extra turns from dupSub were folded onto the sub-branch leaf (bM) without breaking parentId
    const updatedTree = reconciled.conversations[0];
    const subBranchNodes = Object.values(updatedTree.nodes)
      .filter((n) => n.geminiChatId === 'gem_sub_A')
      .sort((a, b) => a.createdAt - b.createdAt);
    assert.equal(subBranchNodes.length, 4);
    assert.equal(subBranchNodes[0].id, bU.node.id);
    assert.equal(subBranchNodes[0].parentId, rM.node.id);
    assert.equal(subBranchNodes[1].id, bM.node.id);
    assert.equal(subBranchNodes[2].parentId, bM.node.id);
    assert.equal(subBranchNodes[2].content, 'Gib ein Beispiel');
    assert.equal(subBranchNodes[3].parentId, subBranchNodes[2].id);
    assert.equal(subBranchNodes[3].content, 'def gen(): yield 1');

    // Second pass is a no-op
    const secondPass = reconcileDuplicateGeminiConversations(reconciled.conversations);
    assert.equal(secondPass.changed, false);
    assert.deepEqual(secondPass.removedConversationIds, []);
  });

  it('DOM-18: pruneDeletedSubtreeGeminiChats preserves geminiChatUrl-only surviving nodes and clears rootGeminiChatId on root delete', () => {
    let conv = createEmptyConversation('URL-only Test');
    const u1 = addNode(conv, { parentId: null, role: 'user', content: 'Root', createdAt: 100 });
    const b1 = addNode(u1.conversation, {
      parentId: u1.node.id,
      role: 'user',
      content: 'Branch',
      isBranchStart: true,
      createdAt: 200,
    });
    conv = {
      ...b1.conversation,
      rootGeminiChatId: 'chat_root_url',
      linkedGeminiChatIds: ['chat_root_url', 'chat_branch_del'],
      nodes: {
        ...b1.conversation.nodes,
        [u1.node.id]: {
          ...u1.node,
          // Only geminiChatUrl, no geminiChatId
          geminiChatUrl: 'https://gemini.google.com/u/1/app/chat_root_url',
        },
        [b1.node.id]: {
          ...b1.node,
          geminiChatId: 'chat_branch_del',
        },
      },
    };

    const afterBranchDelete = deleteSubtree(conv, b1.node.id);
    const pruned = pruneDeletedSubtreeGeminiChats(conv, afterBranchDelete);
    assert.deepEqual(pruned.deletedChatIds, ['chat_branch_del']);
    assert.deepEqual(pruned.conversation.linkedGeminiChatIds, ['chat_root_url']);
    assert.equal(pruned.conversation.rootGeminiChatId, 'chat_root_url');

    // Deleting the root clears rootGeminiChatId to undefined
    const afterRootDelete = deleteSubtree(conv, u1.node.id);
    const prunedAll = pruneDeletedSubtreeGeminiChats(conv, afterRootDelete);
    assert.deepEqual(prunedAll.deletedChatIds.sort(), ['chat_branch_del', 'chat_root_url']);
    assert.equal(prunedAll.conversation.rootGeminiChatId, undefined);
    assert.deepEqual(prunedAll.conversation.linkedGeminiChatIds, []);
  });

  it('DOM-19: syncScrapedGeminiChat never downgrades persisted data:image/ or complete folio-app, and keeps appended createdAt monotonic', () => {
    const dataImg = 'data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=';
    const futureTs = Date.now() + 60_000;
    let conv = createEmptyConversation('Downgrade Guard');
    const u1 = addNode(conv, { parentId: null, role: 'user', content: 'Show app and image', createdAt: futureTs - 10 });
    const m1 = addNode(u1.conversation, {
      parentId: u1.node.id,
      role: 'model',
      content: `![Bild](${dataImg})\n\n\`\`\`folio-app\n<!DOCTYPE html><html><body><h1>App</h1></body></html>\n\`\`\``,
      createdAt: futureTs,
    });
    conv = attachGeminiChatIdToNodes(m1.conversation, [u1.node.id, m1.node.id], 'chat_guard_01');

    // 1. Scraped turn has an extra link (triggering hasMoreLinks) + expiring https image -> must NOT downgrade data:image/
    const degradedImgSync = syncScrapedGeminiChat([conv], {
      chatId: 'chat_guard_01',
      chatUrl: 'https://gemini.google.com/app/chat_guard_01',
      title: 'Downgrade Guard',
      messages: [
        { role: 'user', content: 'Show app and image' },
        {
          role: 'model',
          content:
            '![Bild](https://lh3.googleusercontent.com/expiring) [Source](https://example.com)\n\n```folio-app\n<!DOCTYPE html><html><body><h1>App</h1></body></html>\n```',
        },
      ],
      scrapedAt: Date.now(),
    });
    assert.equal(degradedImgSync.conversations[0].nodes[m1.node.id].content, m1.node.content);

    // 2. Scraped turn has a new prompt chip (triggering hasNewPromptChips) + downgraded folio-app-loading -> must NOT downgrade complete folio-app
    const degradedAppSync = syncScrapedGeminiChat([conv], {
      chatId: 'chat_guard_01',
      chatUrl: 'https://gemini.google.com/app/chat_guard_01',
      title: 'Downgrade Guard',
      messages: [
        { role: 'user', content: 'Show app and image' },
        {
          role: 'model',
          content: `![Bild](${dataImg})\n\n\`\`\`folio-app-loading\n{"title":"Loading"}\n\`\`\`\n\n[More](#folio-prompt:More)`,
        },
        { role: 'user', content: 'Follow-up after futureTs' },
      ],
      scrapedAt: Date.now(),
    });
    assert.equal(degradedAppSync.conversations[0].nodes[m1.node.id].content, m1.node.content);

    // 3. Appended turn must have createdAt strictly greater than lastKnown.createdAt (futureTs)
    const appendedNode = Object.values(degradedAppSync.conversations[0].nodes).find(
      (n) => n.content === 'Follow-up after futureTs'
    );
    assert.ok(appendedNode);
    assert.ok(
      appendedNode.createdAt > futureTs,
      `expected monotonic createdAt > ${futureTs}, got ${appendedNode.createdAt}`
    );
  });

  it('DOM-20: reconcileDuplicateGeminiConversations folds candidate turns even when owner has 0 nodes for shared chatId and ignores partial overlaps', () => {
    // Owner owns chat_shared via linkedGeminiChatIds (e.g. root + branch A), but has 0 nodes stamped with chat_shared
    let owner = createEmptyConversation('Owner Tree');
    const rU = addNode(owner, { parentId: null, role: 'user', content: 'Root', createdAt: 100 });
    const rM = addNode(rU.conversation, { parentId: rU.node.id, role: 'model', content: 'Reply', createdAt: 101 });
    owner = attachGeminiChatIdToNodes(rM.conversation, [rU.node.id, rM.node.id], 'chat_root');
    owner = {
      ...owner,
      linkedGeminiChatIds: ['chat_root', 'chat_shared'],
    };

    let dup = createEmptyConversation('Standalone Shared');
    const dU = addNode(dup, { parentId: null, role: 'user', content: 'Shared Q', createdAt: 200 });
    const dM = addNode(dU.conversation, { parentId: dU.node.id, role: 'model', content: 'Shared A', createdAt: 201 });
    dup = attachGeminiChatIdToNodes(dM.conversation, [dU.node.id, dM.node.id], 'chat_shared');

    // Partial-overlap conversation: shares chat_root but also owns unique chat_other -> must NOT be removed
    let partial = createEmptyConversation('Partial Overlap');
    const pU = addNode(partial, { parentId: null, role: 'user', content: 'Partial Root', createdAt: 150 });
    partial = attachGeminiChatIdToNodes(pU.conversation, [pU.node.id], 'chat_root');
    partial = { ...partial, linkedGeminiChatIds: ['chat_root', 'chat_other'] };

    const res = reconcileDuplicateGeminiConversations([dup, owner, partial]);
    assert.equal(res.changed, true);
    assert.deepEqual(res.removedConversationIds, [dup.id]);
    assert.equal(res.conversations.length, 2);

    const updatedOwner = res.conversations.find((c) => c.id === owner.id)!;
    const foldedNodes = Object.values(updatedOwner.nodes)
      .filter((n) => n.geminiChatId === 'chat_shared')
      .sort((a, b) => a.createdAt - b.createdAt);
    assert.equal(foldedNodes.length, 2);
    assert.equal(foldedNodes[0].content, 'Shared Q');
    assert.equal(foldedNodes[1].content, 'Shared A');
    assert.equal(foldedNodes[1].parentId, foldedNodes[0].id);
  });

  it('covers URL builders, findBranchGeminiChatId, extractMarkdownImageUrls, and syncScrapedGeminiChat noop/user-prompt cleanup', () => {
    assert.equal(buildGeminiBaseAppUrl('https://gemini.google.com/u/2/app/abc12345'), 'https://gemini.google.com/u/2/app');
    assert.equal(buildGeminiBaseAppUrl('https://gemini.google.com/app/abc12345'), 'https://gemini.google.com/app');
    assert.equal(buildGeminiChatUrl('xyz12345', 'https://gemini.google.com/u/3/app/old'), 'https://gemini.google.com/u/3/app/xyz12345');
    assert.equal(extractGeminiChatId('https://gemini.google.com/app/abc'), null);

    let conv = createEmptyConversation('Branch Lookup');
    conv.rootGeminiChatId = 'root_chat_fallback';
    assert.equal(findBranchGeminiChatId(conv, null), 'root_chat_fallback');
    const u1 = addNode(conv, { parentId: null, role: 'user', content: 'You said hello world', createdAt: 100 });
    const m1 = addNode(u1.conversation, { parentId: u1.node.id, role: 'model', content: 'Hi', createdAt: 101 });
    conv = attachGeminiChatIdToNodes(m1.conversation, [u1.node.id], 'ancestor_chat');
    assert.equal(findBranchGeminiChatId(conv, m1.node.id), 'ancestor_chat');

    // extractMarkdownImageUrls with titles and multiple images
    assert.deepEqual(
      extractMarkdownImageUrls('![a](https://a.test/1.png "t1") text ![b](https://b.test/2.jpg)'),
      ['https://a.test/1.png', 'https://b.test/2.jpg']
    );
    assert.equal(hasRefreshedGoogleMediaUrls('![a](https://example.com/1.png)', '![a](https://example.com/2.png)'), false);

    // noop on null chatId or empty messages
    assert.equal(
      syncScrapedGeminiChat([conv], { chatId: null, chatUrl: 'https://gemini.google.com/app', title: '', messages: [], scrapedAt: Date.now() }).status,
      'noop'
    );
    assert.equal(
      syncScrapedGeminiChat([conv], { chatId: 'new_empty_01', chatUrl: 'https://gemini.google.com/app/new_empty_01', title: 'Empty', messages: [], scrapedAt: Date.now() }).status,
      'noop'
    );

    // Backfills cleaned "You said" user prompt
    const cleaned = syncScrapedGeminiChat([conv], {
      chatId: 'ancestor_chat',
      chatUrl: 'https://gemini.google.com/app/ancestor_chat',
      title: 'Branch Lookup',
      messages: [{ role: 'user', content: 'hello world' }],
      scrapedAt: Date.now(),
    });
    assert.equal(cleaned.conversations[0].nodes[u1.node.id].content, 'hello world');
  });
});

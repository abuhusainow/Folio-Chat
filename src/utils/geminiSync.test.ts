import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { getNodeModelBadgeLabel } from '../types/chat';
import { buildSmartBranchContext } from './contextBuilder';
import {
  attachGeminiChatIdToNodes,
  cleanDerivedChatTitle,
  collectLinkedGeminiChatIds,
  extractGeminiChatId,
  findConversationByGeminiChatId,
  formatBranchPromptForGemini,
  hasRefreshedGoogleMediaUrls,
  pruneDeletedSubtreeGeminiChats,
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
});

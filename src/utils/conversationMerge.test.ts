import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ChatNode, Conversation } from '../types/chat';
import { mergeConversations } from './conversationMerge';

function makeNode(overrides: Partial<ChatNode> & { id: string }): ChatNode {
  return {
    parentId: null,
    role: 'user',
    content: `Content for ${overrides.id}`,
    createdAt: 1000,
    ...overrides,
  };
}

function makeConversation(overrides: Partial<Conversation> & { id: string }): Conversation {
  const rootId = `${overrides.id}-root`;
  return {
    title: `Chat ${overrides.id}`,
    createdAt: 1000,
    updatedAt: 2000,
    rootIds: [rootId],
    nodes: {
      [rootId]: makeNode({ id: rootId, content: 'Hello Gemini' }),
    },
    activeNodeId: rootId,
    model: 'gemini-4-hydrogen',
    ...overrides,
  };
}

describe('mergeConversations', () => {
  it('merges branches created on two devices while letting newer metadata win', () => {
    const rootNode = makeNode({ id: 'n-root', content: 'Root prompt', createdAt: 1000 });
    const branchANode = makeNode({
      id: 'n-branch-a',
      parentId: 'n-root',
      role: 'model',
      content: 'Branch A answer',
      branchLabel: 'Branch A',
      isBranchStart: true,
      createdAt: 1500,
    });
    const branchBNode = makeNode({
      id: 'n-branch-b',
      parentId: 'n-root',
      role: 'model',
      content: 'Branch B answer',
      branchLabel: 'Branch B',
      isBranchStart: true,
      createdAt: 1600,
    });

    const olderDeviceA = makeConversation({
      id: 'c-branches',
      title: 'Older Title',
      createdAt: 900,
      updatedAt: 2000,
      rootIds: ['n-root'],
      nodes: {
        'n-root': rootNode,
        'n-branch-a': branchANode,
      },
      activeNodeId: 'n-branch-a',
      pinned: false,
      linkedGeminiChatIds: ['gem-root', 'gem-a'],
    });

    const newerDeviceB = makeConversation({
      id: 'c-branches',
      title: 'Newer Title',
      createdAt: 1000,
      updatedAt: 3000,
      rootIds: ['n-root'],
      nodes: {
        'n-root': rootNode,
        'n-branch-b': branchBNode,
      },
      activeNodeId: 'n-branch-b',
      pinned: true,
      linkedGeminiChatIds: ['gem-root', 'gem-b'],
    });

    const merged = mergeConversations(olderDeviceA, newerDeviceB);

    assert.equal(merged.title, 'Newer Title');
    assert.equal(merged.pinned, true);
    assert.equal(merged.activeNodeId, 'n-branch-b');
    assert.equal(merged.createdAt, 900);
    assert.equal(merged.updatedAt, 3000);
    assert.ok(merged.nodes['n-root']);
    assert.ok(merged.nodes['n-branch-a']);
    assert.ok(merged.nodes['n-branch-b']);
    assert.deepEqual(merged.linkedGeminiChatIds, ['gem-root', 'gem-b', 'gem-a']);
  });

  it('respects deletedNodeIds tombstones and prevents deleted nodes and their Gemini chat IDs from resurrecting', () => {
    const remoteBeforeDelete = makeConversation({
      id: 'c-tombstones',
      updatedAt: 1000,
      rootIds: ['root-u'],
      activeNodeId: 'b2-m',
      linkedGeminiChatIds: ['chat-main', 'chat-b1', 'chat-b2'],
      nodes: {
        'root-u': makeNode({ id: 'root-u', content: 'Root', geminiChatId: 'chat-main' }),
        'b1-u': makeNode({
          id: 'b1-u',
          parentId: 'root-u',
          content: 'Deleted branch user',
          isBranchStart: true,
          geminiChatId: 'chat-b1',
        }),
        'b1-m': makeNode({
          id: 'b1-m',
          parentId: 'b1-u',
          role: 'model',
          content: 'Deleted branch reply',
          geminiChatId: 'chat-b1',
        }),
        'b2-u': makeNode({
          id: 'b2-u',
          parentId: 'root-u',
          content: 'Kept branch user',
          isBranchStart: true,
          geminiChatId: 'chat-b2',
        }),
        'b2-m': makeNode({
          id: 'b2-m',
          parentId: 'b2-u',
          role: 'model',
          content: 'Kept branch reply',
          geminiChatId: 'chat-b2',
        }),
        'merge-node': makeNode({
          id: 'merge-node',
          parentId: 'b2-m',
          content: 'Merged summary',
          mergeParentIds: ['b1-m', 'b2-m'],
          mergeSourceNodeIds: ['b1-u', 'b2-u'],
        }),
      },
    });

    const localAfterDelete = makeConversation({
      id: 'c-tombstones',
      updatedAt: 2000,
      rootIds: ['root-u'],
      activeNodeId: 'b2-m',
      linkedGeminiChatIds: ['chat-main', 'chat-b2'],
      deletedNodeIds: { 'b1-u': 2000, 'b1-m': 2000 },
      nodes: {
        'root-u': makeNode({ id: 'root-u', content: 'Root', geminiChatId: 'chat-main' }),
        'b2-u': makeNode({
          id: 'b2-u',
          parentId: 'root-u',
          content: 'Kept branch user',
          isBranchStart: true,
          geminiChatId: 'chat-b2',
        }),
        'b2-m': makeNode({
          id: 'b2-m',
          parentId: 'b2-u',
          role: 'model',
          content: 'Kept branch reply',
          geminiChatId: 'chat-b2',
        }),
        'merge-node': makeNode({
          id: 'merge-node',
          parentId: 'b2-m',
          content: 'Merged summary',
          mergeParentIds: ['b2-m'],
          mergeSourceNodeIds: ['b2-u'],
        }),
      },
    });

    const mergedLocalNewer = mergeConversations(localAfterDelete, remoteBeforeDelete);
    assert.equal(mergedLocalNewer.nodes['b1-u'], undefined);
    assert.equal(mergedLocalNewer.nodes['b1-m'], undefined);
    assert.ok(mergedLocalNewer.nodes['b2-u']);
    assert.ok(mergedLocalNewer.nodes['b2-m']);
    assert.deepEqual(mergedLocalNewer.linkedGeminiChatIds, ['chat-main', 'chat-b2']);
    assert.deepEqual(mergedLocalNewer.deletedNodeIds, { 'b1-u': 2000, 'b1-m': 2000 });
    assert.deepEqual(mergedLocalNewer.nodes['merge-node'].mergeParentIds, ['b2-m']);
    assert.deepEqual(mergedLocalNewer.nodes['merge-node'].mergeSourceNodeIds, ['b2-u']);

    const remoteNewerEdit = { ...remoteBeforeDelete, updatedAt: 3000 };
    const mergedRemoteNewer = mergeConversations(localAfterDelete, remoteNewerEdit);
    assert.equal(mergedRemoteNewer.nodes['b1-u'], undefined);
    assert.equal(mergedRemoteNewer.nodes['b1-m'], undefined);
    assert.deepEqual(mergedRemoteNewer.linkedGeminiChatIds, ['chat-main', 'chat-b2']);
    assert.deepEqual(mergedRemoteNewer.nodes['merge-node'].mergeParentIds, ['b2-m']);
    assert.deepEqual(mergedRemoteNewer.nodes['merge-node'].mergeSourceNodeIds, ['b2-u']);
  });

  it('repairs orphan nodes by re-attaching to nearest surviving ancestor or promoting to root', () => {
    const deviceWithFullTree = makeConversation({
      id: 'c-orphan',
      updatedAt: 1000,
      rootIds: ['n-root'],
      nodes: {
        'n-root': makeNode({ id: 'n-root', parentId: null, content: 'Root' }),
        'n-mid': makeNode({ id: 'n-mid', parentId: 'n-root', role: 'model', content: 'Mid' }),
        'n-child': makeNode({ id: 'n-child', parentId: 'n-mid', content: 'Child on A' }),
      },
    });

    const deviceDeletedMidAndRoot = makeConversation({
      id: 'c-orphan',
      updatedAt: 2000,
      rootIds: ['n-root'],
      deletedNodeIds: { 'n-mid': 2000 },
      nodes: {
        'n-root': makeNode({ id: 'n-root', parentId: null, content: 'Root' }),
      },
    });

    // n-mid is tombstoned, so n-child should re-attach to n-root
    const reattached = mergeConversations(deviceDeletedMidAndRoot, deviceWithFullTree);
    assert.equal(reattached.nodes['n-mid'], undefined);
    assert.equal(reattached.nodes['n-child']?.parentId, 'n-root');
    assert.deepEqual(reattached.rootIds, ['n-root']);

    // Now simulate an orphan whose ancestor chain has NO surviving node -> promote to root
    const deviceWithUnrootedOrphan = makeConversation({
      id: 'c-orphan-root',
      updatedAt: 2000,
      rootIds: [],
      deletedNodeIds: { 'n-gone-root': 2000 },
      nodes: {
        'n-floating': makeNode({ id: 'n-floating', parentId: 'n-gone-root', content: 'Floating' }),
      },
    });

    const olderEmpty = makeConversation({
      id: 'c-orphan-root',
      updatedAt: 1000,
      rootIds: ['n-gone-root'],
      nodes: {
        'n-gone-root': makeNode({ id: 'n-gone-root', parentId: null, content: 'Gone Root' }),
      },
    });

    const promoted = mergeConversations(deviceWithUnrootedOrphan, olderEmpty);
    assert.equal(promoted.nodes['n-gone-root'], undefined);
    assert.equal(promoted.nodes['n-floating']?.parentId, null);
    assert.deepEqual(promoted.rootIds, ['n-floating']);
  });

  it('strictly follows newerNode for clearable fields while preserving attachments from olderNode', () => {
    const older = makeConversation({
      id: 'c-clearable',
      updatedAt: 1000,
      nodes: {
        'c-clearable-root': makeNode({
          id: 'c-clearable-root',
          content: 'Check image',
          branchColor: '#FEF3C7',
          branchColorScope: 'subtree',
          branchLabel: 'Old Label',
          error: 'Old transient error',
          feedback: 'good',
          attachments: [
            {
              id: 'att-1',
              name: 'diagram.png',
              mimeType: 'image/png',
              size: 1234,
              dataUrl: 'data:image/png;base64,AAAA',
            },
          ],
        }),
      },
    });

    const newer = makeConversation({
      id: 'c-clearable',
      updatedAt: 2000,
      title: 'Cleared Fields',
      nodes: {
        'c-clearable-root': makeNode({
          id: 'c-clearable-root',
          content: 'Check image',
        }),
      },
    });

    const merged = mergeConversations(newer, older);
    const mergedNode = merged.nodes['c-clearable-root'];

    assert.equal(mergedNode.branchColor, undefined);
    assert.equal(mergedNode.branchColorScope, undefined);
    assert.equal(mergedNode.branchLabel, undefined);
    assert.equal(mergedNode.error, undefined);
    assert.equal(mergedNode.feedback, undefined);
    assert.equal('branchColor' in mergedNode, false);
    assert.equal('branchColorScope' in mergedNode, false);
    assert.equal('branchLabel' in mergedNode, false);
    assert.equal('error' in mergedNode, false);
    assert.equal('feedback' in mergedNode, false);
    assert.equal(mergedNode.attachments?.length, 1);
    assert.equal(mergedNode.attachments?.[0].name, 'diagram.png');
  });

  it('merges notes highlights by updatedAt and combines blocks without duplicating callouts', () => {
    const olderA = makeConversation({
      id: 'c-notes',
      updatedAt: 2000,
      notes: {
        docTitle: 'Notes A',
        highlights: [
          {
            id: 'h-shared',
            nodeId: 'c-notes-root',
            quote: 'Root',
            color: '#fef08a',
            emoji: '💡',
            note: 'Older edit on A',
            createdAt: 1200,
            updatedAt: 1900,
          },
          {
            id: 'h-a',
            nodeId: 'c-notes-root',
            quote: 'Quote A',
            color: '#fbcfe8',
            emoji: '✨',
            note: 'Highlight A',
            createdAt: 1800,
            updatedAt: 1800,
          },
        ],
        blocks: [
          { id: 'blk-callout-shared-a', type: 'callout', highlightId: 'h-shared' },
          { id: 'blk-thought-a', type: 'thought', content: 'Thought from A' },
        ],
      },
    });

    const newerB = makeConversation({
      id: 'c-notes',
      updatedAt: 3000,
      notes: {
        docTitle: 'Notes B',
        highlights: [
          {
            id: 'h-shared',
            nodeId: 'c-notes-root',
            quote: 'Root',
            color: '#bfdbfe',
            emoji: '📌',
            note: 'Updated on B',
            createdAt: 1200,
            updatedAt: 2800,
          },
          {
            id: 'h-b',
            nodeId: 'c-notes-root',
            quote: 'Quote B',
            color: '#bbf7d0',
            emoji: '🌿',
            note: 'Highlight B',
            createdAt: 1700,
            updatedAt: 1700,
          },
        ],
        blocks: [
          { id: 'blk-callout-shared-b', type: 'callout', highlightId: 'h-shared' },
          { id: 'blk-thought-b', type: 'thought', content: 'Thought from B' },
        ],
      },
    });

    const merged = mergeConversations(olderA, newerB);

    assert.equal(merged.notes?.docTitle, 'Notes B');
    assert.equal(merged.notes?.highlights.length, 3);
    assert.equal(
      merged.notes?.highlights.find((h) => h.id === 'h-shared')?.note,
      'Updated on B'
    );
    assert.ok(merged.notes?.highlights.find((h) => h.id === 'h-a'));
    assert.ok(merged.notes?.highlights.find((h) => h.id === 'h-b'));

    // Callout for h-shared should not be duplicated even when block IDs differ
    assert.equal(merged.notes?.blocks.length, 3);
    assert.ok(merged.notes?.blocks.find((b) => b.id === 'blk-thought-a'));
    assert.ok(merged.notes?.blocks.find((b) => b.id === 'blk-thought-b'));
    assert.equal(
      merged.notes?.blocks.filter((b) => b.type === 'callout' && b.highlightId === 'h-shared')
        .length,
      1
    );
  });
});

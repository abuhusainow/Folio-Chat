import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ChatNode, Conversation } from '../types/chat';
import type { SyncIndex } from '../types/sync';
import {
  DRIVE_API_BASE,
  DRIVE_UPLOAD_API_BASE,
  DriveApiError,
  DriveAuthError,
  DriveCorruptDataError,
  SYNC_INDEX_FILENAME,
  fetchGoogleUserEmail,
  fetchGoogleUserProfile,
  getConversationDriveFilename,
  mergeConversations,
  syncWithGoogleDrive,
} from './driveSync';

interface StoredDriveFile {
  id: string;
  name: string;
  parents: string[];
  content: unknown;
  rawBody?: string;
}

class MockDriveServer {
  files = new Map<string, StoredDriveFile>();
  validToken = 'valid-token';
  userEmail = 'alice@example.com';
  userDisplayName = 'Alice';
  requestLog: Array<{ method: string; url: string }> = [];
  intercept?: (
    method: string,
    url: string,
    init?: RequestInit
  ) => Response | Promise<Response> | null | undefined;
  private nextId = 1;

  findByName(name: string): StoredDriveFile | undefined {
    for (const f of this.files.values()) {
      if (f.name === name) return f;
    }
    return undefined;
  }

  getIndex(): SyncIndex | undefined {
    const file = this.findByName(SYNC_INDEX_FILENAME);
    return file ? (file.content as SyncIndex) : undefined;
  }

  createFetch(): typeof fetch {
    return (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const urlStr = typeof input === 'string' ? input : input.toString();
      const method = (init?.method ?? 'GET').toUpperCase();
      this.requestLog.push({ method, url: urlStr });

      if (this.intercept) {
        const intercepted = await this.intercept(method, urlStr, init);
        if (intercepted) return intercepted;
      }

      const headers = new Headers(init?.headers);
      const auth = headers.get('Authorization');
      if (auth !== `Bearer ${this.validToken}`) {
        return new Response(JSON.stringify({ error: { code: 401, message: 'Invalid Credentials' } }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      const parsedUrl = new URL(urlStr);

      // GET /drive/v3/about
      if (method === 'GET' && urlStr.startsWith(`${DRIVE_API_BASE}/about`)) {
        return new Response(
          JSON.stringify({
            user: {
              emailAddress: this.userEmail,
              displayName: this.userDisplayName,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      // GET /drive/v3/files (list/search in appDataFolder)
      if (method === 'GET' && parsedUrl.pathname === '/drive/v3/files') {
        assert.equal(parsedUrl.searchParams.get('spaces'), 'appDataFolder');
        const q = parsedUrl.searchParams.get('q') ?? '';
        const nameMatch = q.match(/name='([^']+)'/);
        const targetName = nameMatch ? nameMatch[1].replace(/\\'/g, "'") : null;
        const matches = Array.from(this.files.values())
          .filter((f) => f.parents.includes('appDataFolder') && (!targetName || f.name === targetName))
          .map((f) => ({ id: f.id, name: f.name }));

        return new Response(JSON.stringify({ files: matches }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      // GET /drive/v3/files/:id?alt=media
      const fileGetMatch = parsedUrl.pathname.match(/^\/drive\/v3\/files\/([^/]+)$/);
      if (method === 'GET' && fileGetMatch && parsedUrl.searchParams.get('alt') === 'media') {
        const fileId = decodeURIComponent(fileGetMatch[1]);
        const file = this.files.get(fileId);
        if (!file) {
          return new Response(JSON.stringify({ error: { code: 404, message: 'Not Found' } }), {
            status: 404,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(
          file.rawBody !== undefined ? file.rawBody : JSON.stringify(file.content),
          {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }
        );
      }

      // DELETE /drive/v3/files/:id
      if (method === 'DELETE' && fileGetMatch) {
        const fileId = decodeURIComponent(fileGetMatch[1]);
        if (!this.files.has(fileId)) {
          return new Response(JSON.stringify({ error: { code: 404, message: 'Not Found' } }), {
            status: 404,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        this.files.delete(fileId);
        return new Response(null, { status: 204 });
      }

      // POST /upload/drive/v3/files?uploadType=multipart
      if (method === 'POST' && urlStr.startsWith(`${DRIVE_UPLOAD_API_BASE}/files`)) {
        const contentType = headers.get('Content-Type') ?? '';
        const boundaryMatch = contentType.match(/boundary=([^\s;]+)/);
        assert.ok(boundaryMatch, 'Expected multipart boundary header');
        const boundary = boundaryMatch[1];
        const rawBody = String(init?.body ?? '');
        const parts = rawBody
          .split(`--${boundary}`)
          .map((p) => p.trim())
          .filter((p) => p && p !== '--');
        assert.equal(parts.length, 2, 'Expected metadata and media multipart parts');

        const extractJson = (part: string) => {
          const idx = part.indexOf('\r\n\r\n');
          assert.ok(idx !== -1, 'Expected CRLF header separator in multipart part');
          return JSON.parse(part.slice(idx + 4));
        };

        const metadata = extractJson(parts[0]) as { name: string; parents: string[] };
        const media = extractJson(parts[1]);
        assert.deepEqual(metadata.parents, ['appDataFolder']);

        const id = `drive-file-${this.nextId++}`;
        this.files.set(id, {
          id,
          name: metadata.name,
          parents: metadata.parents,
          content: media,
        });

        return new Response(JSON.stringify({ id }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      // PATCH /upload/drive/v3/files/:id?uploadType=media
      const filePatchMatch = parsedUrl.pathname.match(/^\/upload\/drive\/v3\/files\/([^/]+)$/);
      if (method === 'PATCH' && filePatchMatch) {
        const fileId = decodeURIComponent(filePatchMatch[1]);
        const existing = this.files.get(fileId);
        if (!existing) {
          return new Response(JSON.stringify({ error: { code: 404, message: 'Not Found' } }), {
            status: 404,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        existing.content = JSON.parse(String(init?.body ?? 'null'));
        delete existing.rawBody;
        return new Response(JSON.stringify({ id: fileId }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      throw new Error(`Unhandled mock Drive request: ${method} ${urlStr}`);
    }) as typeof fetch;
  }
}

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

describe('driveSync core engine', () => {
  it('uploads all local conversations on initial sync to empty Drive and skips no-op re-sync', async () => {
    const drive = new MockDriveServer();
    const fetchImpl = drive.createFetch();

    const conv1 = makeConversation({ id: 'c1', updatedAt: 2000 });
    const conv2 = makeConversation({ id: 'c2', updatedAt: 3000, pinned: true });

    const first = await syncWithGoogleDrive({
      accessToken: drive.validToken,
      localConversations: [conv1, conv2],
      fetchImpl,
      now: () => 5000,
    });

    assert.equal(first.uploaded, 2);
    assert.equal(first.downloaded, 0);
    assert.equal(first.deleted, 0);
    assert.equal(first.syncedAt, 5000);
    assert.deepEqual(
      first.conversations.map((c) => c.id),
      ['c2', 'c1']
    );

    const index = drive.getIndex();
    assert.ok(index);
    assert.equal(index.version, 1);
    assert.equal(index.conversations.c1.updatedAt, 2000);
    assert.equal(index.conversations.c2.updatedAt, 3000);
    assert.ok(drive.findByName(getConversationDriveFilename('c1')));
    assert.ok(drive.findByName(getConversationDriveFilename('c2')));

    // Second sync with identical state should perform zero uploads/downloads/writes.
    drive.requestLog = [];
    const second = await syncWithGoogleDrive({
      accessToken: drive.validToken,
      localConversations: first.conversations,
      localTombstones: first.tombstones,
      fetchImpl,
      now: () => 6000,
    });

    assert.equal(second.uploaded, 0);
    assert.equal(second.downloaded, 0);
    assert.equal(second.deleted, 0);
    // Only index lookup + index download should have occurred.
    assert.equal(drive.requestLog.length, 2);
    assert.ok(drive.requestLog.every((r) => r.method === 'GET'));
  });

  it('downloads all remote conversations on initial sync to an empty device', async () => {
    const drive = new MockDriveServer();
    const fetchImpl = drive.createFetch();

    const conv1 = makeConversation({
      id: 'c1',
      updatedAt: 2500,
      notes: {
        docTitle: 'Research Notes',
        highlights: [
          {
            id: 'h1',
            nodeId: 'c1-root',
            quote: 'Hello',
            color: '#fef08a',
            emoji: '💡',
            note: 'Key insight',
            createdAt: 2100,
            updatedAt: 2200,
          },
        ],
        blocks: [{ id: 'b1', type: 'callout', highlightId: 'h1' }],
      },
    });

    await syncWithGoogleDrive({
      accessToken: drive.validToken,
      localConversations: [conv1],
      fetchImpl,
      now: () => 3000,
    });

    // Device B starts empty.
    const deviceB = await syncWithGoogleDrive({
      accessToken: drive.validToken,
      localConversations: [],
      fetchImpl,
      now: () => 4000,
    });

    assert.equal(deviceB.uploaded, 0);
    assert.equal(deviceB.downloaded, 1);
    assert.equal(deviceB.deleted, 0);
    assert.deepEqual(deviceB.conversations, [conv1]);
  });

  it('performs bidirectional merge of distinct conversations across two devices', async () => {
    const drive = new MockDriveServer();
    const fetchImpl = drive.createFetch();

    const shared = makeConversation({ id: 'shared', updatedAt: 1000 });
    const onlyA = makeConversation({ id: 'only-a', updatedAt: 2000 });
    const onlyB = makeConversation({ id: 'only-b', updatedAt: 2500 });

    // Device A uploads shared + onlyA.
    await syncWithGoogleDrive({
      accessToken: drive.validToken,
      localConversations: [shared, onlyA],
      fetchImpl,
      now: () => 3000,
    });

    // Device B has shared + onlyB -> should upload onlyB and download onlyA.
    const resB = await syncWithGoogleDrive({
      accessToken: drive.validToken,
      localConversations: [shared, onlyB],
      fetchImpl,
      now: () => 4000,
    });

    assert.equal(resB.uploaded, 1);
    assert.equal(resB.downloaded, 1);
    assert.equal(resB.deleted, 0);
    assert.deepEqual(
      resB.conversations.map((c) => c.id),
      ['only-b', 'only-a', 'shared']
    );

    // Device A syncs again -> downloads onlyB.
    const resA = await syncWithGoogleDrive({
      accessToken: drive.validToken,
      localConversations: [shared, onlyA],
      fetchImpl,
      now: () => 5000,
    });

    assert.equal(resA.uploaded, 0);
    assert.equal(resA.downloaded, 1);
    assert.deepEqual(
      resA.conversations.map((c) => c.id),
      ['only-b', 'only-a', 'shared']
    );
  });

  it('losslessly merges conflicting edits on the same conversation (nodes, notes highlights, blocks) and converges both devices', async () => {
    const drive = new MockDriveServer();
    const fetchImpl = drive.createFetch();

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

    const convOnDeviceB: Conversation = {
      id: 'c-conflict',
      title: 'Title from Device B (newer)',
      createdAt: 1000,
      updatedAt: 3000,
      rootIds: ['n-root'],
      nodes: {
        'n-root': rootNode,
        'n-branch-b': branchBNode,
      },
      activeNodeId: 'n-branch-b',
      model: 'gemini-4-hydrogen',
      pinned: true,
      linkedGeminiChatIds: ['gem-root', 'gem-b'],
      notes: {
        docTitle: 'Notes B',
        highlights: [
          {
            id: 'h-shared',
            nodeId: 'n-root',
            quote: 'Root',
            color: '#bfdbfe',
            emoji: '📌',
            note: 'Updated on B',
            createdAt: 1200,
            updatedAt: 2800,
          },
          {
            id: 'h-b',
            nodeId: 'n-branch-b',
            quote: 'Branch B',
            color: '#bbf7d0',
            emoji: '🌿',
            note: 'Highlight B',
            createdAt: 1700,
            updatedAt: 1700,
          },
        ],
        blocks: [
          { id: 'blk-callout-shared', type: 'callout', highlightId: 'h-shared' },
          { id: 'blk-thought-b', type: 'thought', content: 'Thought from B' },
        ],
      },
    };

    const convOnDeviceA: Conversation = {
      id: 'c-conflict',
      title: 'Title from Device A (older)',
      createdAt: 1000,
      updatedAt: 2000,
      rootIds: ['n-root'],
      nodes: {
        'n-root': rootNode,
        'n-branch-a': branchANode,
      },
      activeNodeId: 'n-branch-a',
      model: 'gemini-4-hydrogen',
      pinned: false,
      linkedGeminiChatIds: ['gem-root', 'gem-a'],
      notes: {
        docTitle: 'Notes A',
        highlights: [
          {
            id: 'h-shared',
            nodeId: 'n-root',
            quote: 'Root',
            color: '#fef08a',
            emoji: '💡',
            note: 'Older edit on A',
            createdAt: 1200,
            updatedAt: 1900,
          },
          {
            id: 'h-a',
            nodeId: 'n-branch-a',
            quote: 'Branch A',
            color: '#fbcfe8',
            emoji: '✨',
            note: 'Highlight A',
            createdAt: 1800,
            updatedAt: 1800,
          },
        ],
        blocks: [
          { id: 'blk-callout-shared', type: 'callout', highlightId: 'h-shared' },
          { id: 'blk-thought-a', type: 'thought', content: 'Thought from A' },
        ],
      },
    };

    // Device B syncs first (writes updatedAt: 3000 to Drive).
    await syncWithGoogleDrive({
      accessToken: drive.validToken,
      localConversations: [convOnDeviceB],
      fetchImpl,
      now: () => 3100,
    });

    // Device A syncs offline edits (updatedAt: 2000) against Drive (3000).
    const resA = await syncWithGoogleDrive({
      accessToken: drive.validToken,
      localConversations: [convOnDeviceA],
      fetchImpl,
      now: () => 4000,
    });

    assert.equal(resA.uploaded, 1);
    assert.equal(resA.downloaded, 1);
    assert.equal(resA.conversations.length, 1);

    const merged = resA.conversations[0];
    // Newer metadata from Device B wins.
    assert.equal(merged.title, 'Title from Device B (newer)');
    assert.equal(merged.pinned, true);
    assert.equal(merged.activeNodeId, 'n-branch-b');
    // updatedAt bumped > 3000 so Device B will pull Device A's branch.
    assert.ok(merged.updatedAt > 3000);
    // Both branches preserved!
    assert.ok(merged.nodes['n-root']);
    assert.ok(merged.nodes['n-branch-a']);
    assert.ok(merged.nodes['n-branch-b']);
    assert.deepEqual(merged.linkedGeminiChatIds, ['gem-root', 'gem-b', 'gem-a']);
    // Highlights merged: h-shared keeps newer (B), both h-a and h-b preserved.
    assert.equal(merged.notes?.highlights.length, 3);
    const sharedHighlight = merged.notes?.highlights.find((h) => h.id === 'h-shared');
    assert.equal(sharedHighlight?.note, 'Updated on B');
    assert.ok(merged.notes?.highlights.find((h) => h.id === 'h-a'));
    assert.ok(merged.notes?.highlights.find((h) => h.id === 'h-b'));
    // Blocks merged without losing thought blocks and without duplicating callout.
    assert.equal(merged.notes?.blocks.length, 3);
    assert.ok(merged.notes?.blocks.find((b) => b.id === 'blk-thought-a'));
    assert.ok(merged.notes?.blocks.find((b) => b.id === 'blk-thought-b'));

    // Device B syncs again -> downloads merged result without re-uploading!
    const resB = await syncWithGoogleDrive({
      accessToken: drive.validToken,
      localConversations: [convOnDeviceB],
      fetchImpl,
      now: () => 5000,
    });

    assert.equal(resB.uploaded, 0);
    assert.equal(resB.downloaded, 1);
    assert.ok(resB.conversations[0].nodes['n-branch-a']);
    assert.ok(resB.conversations[0].nodes['n-branch-b']);
    assert.equal(resB.conversations[0].updatedAt, merged.updatedAt);
  });

  it('propagates tombstone deletions across devices and lets newer edits resurrect a conversation', async () => {
    const drive = new MockDriveServer();
    const fetchImpl = drive.createFetch();

    const c1 = makeConversation({ id: 'c1', updatedAt: 2000 });
    const c2 = makeConversation({ id: 'c2', updatedAt: 2000 });

    // Initial upload from Device A.
    await syncWithGoogleDrive({
      accessToken: drive.validToken,
      localConversations: [c1, c2],
      fetchImpl,
      now: () => 2500,
    });

    // Device A deletes c1 at t=4000 and c2 at t=3000.
    const afterDeleteA = await syncWithGoogleDrive({
      accessToken: drive.validToken,
      localConversations: [],
      localTombstones: { c1: 4000, c2: 3000 },
      fetchImpl,
      now: () => 4500,
    });

    assert.equal(afterDeleteA.deleted, 2);
    assert.equal(afterDeleteA.conversations.length, 0);
    assert.equal(drive.findByName(getConversationDriveFilename('c1')), undefined);
    assert.equal(drive.findByName(getConversationDriveFilename('c2')), undefined);
    assert.deepEqual(afterDeleteA.tombstones, { c1: 4000, c2: 3000 });

    // Device B still has c1 (updatedAt=2000 < tombstone 4000) and edited c2 (updatedAt=5000 > tombstone 3000).
    const c2Edited = makeConversation({ id: 'c2', title: 'Resurrected c2', updatedAt: 5000 });
    const resB = await syncWithGoogleDrive({
      accessToken: drive.validToken,
      localConversations: [c1, c2Edited],
      fetchImpl,
      now: () => 6000,
    });

    // c1 is deleted locally; c2 is resurrected and uploaded.
    assert.equal(resB.deleted, 1);
    assert.equal(resB.uploaded, 1);
    assert.deepEqual(
      resB.conversations.map((c) => c.id),
      ['c2']
    );
    assert.equal(resB.tombstones.c1, 4000);
    assert.equal(resB.tombstones.c2, undefined);
    assert.ok(drive.findByName(getConversationDriveFilename('c2')));
  });

  it('throws DriveAuthError on 401 for syncWithGoogleDrive and fetchGoogleUserEmail', async () => {
    const drive = new MockDriveServer();
    const fetchImpl = drive.createFetch();

    await assert.rejects(
      () =>
        syncWithGoogleDrive({
          accessToken: 'expired-token',
          localConversations: [],
          fetchImpl,
        }),
      (err: unknown) => {
        assert.ok(err instanceof DriveAuthError);
        assert.equal(err.status, 401);
        return true;
      }
    );

    await assert.rejects(
      () => fetchGoogleUserEmail('expired-token', fetchImpl),
      (err: unknown) => {
        assert.ok(err instanceof DriveAuthError);
        assert.equal(err.status, 401);
        return true;
      }
    );

    // With valid token, fetchGoogleUserEmail & fetchGoogleUserProfile succeed.
    const email = await fetchGoogleUserEmail(drive.validToken, fetchImpl);
    assert.equal(email, 'alice@example.com');

    const profile = await fetchGoogleUserProfile(drive.validToken, fetchImpl);
    assert.deepEqual(profile, {
      emailAddress: 'alice@example.com',
      displayName: 'Alice',
    });
  });

  it('mergeConversations preserves non-empty attachments and rootIds cleanly', () => {
    const older = makeConversation({
      id: 'c-att',
      updatedAt: 1000,
      nodes: {
        'c-att-root': makeNode({
          id: 'c-att-root',
          content: 'Check image',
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
      id: 'c-att',
      updatedAt: 2000,
      title: 'Updated title',
      nodes: {
        'c-att-root': makeNode({
          id: 'c-att-root',
          content: 'Check image',
        }),
      },
    });

    const merged = mergeConversations(newer, older);
    assert.equal(merged.title, 'Updated title');
    assert.equal(merged.nodes['c-att-root'].attachments?.length, 1);
    assert.equal(merged.nodes['c-att-root'].attachments?.[0].name, 'diagram.png');
  });

  it('mergeConversations does NOT resurrect deleted branchColor, branchColorScope, or branchLabel from olderNode', () => {
    const older = makeConversation({
      id: 'c-color',
      updatedAt: 1000,
      nodes: {
        'c-color-root': makeNode({
          id: 'c-color-root',
          content: 'Root',
          branchColor: '#FEF3C7',
          branchColorScope: 'subtree',
          branchLabel: 'Old Label',
        }),
      },
    });
    // Simulate JSON-serialized newer node after user removed color & label (keys omitted)
    const newer = makeConversation({
      id: 'c-color',
      updatedAt: 2000,
      nodes: {
        'c-color-root': makeNode({
          id: 'c-color-root',
          content: 'Root',
        }),
      },
    });

    const merged = mergeConversations(newer, older);
    assert.equal(merged.nodes['c-color-root'].branchColor, undefined);
    assert.equal(merged.nodes['c-color-root'].branchColorScope, undefined);
    assert.equal(merged.nodes['c-color-root'].branchLabel, undefined);
  });

  it('mergeConversations respects deletedNodeIds tombstones and never resurrects deleted branches or their linkedGeminiChatIds', () => {
    const remoteBeforeDelete = makeConversation({
      id: 'c-branch-del',
      updatedAt: 1000,
      rootIds: ['root-u'],
      activeNodeId: 'b2-m',
      linkedGeminiChatIds: ['chat-main', 'chat-b1', 'chat-b2'],
      nodes: {
        'root-u': makeNode({ id: 'root-u', content: 'Root', geminiChatId: 'chat-main' }),
        'b1-u': makeNode({
          id: 'b1-u',
          parentId: 'root-u',
          content: 'EX1 deleted',
          isBranchStart: true,
          geminiChatId: 'chat-b1',
        }),
        'b1-m': makeNode({
          id: 'b1-m',
          parentId: 'b1-u',
          role: 'model',
          content: 'Reply EX1 deleted',
          geminiChatId: 'chat-b1',
        }),
        'b2-u': makeNode({
          id: 'b2-u',
          parentId: 'root-u',
          content: 'EX1 kept',
          isBranchStart: true,
          geminiChatId: 'chat-b2',
        }),
        'b2-m': makeNode({
          id: 'b2-m',
          parentId: 'b2-u',
          role: 'model',
          content: 'Reply EX1 kept',
          geminiChatId: 'chat-b2',
        }),
      },
    });

    const localAfterDelete = makeConversation({
      id: 'c-branch-del',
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
          content: 'EX1 kept',
          isBranchStart: true,
          geminiChatId: 'chat-b2',
        }),
        'b2-m': makeNode({
          id: 'b2-m',
          parentId: 'b2-u',
          role: 'model',
          content: 'Reply EX1 kept',
          geminiChatId: 'chat-b2',
        }),
      },
    });

    // Test both directions (local newer AND remote newer)
    const mergedA = mergeConversations(localAfterDelete, remoteBeforeDelete);
    assert.equal(mergedA.nodes['b1-u'], undefined);
    assert.equal(mergedA.nodes['b1-m'], undefined);
    assert.ok(mergedA.nodes['b2-u']);
    assert.ok(mergedA.nodes['b2-m']);
    assert.deepEqual(mergedA.linkedGeminiChatIds, ['chat-main', 'chat-b2']);
    assert.deepEqual(mergedA.deletedNodeIds, { 'b1-u': 2000, 'b1-m': 2000 });

    const remoteNewerEdit = { ...remoteBeforeDelete, updatedAt: 3000 };
    const mergedB = mergeConversations(localAfterDelete, remoteNewerEdit);
    assert.equal(mergedB.nodes['b1-u'], undefined);
    assert.equal(mergedB.nodes['b1-m'], undefined);
    assert.deepEqual(mergedB.linkedGeminiChatIds, ['chat-main', 'chat-b2']);
  });

  it('reconciles standalone sub-branch duplicate chats across devices, tombstones them, and deletes their Drive files', async () => {
    const drive = new MockDriveServer();
    const fetchImpl = drive.createFetch();

    // Device A prematurely imported a sub-branch ("Python-Konzepte") as a standalone top-level chat
    const standaloneDupOnA: Conversation = {
      id: 'conv-dup-a',
      title: 'Python-Konzepte',
      createdAt: 1500,
      updatedAt: 2200,
      rootIds: ['dup-u1'],
      activeNodeId: 'dup-m1',
      model: 'gemini-4-hydrogen',
      rootGeminiChatId: 'gem-branch-1',
      linkedGeminiChatIds: ['gem-branch-1'],
      nodes: {
        'dup-u1': makeNode({
          id: 'dup-u1',
          parentId: null,
          role: 'user',
          content: '[Folio-Branch Kontext] Erkläre Generatoren',
          geminiChatId: 'gem-branch-1',
          createdAt: 1500,
        }),
        'dup-m1': makeNode({
          id: 'dup-m1',
          parentId: 'dup-u1',
          role: 'model',
          content: 'Generatoren liefern Werte lazy per yield.',
          geminiChatId: 'gem-branch-1',
          createdAt: 1501,
        }),
      },
    };

    // Device A syncs first -> uploads standalone duplicate to Drive
    await syncWithGoogleDrive({
      accessToken: drive.validToken,
      localConversations: [standaloneDupOnA],
      fetchImpl,
      now: () => 2500,
    });
    assert.ok(drive.findByName(getConversationDriveFilename('conv-dup-a')));

    // Device B has the real multi-branch tree owning both gem-root and gem-branch-1
    const realTreeOnB: Conversation = {
      id: 'conv-tree-b',
      title: 'Python Grundlagen',
      createdAt: 1000,
      updatedAt: 3000,
      rootIds: ['root-u1'],
      activeNodeId: 'b1-m1',
      model: 'gemini-4-hydrogen',
      rootGeminiChatId: 'gem-root',
      linkedGeminiChatIds: ['gem-root', 'gem-branch-1'],
      nodes: {
        'root-u1': makeNode({
          id: 'root-u1',
          parentId: null,
          role: 'user',
          content: 'Erkläre Python',
          geminiChatId: 'gem-root',
          createdAt: 1000,
        }),
        'root-m1': makeNode({
          id: 'root-m1',
          parentId: 'root-u1',
          role: 'model',
          content: 'Python ist eine dynamische Sprache.',
          geminiChatId: 'gem-root',
          createdAt: 1001,
        }),
        'b1-u1': makeNode({
          id: 'b1-u1',
          parentId: 'root-m1',
          role: 'user',
          content: 'Erkläre Generatoren',
          isBranchStart: true,
          branchLabel: 'Python-Konzepte',
          geminiChatId: 'gem-branch-1',
          createdAt: 1500,
        }),
        'b1-m1': makeNode({
          id: 'b1-m1',
          parentId: 'b1-u1',
          role: 'model',
          content: 'Generatoren liefern Werte lazy per yield.',
          geminiChatId: 'gem-branch-1',
          createdAt: 1501,
        }),
      },
    };

    // Device B syncs -> reconciles duplicate, deletes conv-dup-a from Drive, and tombstones it
    const resB = await syncWithGoogleDrive({
      accessToken: drive.validToken,
      localConversations: [realTreeOnB],
      fetchImpl,
      now: () => 4000,
    });

    assert.deepEqual(
      resB.conversations.map((c) => c.id),
      ['conv-tree-b']
    );
    assert.ok(resB.tombstones['conv-dup-a'] >= 4000);
    assert.equal(drive.findByName(getConversationDriveFilename('conv-dup-a')), undefined);
    assert.ok(drive.findByName(getConversationDriveFilename('conv-tree-b')));

    const index = drive.getIndex();
    assert.ok(index);
    assert.equal(index.conversations['conv-dup-a'], undefined);
    assert.ok(index.conversations['conv-tree-b']);
    assert.ok(index.tombstones['conv-dup-a'] >= 4000);

    // Device A syncs again -> tombstone deletes conv-dup-a locally and pulls conv-tree-b
    const resA = await syncWithGoogleDrive({
      accessToken: drive.validToken,
      localConversations: [standaloneDupOnA],
      fetchImpl,
      now: () => 5000,
    });

    assert.deepEqual(
      resA.conversations.map((c) => c.id),
      ['conv-tree-b']
    );
    assert.ok(resA.conversations[0].nodes['b1-u1']);
    assert.ok(resA.conversations[0].nodes['b1-m1']);
  });

  it('tombstones clock-skewed duplicate conversations above their updatedAt so they never resurrect', async () => {
    const drive = new MockDriveServer();
    const fetchImpl = drive.createFetch();

    // Device A has a clock skewed far ahead (updatedAt: 90000 > Device B's now(): 4000)
    const skewedDupOnA: Conversation = {
      id: 'conv-skewed-dup',
      title: 'Skewed Branch Dup',
      createdAt: 85000,
      updatedAt: 90000,
      rootIds: ['dup-u1'],
      activeNodeId: 'dup-m1',
      model: 'gemini-4-hydrogen',
      rootGeminiChatId: 'gem-branch-skew',
      linkedGeminiChatIds: ['gem-branch-skew'],
      nodes: {
        'dup-u1': makeNode({
          id: 'dup-u1',
          parentId: null,
          role: 'user',
          content: '[Folio-Branch Kontext] Skewed question',
          geminiChatId: 'gem-branch-skew',
          createdAt: 85000,
        }),
        'dup-m1': makeNode({
          id: 'dup-m1',
          parentId: 'dup-u1',
          role: 'model',
          content: 'Skewed answer',
          geminiChatId: 'gem-branch-skew',
          createdAt: 85001,
        }),
      },
    };

    const realTreeOnB: Conversation = {
      id: 'conv-tree-skew',
      title: 'Canonical Tree',
      createdAt: 1000,
      updatedAt: 3000,
      rootIds: ['root-u1'],
      activeNodeId: 'b1-m1',
      model: 'gemini-4-hydrogen',
      rootGeminiChatId: 'gem-root-skew',
      linkedGeminiChatIds: ['gem-root-skew', 'gem-branch-skew'],
      nodes: {
        'root-u1': makeNode({
          id: 'root-u1',
          parentId: null,
          role: 'user',
          content: 'Root question',
          geminiChatId: 'gem-root-skew',
          createdAt: 1000,
        }),
        'root-m1': makeNode({
          id: 'root-m1',
          parentId: 'root-u1',
          role: 'model',
          content: 'Root answer',
          geminiChatId: 'gem-root-skew',
          createdAt: 1001,
        }),
        'b1-u1': makeNode({
          id: 'b1-u1',
          parentId: 'root-m1',
          role: 'user',
          content: 'Skewed question',
          isBranchStart: true,
          geminiChatId: 'gem-branch-skew',
          createdAt: 2000,
        }),
        'b1-m1': makeNode({
          id: 'b1-m1',
          parentId: 'b1-u1',
          role: 'model',
          content: 'Skewed answer',
          geminiChatId: 'gem-branch-skew',
          createdAt: 2001,
        }),
      },
    };

    await syncWithGoogleDrive({
      accessToken: drive.validToken,
      localConversations: [skewedDupOnA],
      fetchImpl,
      now: () => 90001,
    });

    // Device B (with slower clock now() === 4000) reconciles and tombstones skewedDupOnA
    const resB = await syncWithGoogleDrive({
      accessToken: drive.validToken,
      localConversations: [realTreeOnB],
      fetchImpl,
      now: () => 4000,
    });

    assert.deepEqual(
      resB.conversations.map((c) => c.id),
      ['conv-tree-skew']
    );
    assert.ok(resB.tombstones['conv-skewed-dup'] >= 90001);

    // Device A syncs again -> tombstone strictly beats skewedDupOnA.updatedAt (90000), so it does NOT resurrect
    const resA = await syncWithGoogleDrive({
      accessToken: drive.validToken,
      localConversations: [skewedDupOnA],
      fetchImpl,
      now: () => 91000,
    });

    assert.deepEqual(
      resA.conversations.map((c) => c.id),
      ['conv-tree-skew']
    );
    assert.equal(drive.findByName(getConversationDriveFilename('conv-skewed-dup')), undefined);
  });

  it('mergeConversations re-attaches surviving orphan nodes when their parent is in deletedNodeIds', () => {
    // Case 1: intermediate parent deleted on one device while child added on another -> re-attach to grandparent
    const localDeletedParent = makeConversation({
      id: 'c-orphan',
      updatedAt: 3000,
      rootIds: ['n-root'],
      activeNodeId: 'n-root',
      deletedNodeIds: { 'n-mid': 2500 },
      nodes: {
        'n-root': makeNode({ id: 'n-root', parentId: null, content: 'Root' }),
      },
    });
    const remoteAddedChild = makeConversation({
      id: 'c-orphan',
      updatedAt: 2000,
      rootIds: ['n-root'],
      activeNodeId: 'n-child',
      nodes: {
        'n-root': makeNode({ id: 'n-root', parentId: null, content: 'Root' }),
        'n-mid': makeNode({ id: 'n-mid', parentId: 'n-root', role: 'model', content: 'Deleted mid' }),
        'n-child': makeNode({ id: 'n-child', parentId: 'n-mid', role: 'user', content: 'Surviving child' }),
      },
    });

    const mergedMid = mergeConversations(localDeletedParent, remoteAddedChild);
    assert.equal(mergedMid.nodes['n-mid'], undefined);
    assert.ok(mergedMid.nodes['n-child']);
    assert.equal(mergedMid.nodes['n-child'].parentId, 'n-root');
    assert.deepEqual(mergedMid.rootIds, ['n-root']);

    // Case 2: root deleted while child added on another device -> child promoted to root
    const localDeletedRoot = makeConversation({
      id: 'c-orphan-root',
      updatedAt: 3000,
      rootIds: [],
      activeNodeId: null,
      deletedNodeIds: { 'n-root': 2500 },
      nodes: {},
    });
    const remoteChildUnderRoot = makeConversation({
      id: 'c-orphan-root',
      updatedAt: 2000,
      rootIds: ['n-root'],
      activeNodeId: 'n-child',
      nodes: {
        'n-root': makeNode({ id: 'n-root', parentId: null, content: 'Deleted root' }),
        'n-child': makeNode({ id: 'n-child', parentId: 'n-root', role: 'user', content: 'Promoted child' }),
      },
    });

    const mergedRoot = mergeConversations(localDeletedRoot, remoteChildUnderRoot);
    assert.equal(mergedRoot.nodes['n-root'], undefined);
    assert.ok(mergedRoot.nodes['n-child']);
    assert.equal(mergedRoot.nodes['n-child'].parentId, null);
    assert.deepEqual(mergedRoot.rootIds, ['n-child']);
  });

  it('merges duplicate folio-sync-index.json files in appDataFolder and deletes the extra index', async () => {
    const drive = new MockDriveServer();
    const fetchImpl = drive.createFetch();

    const c1 = makeConversation({ id: 'c1', title: 'From Index 1', updatedAt: 2000 });
    const c2 = makeConversation({ id: 'c2', title: 'From Index 2', updatedAt: 2500 });

    drive.files.set('file-c1', {
      id: 'file-c1',
      name: getConversationDriveFilename('c1'),
      parents: ['appDataFolder'],
      content: c1,
    });
    drive.files.set('file-c2', {
      id: 'file-c2',
      name: getConversationDriveFilename('c2'),
      parents: ['appDataFolder'],
      content: c2,
    });
    drive.files.set('idx-1', {
      id: 'idx-1',
      name: SYNC_INDEX_FILENAME,
      parents: ['appDataFolder'],
      content: {
        version: 1,
        updatedAt: 3000,
        conversations: { c1: { updatedAt: 2000, driveFileId: 'file-c1' } },
        tombstones: { 'old-1': 1500 },
      } satisfies SyncIndex,
    });
    drive.files.set('idx-2', {
      id: 'idx-2',
      name: SYNC_INDEX_FILENAME,
      parents: ['appDataFolder'],
      content: {
        version: 1,
        updatedAt: 2800,
        conversations: { c2: { updatedAt: 2500, driveFileId: 'file-c2' } },
        tombstones: { 'old-2': 1800 },
      } satisfies SyncIndex,
    });

    const res = await syncWithGoogleDrive({
      accessToken: drive.validToken,
      localConversations: [],
      fetchImpl,
      now: () => 4000,
    });

    assert.deepEqual(
      res.conversations.map((c) => c.id),
      ['c2', 'c1']
    );
    assert.deepEqual(res.tombstones, { 'old-1': 1500, 'old-2': 1800 });

    const remainingIndexFiles = Array.from(drive.files.values()).filter(
      (f) => f.name === SYNC_INDEX_FILENAME
    );
    assert.equal(remainingIndexFiles.length, 1);
    const mergedIndex = remainingIndexFiles[0].content as SyncIndex;
    assert.ok(mergedIndex.conversations.c1);
    assert.ok(mergedIndex.conversations.c2);
    assert.deepEqual(mergedIndex.tombstones, { 'old-1': 1500, 'old-2': 1800 });
  });

  // --- SYNC-1: Deferred duplicate index deletion & best-effort cleanup ---
  it('SYNC-1: does not delete duplicate index files if sync fails mid-way before persisting merged index', async () => {
    const drive = new MockDriveServer();
    const fetchImpl = drive.createFetch();

    const c1 = makeConversation({ id: 'c1', updatedAt: 2000 });
    const c2 = makeConversation({ id: 'c2', updatedAt: 2500 });

    drive.files.set('file-c1', {
      id: 'file-c1',
      name: getConversationDriveFilename('c1'),
      parents: ['appDataFolder'],
      content: c1,
    });
    drive.files.set('file-c2', {
      id: 'file-c2',
      name: getConversationDriveFilename('c2'),
      parents: ['appDataFolder'],
      content: c2,
    });
    drive.files.set('idx-1', {
      id: 'idx-1',
      name: SYNC_INDEX_FILENAME,
      parents: ['appDataFolder'],
      content: {
        version: 1,
        updatedAt: 3000,
        conversations: { c1: { updatedAt: 2000, driveFileId: 'file-c1' } },
        tombstones: {},
      } satisfies SyncIndex,
    });
    drive.files.set('idx-2', {
      id: 'idx-2',
      name: SYNC_INDEX_FILENAME,
      parents: ['appDataFolder'],
      content: {
        version: 1,
        updatedAt: 2800,
        conversations: { c2: { updatedAt: 2500, driveFileId: 'file-c2' } },
        tombstones: {},
      } satisfies SyncIndex,
    });

    // Fail with 403 when downloading file-c2 mid-sync.
    drive.intercept = (method, url) => {
      if (method === 'GET' && url.includes('/files/file-c2')) {
        return new Response('Forbidden', { status: 403 });
      }
      return null;
    };

    await assert.rejects(
      () =>
        syncWithGoogleDrive({
          accessToken: drive.validToken,
          localConversations: [],
          fetchImpl,
        }),
      (err: unknown) => err instanceof DriveApiError && err.status === 403
    );

    // Both duplicate index files MUST still exist in Drive (no premature data loss).
    assert.ok(drive.files.has('idx-1'));
    assert.ok(drive.files.has('idx-2'));
  });

  it('SYNC-1: ignores non-auth errors during post-write duplicate index cleanup', async () => {
    const drive = new MockDriveServer();
    const fetchImpl = drive.createFetch();

    drive.files.set('idx-1', {
      id: 'idx-1',
      name: SYNC_INDEX_FILENAME,
      parents: ['appDataFolder'],
      content: { version: 1, updatedAt: 3000, conversations: {}, tombstones: {} } satisfies SyncIndex,
    });
    drive.files.set('idx-2', {
      id: 'idx-2',
      name: SYNC_INDEX_FILENAME,
      parents: ['appDataFolder'],
      content: { version: 1, updatedAt: 2800, conversations: {}, tombstones: {} } satisfies SyncIndex,
    });

    // Fail DELETE of idx-2 with non-auth 403 after Step 4 index write succeeds.
    drive.intercept = (method, url) => {
      if (method === 'DELETE' && url.includes('/files/idx-2')) {
        return new Response('Forbidden', { status: 403 });
      }
      return null;
    };

    const res = await syncWithGoogleDrive({
      accessToken: drive.validToken,
      localConversations: [],
      fetchImpl,
      now: () => 5000,
    });

    assert.equal(res.syncedAt, 5000);
    // Verify PATCH idx-1 happened BEFORE DELETE idx-2.
    const patchIdx = drive.requestLog.findIndex((r) => r.method === 'PATCH' && r.url.includes('idx-1'));
    const deleteIdx = drive.requestLog.findIndex((r) => r.method === 'DELETE' && r.url.includes('idx-2'));
    assert.ok(patchIdx !== -1 && deleteIdx !== -1 && patchIdx < deleteIdx);
  });

  // --- SYNC-2: Corrupted index & conversation payload recovery ---
  it('SYNC-2: self-heals when all remote index files contain corrupted JSON', async () => {
    const drive = new MockDriveServer();
    const fetchImpl = drive.createFetch();

    drive.files.set('idx-corrupt', {
      id: 'idx-corrupt',
      name: SYNC_INDEX_FILENAME,
      parents: ['appDataFolder'],
      content: null,
      rawBody: '{corrupted-json-truncated',
    });

    const localConv = makeConversation({ id: 'c1', updatedAt: 2000 });
    const res = await syncWithGoogleDrive({
      accessToken: drive.validToken,
      localConversations: [localConv],
      fetchImpl,
      now: () => 4000,
    });

    assert.equal(res.uploaded, 1);
    assert.equal(res.conversations.length, 1);
    assert.equal(res.conversations[0].id, 'c1');

    // Corrupt index file was overwritten in place with a valid SyncIndex.
    const healed = drive.files.get('idx-corrupt');
    assert.ok(healed);
    assert.equal(healed.rawBody, undefined);
    const healedIndex = healed.content as SyncIndex;
    assert.equal(healedIndex.version, 1);
    assert.ok(healedIndex.conversations.c1);
  });

  it('SYNC-2: skips corrupt remote-only conversations in Case B without crashing sync and heals corrupt remote in Case C', async () => {
    const drive = new MockDriveServer();
    const fetchImpl = drive.createFetch();

    const goodRemote = makeConversation({ id: 'c-good', updatedAt: 2000 });
    const localHeal = makeConversation({ id: 'c-heal', title: 'Healthy Local', updatedAt: 3000 });

    drive.files.set('f-good', {
      id: 'f-good',
      name: getConversationDriveFilename('c-good'),
      parents: ['appDataFolder'],
      content: goodRemote,
    });
    drive.files.set('f-corrupt-json', {
      id: 'f-corrupt-json',
      name: getConversationDriveFilename('c-corrupt-json'),
      parents: ['appDataFolder'],
      content: null,
      rawBody: '<<<NOT JSON>>>',
    });
    drive.files.set('f-bad-schema', {
      id: 'f-bad-schema',
      name: getConversationDriveFilename('c-bad-schema'),
      parents: ['appDataFolder'],
      content: { id: 'c-bad-schema', title: 'Missing nodes', nodes: null, updatedAt: 1000 },
    });
    drive.files.set('f-heal', {
      id: 'f-heal',
      name: getConversationDriveFilename('c-heal'),
      parents: ['appDataFolder'],
      content: null,
      rawBody: '{broken',
    });
    drive.files.set('idx-1', {
      id: 'idx-1',
      name: SYNC_INDEX_FILENAME,
      parents: ['appDataFolder'],
      content: {
        version: 1,
        updatedAt: 2500,
        conversations: {
          'c-good': { updatedAt: 2000, driveFileId: 'f-good' },
          'c-corrupt-json': { updatedAt: 2000, driveFileId: 'f-corrupt-json' },
          'c-bad-schema': { updatedAt: 2000, driveFileId: 'f-bad-schema' },
          'c-heal': { updatedAt: 2000, driveFileId: 'f-heal' },
        },
        tombstones: {},
      } satisfies SyncIndex,
    });

    const res = await syncWithGoogleDrive({
      accessToken: drive.validToken,
      localConversations: [localHeal],
      fetchImpl,
      now: () => 5000,
    });

    // c-good downloaded, c-heal uploaded (healing corrupt remote), corrupt remote-only skipped.
    assert.equal(res.downloaded, 1);
    assert.equal(res.uploaded, 1);
    assert.deepEqual(
      res.conversations.map((c) => c.id),
      ['c-heal', 'c-good']
    );

    // Corrupt remote-only index entries are preserved (not silently destroyed).
    const idx = drive.getIndex();
    assert.ok(idx);
    assert.ok(idx.conversations['c-corrupt-json']);
    assert.ok(idx.conversations['c-bad-schema']);
    assert.equal(idx.conversations['c-heal'].updatedAt, 3000);
    assert.deepEqual(drive.files.get('f-heal')?.content, localHeal);

    // Exported error class sanity check.
    const err = new DriveCorruptDataError('bad');
    assert.ok(err instanceof Error);
    assert.equal(err.name, 'DriveCorruptDataError');
  });

  // --- SYNC-3: 404 on PATCH falls back to POST create (and GET/DELETE 404 recovery) ---
  it('SYNC-3: falls back from PATCH to POST create on 404 for Case A, Case C, and Step 4 index write', async () => {
    const drive = new MockDriveServer();
    const fetchImpl = drive.createFetch();

    const localMerge = makeConversation({ id: 'c-merge', title: 'Local Newer', updatedAt: 3000 });
    const remoteMerge = makeConversation({ id: 'c-merge', title: 'Remote Older', updatedAt: 2000 });
    const resurrected = makeConversation({ id: 'c-resurrect', title: 'Resurrected', updatedAt: 4000 });

    drive.files.set('f-merge', {
      id: 'f-merge',
      name: getConversationDriveFilename('c-merge'),
      parents: ['appDataFolder'],
      content: remoteMerge,
    });
    drive.files.set('idx-1', {
      id: 'idx-1',
      name: SYNC_INDEX_FILENAME,
      parents: ['appDataFolder'],
      content: {
        version: 1,
        updatedAt: 2500,
        conversations: {
          'c-merge': { updatedAt: 2000, driveFileId: 'f-merge' },
          // Tombstoned remote file whose driveFileId is already gone on Drive
          'c-resurrect': { updatedAt: 1000, driveFileId: 'f-resurrect-missing' },
          // Remote-only stale entry whose file was deleted out-of-band (Case B GET 404)
          'c-gone': { updatedAt: 1500, driveFileId: 'f-gone' },
        },
        tombstones: { 'c-resurrect': 2500, 'c-deleted': 3000 },
      } satisfies SyncIndex,
    });

    // Simulate out-of-band deletion of f-merge right before PATCH, and idx-1 before PATCH.
    drive.intercept = (method, url) => {
      if (method === 'PATCH' && (url.includes('/files/f-merge') || url.includes('/files/idx-1'))) {
        return new Response(JSON.stringify({ error: { code: 404, message: 'Not Found' } }), {
          status: 404,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return null;
    };

    const res = await syncWithGoogleDrive({
      accessToken: drive.validToken,
      localConversations: [localMerge, resurrected],
      fetchImpl,
      now: () => 5000,
    });

    assert.equal(res.uploaded, 2);
    assert.deepEqual(
      res.conversations.map((c) => c.id),
      ['c-resurrect', 'c-merge']
    );

    // New index was created via POST after PATCH 404; stale c-gone was dropped.
    const createdIndexFiles = Array.from(drive.files.values()).filter(
      (f) => f.name === SYNC_INDEX_FILENAME && f.id !== 'idx-1'
    );
    assert.equal(createdIndexFiles.length, 1);
    const newIndex = createdIndexFiles[0].content as SyncIndex;
    assert.equal(newIndex.conversations['c-gone'], undefined);
    assert.ok(newIndex.conversations['c-merge'].driveFileId !== 'f-merge');
    assert.ok(newIndex.conversations['c-resurrect'].driveFileId !== 'f-resurrect-missing');
  });

  it('SYNC-3: handles Case C GET 404 by re-uploading local and treats DELETE 404 as idempotent', async () => {
    const drive = new MockDriveServer();
    const fetchImpl = drive.createFetch();

    const localConv = makeConversation({ id: 'c1', updatedAt: 3000 });
    drive.files.set('idx-1', {
      id: 'idx-1',
      name: SYNC_INDEX_FILENAME,
      parents: ['appDataFolder'],
      content: {
        version: 1,
        updatedAt: 2000,
        conversations: {
          c1: { updatedAt: 2000, driveFileId: 'f-missing-c1' },
          c2: { updatedAt: 1000, driveFileId: 'f-missing-c2' },
        },
        tombstones: {},
      } satisfies SyncIndex,
    });

    const res = await syncWithGoogleDrive({
      accessToken: drive.validToken,
      localConversations: [localConv],
      localTombstones: { c2: 4000 },
      fetchImpl,
      now: () => 5000,
    });

    assert.equal(res.uploaded, 1);
    assert.equal(res.deleted, 1);
    assert.equal(res.conversations.length, 1);
    assert.equal(res.conversations[0].id, 'c1');
    const idx = drive.getIndex();
    assert.ok(idx?.conversations.c1);
    assert.equal(idx?.conversations.c2, undefined);
  });

  // --- SYNC-4: Bounded retries for 429/5xx, non-retryable 403, invalid JSON 200 ---
  it('SYNC-4: retries transient 429 (with Retry-After) and 503 responses and succeeds', async () => {
    const drive = new MockDriveServer();
    const fetchImpl = drive.createFetch();

    let listAttempts = 0;
    drive.intercept = (method, url) => {
      if (method === 'GET' && url.includes('/drive/v3/files?')) {
        listAttempts += 1;
        if (listAttempts === 1) {
          return new Response('Rate limited', {
            status: 429,
            headers: { 'Retry-After': '0' },
          });
        }
        if (listAttempts === 2) {
          return new Response('Service Unavailable', { status: 503 });
        }
      }
      return null;
    };

    const res = await syncWithGoogleDrive({
      accessToken: drive.validToken,
      localConversations: [],
      fetchImpl,
      now: () => 1000,
    });

    assert.equal(listAttempts, 3);
    assert.equal(res.syncedAt, 1000);
  });

  it('SYNC-4: exhausts retries on persistent 503, does NOT retry 403, and wraps non-JSON 200 responses in DriveApiError', async () => {
    const drive = new MockDriveServer();
    const fetchImpl = drive.createFetch();

    // Persistent 503 -> 3 attempts (1 initial + 2 retries), throws DriveApiError(503).
    let attempts503 = 0;
    drive.intercept = () => {
      attempts503 += 1;
      return new Response('Backend error', { status: 503 });
    };
    await assert.rejects(
      () => fetchGoogleUserProfile(drive.validToken, fetchImpl),
      (err: unknown) => err instanceof DriveApiError && err.status === 503
    );
    assert.equal(attempts503, 3);

    // Non-retryable 403 -> 1 attempt only, throws DriveApiError(403).
    let attempts403 = 0;
    drive.intercept = () => {
      attempts403 += 1;
      return new Response('Forbidden', { status: 403 });
    };
    await assert.rejects(
      () => fetchGoogleUserProfile(drive.validToken, fetchImpl),
      (err: unknown) => err instanceof DriveApiError && err.status === 403
    );
    assert.equal(attempts403, 1);

    // Non-JSON 200 response -> throws DriveApiError (not raw SyntaxError).
    drive.intercept = () =>
      new Response('<html>proxy error</html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html' },
      });
    await assert.rejects(
      () => fetchGoogleUserProfile(drive.validToken, fetchImpl),
      (err: unknown) => err instanceof DriveApiError && err.message.includes('invalid JSON')
    );

    // Missing emailAddress in /about -> throws DriveApiError(500).
    drive.intercept = () =>
      new Response(JSON.stringify({ user: { displayName: 'No Email' } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    await assert.rejects(
      () => fetchGoogleUserProfile(drive.validToken, fetchImpl),
      (err: unknown) => err instanceof DriveApiError && err.status === 500
    );
  });

  // --- SYNC-5: Clearable error/feedback fields & activeNodeId fallback ---
  it('SYNC-5: mergeConversations does not resurrect cleared error/feedback and falls back activeNodeId to rootIds[0] or null', () => {
    const older = makeConversation({
      id: 'c-clear',
      updatedAt: 1000,
      rootIds: ['n-root'],
      activeNodeId: 'n-del',
      nodes: {
        'n-root': makeNode({
          id: 'n-root',
          content: 'Root text',
          error: 'Previous error',
          feedback: 'bad',
        }),
        'n-del': makeNode({
          id: 'n-del',
          parentId: 'n-root',
          role: 'model',
          content: 'Deleted active node',
        }),
        'n-merge': makeNode({
          id: 'n-merge',
          parentId: 'n-root',
          role: 'model',
          content: 'Merged node',
          mergeParentIds: ['n-root', 'n-del'],
          mergeSourceNodeIds: ['n-del'],
        }),
      },
    });

    const newer = makeConversation({
      id: 'c-clear',
      updatedAt: 2000,
      rootIds: ['n-root'],
      activeNodeId: 'n-del',
      deletedNodeIds: { 'n-del': 2000 },
      nodes: {
        'n-root': makeNode({
          id: 'n-root',
          content: '', // empty newer content should keep older non-empty content
        }),
      },
    });

    const merged = mergeConversations(newer, older);
    assert.equal(merged.nodes['n-root'].error, undefined);
    assert.equal(merged.nodes['n-root'].feedback, undefined);
    assert.equal(merged.nodes['n-root'].content, 'Root text');
    // Both activeNodeIds pointed to deleted n-del -> falls back to surviving rootIds[0].
    assert.equal(merged.activeNodeId, 'n-root');
    // Deleted node stripped from mergeParentIds / mergeSourceNodeIds.
    assert.deepEqual(merged.nodes['n-merge'].mergeParentIds, ['n-root']);
    assert.equal(merged.nodes['n-merge'].mergeSourceNodeIds, undefined);

    // When all nodes are deleted, activeNodeId falls back to null.
    const emptyA = makeConversation({
      id: 'c-empty',
      updatedAt: 2000,
      rootIds: [],
      activeNodeId: null,
      nodes: {},
    });
    const emptyB = makeConversation({
      id: 'c-empty',
      updatedAt: 1000,
      rootIds: [],
      activeNodeId: null,
      nodes: {},
    });
    const mergedEmpty = mergeConversations(emptyA, emptyB);
    assert.equal(mergedEmpty.activeNodeId, null);
  });

  // --- SYNC-6: Defensive guards in normalizeSyncIndex, mergeConversationNotes, mergeConversations ---
  it('SYNC-6: safely normalizes malformed index entries and malformed conversation/notes fields', async () => {
    const drive = new MockDriveServer();
    const fetchImpl = drive.createFetch();

    const validConv = makeConversation({ id: 'c-ok', updatedAt: 2000 });
    drive.files.set('f-ok', {
      id: 'f-ok',
      name: getConversationDriveFilename('c-ok'),
      parents: ['appDataFolder'],
      content: validConv,
    });
    drive.files.set('idx-malformed', {
      id: 'idx-malformed',
      name: SYNC_INDEX_FILENAME,
      parents: ['appDataFolder'],
      content: {
        version: 1,
        updatedAt: 'not-a-number',
        conversations: {
          'c-ok': { updatedAt: 2000, driveFileId: 'f-ok' },
          'c-empty-id': { updatedAt: 2000, driveFileId: '   ' },
          'c-nan': { updatedAt: null, driveFileId: 'f-nan' },
          'c-arr': [],
        },
        tombstones: {
          't-ok': 1500,
          't-bad': 'invalid',
        },
      },
    });

    const res = await syncWithGoogleDrive({
      accessToken: drive.validToken,
      localConversations: [],
      fetchImpl,
      now: () => 3000,
    });

    assert.deepEqual(
      res.conversations.map((c) => c.id),
      ['c-ok']
    );
    assert.deepEqual(res.tombstones, { 't-ok': 1500 });

    // mergeConversations with non-array notes fields, missing nodes, and non-finite timestamps.
    const malformedA = {
      ...makeConversation({ id: 'c-def', updatedAt: Number.NaN, createdAt: Number.NaN }),
      nodes: null as unknown as Record<string, ChatNode>,
      notes: { docTitle: 'A', highlights: null, blocks: null } as unknown as Conversation['notes'],
    };
    const malformedB = {
      ...makeConversation({ id: 'c-def', updatedAt: 1000, createdAt: 500 }),
      notes: { docTitle: 'B', highlights: undefined, blocks: 'bad' } as unknown as Conversation['notes'],
    };
    const merged = mergeConversations(malformedA, malformedB);
    assert.equal(merged.updatedAt, 1000);
    assert.equal(merged.createdAt, 0);
    assert.deepEqual(merged.notes, { docTitle: 'B', highlights: [], blocks: [] });
  });

  // --- SYNC-7: Stale index updatedAt reconciliation marks indexDirty ---
  it('SYNC-7: marks indexDirty and repairs stale index timestamps in Case B and Case C (!differsFromRemote)', async () => {
    const drive = new MockDriveServer();
    const fetchImpl = drive.createFetch();

    // Case B: index says updatedAt=1000, actual remote conversation file has updatedAt=2500.
    const remoteOnly = makeConversation({ id: 'c-remote-only', updatedAt: 2500 });
    drive.files.set('f-remote-only', {
      id: 'f-remote-only',
      name: getConversationDriveFilename('c-remote-only'),
      parents: ['appDataFolder'],
      content: remoteOnly,
    });

    // Case C (!differsFromRemote): local is older subset (updatedAt=1500), index says 2000, actual remote file has 2800.
    const localOlder = makeConversation({ id: 'c-both', title: 'Old', updatedAt: 1500 });
    const remoteNewer = makeConversation({ id: 'c-both', title: 'New', updatedAt: 2800 });
    drive.files.set('f-both', {
      id: 'f-both',
      name: getConversationDriveFilename('c-both'),
      parents: ['appDataFolder'],
      content: remoteNewer,
    });

    drive.files.set('idx-1', {
      id: 'idx-1',
      name: SYNC_INDEX_FILENAME,
      parents: ['appDataFolder'],
      content: {
        version: 1,
        updatedAt: 2000,
        conversations: {
          'c-remote-only': { updatedAt: 1000, driveFileId: 'f-remote-only' },
          'c-both': { updatedAt: 2000, driveFileId: 'f-both' },
        },
        tombstones: {},
      } satisfies SyncIndex,
    });

    const res = await syncWithGoogleDrive({
      accessToken: drive.validToken,
      localConversations: [localOlder],
      fetchImpl,
      now: () => 4000,
    });

    assert.equal(res.uploaded, 0);
    assert.equal(res.downloaded, 2);

    // Index must have been patched with the true timestamps (2500 and 2800).
    const idx = drive.getIndex();
    assert.ok(idx);
    assert.equal(idx.conversations['c-remote-only'].updatedAt, 2500);
    assert.equal(idx.conversations['c-both'].updatedAt, 2800);
    assert.ok(drive.requestLog.some((r) => r.method === 'PATCH' && r.url.includes('idx-1')));
  });
});

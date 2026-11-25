import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ChatNode, Conversation } from '../types/chat';
import type { SyncIndex } from '../types/sync';
import {
  DRIVE_API_BASE,
  DRIVE_UPLOAD_API_BASE,
  DriveAuthError,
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
}

class MockDriveServer {
  files = new Map<string, StoredDriveFile>();
  validToken = 'valid-token';
  userEmail = 'alice@example.com';
  userDisplayName = 'Alice';
  requestLog: Array<{ method: string; url: string }> = [];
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
        return new Response(JSON.stringify(file.content), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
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
});

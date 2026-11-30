import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { ChatNode, Conversation } from '../src/types/chat';
import {
  deleteConversation,
  findMediaBySha256,
  getConversation,
  getMediaRecord,
  getUserPrefs,
  importConversations,
  insertMediaRecord,
  listConversations,
  mergeConversations,
  putUserPrefs,
  searchNodes,
  syncConversations,
  upsertConversation,
} from './db';
import type {
  D1Database,
  D1ExecResult,
  D1PreparedStatement,
  D1Result,
} from './env';

interface SqliteRunResult {
  changes: number | bigint;
  lastInsertRowid: number | bigint;
}

interface SqliteStatementLike {
  all(...params: unknown[]): Record<string, unknown>[];
  get(...params: unknown[]): Record<string, unknown> | undefined;
  run(...params: unknown[]): SqliteRunResult;
}

interface SqliteDatabaseLike {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatementLike;
}

type SqliteValue = string | number | bigint | Uint8Array | null;

function toSqliteParam(value: unknown): SqliteValue {
  if (value === undefined || value === null) return null;
  if (
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'bigint' ||
    value instanceof Uint8Array
  ) {
    return value;
  }
  if (typeof value === 'boolean') return value ? 1 : 0;
  return JSON.stringify(value);
}

class SqliteD1PreparedStatement implements D1PreparedStatement {
  private readonly params: SqliteValue[];

  constructor(
    private readonly sqlite: SqliteDatabaseLike,
    private readonly query: string,
    params: SqliteValue[] = []
  ) {
    this.params = params;
  }

  bind(...values: unknown[]): D1PreparedStatement {
    return new SqliteD1PreparedStatement(
      this.sqlite,
      this.query,
      values.map(toSqliteParam)
    );
  }

  async first<T = Record<string, unknown>>(colName?: string): Promise<T | null> {
    const stmt = this.sqlite.prepare(this.query);
    const row = stmt.get(...this.params);
    if (!row) return null;
    if (colName !== undefined) {
      return (row[colName] as T | undefined) ?? null;
    }
    return row as T;
  }

  async run<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    const stmt = this.sqlite.prepare(this.query);
    const info = stmt.run(...this.params);
    return {
      results: [],
      success: true,
      meta: {
        changed_db: Number(info.changes) > 0,
        changes: Number(info.changes),
        last_row_id: Number(info.lastInsertRowid),
      },
    };
  }

  async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    const stmt = this.sqlite.prepare(this.query);
    const rows = stmt.all(...this.params);
    return {
      results: rows as T[],
      success: true,
      meta: {
        rows_read: rows.length,
      },
    };
  }

  async raw<T = unknown[]>(options?: { columnNames?: boolean }): Promise<T[]> {
    const stmt = this.sqlite.prepare(this.query);
    const rows = stmt.all(...this.params);
    if (rows.length === 0) return [];
    const keys = Object.keys(rows[0]);
    const result: unknown[][] = [];
    if (options?.columnNames) {
      result.push(keys);
    }
    for (const row of rows) {
      result.push(keys.map((k) => row[k]));
    }
    return result as T[];
  }
}

class SqliteD1Adapter implements D1Database {
  constructor(private readonly sqlite: SqliteDatabaseLike) {}

  prepare(query: string): D1PreparedStatement {
    return new SqliteD1PreparedStatement(this.sqlite, query);
  }

  async batch<T = Record<string, unknown>>(
    statements: D1PreparedStatement[]
  ): Promise<D1Result<T>[]> {
    this.sqlite.exec('BEGIN');
    try {
      const results: D1Result<T>[] = [];
      for (const stmt of statements) {
        results.push(await stmt.run<T>());
      }
      this.sqlite.exec('COMMIT');
      return results;
    } catch (err) {
      this.sqlite.exec('ROLLBACK');
      throw err;
    }
  }

  async exec(query: string): Promise<D1ExecResult> {
    this.sqlite.exec(query);
    return { count: 1, duration: 0 };
  }
}

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const migrationSql = fs.readFileSync(
  path.resolve(currentDir, '../migrations/0001_init.sql'),
  'utf8'
);

async function createTestDb(): Promise<D1Database> {
  const mod = (await import('node:sqlite' as string)) as {
    DatabaseSync: new (location: string) => SqliteDatabaseLike;
  };
  const sqlite = new mod.DatabaseSync(':memory:');
  const db = new SqliteD1Adapter(sqlite);
  await db.exec(migrationSql);
  return db;
}

function makeNode(overrides: Partial<ChatNode> & { id: string }): ChatNode {
  return {
    parentId: null,
    role: 'user',
    content: 'Hello',
    createdAt: 1000,
    ...overrides,
  };
}

function makeConversation(overrides: Partial<Conversation> = {}): Conversation {
  const id = overrides.id ?? 'conv-1';
  const rootNode = makeNode({
    id: 'n1',
    parentId: null,
    role: 'user',
    content: 'Root question about quantum computing',
    createdAt: 1000,
  });
  const replyNode = makeNode({
    id: 'n2',
    parentId: 'n1',
    role: 'model',
    content: 'Quantum computers leverage superposition and entanglement.',
    createdAt: 1100,
  });

  return {
    id,
    title: 'Test Conversation',
    createdAt: 1000,
    updatedAt: 2000,
    rootIds: ['n1'],
    nodes: {
      n1: rootNode,
      n2: replyNode,
    },
    activeNodeId: 'n2',
    model: 'gemini-3.1-flash-lite',
    ...overrides,
  };
}

describe('worker/db D1 schema and repository', () => {
  it('executes migration and performs CRUD with full field round-trip', async () => {
    const db = await createTestDb();
    const userId = 'user-1';

    const conv = makeConversation({
      id: 'conv-full',
      title: 'Architecture Discussion',
      createdAt: 1000,
      updatedAt: 5000,
      presetId: 'flash-balanced',
      contextMode: 'full',
      rootGeminiChatId: 'gem-root',
      linkedGeminiChatIds: ['gem-root', 'gem-b1'],
      pinned: true,
      deletedNodeIds: { deleted_old: 4500 },
      nodes: {
        n1: makeNode({
          id: 'n1',
          role: 'user',
          content: 'Main question',
          createdAt: 1000,
          attachments: [
            {
              id: 'att-1',
              name: 'diagram.png',
              mimeType: 'image/png',
              size: 1234,
              dataUrl: '/api/media/att-1',
            },
          ],
        }),
        n2: makeNode({
          id: 'n2',
          parentId: 'n1',
          role: 'model',
          content: 'Detailed response',
          createdAt: 1100,
          branchLabel: 'Main Path',
          sourceQuote: 'Main question',
          isBranchStart: true,
          status: 'active',
          model: 'gemini-4-hydrogen',
          presetId: 'flash-balanced',
          geminiModelLabel: 'Pro',
          geminiChatId: 'gem-b1',
          geminiChatUrl: 'https://gemini.google.com/app/gem-b1',
          branchColor: '#aabbcc',
          branchColorScope: 'subtree',
          tokenCount: 42,
          mergeParentIds: ['n1'],
          mergeSourceNodeIds: ['n1'],
          feedback: 'good',
        }),
      },
      notes: {
        docTitle: 'Study Notes',
        highlights: [
          {
            id: 'h1',
            nodeId: 'n2',
            quote: 'Detailed response',
            anchor: { exact: 'Detailed response', prefix: '', suffix: '', occurrenceIndex: 0 },
            color: '#fef08a',
            emoji: '💡',
            title: 'Key insight',
            note: 'Remember this!',
            sourceBranchLabel: 'Main Path',
            orphaned: false,
            createdAt: 2000,
            updatedAt: 3000,
          },
        ],
        blocks: [
          { id: 'b1', type: 'thought', content: 'Intro thought' },
          { id: 'b2', type: 'callout', highlightId: 'h1' },
        ],
      },
    });

    await upsertConversation(db, userId, conv);

    const loaded = await getConversation(db, userId, 'conv-full');
    assert.ok(loaded);
    assert.equal(loaded.id, 'conv-full');
    assert.equal(loaded.title, 'Architecture Discussion');
    assert.equal(loaded.pinned, true);
    assert.equal(loaded.presetId, 'flash-balanced');
    assert.equal(loaded.contextMode, 'full');
    assert.equal(loaded.rootGeminiChatId, 'gem-root');
    assert.deepEqual(loaded.linkedGeminiChatIds, ['gem-root', 'gem-b1']);
    assert.deepEqual(loaded.deletedNodeIds, { deleted_old: 4500 });
    assert.deepEqual(loaded.nodes.n1.attachments, conv.nodes.n1.attachments);
    assert.equal(loaded.nodes.n2.branchColor, '#aabbcc');
    assert.equal(loaded.nodes.n2.branchColorScope, 'subtree');
    assert.equal(loaded.nodes.n2.feedback, 'good');
    assert.equal(loaded.nodes.n2.tokenCount, 42);
    assert.deepEqual(loaded.nodes.n2.mergeParentIds, ['n1']);
    assert.deepEqual(loaded.notes?.blocks, conv.notes?.blocks);
    assert.equal(loaded.notes?.highlights[0].title, 'Key insight');

    // User isolation on getConversation
    assert.equal(await getConversation(db, 'other-user', 'conv-full'), null);

    // listConversations with and without `since`
    await upsertConversation(
      db,
      userId,
      makeConversation({ id: 'conv-older', title: 'Older', updatedAt: 1500 })
    );
    const allList = await listConversations(db, userId);
    assert.equal(allList.conversations.length, 2);
    assert.equal(allList.conversations[0].id, 'conv-full');

    const sinceList = await listConversations(db, userId, { since: 4000 });
    assert.equal(sinceList.conversations.length, 1);
    assert.equal(sinceList.conversations[0].id, 'conv-full');

    // deleteConversation records tombstone and removes rows
    const delRes = await deleteConversation(db, userId, 'conv-full', 6000);
    assert.equal(delRes.deleted, true);
    assert.equal(delRes.deletedAt, 6000);
    assert.equal(await getConversation(db, userId, 'conv-full'), null);

    // Idempotent second delete with older timestamp preserves max deletedAt
    const delRes2 = await deleteConversation(db, userId, 'conv-full', 5500);
    assert.equal(delRes2.deleted, false);
    assert.equal(delRes2.deletedAt, 6000);

    const afterDelList = await listConversations(db, userId);
    assert.equal(afterDelList.tombstones['conv-full'], 6000);
  });

  it('performs lossless syncConversations with concurrent branches on 2 devices', async () => {
    const db = await createTestDb();
    const userId = 'user-sync';
    let clock = 10000;
    const now = () => clock;

    const base = makeConversation({ id: 'c-branch', createdAt: 1000, updatedAt: 2000 });
    await syncConversations(db, userId, { conversations: [base] }, now);

    // Device A adds branch A at t=3000
    clock = 3000;
    const deviceA: Conversation = {
      ...base,
      updatedAt: 3000,
      nodes: {
        ...base.nodes,
        nA: makeNode({
          id: 'nA',
          parentId: 'n2',
          role: 'user',
          content: 'Branch A from device A',
          isBranchStart: true,
          branchLabel: 'Branch A',
          createdAt: 3000,
        }),
      },
    };
    const resA = await syncConversations(db, userId, { conversations: [deviceA] }, now);
    assert.equal(resA.uploaded, 1);
    assert.equal(resA.downloaded, 0);

    // Device B (offline since t=2000) adds branch B at t=3500
    clock = 4000;
    const deviceB: Conversation = {
      ...base,
      updatedAt: 3500,
      nodes: {
        ...base.nodes,
        nB: makeNode({
          id: 'nB',
          parentId: 'n2',
          role: 'user',
          content: 'Branch B from device B',
          isBranchStart: true,
          branchLabel: 'Branch B',
          createdAt: 3500,
        }),
      },
    };
    const resB = await syncConversations(db, userId, { conversations: [deviceB] }, now);
    assert.equal(resB.uploaded, 1);
    assert.equal(resB.downloaded, 1);
    assert.equal(resB.conversations.length, 1);

    const mergedB = resB.conversations[0];
    assert.ok(mergedB.nodes.nA, 'Branch A must survive');
    assert.ok(mergedB.nodes.nB, 'Branch B must survive');

    // Device A syncs again with its stale state -> downloads Branch B
    clock = 5000;
    const resA2 = await syncConversations(db, userId, { conversations: [deviceA] }, now);
    assert.equal(resA2.uploaded, 0);
    assert.equal(resA2.downloaded, 1);
    assert.ok(resA2.conversations[0].nodes.nB);
  });

  it('respects node deletion tombstones and conversation deletion tombstones', async () => {
    const db = await createTestDb();
    const userId = 'user-tomb';
    const now = () => 9000;

    const initial = makeConversation({
      id: 'c-del-node',
      updatedAt: 2000,
      linkedGeminiChatIds: ['gem-root', 'gem-dead'],
      nodes: {
        n1: makeNode({ id: 'n1', parentId: null, content: 'Root', geminiChatId: 'gem-root' }),
        n2: makeNode({ id: 'n2', parentId: 'n1', content: 'Branch', geminiChatId: 'gem-dead' }),
        n3: makeNode({ id: 'n3', parentId: 'n2', content: 'Grandchild' }),
      },
    });
    await upsertConversation(db, userId, initial, now);

    // Device A deletes n2 with deletedNodeIds tombstone and updatedAt=3000
    const afterNodeDelete: Conversation = {
      ...initial,
      updatedAt: 3000,
      nodes: {
        n1: initial.nodes.n1,
        n3: { ...initial.nodes.n3, parentId: 'n1' },
      },
      linkedGeminiChatIds: ['gem-root'],
      deletedNodeIds: { n2: 3000 },
    };
    await syncConversations(db, userId, { conversations: [afterNodeDelete] }, now);

    // Stale Device B still has n2 and edits n1 at t=3500 -> n2 must NOT resurrect
    const staleDeviceB: Conversation = {
      ...initial,
      updatedAt: 3500,
      nodes: {
        ...initial.nodes,
        n4: makeNode({ id: 'n4', parentId: 'n1', content: 'New node on B', createdAt: 3500 }),
      },
    };
    const syncB = await syncConversations(db, userId, { conversations: [staleDeviceB] }, now);
    const merged = syncB.conversations[0];
    assert.equal(merged.nodes.n2, undefined, 'Deleted node n2 must not resurrect');
    assert.equal(merged.nodes.n3.parentId, 'n1', 'Orphan n3 should stay attached to n1');
    assert.ok(merged.nodes.n4, 'New node n4 should survive');
    assert.deepEqual(merged.linkedGeminiChatIds, ['gem-root']);

    // Conversation deletion tombstone prevents resurrection by older device
    const toDelete = makeConversation({ id: 'c-gone', updatedAt: 4000 });
    await upsertConversation(db, userId, toDelete, now);

    const deleteSync = await syncConversations(
      db,
      userId,
      { conversations: [], tombstones: { 'c-gone': 5000 } },
      now
    );
    assert.equal(deleteSync.tombstones['c-gone'], 5000);
    assert.equal(await getConversation(db, userId, 'c-gone'), null);

    // Stale client tries to re-upload c-gone with older updatedAt=4500
    const resurrectAttempt = await syncConversations(
      db,
      userId,
      { conversations: [makeConversation({ id: 'c-gone', updatedAt: 4500 })] },
      now
    );
    assert.equal(resurrectAttempt.deleted, 1);
    assert.equal(await getConversation(db, userId, 'c-gone'), null);
  });

  it('prevents resurrection of deleted note highlights and blocks during sync and merge', async () => {
    const db = await createTestDb();
    const userId = 'user-notes';
    let clock = 5000;
    const now = () => clock;

    const convWithNotes = makeConversation({
      id: 'c-notes',
      updatedAt: 2000,
      notes: {
        docTitle: 'My Notes',
        highlights: [
          {
            id: 'h1',
            nodeId: 'n2',
            quote: 'superposition',
            color: '#fef08a',
            emoji: '✨',
            note: 'Note 1',
            createdAt: 1500,
            updatedAt: 1800,
          },
          {
            id: 'h2',
            nodeId: 'n2',
            quote: 'entanglement',
            color: '#bbf7d0',
            emoji: '🔗',
            note: 'Note 2',
            createdAt: 1600,
            updatedAt: 1900,
          },
        ],
        blocks: [
          { id: 'b1', type: 'thought', content: 'First thought' },
          { id: 'b2', type: 'callout', highlightId: 'h1' },
          { id: 'b3', type: 'callout', highlightId: 'h2' },
        ],
      },
    });

    await upsertConversation(db, userId, convWithNotes, now);

    // Device A deletes h1 and b1, b2 at t=3000 and syncs to D1
    clock = 3000;
    const deviceADeleted: Conversation = {
      ...convWithNotes,
      updatedAt: 3000,
      notes: {
        docTitle: 'My Notes',
        highlights: [convWithNotes.notes!.highlights[1]],
        blocks: [convWithNotes.notes!.blocks[2]],
      },
    };
    await syncConversations(db, userId, { conversations: [deviceADeleted] }, now);

    // Device B (which still has old h1 with updatedAt=1800 and b1, b2) adds a chat node at t=4000
    // so Device B has a NEWER conversation.updatedAt (4000 > 3000)!
    clock = 4000;
    const deviceBStaleNotes: Conversation = {
      ...convWithNotes,
      updatedAt: 4000,
      nodes: {
        ...convWithNotes.nodes,
        n3: makeNode({ id: 'n3', parentId: 'n2', role: 'user', content: 'Follow-up', createdAt: 4000 }),
      },
    };

    const syncRes = await syncConversations(
      db,
      userId,
      { conversations: [deviceBStaleNotes] },
      now
    );
    const merged = syncRes.conversations[0];
    assert.ok(merged.nodes.n3, 'New chat node from Device B should be kept');
    assert.deepEqual(
      merged.notes?.highlights.map((h) => h.id),
      ['h2'],
      'Deleted highlight h1 must not resurrect'
    );
    assert.deepEqual(
      merged.notes?.blocks.map((b) => b.id),
      ['b3'],
      'Deleted blocks b1 and b2 must not resurrect'
    );

    // Also test direct mergeConversations rule when newer.updatedAt > older.updatedAt omits a highlight/block
    const directMerged = mergeConversations(deviceADeleted, convWithNotes);
    assert.deepEqual(
      directMerged.notes?.highlights.map((h) => h.id),
      ['h2']
    );
    assert.deepEqual(
      directMerged.notes?.blocks.map((b) => b.id),
      ['b3']
    );

    // If a highlight is genuinely re-edited AFTER deletion timestamp (h.updatedAt > deletedAt), it survives
    clock = 6000;
    const reEditedHighlight = {
      ...convWithNotes.notes!.highlights[0],
      note: 'Updated after deletion',
      updatedAt: 6000,
    };
    const deviceBEdited: Conversation = {
      ...merged,
      updatedAt: 6000,
      notes: {
        docTitle: 'My Notes',
        highlights: [...(merged.notes?.highlights ?? []), reEditedHighlight],
        blocks: [...(merged.notes?.blocks ?? [])],
      },
    };
    const syncRes2 = await syncConversations(db, userId, { conversations: [deviceBEdited] }, now);
    assert.deepEqual(
      syncRes2.conversations[0].notes?.highlights.map((h) => h.id).sort(),
      ['h1', 'h2']
    );
  });

  it('imports conversations idempotently and skips tombstoned ones', async () => {
    const db = await createTestDb();
    const userId = 'user-import';
    const now = () => 7000;

    await deleteConversation(db, userId, 'c-tomb', 5000);

    const c1 = makeConversation({ id: 'c1', updatedAt: 2000 });
    const cTomb = makeConversation({ id: 'c-tomb', updatedAt: 4000 });

    const first = await importConversations(
      db,
      userId,
      { conversations: [c1, cTomb] },
      now
    );
    assert.equal(first.imported, 1);
    assert.equal(first.merged, 0);
    assert.equal(first.skipped, 1);
    assert.equal(first.total, 2);

    // Second identical import should be a no-op (all skipped)
    const second = await importConversations(
      db,
      userId,
      { conversations: [c1, cTomb] },
      now
    );
    assert.equal(second.imported, 0);
    assert.equal(second.merged, 0);
    assert.equal(second.skipped, 2);

    // Import with an extra node in c1 should merge
    const c1Updated: Conversation = {
      ...c1,
      updatedAt: 3000,
      nodes: {
        ...c1.nodes,
        n3: makeNode({ id: 'n3', parentId: 'n2', content: 'Imported extra node', createdAt: 3000 }),
      },
    };
    const third = await importConversations(db, userId, { conversations: [c1Updated] }, now);
    assert.equal(third.imported, 0);
    assert.equal(third.merged, 1);
    assert.equal(third.skipped, 0);

    const loaded = await getConversation(db, userId, 'c1');
    assert.ok(loaded?.nodes.n3);
  });

  it('searches nodes via FTS5, falls back to LIKE for special chars, and enforces user isolation', async () => {
    const db = await createTestDb();
    await upsertConversation(
      db,
      'user-a',
      makeConversation({
        id: 'conv-a',
        title: 'Compilers & Languages',
        nodes: {
          n1: makeNode({
            id: 'n1',
            role: 'user',
            content: 'How does C++ template instantiation work?',
            branchLabel: 'Templates',
            createdAt: 1000,
          }),
          n2: makeNode({
            id: 'n2',
            parentId: 'n1',
            role: 'model',
            content: 'Quantum entanglement enables teleportation protocols.',
            sourceQuote: 'quantum protocol',
            createdAt: 2000,
          }),
        },
      })
    );

    await upsertConversation(
      db,
      'user-b',
      makeConversation({
        id: 'conv-b',
        title: 'Secret User B',
        nodes: {
          nb1: makeNode({
            id: 'nb1',
            role: 'user',
            content: 'Quantum secret belonging to user B',
            createdAt: 3000,
          }),
        },
      })
    );

    // Empty query returns []
    assert.deepEqual(await searchNodes(db, 'user-a', '   '), []);

    // FTS5 match + user isolation
    const ftsHits = await searchNodes(db, 'user-a', 'quantum');
    assert.equal(ftsHits.length, 1);
    assert.equal(ftsHits[0].conversationId, 'conv-a');
    assert.equal(ftsHits[0].nodeId, 'n2');
    assert.equal(ftsHits[0].conversationTitle, 'Compilers & Languages');
    assert.ok(ftsHits[0].snippet.includes('<mark>'));

    // FTS5 match on branchLabel
    const labelHits = await searchNodes(db, 'user-a', 'Templates');
    assert.equal(labelHits.length, 1);
    assert.equal(labelHits[0].nodeId, 'n1');
    assert.equal(labelHits[0].branchLabel, 'Templates');

    // Special characters trigger LIKE fallback cleanly
    const specialHits = await searchNodes(db, 'user-a', 'C++');
    assert.equal(specialHits.length, 1);
    assert.equal(specialHits[0].nodeId, 'n1');
    assert.ok(specialHits[0].snippet.includes('C++'));

    // Deleting conversation removes FTS hits via triggers
    await deleteConversation(db, 'user-a', 'conv-a');
    assert.deepEqual(await searchNodes(db, 'user-a', 'quantum'), []);
  });

  it('reads and writes user preferences', async () => {
    const db = await createTestDb();
    const initial = await getUserPrefs(db, 'user-1');
    assert.deepEqual(initial, { prefs: {}, updatedAt: 0 });

    const saved = await putUserPrefs(
      db,
      'user-1',
      { theme: 'dark', layout: 'columns' },
      () => 12345
    );
    assert.deepEqual(saved, {
      prefs: { theme: 'dark', layout: 'columns' },
      updatedAt: 12345,
    });

    const loaded = await getUserPrefs(db, 'user-1');
    assert.deepEqual(loaded, saved);
    assert.deepEqual(await getUserPrefs(db, 'user-2'), { prefs: {}, updatedAt: 0 });
  });

  it('inserts, looks up by sha256, and retrieves media records', async () => {
    const db = await createTestDb();
    const record = {
      id: 'media-1',
      userId: 'user-1',
      r2Key: 'user-1/media-1.png',
      sha256: 'abc123deadbeef',
      mimeType: 'image/png',
      size: 2048,
      filename: 'screenshot.png',
      sourceUrl: 'https://example.com/img.png',
      createdAt: 9999,
    };

    await insertMediaRecord(db, record);

    const byId = await getMediaRecord(db, 'media-1');
    assert.deepEqual(byId, record);
    assert.equal(await getMediaRecord(db, 'missing'), null);

    const bySha = await findMediaBySha256(db, 'user-1', 'abc123deadbeef');
    assert.deepEqual(bySha, record);

    // User isolation on findMediaBySha256
    assert.equal(await findMediaBySha256(db, 'user-2', 'abc123deadbeef'), null);
  });
});

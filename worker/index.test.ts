import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { beforeEach, describe, it } from 'node:test';
import type { Conversation } from '../src/types/chat';
import type {
  D1Database,
  D1ExecResult,
  D1PreparedStatement,
  D1Result,
  Env,
  Fetcher,
  R2Bucket,
  R2HTTPMetadata,
  R2Object,
  R2ObjectBody,
  R2PutOptions,
} from './env';
import worker from './index';

const MIGRATION_SQL = fs.readFileSync(
  path.resolve(process.cwd(), 'migrations/0001_init.sql'),
  'utf8'
);

function normalizeParam(value: unknown): SQLInputValue {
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
  private readonly db: DatabaseSync;
  private readonly sql: string;
  private readonly params: SQLInputValue[];

  constructor(db: DatabaseSync, sql: string, params: SQLInputValue[] = []) {
    this.db = db;
    this.sql = sql;
    this.params = params;
  }

  bind(...values: unknown[]): D1PreparedStatement {
    return new SqliteD1PreparedStatement(this.db, this.sql, values.map(normalizeParam));
  }

  async first<T = Record<string, unknown>>(colName?: string): Promise<T | null> {
    const stmt = this.db.prepare(this.sql);
    const row = stmt.get(...this.params) as Record<string, unknown> | undefined;
    if (!row) return null;
    if (colName !== undefined) {
      return (row[colName] as T) ?? null;
    }
    return { ...row } as T;
  }

  async run<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    const isReader = /^\s*(SELECT|WITH|PRAGMA)\b/i.test(this.sql) || /\bRETURNING\b/i.test(this.sql);
    const stmt = this.db.prepare(this.sql);
    if (isReader) {
      const rows = stmt.all(...this.params).map((r) => ({ ...(r as Record<string, unknown>) }) as T);
      return {
        results: rows,
        success: true,
        meta: { changes: 0, rows_read: rows.length },
      };
    }
    const info = stmt.run(...this.params);
    return {
      results: [],
      success: true,
      meta: {
        changes: Number(info.changes),
        last_row_id: Number(info.lastInsertRowid),
        rows_written: Number(info.changes),
      },
    };
  }

  async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    const stmt = this.db.prepare(this.sql);
    const rows = stmt.all(...this.params).map((r) => ({ ...(r as Record<string, unknown>) }) as T);
    return {
      results: rows,
      success: true,
      meta: { changes: 0, rows_read: rows.length },
    };
  }

  async raw<T = unknown[]>(options?: { columnNames?: boolean }): Promise<T[]> {
    const stmt = this.db.prepare(this.sql);
    const rows = stmt.all(...this.params) as Record<string, unknown>[];
    if (rows.length === 0) return [];
    const cols = Object.keys(rows[0]);
    const values = rows.map((row) => cols.map((c) => row[c])) as unknown as T[];
    if (options?.columnNames) {
      return [cols as unknown as T, ...values];
    }
    return values;
  }
}

class SqliteD1Database implements D1Database {
  private readonly db: DatabaseSync;

  constructor(migrationSql: string) {
    this.db = new DatabaseSync(':memory:');
    this.db.exec(migrationSql);
  }

  prepare(query: string): D1PreparedStatement {
    return new SqliteD1PreparedStatement(this.db, query);
  }

  async batch<T = Record<string, unknown>>(
    statements: D1PreparedStatement[]
  ): Promise<D1Result<T>[]> {
    const results: D1Result<T>[] = [];
    this.db.exec('BEGIN');
    try {
      for (const stmt of statements) {
        results.push(await stmt.run<T>());
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
    return results;
  }

  async exec(query: string): Promise<D1ExecResult> {
    const started = Date.now();
    this.db.exec(query);
    return { count: 1, duration: Date.now() - started };
  }
}

interface StoredR2Entry {
  bytes: Uint8Array;
  httpMetadata?: R2HTTPMetadata;
  customMetadata?: Record<string, string>;
  etag: string;
  uploaded: Date;
}

class MemoryR2Bucket implements R2Bucket {
  readonly store = new Map<string, StoredR2Entry>();

  private toObject(key: string, entry: StoredR2Entry): R2Object {
    return {
      key,
      version: 'v1',
      size: entry.bytes.byteLength,
      etag: entry.etag,
      httpEtag: `"${entry.etag}"`,
      uploaded: entry.uploaded,
      httpMetadata: entry.httpMetadata,
      customMetadata: entry.customMetadata,
    };
  }

  async get(key: string): Promise<R2ObjectBody | null> {
    const entry = this.store.get(key);
    if (!entry) return null;
    const base = this.toObject(key, entry);
    const bytesCopy = new Uint8Array(entry.bytes);
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytesCopy);
        controller.close();
      },
    });
    return {
      ...base,
      body: stream,
      bodyUsed: false,
      async arrayBuffer() {
        return bytesCopy.buffer.slice(
          bytesCopy.byteOffset,
          bytesCopy.byteOffset + bytesCopy.byteLength
        );
      },
      async text() {
        return new TextDecoder().decode(bytesCopy);
      },
      async json<T = unknown>() {
        return JSON.parse(new TextDecoder().decode(bytesCopy)) as T;
      },
      async blob() {
        return new Blob([bytesCopy], {
          type: entry.httpMetadata?.contentType ?? 'application/octet-stream',
        });
      },
    };
  }

  async head(key: string): Promise<R2Object | null> {
    const entry = this.store.get(key);
    return entry ? this.toObject(key, entry) : null;
  }

  async put(
    key: string,
    value: ReadableStream<Uint8Array> | ArrayBuffer | ArrayBufferView | string | null | Blob,
    options?: R2PutOptions
  ): Promise<R2Object | null> {
    let bytes: Uint8Array;
    if (value === null) {
      bytes = new Uint8Array(0);
    } else if (typeof value === 'string') {
      bytes = new TextEncoder().encode(value);
    } else if (value instanceof ArrayBuffer) {
      bytes = new Uint8Array(value);
    } else if (ArrayBuffer.isView(value)) {
      bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    } else if (value instanceof Blob) {
      bytes = new Uint8Array(await value.arrayBuffer());
    } else {
      bytes = new Uint8Array(await new Response(value).arrayBuffer());
    }

    let httpMetadata: R2HTTPMetadata | undefined;
    if (options?.httpMetadata instanceof Headers) {
      httpMetadata = {
        contentType: options.httpMetadata.get('Content-Type') ?? undefined,
      };
    } else {
      httpMetadata = options?.httpMetadata;
    }

    const entry: StoredR2Entry = {
      bytes: new Uint8Array(bytes),
      httpMetadata,
      customMetadata: options?.customMetadata,
      etag: `etag-${key.slice(-8)}`,
      uploaded: new Date(),
    };
    this.store.set(key, entry);
    return this.toObject(key, entry);
  }

  async delete(keys: string | string[]): Promise<void> {
    const list = Array.isArray(keys) ? keys : [keys];
    for (const k of list) {
      this.store.delete(k);
    }
  }
}

function makeAssetsMock(files: Record<string, { body: string; contentType: string }>): Fetcher {
  return {
    async fetch(input: RequestInfo | URL): Promise<Response> {
      const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const pathname = new URL(urlStr).pathname;
      const entry = files[pathname];
      if (!entry) {
        return new Response('Not Found', { status: 404 });
      }
      return new Response(entry.body, {
        status: 200,
        headers: { 'Content-Type': entry.contentType },
      });
    },
  };
}

function makeSampleConversation(overrides: Partial<Conversation> = {}): Conversation {
  const now = 1_700_000_000_000;
  return {
    id: overrides.id ?? 'conv-1',
    title: overrides.title ?? 'Quantum Branching',
    createdAt: overrides.createdAt ?? now,
    updatedAt: overrides.updatedAt ?? now,
    rootIds: overrides.rootIds ?? ['node-1'],
    activeNodeId: overrides.activeNodeId ?? 'node-2',
    model: overrides.model ?? 'gemini-3.1-flash-lite',
    nodes: overrides.nodes ?? {
      'node-1': {
        id: 'node-1',
        parentId: null,
        role: 'user',
        content: 'Explain entanglement simply',
        createdAt: now,
      },
      'node-2': {
        id: 'node-2',
        parentId: 'node-1',
        role: 'model',
        content: 'Quantum entanglement links particles across distance.',
        createdAt: now + 1000,
        branchLabel: 'Physics Basics',
      },
    },
    ...overrides,
  };
}

describe('Worker API integration', () => {
  let db: SqliteD1Database;
  let r2: MemoryR2Bucket;
  let baseEnv: Env;

  beforeEach(() => {
    db = new SqliteD1Database(MIGRATION_SQL);
    r2 = new MemoryR2Bucket();
    baseEnv = {
      DB: db,
      MEDIA_BUCKET: r2,
      ASSETS: makeAssetsMock({
        '/index.html': { body: '<html><body>Folio SPA</body></html>', contentType: 'text/html' },
        '/assets/app.js': { body: 'console.log("ok")', contentType: 'application/javascript' },
      }),
    };
  });

  it('serves GET /api/health publicly even when FOLIO_API_TOKEN is set', async () => {
    const env: Env = { ...baseEnv, FOLIO_API_TOKEN: 'secret-token' };
    const res = await worker.fetch(new Request('https://folio.test/api/health'), env);
    assert.equal(res.status, 200);
    const body = (await res.json()) as Record<string, unknown>;
    assert.equal(body.ok, true);
    assert.equal(body.storage, 'd1+r2');
    assert.equal(body.defaultModel, 'gemini-3.1-flash-lite');
    assert.equal(body.defaultThinkingLevel, 'MINIMAL');
    assert.deepEqual(body.models, ['gemini-4-hydrogen', 'gemini-3.1-flash-lite']);
  });

  it('supports dev, Bearer token, and Cloudflare Access auth modes', async () => {
    // 1. Dev mode (no FOLIO_API_TOKEN)
    const devRes = await worker.fetch(new Request('https://folio.test/api/me'), baseEnv);
    assert.equal(devRes.status, 200);
    const devBody = (await devRes.json()) as Record<string, unknown>;
    assert.equal(devBody.userId, 'default');
    assert.equal(devBody.mode, 'dev');

    // 2. Token mode: missing / wrong token -> 401
    const tokenEnv: Env = { ...baseEnv, FOLIO_API_TOKEN: 'super-secret-123' };
    const missingRes = await worker.fetch(new Request('https://folio.test/api/me'), tokenEnv);
    assert.equal(missingRes.status, 401);

    const wrongRes = await worker.fetch(
      new Request('https://folio.test/api/me', {
        headers: { Authorization: 'Bearer wrong-token' },
      }),
      tokenEnv
    );
    assert.equal(wrongRes.status, 401);

    // Valid Bearer token -> 200
    const validTokenRes = await worker.fetch(
      new Request('https://folio.test/api/me', {
        headers: { Authorization: 'Bearer super-secret-123' },
      }),
      tokenEnv
    );
    assert.equal(validTokenRes.status, 200);
    const tokenBody = (await validTokenRes.json()) as Record<string, unknown>;
    assert.equal(tokenBody.userId, 'default');
    assert.equal(tokenBody.mode, 'token');

    // 3. Cloudflare Access header takes precedence over token
    const accessRes = await worker.fetch(
      new Request('https://folio.test/api/me', {
        headers: {
          'Cf-Access-Authenticated-User-Email': 'Alice.User@Example.COM',
        },
      }),
      tokenEnv
    );
    assert.equal(accessRes.status, 200);
    const accessBody = (await accessRes.json()) as Record<string, unknown>;
    assert.equal(accessBody.userId, 'alice.user@example.com');
    assert.equal(accessBody.email, 'alice.user@example.com');
    assert.equal(accessBody.mode, 'access');
  });

  it('handles CORS preflight and allowed origins including chrome-extension://', async () => {
    const extOrigin = 'chrome-extension://abcdefghijklmnop';
    const preflight = await worker.fetch(
      new Request('https://folio.test/api/sync', {
        method: 'OPTIONS',
        headers: { Origin: extOrigin },
      }),
      baseEnv
    );
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), extOrigin);
    assert.match(preflight.headers.get('Access-Control-Allow-Methods') ?? '', /PUT/);
    assert.match(
      preflight.headers.get('Access-Control-Allow-Headers') ?? '',
      /Cf-Access-Authenticated-User-Email/
    );

    // Wildcard in ALLOWED_ORIGINS
    const envWithOrigins: Env = {
      ...baseEnv,
      ALLOWED_ORIGINS: 'https://*.folio.app, https://custom.example.com',
    };
    const allowedCustom = await worker.fetch(
      new Request('https://folio.test/api/health', {
        headers: { Origin: 'https://preview.folio.app' },
      }),
      envWithOrigins
    );
    assert.equal(
      allowedCustom.headers.get('Access-Control-Allow-Origin'),
      'https://preview.folio.app'
    );

    const disallowed = await worker.fetch(
      new Request('https://folio.test/api/health', {
        headers: { Origin: 'https://evil.example.net' },
      }),
      envWithOrigins
    );
    assert.equal(disallowed.headers.get('Access-Control-Allow-Origin'), null);
  });

  it('supports conversation CRUD, sync, import, and full-text search', async () => {
    const conv1 = makeSampleConversation({ id: 'conv-1', updatedAt: 1_700_000_010_000 });

    // PUT /api/conversations/:id
    const putRes = await worker.fetch(
      new Request('https://folio.test/api/conversations/conv-1', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(conv1),
      }),
      baseEnv
    );
    assert.equal(putRes.status, 200);
    const putBody = (await putRes.json()) as Conversation;
    assert.equal(putBody.id, 'conv-1');

    // GET /api/conversations
    const listRes = await worker.fetch(new Request('https://folio.test/api/conversations'), baseEnv);
    assert.equal(listRes.status, 200);
    const listBody = (await listRes.json()) as {
      conversations: Conversation[];
      tombstones: Record<string, number>;
    };
    assert.equal(listBody.conversations.length, 1);
    assert.equal(listBody.conversations[0].title, 'Quantum Branching');

    // GET /api/search?q=...
    const searchRes = await worker.fetch(
      new Request('https://folio.test/api/search?q=entanglement'),
      baseEnv
    );
    assert.equal(searchRes.status, 200);
    const searchBody = (await searchRes.json()) as { hits: Array<{ conversationId: string }> };
    assert.ok(searchBody.hits.length >= 1);
    assert.equal(searchBody.hits[0].conversationId, 'conv-1');

    // POST /api/sync
    const conv2 = makeSampleConversation({
      id: 'conv-2',
      title: 'Synced Topic',
      updatedAt: 1_700_000_020_000,
    });
    const syncRes = await worker.fetch(
      new Request('https://folio.test/api/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ conversations: [conv2], tombstones: {} }),
      }),
      baseEnv
    );
    assert.equal(syncRes.status, 200);
    const syncBody = (await syncRes.json()) as {
      conversations: Conversation[];
      uploaded: number;
      downloaded: number;
    };
    assert.equal(syncBody.uploaded, 1);
    assert.equal(syncBody.downloaded, 1);
    assert.equal(syncBody.conversations.length, 2);

    // POST /api/import
    const conv3 = makeSampleConversation({
      id: 'conv-3',
      title: 'Imported Topic',
      updatedAt: 1_700_000_030_000,
    });
    const importRes = await worker.fetch(
      new Request('https://folio.test/api/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ conversations: [conv3] }),
      }),
      baseEnv
    );
    assert.equal(importRes.status, 200);
    const importBody = (await importRes.json()) as { imported: number; total: number };
    assert.equal(importBody.imported, 1);
    assert.equal(importBody.total, 1);

    const afterImportList = await worker.fetch(
      new Request('https://folio.test/api/conversations'),
      baseEnv
    );
    const afterImportBody = (await afterImportList.json()) as { conversations: Conversation[] };
    assert.equal(afterImportBody.conversations.length, 3);

    // DELETE /api/conversations/:id
    const delRes = await worker.fetch(
      new Request('https://folio.test/api/conversations/conv-1', { method: 'DELETE' }),
      baseEnv
    );
    assert.equal(delRes.status, 200);
    const delBody = (await delRes.json()) as { deleted: boolean };
    assert.equal(delBody.deleted, true);

    const getDeletedRes = await worker.fetch(
      new Request('https://folio.test/api/conversations/conv-1'),
      baseEnv
    );
    assert.equal(getDeletedRes.status, 404);
  });

  it('persists and retrieves user prefs via GET/PUT /api/prefs', async () => {
    const emptyRes = await worker.fetch(new Request('https://folio.test/api/prefs'), baseEnv);
    assert.equal(emptyRes.status, 200);
    const emptyBody = (await emptyRes.json()) as { prefs: Record<string, unknown> };
    assert.deepEqual(emptyBody.prefs, {});

    const putRes = await worker.fetch(
      new Request('https://folio.test/api/prefs', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prefs: { theme: 'dark', fontSize: 15 } }),
      }),
      baseEnv
    );
    assert.equal(putRes.status, 200);
    const putBody = (await putRes.json()) as {
      prefs: Record<string, unknown>;
      updatedAt: number;
    };
    assert.deepEqual(putBody.prefs, { theme: 'dark', fontSize: 15 });
    assert.ok(putBody.updatedAt > 0);

    const getRes = await worker.fetch(new Request('https://folio.test/api/prefs'), baseEnv);
    assert.equal(getRes.status, 200);
    const getBody = (await getRes.json()) as { prefs: Record<string, unknown> };
    assert.deepEqual(getBody.prefs, { theme: 'dark', fontSize: 15 });
  });

  it('handles R2 media upload, SHA-256 deduplication, 20MB limit, and user isolation', async () => {
    const sampleBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4]);
    const base64 = Buffer.from(sampleBytes).toString('base64');
    const dataUrl = `data:image/png;base64,${base64}`;

    // First upload -> 201
    const upload1 = await worker.fetch(
      new Request('https://folio.test/api/media', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Cf-Access-Authenticated-User-Email': 'alice@example.com',
        },
        body: JSON.stringify({ dataUrl, filename: 'test.png' }),
      }),
      baseEnv
    );
    assert.equal(upload1.status, 201);
    const media1 = (await upload1.json()) as {
      id: string;
      key: string;
      url: string;
      mimeType: string;
      size: number;
      sha256: string;
    };
    assert.equal(media1.url, `/api/media/${media1.id}`);
    assert.equal(media1.mimeType, 'image/png');
    assert.equal(media1.size, sampleBytes.byteLength);
    assert.match(media1.key, /^users\/alice@example\.com\/[a-f0-9]{64}$/);

    // Duplicate upload by same user -> 200 deduplicated
    const upload2 = await worker.fetch(
      new Request('https://folio.test/api/media', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Cf-Access-Authenticated-User-Email': 'alice@example.com',
        },
        body: JSON.stringify({ dataUrl }),
      }),
      baseEnv
    );
    assert.equal(upload2.status, 200);
    const media2 = (await upload2.json()) as { id: string; sha256: string };
    assert.equal(media2.id, media1.id);
    assert.equal(media2.sha256, media1.sha256);

    // Fetch media as owner -> 200 stream
    const getOwner = await worker.fetch(
      new Request(`https://folio.test/api/media/${media1.id}`, {
        headers: { 'Cf-Access-Authenticated-User-Email': 'alice@example.com' },
      }),
      baseEnv
    );
    assert.equal(getOwner.status, 200);
    assert.equal(getOwner.headers.get('Content-Type'), 'image/png');
    assert.equal(
      getOwner.headers.get('Cache-Control'),
      'private, max-age=31536000, immutable'
    );
    const downloaded = new Uint8Array(await getOwner.arrayBuffer());
    assert.deepEqual(downloaded, sampleBytes);

    // Fetch media as different user -> 404
    const getOther = await worker.fetch(
      new Request(`https://folio.test/api/media/${media1.id}`, {
        headers: { 'Cf-Access-Authenticated-User-Email': 'bob@example.com' },
      }),
      baseEnv
    );
    assert.equal(getOther.status, 404);

    // Oversized (> 20 MB) upload -> 413
    const oversizedBase64 = 'A'.repeat(28_000_000);
    const oversizedRes = await worker.fetch(
      new Request('https://folio.test/api/media', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Cf-Access-Authenticated-User-Email': 'alice@example.com',
        },
        body: JSON.stringify({ dataUrl: `data:application/octet-stream;base64,${oversizedBase64}` }),
      }),
      baseEnv
    );
    assert.equal(oversizedRes.status, 413);
  });

  it('returns 404 JSON for unknown /api/* routes and SPA fallback for non-API routes', async () => {
    const unknownApi = await worker.fetch(new Request('https://folio.test/api/nope'), baseEnv);
    assert.equal(unknownApi.status, 404);
    assert.match(unknownApi.headers.get('Content-Type') ?? '', /application\/json/);
    const errBody = (await unknownApi.json()) as { error: string };
    assert.equal(errBody.error, 'API endpoint not found');

    // Direct asset hit
    const jsRes = await worker.fetch(new Request('https://folio.test/assets/app.js'), baseEnv);
    assert.equal(jsRes.status, 200);
    assert.equal(await jsRes.text(), 'console.log("ok")');

    // Missing file with extension -> 404
    const missingImg = await worker.fetch(new Request('https://folio.test/missing.png'), baseEnv);
    assert.equal(missingImg.status, 404);

    // SPA route without extension -> falls back to /index.html
    const spaRoute = await worker.fetch(new Request('https://folio.test/chat/abc123'), baseEnv);
    assert.equal(spaRoute.status, 200);
    assert.equal(await spaRoute.text(), '<html><body>Folio SPA</body></html>');

    // Without ASSETS binding -> 404
    const noAssetsEnv: Env = { DB: db, MEDIA_BUCKET: r2 };
    const noAssetsRes = await worker.fetch(new Request('https://folio.test/chat/abc123'), noAssetsEnv);
    assert.equal(noAssetsRes.status, 404);
  });
});

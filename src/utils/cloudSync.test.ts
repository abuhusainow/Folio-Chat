import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Conversation } from '../types/chat';
import type { CloudSyncConfig } from '../types/sync';
import {
  DEFAULT_MEDIA_OFFLOAD_THRESHOLD_BYTES,
  offloadConversationAttachments,
  resolveCloudMediaUrl,
  uploadMediaToCloud,
} from './cloudMedia';
import {
  CloudApiError,
  CloudAuthError,
  buildCloudApiUrl,
  checkCloudHealth,
  fetchCloudPrefs,
  importToCloud,
  normalizeApiBaseUrl,
  saveCloudPrefs,
  searchCloudNodes,
  syncWithCloud,
} from './cloudSync';

interface RecordedRequest {
  url: string;
  method: string;
  headers: Headers;
  body: string | undefined;
}

function jsonResponse(body: unknown, status = 200, extraHeaders?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      ...extraHeaders,
    },
  });
}

function makeConversation(overrides: Partial<Conversation> = {}): Conversation {
  return {
    id: 'conv-1',
    title: 'Test Conversation',
    createdAt: 1000,
    updatedAt: 2000,
    rootIds: ['node-1'],
    activeNodeId: 'node-1',
    model: 'gemini-3.1-flash-lite',
    nodes: {
      'node-1': {
        id: 'node-1',
        parentId: null,
        role: 'user',
        content: 'Hello cloud',
        createdAt: 1000,
      },
    },
    ...overrides,
  };
}

describe('normalizeApiBaseUrl & buildCloudApiUrl', () => {
  it('trims whitespace and strips trailing slashes', () => {
    assert.equal(normalizeApiBaseUrl(''), '');
    assert.equal(normalizeApiBaseUrl('   '), '');
    assert.equal(normalizeApiBaseUrl('/'), '');
    assert.equal(normalizeApiBaseUrl('///'), '');
    assert.equal(normalizeApiBaseUrl('  https://folio.workers.dev///  '), 'https://folio.workers.dev');
    assert.equal(normalizeApiBaseUrl('https://folio.workers.dev/'), 'https://folio.workers.dev');
  });

  it('builds relative and absolute API URLs cleanly', () => {
    assert.equal(
      buildCloudApiUrl({ apiBaseUrl: '', enabled: true }, '/api/health'),
      '/api/health'
    );
    assert.equal(
      buildCloudApiUrl({ apiBaseUrl: '/', enabled: true }, 'api/health'),
      '/api/health'
    );
    assert.equal(
      buildCloudApiUrl({ apiBaseUrl: 'https://folio.workers.dev/', enabled: true }, 'api/sync'),
      'https://folio.workers.dev/api/sync'
    );
  });
});

describe('checkCloudHealth', () => {
  it('verifies /api/health and /api/me with Bearer token', async () => {
    const requests: RecordedRequest[] = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const headers = new Headers(init?.headers);
      requests.push({
        url,
        method: init?.method ?? 'GET',
        headers,
        body: typeof init?.body === 'string' ? init.body : undefined,
      });

      if (url.endsWith('/api/health')) {
        return jsonResponse({ ok: true, status: 'ok', db: 'ready', r2: 'ready', timestamp: 1700000000 });
      }
      if (url.endsWith('/api/me')) {
        return jsonResponse({
          authenticated: true,
          authMethod: 'bearer',
          userEmail: 'alice@example.com',
        });
      }
      return jsonResponse({ error: 'Not found' }, 404);
    };

    const config: CloudSyncConfig = {
      apiBaseUrl: 'https://folio.workers.dev/',
      apiToken: '  secret-token-123  ',
      enabled: true,
    };

    const result = await checkCloudHealth(config, fetchImpl);
    assert.deepEqual(result, {
      ok: true,
      status: 'ok',
      db: 'ready',
      r2: 'ready',
      authenticated: true,
      authMethod: 'bearer',
      userEmail: 'alice@example.com',
      timestamp: 1700000000,
    });
    assert.equal(requests.length, 2);
    assert.equal(requests[0].url, 'https://folio.workers.dev/api/health');
    assert.equal(requests[1].url, 'https://folio.workers.dev/api/me');
    assert.equal(requests[0].headers.get('Authorization'), 'Bearer secret-token-123');
    assert.equal(requests[1].headers.get('Authorization'), 'Bearer secret-token-123');
    assert.equal(requests[0].headers.get('Accept'), 'application/json');
  });

  it('throws CloudAuthError on 401 from /api/me', async () => {
    const fetchImpl: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/api/health')) {
        return jsonResponse({ ok: true, status: 'ok' });
      }
      return jsonResponse({ error: 'Invalid bearer token' }, 401);
    };

    await assert.rejects(
      () => checkCloudHealth({ apiBaseUrl: 'https://folio.workers.dev', enabled: true }, fetchImpl),
      (err: unknown) => {
        assert.ok(err instanceof CloudAuthError);
        assert.equal(err.status, 401);
        assert.match(err.message, /Invalid bearer token/);
        return true;
      }
    );
  });
});

describe('syncWithCloud', () => {
  it('syncs conversations, tombstones, and prefs (nested stats)', async () => {
    const requests: RecordedRequest[] = [];
    const localConv = makeConversation({ id: 'conv-local' });
    const remoteConv = makeConversation({ id: 'conv-remote', title: 'Remote' });

    const fetchImpl: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      requests.push({
        url,
        method: init?.method ?? 'GET',
        headers: new Headers(init?.headers),
        body: typeof init?.body === 'string' ? init.body : undefined,
      });
      return jsonResponse({
        conversations: [localConv, remoteConv],
        tombstones: { 'conv-deleted': 12345 },
        prefs: { theme: 'dark' },
        stats: { uploaded: 1, downloaded: 1, deleted: 1, syncedAt: 99999 },
      });
    };

    const result = await syncWithCloud({
      config: { apiBaseUrl: '', apiToken: 'tok', enabled: true },
      localConversations: [localConv],
      localTombstones: { 'conv-deleted': 12345 },
      prefs: { theme: 'dark' },
      fetchImpl,
    });

    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, '/api/sync');
    assert.equal(requests[0].method, 'POST');
    assert.equal(requests[0].headers.get('Content-Type'), 'application/json');
    assert.equal(requests[0].headers.get('Authorization'), 'Bearer tok');
    assert.deepEqual(JSON.parse(requests[0].body!), {
      conversations: [localConv],
      tombstones: { 'conv-deleted': 12345 },
      prefs: { theme: 'dark' },
    });

    assert.equal(result.conversations.length, 2);
    assert.deepEqual(result.tombstones, { 'conv-deleted': 12345 });
    assert.deepEqual(result.prefs, { theme: 'dark' });
    assert.deepEqual(result.stats, {
      uploaded: 1,
      downloaded: 1,
      deleted: 1,
      syncedAt: 99999,
    });
    assert.equal(result.syncedAt, 99999);
  });

  it('supports flat stats response shape', async () => {
    const fetchImpl: typeof fetch = async () =>
      jsonResponse({
        conversations: [],
        tombstones: {},
        prefs: {},
        uploaded: 2,
        downloaded: 3,
        deleted: 0,
        syncedAt: 55555,
      });

    const result = await syncWithCloud({
      config: { apiBaseUrl: '', enabled: true },
      localConversations: [],
      fetchImpl,
    });

    assert.deepEqual(result.stats, {
      uploaded: 2,
      downloaded: 3,
      deleted: 0,
      syncedAt: 55555,
    });
    assert.equal(result.syncedAt, 55555);
  });

  it('retries transient 503 responses and succeeds on attempt 2', async () => {
    let attempts = 0;
    const fetchImpl: typeof fetch = async () => {
      attempts += 1;
      if (attempts === 1) {
        return jsonResponse({ error: 'Temporarily unavailable' }, 503, { 'Retry-After': '0' });
      }
      return jsonResponse({
        conversations: [],
        tombstones: {},
        prefs: {},
        stats: { uploaded: 0, downloaded: 0, deleted: 0, syncedAt: 77777 },
      });
    };

    const result = await syncWithCloud({
      config: { apiBaseUrl: 'https://folio.workers.dev', enabled: true },
      localConversations: [],
      fetchImpl,
    });

    assert.equal(attempts, 2);
    assert.equal(result.syncedAt, 77777);
  });

  it('throws CloudAuthError on 401 and 403 without retrying', async () => {
    for (const status of [401, 403]) {
      let attempts = 0;
      const fetchImpl: typeof fetch = async () => {
        attempts += 1;
        return jsonResponse({ message: `Auth error ${status}` }, status);
      };

      await assert.rejects(
        () =>
          syncWithCloud({
            config: { apiBaseUrl: 'https://folio.workers.dev', enabled: true },
            localConversations: [],
            fetchImpl,
          }),
        (err: unknown) => {
          assert.ok(err instanceof CloudAuthError);
          assert.equal(err.status, status);
          return true;
        }
      );
      assert.equal(attempts, 1);
    }
  });

  it('throws CloudApiError on invalid JSON or 400 error', async () => {
    const badJsonFetch: typeof fetch = async () => new Response('not-json', { status: 200 });
    await assert.rejects(
      () =>
        syncWithCloud({
          config: { apiBaseUrl: '', enabled: true },
          localConversations: [],
          fetchImpl: badJsonFetch,
        }),
      (err: unknown) => err instanceof CloudApiError && err.status === 200
    );

    const badReqFetch: typeof fetch = async () =>
      jsonResponse({ error: 'Bad payload', details: 'missing field' }, 400);
    await assert.rejects(
      () =>
        syncWithCloud({
          config: { apiBaseUrl: '', enabled: true },
          localConversations: [],
          fetchImpl: badReqFetch,
        }),
      (err: unknown) =>
        err instanceof CloudApiError && err.status === 400 && err.details === 'missing field'
    );
  });
});

describe('importToCloud', () => {
  it('posts conversations, tombstones, and prefs to /api/import', async () => {
    const conv = makeConversation();
    let capturedBody = '';
    const fetchImpl: typeof fetch = async (input, init) => {
      assert.equal(typeof input === 'string' ? input : input.toString(), 'https://folio.workers.dev/api/import');
      assert.equal(init?.method, 'POST');
      capturedBody = String(init?.body ?? '');
      return jsonResponse({
        imported: 1,
        skipped: 0,
        tombstonesApplied: 2,
        syncedAt: 88888,
      });
    };

    const result = await importToCloud({
      config: { apiBaseUrl: 'https://folio.workers.dev/', enabled: true },
      conversations: [conv],
      tombstones: { old1: 100, old2: 200 },
      prefs: { view: 'graph' },
      fetchImpl,
    });

    assert.deepEqual(JSON.parse(capturedBody), {
      conversations: [conv],
      tombstones: { old1: 100, old2: 200 },
      prefs: { view: 'graph' },
    });
    assert.deepEqual(result, {
      imported: 1,
      skipped: 0,
      tombstonesApplied: 2,
      syncedAt: 88888,
    });
  });
});

describe('searchCloudNodes', () => {
  it('skips fetch for empty or whitespace queries', async () => {
    let called = false;
    const fetchImpl: typeof fetch = async () => {
      called = true;
      return jsonResponse([]);
    };

    const results = await searchCloudNodes({
      config: { apiBaseUrl: 'https://folio.workers.dev', enabled: true },
      query: '   \t  ',
      fetchImpl,
    });

    assert.deepEqual(results, []);
    assert.equal(called, false);
  });

  it('sends query & limit params and parses wrapped or bare results', async () => {
    const requests: string[] = [];
    const expected = [
      {
        conversationId: 'conv-1',
        conversationTitle: 'Title',
        nodeId: 'n1',
        role: 'model',
        snippet: 'match here',
        updatedAt: 5000,
      },
    ];

    const wrappedFetch: typeof fetch = async (input) => {
      requests.push(typeof input === 'string' ? input : input.toString());
      return jsonResponse({ results: expected });
    };

    const res1 = await searchCloudNodes({
      config: { apiBaseUrl: 'https://folio.workers.dev', enabled: true },
      query: '  cloudflare workers  ',
      limit: 15,
      fetchImpl: wrappedFetch,
    });

    assert.deepEqual(res1, expected);
    const parsedUrl = new URL(requests[0]);
    assert.equal(parsedUrl.pathname, '/api/search');
    assert.equal(parsedUrl.searchParams.get('q'), 'cloudflare workers');
    assert.equal(parsedUrl.searchParams.get('limit'), '15');

    const bareFetch: typeof fetch = async () => jsonResponse(expected);
    const res2 = await searchCloudNodes({
      config: { apiBaseUrl: '', enabled: true },
      query: 'workers',
      fetchImpl: bareFetch,
    });
    assert.deepEqual(res2, expected);
  });
});

describe('fetchCloudPrefs & saveCloudPrefs', () => {
  it('fetches and unwraps { prefs } or direct prefs object', async () => {
    const wrappedRes = await fetchCloudPrefs(
      { apiBaseUrl: '', enabled: true },
      async () => jsonResponse({ prefs: { theme: 'light', density: 'compact' } })
    );
    assert.deepEqual(wrappedRes, { theme: 'light', density: 'compact' });

    const directRes = await fetchCloudPrefs(
      { apiBaseUrl: '', enabled: true },
      async () => jsonResponse({ theme: 'dark' })
    );
    assert.deepEqual(directRes, { theme: 'dark' });
  });

  it('saves prefs via PUT /api/prefs and returns saved prefs', async () => {
    let method = '';
    let body = '';
    const saved = await saveCloudPrefs(
      { apiBaseUrl: 'https://folio.workers.dev', apiToken: 'tok', enabled: true },
      { theme: 'dark', sidebarOpen: true },
      async (_input, init) => {
        method = init?.method ?? '';
        body = String(init?.body ?? '');
        return jsonResponse({ prefs: { theme: 'dark', sidebarOpen: true } });
      }
    );

    assert.equal(method, 'PUT');
    assert.deepEqual(JSON.parse(body), { prefs: { theme: 'dark', sidebarOpen: true } });
    assert.deepEqual(saved, { theme: 'dark', sidebarOpen: true });
  });
});

describe('resolveCloudMediaUrl & uploadMediaToCloud', () => {
  it('resolves relative media paths against apiBaseUrl and preserves absolute/inline URLs', () => {
    const config: CloudSyncConfig = { apiBaseUrl: 'https://folio.workers.dev/', enabled: true };
    assert.equal(
      resolveCloudMediaUrl(config, '/api/media/abc.png'),
      'https://folio.workers.dev/api/media/abc.png'
    );
    assert.equal(
      resolveCloudMediaUrl(config, 'api/media/abc.png'),
      'https://folio.workers.dev/api/media/abc.png'
    );
    assert.equal(
      resolveCloudMediaUrl({ apiBaseUrl: '', enabled: true }, '/api/media/abc.png'),
      '/api/media/abc.png'
    );
    assert.equal(
      resolveCloudMediaUrl(config, 'https://cdn.example.com/x.png'),
      'https://cdn.example.com/x.png'
    );
    assert.equal(
      resolveCloudMediaUrl(config, 'http://localhost:8787/x.png'),
      'http://localhost:8787/x.png'
    );
    assert.equal(
      resolveCloudMediaUrl(config, 'data:image/png;base64,AAAA'),
      'data:image/png;base64,AAAA'
    );
    assert.equal(
      resolveCloudMediaUrl(config, 'blob:https://example.com/123'),
      'blob:https://example.com/123'
    );
  });

  it('uploads media with extracted mimeType and Bearer token', async () => {
    let capturedHeaders: Headers | undefined;
    let capturedBody = '';
    const uploadResult = {
      id: 'media-1',
      key: 'u1/media-1.png',
      url: '/api/media/media-1',
      mimeType: 'image/png',
      size: 1024,
      sha256: 'deadbeef',
    };

    const result = await uploadMediaToCloud({
      config: { apiBaseUrl: 'https://folio.workers.dev', apiToken: 'tok-media', enabled: true },
      dataUrl: 'data:image/png;base64,iVBORw0KGgo=',
      filename: 'screenshot.png',
      sourceUrl: 'https://gemini.google.com/app/123',
      fetchImpl: async (input, init) => {
        assert.equal(typeof input === 'string' ? input : input.toString(), 'https://folio.workers.dev/api/media');
        assert.equal(init?.method, 'POST');
        capturedHeaders = new Headers(init?.headers);
        capturedBody = String(init?.body ?? '');
        return jsonResponse(uploadResult);
      },
    });

    assert.equal(capturedHeaders?.get('Authorization'), 'Bearer tok-media');
    assert.deepEqual(JSON.parse(capturedBody), {
      dataUrl: 'data:image/png;base64,iVBORw0KGgo=',
      mimeType: 'image/png',
      filename: 'screenshot.png',
      sourceUrl: 'https://gemini.google.com/app/123',
    });
    assert.deepEqual(result, uploadResult);
  });

  it('throws CloudAuthError on 401/403 and CloudApiError on other failures', async () => {
    await assert.rejects(
      () =>
        uploadMediaToCloud({
          config: { apiBaseUrl: '', enabled: true },
          dataUrl: 'data:image/png;base64,AAAA',
          fetchImpl: async () => jsonResponse({ error: 'Forbidden' }, 403),
        }),
      (err: unknown) => err instanceof CloudAuthError && err.status === 403
    );

    await assert.rejects(
      () =>
        uploadMediaToCloud({
          config: { apiBaseUrl: '', enabled: true },
          dataUrl: 'data:image/png;base64,AAAA',
          fetchImpl: async () => jsonResponse({ error: 'Payload too large' }, 413),
        }),
      (err: unknown) => err instanceof CloudApiError && err.status === 413
    );
  });
});

describe('offloadConversationAttachments', () => {
  it('uploads >64KB data: attachments, skips <64KB and non-data: attachments, preserves metadata, and does not mutate input', async () => {
    const bigBase64Payload = 'A'.repeat(92000); // ~69 KB decoded
    const bigDataUrl = `data:image/png;base64,${bigBase64Payload}`;
    const smallDataUrl = 'data:text/plain;base64,SGVsbG8=';
    const remoteUrl = 'https://folio.workers.dev/api/media/existing-1';

    const originalConversation = makeConversation({
      nodes: {
        'node-1': {
          id: 'node-1',
          parentId: null,
          role: 'user',
          content: 'Attachments test',
          createdAt: 1000,
          attachments: [
            {
              id: 'att-big',
              name: 'large.png',
              mimeType: 'image/png',
              size: 0, // force estimation from base64 payload
              dataUrl: bigDataUrl,
            },
            {
              id: 'att-small',
              name: 'small.txt',
              mimeType: 'text/plain',
              size: 5,
              dataUrl: smallDataUrl,
            },
            {
              id: 'att-remote',
              name: 'already-uploaded.png',
              mimeType: 'image/png',
              size: 120000,
              dataUrl: remoteUrl,
            },
          ],
        },
        'node-2': {
          id: 'node-2',
          parentId: 'node-1',
          role: 'model',
          content: 'Reply without attachments',
          createdAt: 1100,
        },
      },
    });

    const uploadedCalls: string[] = [];
    const fetchImpl: typeof fetch = async (_input, init) => {
      const parsed = JSON.parse(String(init?.body ?? '{}')) as { filename?: string };
      uploadedCalls.push(parsed.filename ?? '');
      return jsonResponse({
        id: 'media-big',
        key: 'user/media-big.png',
        url: '/api/media/media-big',
        mimeType: 'image/png',
        size: 69000,
        sha256: 'abc123',
      });
    };

    const result = await offloadConversationAttachments({
      config: { apiBaseUrl: 'https://folio.workers.dev/', apiToken: 'tok', enabled: true },
      conversation: originalConversation,
      fetchImpl,
    });

    assert.equal(DEFAULT_MEDIA_OFFLOAD_THRESHOLD_BYTES, 64 * 1024);
    assert.deepEqual(uploadedCalls, ['large.png']);

    // Original conversation remains completely untouched
    assert.notEqual(result, originalConversation);
    assert.equal(originalConversation.nodes['node-1'].attachments![0].dataUrl, bigDataUrl);

    const updatedAttachments = result.nodes['node-1'].attachments!;
    assert.deepEqual(updatedAttachments[0], {
      id: 'att-big',
      name: 'large.png',
      mimeType: 'image/png',
      size: 0,
      dataUrl: 'https://folio.workers.dev/api/media/media-big',
    });
    assert.equal(updatedAttachments[1].dataUrl, smallDataUrl);
    assert.equal(updatedAttachments[2].dataUrl, remoteUrl);
    assert.equal(result.nodes['node-2'], originalConversation.nodes['node-2']);
  });

  it('returns the original conversation reference when no attachments qualify', async () => {
    const conv = makeConversation({
      nodes: {
        'node-1': {
          id: 'node-1',
          parentId: null,
          role: 'user',
          content: 'Only small attachment',
          createdAt: 1000,
          attachments: [
            {
              id: 'att-small',
              name: 'tiny.txt',
              mimeType: 'text/plain',
              size: 100,
              dataUrl: 'data:text/plain;base64,SGVsbG8=',
            },
          ],
        },
      },
    });

    let fetchCalled = false;
    const result = await offloadConversationAttachments({
      config: { apiBaseUrl: 'https://folio.workers.dev', enabled: true },
      conversation: conv,
      fetchImpl: async () => {
        fetchCalled = true;
        return jsonResponse({});
      },
    });

    assert.equal(fetchCalled, false);
    assert.equal(result, conv);
  });
});

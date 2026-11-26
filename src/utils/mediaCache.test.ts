import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  compactStaticImageDataUrl,
  createMediaCache,
  estimateDataUrlBytes,
  type MediaCacheBackend,
  type StoredMediaRecord,
} from './mediaCache';

function createInMemoryBackend(): MediaCacheBackend & { store: Map<string, StoredMediaRecord> } {
  const store = new Map<string, StoredMediaRecord>();
  return {
    store,
    async get(url: string) {
      return store.get(url) ?? null;
    },
    async put(record: StoredMediaRecord) {
      store.set(record.url, { ...record });
    },
    async delete(url: string) {
      store.delete(url);
    },
    async getAll() {
      return Array.from(store.values());
    },
    async clear() {
      store.clear();
    },
  };
}

function makeDataUrl(byteCount: number, mime = 'image/png'): string {
  // 4 base64 chars ~= 3 bytes
  const b64Len = Math.ceil((byteCount * 4) / 3);
  return `data:${mime};base64,${'A'.repeat(b64Len)}`;
}

describe('mediaCache', () => {
  it('stores and retrieves cached media entries across calls', async () => {
    const backend = createInMemoryBackend();
    const cache = createMediaCache(backend);
    const url = 'https://lh3.googleusercontent.com/gg/signed-token-123';
    const dataUrl = makeDataUrl(128, 'image/webp');

    await cache.set(url, { dataUrl, mimeType: 'image/webp' });
    const hit = await cache.get(url);

    assert.deepEqual(hit, { dataUrl, mimeType: 'image/webp' });
  });

  it('evicts least-recently-used entries when maxEntries is exceeded and touches on read', async () => {
    const backend = createInMemoryBackend();
    let tick = 100;
    const cache = createMediaCache(backend, {
      maxEntries: 2,
      maxTotalBytes: 1024 * 1024,
      now: () => (tick += 10),
    });

    await cache.set('https://lh3.googleusercontent.com/a', {
      dataUrl: makeDataUrl(64),
      mimeType: 'image/png',
    });
    await cache.set('https://lh3.googleusercontent.com/b', {
      dataUrl: makeDataUrl(64),
      mimeType: 'image/png',
    });

    // Touch 'a' so 'b' becomes the LRU victim
    const hitA = await cache.get('https://lh3.googleusercontent.com/a');
    assert.ok(hitA);
    // Flush microtask for best-effort touch write
    await Promise.resolve();

    await cache.set('https://lh3.googleusercontent.com/c', {
      dataUrl: makeDataUrl(64),
      mimeType: 'image/png',
    });

    assert.equal(backend.store.has('https://lh3.googleusercontent.com/a'), true);
    assert.equal(backend.store.has('https://lh3.googleusercontent.com/b'), false);
    assert.equal(backend.store.has('https://lh3.googleusercontent.com/c'), true);
  });

  it('evicts oldest entries when maxTotalBytes is exceeded', async () => {
    const backend = createInMemoryBackend();
    let tick = 1000;
    const cache = createMediaCache(backend, {
      maxEntries: 10,
      maxTotalBytes: 250,
      now: () => (tick += 10),
    });

    await cache.set('https://lh3.googleusercontent.com/1', {
      dataUrl: makeDataUrl(100),
      mimeType: 'image/png',
    });
    await cache.set('https://lh3.googleusercontent.com/2', {
      dataUrl: makeDataUrl(100),
      mimeType: 'image/png',
    });
    await cache.set('https://lh3.googleusercontent.com/3', {
      dataUrl: makeDataUrl(100),
      mimeType: 'image/png',
    });

    assert.equal(backend.store.has('https://lh3.googleusercontent.com/1'), false);
    assert.equal(backend.store.has('https://lh3.googleusercontent.com/2'), true);
    assert.equal(backend.store.has('https://lh3.googleusercontent.com/3'), true);
  });

  it('supports delete and clear and degrades gracefully on backend errors', async () => {
    const backend = createInMemoryBackend();
    const cache = createMediaCache(backend);
    const url = 'https://contribution.usercontent.google.com/img1';

    await cache.set(url, { dataUrl: makeDataUrl(64), mimeType: 'image/jpeg' });
    await cache.delete(url);
    assert.equal(await cache.get(url), null);

    await cache.set(url, { dataUrl: makeDataUrl(64), mimeType: 'image/jpeg' });
    await cache.clear();
    assert.equal(backend.store.size, 0);

    const failingBackend: MediaCacheBackend = {
      async get() {
        throw new Error('IDB blocked');
      },
      async put() {
        throw new Error('QuotaExceededError');
      },
      async delete() {
        throw new Error('IDB blocked');
      },
      async getAll() {
        throw new Error('IDB blocked');
      },
      async clear() {
        throw new Error('IDB blocked');
      },
    };
    const resilientCache = createMediaCache(failingBackend);
    assert.equal(await resilientCache.get(url), null);
    await assert.doesNotReject(() =>
      resilientCache.set(url, { dataUrl: makeDataUrl(64), mimeType: 'image/png' })
    );
  });

  it('invokes compactFn before storing and preserves GIFs untouched in compactStaticImageDataUrl', async () => {
    const backend = createInMemoryBackend();
    let compactedCalled = false;
    const cache = createMediaCache(backend, {
      compactFn: async (_dataUrl, _mimeType) => {
        compactedCalled = true;
        return { dataUrl: makeDataUrl(32, 'image/webp'), mimeType: 'image/webp' };
      },
    });

    await cache.set('https://lh3.googleusercontent.com/large', {
      dataUrl: makeDataUrl(500, 'image/png'),
      mimeType: 'image/png',
    });
    assert.equal(compactedCalled, true);
    const stored = await cache.get('https://lh3.googleusercontent.com/large');
    assert.equal(stored?.mimeType, 'image/webp');

    const gifUrl = makeDataUrl(2 * 1024 * 1024, 'image/gif');
    const gifRes = await compactStaticImageDataUrl(gifUrl, 'image/gif');
    assert.equal(gifRes.dataUrl, gifUrl);
    assert.equal(gifRes.mimeType, 'image/gif');
    assert.ok(estimateDataUrlBytes(gifUrl) >= 2 * 1024 * 1024);
  });
});

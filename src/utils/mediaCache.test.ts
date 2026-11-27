import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  compactStaticImageDataUrl,
  createMediaCache,
  estimateDataUrlBytes,
  type MediaCacheBackend,
  type StoredMediaMetadata,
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

  it('DOM-21: prefers getAllMetadata() over getAll() during LRU eviction when backend supports it', async () => {
    const base = createInMemoryBackend();
    let getAllCalls = 0;
    let getAllMetadataCalls = 0;
    const backend: MediaCacheBackend = {
      get: (url) => base.get(url),
      put: (rec) => base.put(rec),
      delete: (url) => base.delete(url),
      clear: () => base.clear(),
      async getAll() {
        getAllCalls += 1;
        return base.getAll();
      },
      async getAllMetadata(): Promise<StoredMediaMetadata[]> {
        getAllMetadataCalls += 1;
        return Array.from(base.store.values()).map(({ url, bytes, accessedAt }) => ({
          url,
          bytes,
          accessedAt,
        }));
      },
    };

    let tick = 100;
    const cache = createMediaCache(backend, {
      maxEntries: 2,
      maxTotalBytes: 1024 * 1024,
      now: () => (tick += 10),
    });

    await cache.set('https://lh3.googleusercontent.com/m1', { dataUrl: makeDataUrl(64), mimeType: 'image/png' });
    await cache.set('https://lh3.googleusercontent.com/m2', { dataUrl: makeDataUrl(64), mimeType: 'image/png' });
    await cache.set('https://lh3.googleusercontent.com/m3', { dataUrl: makeDataUrl(64), mimeType: 'image/png' });

    assert.equal(getAllMetadataCalls, 3);
    assert.equal(getAllCalls, 0);
    assert.equal(base.store.has('https://lh3.googleusercontent.com/m1'), false);
    assert.equal(base.store.has('https://lh3.googleusercontent.com/m2'), true);
    assert.equal(base.store.has('https://lh3.googleusercontent.com/m3'), true);
  });

  it('DOM-22: prevents get() LRU touch from resurrecting deleted/cleared entries or clobbering newer set() writes', async () => {
    const base = createInMemoryBackend();
    let releaseGet: ((rec: StoredMediaRecord | null) => void) | null = null;
    const backend: MediaCacheBackend = {
      get(url) {
        return new Promise((resolve) => {
          releaseGet = resolve;
          void url;
        });
      },
      put: (rec) => base.put(rec),
      delete: (url) => base.delete(url),
      getAll: () => base.getAll(),
      clear: () => base.clear(),
    };

    const cache = createMediaCache(backend);
    const urlA = 'https://lh3.googleusercontent.com/race-a';
    const v1 = makeDataUrl(64, 'image/png');
    const v2 = makeDataUrl(96, 'image/webp');
    await cache.set(urlA, { dataUrl: v1, mimeType: 'image/png' });

    // 1. Start a slow get(urlA), delete(urlA) before get resolves, then resolve get
    const pendingRead = cache.get(urlA);
    const storedBeforeDelete = base.store.get(urlA)!;
    await cache.delete(urlA);
    releaseGet!(storedBeforeDelete);
    await pendingRead;
    // Flush writeChain via another op
    await cache.delete('https://lh3.googleusercontent.com/noop');
    assert.equal(base.store.has(urlA), false, 'stale get() touch must not resurrect deleted entry');

    // 2. Start a slow get(urlA), overwrite with v2 via set(), then resolve get with stale v1
    await cache.set(urlA, { dataUrl: v1, mimeType: 'image/png' });
    const staleRecord = { ...base.store.get(urlA)! };
    const pendingRead2 = cache.get(urlA);
    await cache.set(urlA, { dataUrl: v2, mimeType: 'image/webp' });
    releaseGet!(staleRecord);
    await pendingRead2;
    await cache.delete('https://lh3.googleusercontent.com/noop');
    assert.equal(base.store.get(urlA)?.dataUrl, v2, 'stale get() touch must not clobber newer set()');

    // 3. Start a slow get(urlA), clear(), then resolve get
    const recordBeforeClear = { ...base.store.get(urlA)! };
    const pendingRead3 = cache.get(urlA);
    await cache.clear();
    releaseGet!(recordBeforeClear);
    await pendingRead3;
    await cache.delete('https://lh3.googleusercontent.com/noop');
    assert.equal(base.store.size, 0, 'stale get() touch must not resurrect cleared cache');

    // 4. Non-positive maxEntries / maxTotalBytes skips storing safely
    const zeroCache = createMediaCache(base, { maxEntries: 0, maxTotalBytes: 1024 });
    await zeroCache.set(urlA, { dataUrl: v1, mimeType: 'image/png' });
    assert.equal(base.store.size, 0);
  });

  it('DOM-23: skips eviction when backend.put fails and tolerates delete/clear/touch errors', async () => {
    const base = createInMemoryBackend();
    let failPut = false;
    let deleteCalls = 0;
    const backend: MediaCacheBackend = {
      get: (url) => base.get(url),
      async put(rec) {
        if (failPut) throw new Error('QuotaExceededError');
        return base.put(rec);
      },
      async delete(url) {
        deleteCalls += 1;
        return base.delete(url);
      },
      getAll: () => base.getAll(),
      clear: () => base.clear(),
    };

    const cache = createMediaCache(backend, { maxEntries: 1, maxTotalBytes: 1024 });
    const url1 = 'https://lh3.googleusercontent.com/keep-me';
    const url2 = 'https://lh3.googleusercontent.com/fail-put';
    const data1 = makeDataUrl(64, 'image/png');
    await cache.set(url1, { dataUrl: data1, mimeType: 'image/png' });

    // Failing put on url2 must NOT evict url1
    failPut = true;
    await assert.doesNotReject(() => cache.set(url2, { dataUrl: makeDataUrl(64), mimeType: 'image/png' }));
    assert.equal(deleteCalls, 0);
    assert.equal(base.store.has(url1), true);

    // Touch-write failure during get() must still return cached entry
    const hit = await cache.get(url1);
    assert.deepEqual(hit, { dataUrl: data1, mimeType: 'image/png' });

    // Failing delete & clear must not reject
    const throwingBackend: MediaCacheBackend = {
      async get() {
        throw new Error('err');
      },
      async put() {
        throw new Error('err');
      },
      async delete() {
        throw new Error('err');
      },
      async getAll() {
        throw new Error('err');
      },
      async clear() {
        throw new Error('err');
      },
    };
    const throwingCache = createMediaCache(throwingBackend);
    await assert.doesNotReject(() => throwingCache.delete(url1));
    await assert.doesNotReject(() => throwingCache.clear());
  });

  it('DOM-24: compactStaticImageDataUrl preserves PNG alpha (no JPEG fallback) and zeros canvas dimensions', async () => {
    const prevDoc = (globalThis as { document?: unknown }).document;
    const prevImage = (globalThis as { Image?: unknown }).Image;
    try {
      const canvases: Array<{ width: number; height: number; formats: string[] }> = [];
      class FakeImage {
        naturalWidth = 2000;
        naturalHeight = 1000;
        onload: (() => void) | null = null;
        onerror: (() => void) | null = null;
        set src(_v: string) {
          queueMicrotask(() => this.onload?.());
        }
      }
      (globalThis as { Image: unknown }).Image = FakeImage;
      (globalThis as { document: unknown }).document = {
        createElement(tag: string) {
          assert.equal(tag, 'canvas');
          const state = { width: 0, height: 0, formats: [] as string[] };
          canvases.push(state);
          return {
            get width() {
              return state.width;
            },
            set width(v: number) {
              state.width = v;
            },
            get height() {
              return state.height;
            },
            set height(v: number) {
              state.height = v;
            },
            getContext() {
              return { drawImage() {} };
            },
            toDataURL(mime: string) {
              state.formats.push(mime);
              if (mime === 'image/webp') {
                // Larger than original -> forces fallback check
                return makeDataUrl(3 * 1024 * 1024, 'image/webp');
              }
              if (mime === 'image/jpeg') {
                return makeDataUrl(500 * 1024, 'image/jpeg');
              }
              return '';
            },
          };
        },
      };

      const bigPng = makeDataUrl(1.5 * 1024 * 1024, 'image/png');
      const pngRes = await compactStaticImageDataUrl(bigPng, 'image/png');
      assert.equal(pngRes.dataUrl, bigPng, 'PNG must NOT fall back to opaque JPEG');
      assert.equal(pngRes.mimeType, 'image/png');
      assert.deepEqual(canvases[0].formats, ['image/webp']);
      assert.equal(canvases[0].width, 0);
      assert.equal(canvases[0].height, 0);

      const bigJpeg = makeDataUrl(1.5 * 1024 * 1024, 'image/jpeg');
      const jpegRes = await compactStaticImageDataUrl(bigJpeg, 'image/jpeg');
      assert.equal(jpegRes.mimeType, 'image/jpeg');
      assert.ok(jpegRes.dataUrl.length < bigJpeg.length);
      assert.deepEqual(canvases[1].formats, ['image/webp', 'image/jpeg']);
      assert.equal(canvases[1].width, 0);
      assert.equal(canvases[1].height, 0);
    } finally {
      if (prevDoc === undefined) {
        delete (globalThis as { document?: unknown }).document;
      } else {
        (globalThis as { document: unknown }).document = prevDoc;
      }
      if (prevImage === undefined) {
        delete (globalThis as { Image?: unknown }).Image;
      } else {
        (globalThis as { Image: unknown }).Image = prevImage;
      }
    }
  });

  it('covers guardrails, default mimeType fallback, multi-victim eviction, and estimateDataUrlBytes edge cases', async () => {
    assert.equal(estimateDataUrlBytes('no-comma-raw'), 'no-comma-raw'.length);
    assert.equal(estimateDataUrlBytes('data:image/png;base64,'), 0);

    const backend = createInMemoryBackend();
    let tick = 100;
    const cache = createMediaCache(backend, {
      maxEntries: 10,
      maxTotalBytes: 250,
      now: () => (tick += 10),
    });

    // Empty url/dataUrl & oversized single entry (> maxTotalBytes) are ignored
    await cache.set('', { dataUrl: makeDataUrl(32), mimeType: 'image/png' });
    await cache.set('https://lh3.googleusercontent.com/empty', { dataUrl: '', mimeType: 'image/png' });
    await cache.set('https://lh3.googleusercontent.com/too-big', { dataUrl: makeDataUrl(300), mimeType: 'image/png' });
    assert.equal(backend.store.size, 0);
    assert.equal(await cache.get(''), null);

    // Empty mimeType defaults to application/octet-stream
    await cache.set('https://lh3.googleusercontent.com/s1', { dataUrl: makeDataUrl(80), mimeType: '' });
    assert.equal((await cache.get('https://lh3.googleusercontent.com/s1'))?.mimeType, 'application/octet-stream');

    // Multi-victim eviction: two 80-byte entries evicted when a single 200-byte entry arrives
    await cache.set('https://lh3.googleusercontent.com/s2', { dataUrl: makeDataUrl(80), mimeType: 'image/png' });
    await cache.set('https://lh3.googleusercontent.com/s3', { dataUrl: makeDataUrl(200), mimeType: 'image/png' });
    assert.equal(backend.store.has('https://lh3.googleusercontent.com/s1'), false);
    assert.equal(backend.store.has('https://lh3.googleusercontent.com/s2'), false);
    assert.equal(backend.store.has('https://lh3.googleusercontent.com/s3'), true);
  });
});

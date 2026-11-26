export interface CachedMediaEntry {
  dataUrl: string;
  mimeType: string;
}

export interface StoredMediaRecord extends CachedMediaEntry {
  url: string;
  bytes: number;
  accessedAt: number;
}

export interface MediaCacheBackend {
  get(url: string): Promise<StoredMediaRecord | null>;
  put(record: StoredMediaRecord): Promise<void>;
  delete(url: string): Promise<void>;
  getAll(): Promise<StoredMediaRecord[]>;
  clear(): Promise<void>;
}

export interface MediaCacheOptions {
  maxEntries?: number;
  maxTotalBytes?: number;
  now?: () => number;
  compactFn?: (dataUrl: string, mimeType: string) => Promise<CachedMediaEntry>;
}

export interface MediaCache {
  get(url: string): Promise<CachedMediaEntry | null>;
  set(url: string, entry: CachedMediaEntry): Promise<void>;
  delete(url: string): Promise<void>;
  clear(): Promise<void>;
}

const DB_NAME = 'folio-media-cache-v1';
const STORE_NAME = 'media';
const DB_VERSION = 1;

export const DEFAULT_MAX_CACHE_ENTRIES = 200;
export const DEFAULT_MAX_CACHE_BYTES = 80 * 1024 * 1024; // 80 MB
const COMPACT_THRESHOLD_BYTES = 1.2 * 1024 * 1024; // Re-encode static images > 1.2 MB
const MAX_SINGLE_ENTRY_BYTES = 15 * 1024 * 1024; // Skip caching gigantic single blobs (> 15 MB)

export function estimateDataUrlBytes(dataUrl: string): number {
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx === -1) return dataUrl.length;
  const payloadLen = dataUrl.length - commaIdx - 1;
  // Base64 encodes 3 bytes per 4 chars
  return Math.ceil((payloadLen * 3) / 4);
}

/**
 * Compacts oversized static images (PNG/JPEG/WebP > 1.2 MB) via an offscreen canvas
 * while preserving animated GIFs and non-image media untouched.
 */
export async function compactStaticImageDataUrl(
  dataUrl: string,
  mimeType: string,
  maxDim = 1600
): Promise<CachedMediaEntry> {
  const lowerMime = (mimeType || '').toLowerCase();
  const isCompactableStaticImage =
    (lowerMime === 'image/png' || lowerMime === 'image/jpeg' || lowerMime === 'image/webp') &&
    !lowerMime.includes('gif');

  if (!isCompactableStaticImage) {
    return { dataUrl, mimeType };
  }

  const approxBytes = estimateDataUrlBytes(dataUrl);
  if (approxBytes <= COMPACT_THRESHOLD_BYTES) {
    return { dataUrl, mimeType };
  }

  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    return { dataUrl, mimeType };
  }

  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Image decode failed'));
      el.src = dataUrl;
    });

    const natW = img.naturalWidth || 0;
    const natH = img.naturalHeight || 0;
    if (natW < 2 || natH < 2) {
      return { dataUrl, mimeType };
    }

    const scale = Math.min(1, maxDim / Math.max(natW, natH));
    const targetW = Math.max(1, Math.round(natW * scale));
    const targetH = Math.max(1, Math.round(natH * scale));

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) return { dataUrl, mimeType };

    ctx.drawImage(img, 0, 0, targetW, targetH);

    const webp = canvas.toDataURL('image/webp', 0.88);
    if (webp.startsWith('data:image/webp') && webp.length < dataUrl.length) {
      return { dataUrl: webp, mimeType: 'image/webp' };
    }

    const jpeg = canvas.toDataURL('image/jpeg', 0.85);
    if (jpeg.startsWith('data:image/jpeg') && jpeg.length < dataUrl.length) {
      return { dataUrl: jpeg, mimeType: 'image/jpeg' };
    }

    return { dataUrl, mimeType };
  } catch {
    return { dataUrl, mimeType };
  }
}

export function createMediaCache(
  backend: MediaCacheBackend,
  options?: MediaCacheOptions
): MediaCache {
  const maxEntries = options?.maxEntries ?? DEFAULT_MAX_CACHE_ENTRIES;
  const maxTotalBytes = options?.maxTotalBytes ?? DEFAULT_MAX_CACHE_BYTES;
  const now = options?.now ?? (() => Date.now());
  const compactFn = options?.compactFn ?? compactStaticImageDataUrl;

  return {
    async get(url: string): Promise<CachedMediaEntry | null> {
      if (!url) return null;
      try {
        const record = await backend.get(url);
        if (!record?.dataUrl) return null;
        // Touch accessedAt for LRU ordering (best-effort)
        void backend
          .put({
            ...record,
            accessedAt: now(),
          })
          .catch(() => {
            // Ignore touch failure
          });
        return {
          dataUrl: record.dataUrl,
          mimeType: record.mimeType || 'application/octet-stream',
        };
      } catch {
        return null;
      }
    },

    async set(url: string, entry: CachedMediaEntry): Promise<void> {
      if (!url || !entry?.dataUrl) return;
      try {
        const compacted = await compactFn(entry.dataUrl, entry.mimeType);
        const bytes = estimateDataUrlBytes(compacted.dataUrl);
        if (bytes <= 0 || bytes > MAX_SINGLE_ENTRY_BYTES || bytes > maxTotalBytes) {
          return;
        }

        const record: StoredMediaRecord = {
          url,
          dataUrl: compacted.dataUrl,
          mimeType: compacted.mimeType || 'application/octet-stream',
          bytes,
          accessedAt: now(),
        };
        await backend.put(record);

        // Enforce LRU entry count & total byte caps
        const all = await backend.getAll();
        let totalBytes = all.reduce((sum, item) => sum + (item.bytes || 0), 0);
        if (all.length <= maxEntries && totalBytes <= maxTotalBytes) {
          return;
        }

        // Evict oldest accessed entries first (never evict the entry we just wrote)
        const candidates = all
          .filter((item) => item.url !== url)
          .sort((a, b) => a.accessedAt - b.accessedAt);

        let remainingCount = all.length;
        for (const victim of candidates) {
          if (remainingCount <= maxEntries && totalBytes <= maxTotalBytes) {
            break;
          }
          await backend.delete(victim.url);
          remainingCount -= 1;
          totalBytes -= victim.bytes || 0;
        }
      } catch {
        // Storage quota / private mode / IDB unavailable — fail silently
      }
    },

    async delete(url: string): Promise<void> {
      if (!url) return;
      try {
        await backend.delete(url);
      } catch {
        // Ignore
      }
    },

    async clear(): Promise<void> {
      try {
        await backend.clear();
      } catch {
        // Ignore
      }
    },
  };
}

class IndexedDbMediaBackend implements MediaCacheBackend {
  private dbPromise: Promise<IDBDatabase | null> | null = null;

  private openDb(): Promise<IDBDatabase | null> {
    if (typeof indexedDB === 'undefined') {
      return Promise.resolve(null);
    }
    if (this.dbPromise) return this.dbPromise;

    this.dbPromise = new Promise<IDBDatabase | null>((resolve) => {
      try {
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE_NAME)) {
            const store = db.createObjectStore(STORE_NAME, { keyPath: 'url' });
            store.createIndex('accessedAt', 'accessedAt', { unique: false });
          }
        };
        req.onsuccess = () => {
          const db = req.result;
          db.onversionchange = () => {
            db.close();
            this.dbPromise = null;
          };
          resolve(db);
        };
        req.onerror = () => {
          this.dbPromise = null;
          resolve(null);
        };
      } catch {
        this.dbPromise = null;
        resolve(null);
      }
    });

    return this.dbPromise;
  }

  async get(url: string): Promise<StoredMediaRecord | null> {
    const db = await this.openDb();
    if (!db) return null;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const req = tx.objectStore(STORE_NAME).get(url);
        req.onsuccess = () => resolve((req.result as StoredMediaRecord | undefined) ?? null);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }

  async put(record: StoredMediaRecord): Promise<void> {
    const db = await this.openDb();
    if (!db) return;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).put(record);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
        tx.onabort = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  async delete(url: string): Promise<void> {
    const db = await this.openDb();
    if (!db) return;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).delete(url);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  async getAll(): Promise<StoredMediaRecord[]> {
    const db = await this.openDb();
    if (!db) return [];
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const req = tx.objectStore(STORE_NAME).getAll();
        req.onsuccess = () =>
          resolve(Array.isArray(req.result) ? (req.result as StoredMediaRecord[]) : []);
        req.onerror = () => resolve([]);
      } catch {
        resolve([]);
      }
    });
  }

  async clear(): Promise<void> {
    const db = await this.openDb();
    if (!db) return;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).clear();
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  }
}

const defaultMediaCache = createMediaCache(new IndexedDbMediaBackend());

export function getCachedMedia(url: string): Promise<CachedMediaEntry | null> {
  return defaultMediaCache.get(url);
}

export function setCachedMedia(url: string, entry: CachedMediaEntry): Promise<void> {
  return defaultMediaCache.set(url, entry);
}

export function deleteCachedMedia(url: string): Promise<void> {
  return defaultMediaCache.delete(url);
}

export function clearMediaCache(): Promise<void> {
  return defaultMediaCache.clear();
}

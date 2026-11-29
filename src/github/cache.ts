/**
 * Immutable commit-SHA-keyed blob & tree cache backed by IndexedDB in the browser,
 * with a clean bounded in-memory LRU fallback for Node/Vitest or private browsing.
 */
export interface BlobCache {
  get(key: string): Promise<string | undefined>;
  set(key: string, value: string): Promise<void>;
  clear(): Promise<void>;
}

export function makeBlobCacheKey(owner: string, repo: string, sha: string, path: string): string {
  return `blob:${owner.toLowerCase()}/${repo.toLowerCase()}@${sha}:${path}`;
}

export function makeTreeCacheKey(owner: string, repo: string, sha: string): string {
  return `tree:${owner.toLowerCase()}/${repo.toLowerCase()}@${sha}`;
}

/**
 * Bounded in-memory LRU cache (byte-budgeted).
 */
export class MemoryBlobCache implements BlobCache {
  private readonly store = new Map<string, string>();
  private totalChars = 0;

  constructor(private readonly maxChars: number = 25 * 1024 * 1024) {}

  async get(key: string): Promise<string | undefined> {
    const val = this.store.get(key);
    if (val === undefined) return undefined;
    // Refresh LRU order
    this.store.delete(key);
    this.store.set(key, val);
    return val;
  }

  async set(key: string, value: string): Promise<void> {
    if (value.length > this.maxChars) return;
    const existing = this.store.get(key);
    if (existing !== undefined) {
      this.totalChars -= existing.length;
      this.store.delete(key);
    }
    this.store.set(key, value);
    this.totalChars += value.length;

    while (this.totalChars > this.maxChars && this.store.size > 0) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey === undefined) break;
      const oldestVal = this.store.get(oldestKey);
      this.store.delete(oldestKey);
      if (oldestVal) this.totalChars -= oldestVal.length;
    }
  }

  async clear(): Promise<void> {
    this.store.clear();
    this.totalChars = 0;
  }
}

const IDB_NAME = 'cleansheet-sha-cache-v1';
const IDB_STORE = 'entries';

interface IdbRecord {
  key: string;
  value: string;
  size: number;
  accessedAt: number;
}

/**
 * IndexedDB-backed SHA cache with graceful fallback to MemoryBlobCache.
 */
export class IndexedDbBlobCache implements BlobCache {
  private dbPromise: Promise<IDBDatabase | null> | null = null;
  private readonly fallback = new MemoryBlobCache();

  constructor(private readonly maxEntries: number = 2_000) {}

  private openDb(): Promise<IDBDatabase | null> {
    if (this.dbPromise) return this.dbPromise;
    if (typeof indexedDB === 'undefined') {
      this.dbPromise = Promise.resolve(null);
      return this.dbPromise;
    }

    this.dbPromise = new Promise((resolve) => {
      try {
        const req = indexedDB.open(IDB_NAME, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(IDB_STORE)) {
            const store = db.createObjectStore(IDB_STORE, { keyPath: 'key' });
            store.createIndex('accessedAt', 'accessedAt', { unique: false });
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
    return this.dbPromise;
  }

  async get(key: string): Promise<string | undefined> {
    const db = await this.openDb();
    if (!db) return this.fallback.get(key);

    return new Promise((resolve) => {
      try {
        const tx = db.transaction(IDB_STORE, 'readonly');
        const store = tx.objectStore(IDB_STORE);
        const req = store.get(key);
        req.onsuccess = () => {
          const rec = req.result as IdbRecord | undefined;
          resolve(rec?.value);
        };
        req.onerror = () => resolve(undefined);
      } catch {
        resolve(undefined);
      }
    });
  }

  async set(key: string, value: string): Promise<void> {
    const db = await this.openDb();
    if (!db) {
      await this.fallback.set(key, value);
      return;
    }

    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(IDB_STORE, 'readwrite');
        const store = tx.objectStore(IDB_STORE);
        const rec: IdbRecord = {
          key,
          value,
          size: value.length,
          accessedAt: Date.now(),
        };
        store.put(rec);
        const countReq = store.count();
        countReq.onsuccess = () => {
          if (countReq.result > this.maxEntries) {
            const idx = store.index('accessedAt');
            const toDelete = countReq.result - this.maxEntries + 100;
            let deleted = 0;
            const cursorReq = idx.openCursor();
            cursorReq.onsuccess = () => {
              const cursor = cursorReq.result;
              if (cursor && deleted < toDelete) {
                cursor.delete();
                deleted++;
                cursor.continue();
              }
            };
          }
        };
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  async clear(): Promise<void> {
    const db = await this.openDb();
    if (!db) {
      await this.fallback.clear();
      return;
    }
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(IDB_STORE, 'readwrite');
        tx.objectStore(IDB_STORE).clear();
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  }
}

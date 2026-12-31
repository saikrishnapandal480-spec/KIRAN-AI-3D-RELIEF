import {
  StorageQuotaExceededError,
  StorageUnavailableError,
  type StorageQuotaInfo,
} from './types';

export const DB_NAME = 'KiranReliefLocalDB';
export const DB_VERSION = 1;

export const STORES = {
  PROJECTS: 'projects',
  UPLOADS: 'uploads',
  ARTIFACTS: 'artifacts',
  JOBS: 'jobs',
  SETTINGS: 'settings',
} as const;

export type StoreName = (typeof STORES)[keyof typeof STORES];

let dbPromise: Promise<IDBDatabase> | null = null;
let cachedDb: IDBDatabase | null = null;

function ensureIndexedDBAvailable(): IDBFactory {
  if (typeof indexedDB === 'undefined' || indexedDB === null) {
    throw new StorageUnavailableError();
  }
  return indexedDB;
}

export function isQuotaExceededError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { name?: string; code?: number; message?: string };
  return (
    e.name === 'QuotaExceededError' ||
    e.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    e.code === 22 ||
    e.code === 1014 ||
    (typeof e.message === 'string' && e.message.toLowerCase().includes('quota'))
  );
}

export async function mapStorageError(err: unknown): Promise<Error> {
  if (err instanceof StorageQuotaExceededError || err instanceof StorageUnavailableError) {
    return err;
  }
  if (isQuotaExceededError(err)) {
    const info = await getStorageEstimate().catch(() => null);
    const detail = info?.supported
      ? ` Currently using ${formatBytes(info.usageBytes)} of ${formatBytes(info.quotaBytes)}.`
      : '';
    return new StorageQuotaExceededError(
      `Browser storage quota exceeded.${detail} Existing projects were kept safe. Export and delete unused projects to free space.`,
      info?.usageBytes,
      info?.quotaBytes
    );
  }
  if (err instanceof Error) return err;
  return new Error(String(err));
}

/**
 * Versioned schema upgrade handler.
 * Always add incremental `if (oldVersion < N)` blocks so user data survives upgrades.
 */
export function applySchemaUpgrades(db: IDBDatabase, oldVersion: number): void {
  if (oldVersion < 1) {
    // 1. projects
    if (!db.objectStoreNames.contains(STORES.PROJECTS)) {
      const projects = db.createObjectStore(STORES.PROJECTS, { keyPath: 'id' });
      projects.createIndex('by_createdAt', 'createdAt', { unique: false });
      projects.createIndex('by_updatedAt', 'updatedAt', { unique: false });
      projects.createIndex('by_uploadId', 'uploadId', { unique: false });
      projects.createIndex('by_engine', 'engine', { unique: false });
      projects.createIndex('by_status', 'status', { unique: false });
    }

    // 2. uploads (stores image files as Blobs)
    if (!db.objectStoreNames.contains(STORES.UPLOADS)) {
      const uploads = db.createObjectStore(STORES.UPLOADS, { keyPath: 'id' });
      uploads.createIndex('by_createdAt', 'createdAt', { unique: false });
      uploads.createIndex('by_filename', 'filename', { unique: false });
    }

    // 3. artifacts (stores STL/OBJ/PLY/GLB/PNG files as Blobs)
    if (!db.objectStoreNames.contains(STORES.ARTIFACTS)) {
      const artifacts = db.createObjectStore(STORES.ARTIFACTS, { keyPath: 'id' });
      artifacts.createIndex('by_projectId', 'projectId', { unique: false });
      artifacts.createIndex('by_project_kind', ['projectId', 'kind'], { unique: false });
    }

    // 4. jobs (local browser job tracking)
    if (!db.objectStoreNames.contains(STORES.JOBS)) {
      const jobs = db.createObjectStore(STORES.JOBS, { keyPath: 'id' });
      jobs.createIndex('by_projectId', 'projectId', { unique: false });
      jobs.createIndex('by_status', 'status', { unique: false });
      jobs.createIndex('by_updatedAt', 'updatedAt', { unique: false });
    }

    // 5. settings (key/value user preferences)
    if (!db.objectStoreNames.contains(STORES.SETTINGS)) {
      const settings = db.createObjectStore(STORES.SETTINGS, { keyPath: 'key' });
      settings.createIndex('by_updatedAt', 'updatedAt', { unique: false });
    }
  }
}

export function openDatabase(version: number = DB_VERSION): Promise<IDBDatabase> {
  if (cachedDb && cachedDb.version === version) {
    return Promise.resolve(cachedDb);
  }
  if (dbPromise && version === DB_VERSION) {
    return dbPromise;
  }

  const factory = ensureIndexedDBAvailable();
  const p = new Promise<IDBDatabase>((resolve, reject) => {
    const req = factory.open(DB_NAME, version);

    req.onupgradeneeded = (event) => {
      const db = req.result;
      applySchemaUpgrades(db, event.oldVersion);
    };

    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => {
        db.close();
        if (cachedDb === db) {
          cachedDb = null;
          dbPromise = null;
        }
      };
      cachedDb = db;
      resolve(db);
    };

    req.onerror = () => {
      dbPromise = null;
      reject(req.error || new Error('Failed to open KiranReliefLocalDB.'));
    };

    req.onblocked = () => {
      dbPromise = null;
      reject(new Error('KiranReliefLocalDB upgrade was blocked by another open browser tab.'));
    };
  });

  if (version === DB_VERSION) {
    dbPromise = p;
  }
  return p;
}

export function closeDatabase(): void {
  if (cachedDb) {
    cachedDb.close();
    cachedDb = null;
  }
  dbPromise = null;
}

export async function runTransaction<T>(
  storeNames: StoreName | StoreName[],
  mode: IDBTransactionMode,
  executor: (tx: IDBTransaction) => Promise<T> | T
): Promise<T> {
  const db = await openDatabase();
  const names = Array.isArray(storeNames) ? storeNames : [storeNames];

  return new Promise<T>((resolve, reject) => {
    let tx: IDBTransaction;
    try {
      tx = db.transaction(names, mode);
    } catch (err) {
      mapStorageError(err).then(reject);
      return;
    }

    let result: T;
    let settled = false;

    const fail = (err: unknown) => {
      if (settled) return;
      settled = true;
      mapStorageError(err).then(reject);
    };

    tx.oncomplete = () => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    tx.onerror = () => fail(tx.error);
    tx.onabort = () => fail(tx.error || new Error('IndexedDB transaction aborted.'));

    Promise.resolve()
      .then(() => executor(tx))
      .then((val) => {
        result = val;
      })
      .catch((err) => {
        try {
          tx.abort();
        } catch {
          // Ignore if already aborted/finished
        }
        fail(err);
      });
  });
}

export function reqToPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB request failed.'));
  });
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const exp = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const val = bytes / Math.pow(1024, exp);
  return `${val >= 100 || exp === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[exp]}`;
}

export async function getStorageEstimate(): Promise<StorageQuotaInfo> {
  const storageApi = typeof navigator !== 'undefined' ? navigator.storage : undefined;
  if (!storageApi || typeof storageApi.estimate !== 'function') {
    return {
      supported: false,
      usageBytes: 0,
      quotaBytes: 0,
      availableBytes: 0,
      usagePercent: 0,
      persisted: false,
      summary: 'Storage quota reporting is not supported in this browser.',
    };
  }

  const est = await storageApi.estimate();
  const usageBytes = Math.max(0, Number(est.usage || 0));
  const quotaBytes = Math.max(0, Number(est.quota || 0));
  const availableBytes = Math.max(0, quotaBytes - usageBytes);
  const usagePercent = quotaBytes > 0 ? Math.min(100, Math.round((usageBytes / quotaBytes) * 1000) / 10) : 0;

  let persisted = false;
  if (typeof storageApi.persisted === 'function') {
    try {
      persisted = Boolean(await storageApi.persisted());
    } catch {
      persisted = false;
    }
  }

  const summary =
    quotaBytes > 0
      ? `${formatBytes(usageBytes)} used of ${formatBytes(quotaBytes)} (${usagePercent}%)${persisted ? ' · Persistent' : ''}`
      : `${formatBytes(usageBytes)} used`;

  return {
    supported: true,
    usageBytes,
    quotaBytes,
    availableBytes,
    usagePercent,
    persisted,
    summary,
  };
}

export async function requestPersistentStorage(): Promise<boolean> {
  const storageApi = typeof navigator !== 'undefined' ? navigator.storage : undefined;
  if (!storageApi || typeof storageApi.persist !== 'function') {
    return false;
  }
  try {
    return Boolean(await storageApi.persist());
  } catch {
    return false;
  }
}

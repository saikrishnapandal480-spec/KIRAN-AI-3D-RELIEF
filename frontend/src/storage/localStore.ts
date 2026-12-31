import {
  DB_NAME,
  DB_VERSION,
  STORES,
  formatBytes,
  getStorageEstimate,
  openDatabase,
  reqToPromise,
  requestPersistentStorage,
  runTransaction,
} from './db';
import type {
  LocalArtifactRecord,
  LocalJobRecord,
  LocalProjectRecord,
  LocalSettingRecord,
  LocalUploadRecord,
} from './types';

function nowIso(): string {
  return new Date().toISOString();
}

// ============================================================================
// Projects
// ============================================================================

export async function saveProject(project: LocalProjectRecord): Promise<LocalProjectRecord> {
  const record: LocalProjectRecord = {
    ...project,
    createdAt: project.createdAt || nowIso(),
    updatedAt: project.updatedAt || nowIso(),
  };
  await runTransaction(STORES.PROJECTS, 'readwrite', (tx) =>
    reqToPromise(tx.objectStore(STORES.PROJECTS).put(record))
  );
  return record;
}

export async function getProject(id: string): Promise<LocalProjectRecord | null> {
  const res = await runTransaction(STORES.PROJECTS, 'readonly', (tx) =>
    reqToPromise(tx.objectStore(STORES.PROJECTS).get(id))
  );
  return (res as LocalProjectRecord | undefined) ?? null;
}

export async function getAllProjects(): Promise<LocalProjectRecord[]> {
  const items = await runTransaction(STORES.PROJECTS, 'readonly', (tx) =>
    reqToPromise(tx.objectStore(STORES.PROJECTS).getAll())
  );
  const list = (items as LocalProjectRecord[]) || [];
  list.sort((a, b) => (b.updatedAt || b.createdAt).localeCompare(a.updatedAt || a.createdAt));
  return list;
}

export async function updateProject(
  id: string,
  patch: Partial<Omit<LocalProjectRecord, 'id' | 'createdAt'>>
): Promise<LocalProjectRecord | null> {
  return runTransaction(STORES.PROJECTS, 'readwrite', async (tx) => {
    const store = tx.objectStore(STORES.PROJECTS);
    const existing = (await reqToPromise(store.get(id))) as LocalProjectRecord | undefined;
    if (!existing) return null;
    const updated: LocalProjectRecord = {
      ...existing,
      ...patch,
      id: existing.id,
      createdAt: existing.createdAt,
      updatedAt: nowIso(),
    };
    await reqToPromise(store.put(updated));
    return updated;
  });
}

export async function deleteProject(id: string): Promise<boolean> {
  return runTransaction(
    [STORES.PROJECTS, STORES.ARTIFACTS, STORES.JOBS],
    'readwrite',
    async (tx) => {
      const pStore = tx.objectStore(STORES.PROJECTS);
      const existing = await reqToPromise(pStore.get(id));
      if (!existing) return false;

      // Cascade delete only this project's artifacts and jobs
      const aStore = tx.objectStore(STORES.ARTIFACTS);
      const aKeys = await reqToPromise(aStore.index('by_projectId').getAllKeys(id));
      for (const k of aKeys) {
        await reqToPromise(aStore.delete(k));
      }

      const jStore = tx.objectStore(STORES.JOBS);
      const jKeys = await reqToPromise(jStore.index('by_projectId').getAllKeys(id));
      for (const k of jKeys) {
        await reqToPromise(jStore.delete(k));
      }

      await reqToPromise(pStore.delete(id));
      return true;
    }
  );
}

// ============================================================================
// Uploads (image Blobs stored locally in browser IndexedDB)
// ============================================================================

export async function saveUpload(upload: LocalUploadRecord): Promise<LocalUploadRecord> {
  const record: LocalUploadRecord = {
    ...upload,
    sizeBytes: upload.sizeBytes || upload.blob.size,
    contentType: upload.contentType || upload.blob.type || 'application/octet-stream',
    createdAt: upload.createdAt || nowIso(),
  };
  await runTransaction(STORES.UPLOADS, 'readwrite', (tx) =>
    reqToPromise(tx.objectStore(STORES.UPLOADS).put(record))
  );
  return record;
}

export async function getUpload(id: string): Promise<LocalUploadRecord | null> {
  const res = await runTransaction(STORES.UPLOADS, 'readonly', (tx) =>
    reqToPromise(tx.objectStore(STORES.UPLOADS).get(id))
  );
  return (res as LocalUploadRecord | undefined) ?? null;
}

// ============================================================================
// Artifacts (STL / OBJ / PLY / GLB / PNG Blobs stored locally)
// ============================================================================

export async function saveArtifact(artifact: LocalArtifactRecord): Promise<LocalArtifactRecord> {
  const ts = nowIso();
  const record: LocalArtifactRecord = {
    ...artifact,
    sizeBytes: artifact.sizeBytes || artifact.blob.size,
    contentType: artifact.contentType || artifact.blob.type || 'application/octet-stream',
    createdAt: artifact.createdAt || ts,
    updatedAt: ts,
  };
  await runTransaction(STORES.ARTIFACTS, 'readwrite', (tx) =>
    reqToPromise(tx.objectStore(STORES.ARTIFACTS).put(record))
  );
  return record;
}

export async function getProjectArtifacts(projectId: string): Promise<LocalArtifactRecord[]> {
  const items = await runTransaction(STORES.ARTIFACTS, 'readonly', (tx) =>
    reqToPromise(tx.objectStore(STORES.ARTIFACTS).index('by_projectId').getAll(projectId))
  );
  return ((items as LocalArtifactRecord[]) || []).sort((a, b) => a.name.localeCompare(b.name));
}

export async function deleteProjectArtifacts(projectId: string): Promise<number> {
  return runTransaction(STORES.ARTIFACTS, 'readwrite', async (tx) => {
    const store = tx.objectStore(STORES.ARTIFACTS);
    const keys = await reqToPromise(store.index('by_projectId').getAllKeys(projectId));
    for (const k of keys) {
      await reqToPromise(store.delete(k));
    }
    return keys.length;
  });
}

// ============================================================================
// Jobs
// ============================================================================

export async function saveJob(job: LocalJobRecord): Promise<LocalJobRecord> {
  const ts = nowIso();
  const record: LocalJobRecord = {
    ...job,
    createdAt: job.createdAt || ts,
    updatedAt: job.updatedAt || ts,
  };
  await runTransaction(STORES.JOBS, 'readwrite', (tx) =>
    reqToPromise(tx.objectStore(STORES.JOBS).put(record))
  );
  return record;
}

export async function updateJob(
  id: string,
  patch: Partial<Omit<LocalJobRecord, 'id' | 'createdAt'>>
): Promise<LocalJobRecord | null> {
  return runTransaction(STORES.JOBS, 'readwrite', async (tx) => {
    const store = tx.objectStore(STORES.JOBS);
    const existing = (await reqToPromise(store.get(id))) as LocalJobRecord | undefined;
    if (!existing) return null;
    const updated: LocalJobRecord = {
      ...existing,
      ...patch,
      id: existing.id,
      createdAt: existing.createdAt,
      updatedAt: nowIso(),
    };
    await reqToPromise(store.put(updated));
    return updated;
  });
}

export async function getProjectJobs(projectId: string): Promise<LocalJobRecord[]> {
  const items = await runTransaction(STORES.JOBS, 'readonly', (tx) =>
    reqToPromise(tx.objectStore(STORES.JOBS).index('by_projectId').getAll(projectId))
  );
  const list = (items as LocalJobRecord[]) || [];
  list.sort((a, b) => (b.updatedAt || b.createdAt).localeCompare(a.updatedAt || a.createdAt));
  return list;
}

// ============================================================================
// Settings (optional helper for the settings store)
// ============================================================================

export async function saveSetting<T>(key: string, value: T): Promise<LocalSettingRecord<T>> {
  const record: LocalSettingRecord<T> = { key, value, updatedAt: nowIso() };
  await runTransaction(STORES.SETTINGS, 'readwrite', (tx) =>
    reqToPromise(tx.objectStore(STORES.SETTINGS).put(record))
  );
  return record;
}

export async function getSetting<T>(key: string): Promise<T | null> {
  const res = await runTransaction(STORES.SETTINGS, 'readonly', (tx) =>
    reqToPromise(tx.objectStore(STORES.SETTINGS).get(key))
  );
  return res ? ((res as LocalSettingRecord<T>).value ?? null) : null;
}

// ============================================================================
// Explicit Clear (NEVER called automatically!)
// ============================================================================

export async function clearAllLocalData(): Promise<void> {
  await runTransaction(
    [STORES.PROJECTS, STORES.UPLOADS, STORES.ARTIFACTS, STORES.JOBS, STORES.SETTINGS],
    'readwrite',
    async (tx) => {
      for (const name of Object.values(STORES)) {
        await reqToPromise(tx.objectStore(name).clear());
      }
    }
  );
}

export {
  DB_NAME,
  DB_VERSION,
  STORES,
  formatBytes,
  getStorageEstimate,
  openDatabase,
  requestPersistentStorage,
};

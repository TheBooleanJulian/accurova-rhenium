// IndexedDB references to the visitor's own media files (FileSystemHandle, or a File for the plain file-picker
// fallback). No media bytes are uploaded; handles let the browser find the same file again after a reload.

const DB_NAME = 'rhenium-handles';
const STORE = 'handles';

function openDb(idb = globalThis.indexedDB) {
  if (!idb) return Promise.reject(new Error('IndexedDB is not available'));
  return new Promise((resolve, reject) => {
    const req = idb.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Could not open the file reference store'));
  });
}

function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('File reference store failed'));
    tx.onabort = () => reject(tx.error || new Error('File reference store aborted'));
  });
}

export function mediaKey(projectName, mediaId) { return `project:${projectName}:media:${mediaId}`; }

export async function putMediaRef(projectName, mediaId, entry, idb = globalThis.indexedDB) {
  // entry: {name, size, type, handle?: FileSystemFileHandle, file?: File, role?}
  const db = await openDb(idb);
  const tx = db.transaction(STORE, 'readwrite');
  tx.objectStore(STORE).put(entry, mediaKey(projectName, mediaId));
  await txDone(tx);
  db.close?.();
}

export async function getMediaRef(projectName, mediaId, idb = globalThis.indexedDB) {
  const db = await openDb(idb);
  const tx = db.transaction(STORE, 'readonly');
  const req = tx.objectStore(STORE).get(mediaKey(projectName, mediaId));
  const entry = await new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });
  db.close?.();
  return entry;
}

export async function deleteMediaRef(projectName, mediaId, idb = globalThis.indexedDB) {
  const db = await openDb(idb);
  const tx = db.transaction(STORE, 'readwrite');
  tx.objectStore(STORE).delete(mediaKey(projectName, mediaId));
  await txDone(tx);
  db.close?.();
}

export async function deleteProjectRefs(projectName, mediaIds = [], idb = globalThis.indexedDB) {
  const db = await openDb(idb);
  const tx = db.transaction(STORE, 'readwrite');
  const store = tx.objectStore(STORE);
  for (const id of mediaIds) store.delete(mediaKey(projectName, id));
  // Also sweep keys with the project prefix in case metadata was lost.
  const req = store.getAllKeys();
  const keys = await new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
  const prefix = `project:${projectName}:`;
  for (const k of keys) if (typeof k === 'string' && k.startsWith(prefix)) store.delete(k);
  await txDone(tx);
  db.close?.();
}

// ---- resolving handles/files to a readable File ------------------------------------------------

export async function handlePermission(handle, mode = 'read', request = false) {
  if (!handle || typeof handle.queryPermission !== 'function') return 'granted';
  try {
    let state = await handle.queryPermission({ mode });
    if (state === 'granted') return state;
    if (state === 'prompt' && request && typeof handle.requestPermission === 'function') state = await handle.requestPermission({ mode });
    return state || 'denied';
  } catch { return 'denied'; }
}

// Returns {ok:true, file} or {ok:false, reason:'missing'|'permission'|'gone'}. Set request=true only from a gesture.
export async function resolveMediaRef(entry, { request = false } = {}) {
  if (!entry) return { ok: false, reason: 'missing' };
  if (entry.file instanceof Blob) return { ok: true, file: entry.file };
  if (entry.handle && typeof entry.handle.getFile === 'function') {
    try {
      const state = await handlePermission(entry.handle, 'read', request);
      if (state !== 'granted') return { ok: false, reason: state === 'prompt' ? 'permission' : 'gone' };
      const file = await entry.handle.getFile();
      return { ok: true, file };
    } catch { return { ok: false, reason: 'gone' }; }
  }
  return { ok: false, reason: 'missing' };
}

// Minimal promise wrapper over IndexedDB. Two stores:
//   meta    — public (params, salts, wrapped VEK). No secrets in clear.
//   records — { id, updatedAt, payload:{iv,ct} } — ciphertext only.
const DB_NAME = 'dialock';
const DB_VERSION = 1;

let dbPromise = null;

export function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (!('indexedDB' in window)) return reject(new Error('IndexedDB unavailable in this browser mode'));
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'k' });
      if (!db.objectStoreNames.contains('records')) {
        const s = db.createObjectStore('records', { keyPath: 'id' });
        s.createIndex('updatedAt', 'updatedAt');
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB open failed'));
    req.onblocked = () => reject(new Error('IndexedDB blocked — close other tabs'));
  });
  return dbPromise;
}

function tx(store, mode = 'readonly') {
  return openDb().then(db => db.transaction(store, mode).objectStore(store));
}

/** Run a write inside a transaction and reject if the transaction aborts. */
async function write(storeName, fn) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(storeName, 'readwrite');
    const store = transaction.objectStore(storeName);
    let result;
    transaction.oncomplete = () => resolve(result);
    transaction.onerror = () => reject(transaction.error || new Error('transaction failed'));
    transaction.onabort = () => reject(transaction.error || new Error('transaction aborted — storage may be full or evicted'));
    try {
      const req = fn(store);
      if (req) req.onsuccess = () => { result = req.result; };
    } catch (err) {
      try { transaction.abort(); } catch { /* already aborting */ }
      reject(err);
    }
  });
}
function wrap(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function metaGet(k) {
  const row = await wrap((await tx('meta')).get(k));
  return row ? row.v : undefined;
}
export async function metaSet(k, v) {
  return write('meta', (store) => store.put({ k, v }));
}
export async function metaClear() {
  return write('meta', (store) => store.clear());
}

export async function recordsAll() {
  return wrap((await tx('records')).getAll());
}
export async function recordsPut(rec) {
  return write('records', (store) => store.put(rec));
}
export async function recordsDelete(id) {
  return write('records', (store) => store.delete(id));
}
export async function recordsClear() {
  return write('records', (store) => store.clear());
}

export async function estimateUsage() {
  if (!navigator.storage?.estimate) return null;
  try { return await navigator.storage.estimate(); } catch { return null; }
}

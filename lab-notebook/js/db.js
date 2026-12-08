// Tiny IndexedDB wrapper. All data stays in the browser on this device.
const DB_NAME = "lab-notebook";
const DB_VERSION = 2;
export const STORES = ["entries", "chapters", "meta", "figures", "claims", "alerts"];

let dbPromise;
function open() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        for (const s of STORES) {
          if (!db.objectStoreNames.contains(s)) db.createObjectStore(s, { keyPath: "id" });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbPromise;
}

async function tx(store, mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const s = t.objectStore(store);
    const result = fn(s);
    t.oncomplete = () => resolve(result && "result" in result ? result.result : result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

export const getAll = (store) => tx(store, "readonly", (s) => s.getAll());
export const get = (store, id) => tx(store, "readonly", (s) => s.get(id));
export const put = (store, obj) => tx(store, "readwrite", (s) => s.put(obj)).then(() => obj);
export const del = (store, id) => tx(store, "readwrite", (s) => s.delete(id));
export const clear = (store) => tx(store, "readwrite", (s) => s.clear());

export function uid() {
  return (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
}

export async function exportAll() {
  const out = { app: "lab-notebook", version: 1, exportedAt: new Date().toISOString() };
  for (const s of STORES) out[s] = await getAll(s);
  return out;
}

export async function importAll(data, { replace = false } = {}) {
  if (!data || data.app !== "lab-notebook") throw new Error("Not a Lab Notebook backup file.");
  for (const s of STORES) {
    if (replace) await clear(s);
    for (const obj of data[s] || []) await put(s, obj);
  }
}

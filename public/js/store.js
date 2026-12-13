// Browser storage: preferences + learned timings (localStorage) and the image gallery (IndexedDB).

const PREFS_KEY = 'lumen:prefs';
const TIMES_KEY = 'lumen:times';
const CHAT_KEY = 'lumen:chat';
const MAX_CHAT_MESSAGES = 40;

const read = (key, fallback) => {
  try {
    const v = JSON.parse(localStorage.getItem(key));
    return v ?? fallback;
  } catch {
    return fallback;
  }
};
const write = (key, value) => {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* storage full or blocked */ }
};

let prefsCache = read(PREFS_KEY, {});
export const prefs = {
  get: (key, fallback) => prefsCache[key] ?? fallback,
  set: (key, value) => {
    prefsCache = { ...prefsCache, [key]: value };
    write(PREFS_KEY, prefsCache);
  },
};

// Typical time per model (ms), learned in this browser so progress bars match reality.
const DEFAULT_ETA = {
  'flux-2-klein-4b': 7000, 'flux-schnell': 5000, 'flux-2-klein-9b': 9000, 'flux-2-pro': 10000,
  'flux-2-dev': 25000, phoenix: 14000, 'lucid-origin': 16000,
};
export const eta = (model) => read(TIMES_KEY, {})[model] || DEFAULT_ETA[model] || 10000;
export function recordTime(model, ms) {
  const times = read(TIMES_KEY, {});
  const prev = times[model];
  write(TIMES_KEY, { ...times, [model]: Math.round(prev ? prev * 0.7 + ms * 0.3 : ms) });
}

export const chatStore = {
  load: () => read(CHAT_KEY, []).filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string'),
  save: (messages) => write(CHAT_KEY, messages.slice(-MAX_CHAT_MESSAGES)),
};

// ---------------------------------------------------------------- IndexedDB gallery
const DB_NAME = 'lumen-studio';
const DB_VERSION = 2;
const STORE = 'batches';
const MAX_BATCHES = 40;

let dbPromise = null;
let memory = []; // used when IndexedDB is unavailable (private mode)

function openDb() {
  if (!('indexedDB' in window)) return Promise.resolve(null);
  dbPromise ??= new Promise((resolve) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (db.objectStoreNames.contains('images')) db.deleteObjectStore('images'); // v1 layout
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'id' }).createIndex('created', 'created');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null);
    req.onblocked = () => resolve(null);
  });
  return dbPromise;
}

function tx(db, mode, fn) {
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const result = fn(t.objectStore(STORE));
    t.oncomplete = () => resolve(result?.result ?? result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

export async function listBatches() {
  const db = await openDb();
  const all = db ? await tx(db, 'readonly', (s) => s.getAll()) : memory;
  return [...all].sort((a, b) => b.created - a.created);
}

// Stores a batch without transient fields (object URLs), then trims the oldest beyond the cap.
export async function saveBatch(batch) {
  const record = { ...batch, images: batch.images.map(({ url, ...img }) => img) };
  const db = await openDb();
  if (!db) {
    memory = [record, ...memory.filter((b) => b.id !== record.id)].slice(0, MAX_BATCHES);
    return;
  }
  await tx(db, 'readwrite', (s) => s.put(record));
  const all = await listBatches();
  const extra = all.slice(MAX_BATCHES);
  if (extra.length) await tx(db, 'readwrite', (s) => extra.forEach((b) => s.delete(b.id)));
}

export async function deleteBatch(id) {
  const db = await openDb();
  if (!db) { memory = memory.filter((b) => b.id !== id); return; }
  await tx(db, 'readwrite', (s) => s.delete(id));
}

export async function clearBatches() {
  const db = await openDb();
  if (!db) { memory = []; return; }
  await tx(db, 'readwrite', (s) => s.clear());
}

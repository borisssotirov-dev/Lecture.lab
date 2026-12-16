// Local storage in IndexedDB. Nothing leaves the device except the AI requests the user starts.

const DB_NAME = 'lecturelab';
const DB_VERSION = 1;
let dbPromise;

function open() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('lectures')) {
        db.createObjectStore('lectures', { keyPath: 'id' }).createIndex('course', 'course');
      }
      if (!db.objectStoreNames.contains('cards')) {
        const s = db.createObjectStore('cards', { keyPath: 'id' });
        s.createIndex('lectureId', 'lectureId');
        s.createIndex('due', 'srs.due');
      }
      if (!db.objectStoreNames.contains('quizzes')) {
        db.createObjectStore('quizzes', { keyPath: 'id' }).createIndex('lectureId', 'lectureId');
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function done(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('Transaction aborted'));
  });
}

function wrap(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export function uid() {
  return (crypto.randomUUID && crypto.randomUUID()) || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

export async function all(store) {
  const db = await open();
  return wrap(db.transaction(store).objectStore(store).getAll());
}

export async function get(store, id) {
  const db = await open();
  return wrap(db.transaction(store).objectStore(store).get(id));
}

export async function byIndex(store, index, value) {
  const db = await open();
  return wrap(db.transaction(store).objectStore(store).index(index).getAll(value));
}

export async function put(store, ...items) {
  const db = await open();
  const tx = db.transaction(store, 'readwrite');
  const s = tx.objectStore(store);
  items.flat().forEach((item) => s.put(item));
  return done(tx);
}

export async function remove(store, id) {
  const db = await open();
  const tx = db.transaction(store, 'readwrite');
  tx.objectStore(store).delete(id);
  return done(tx);
}

/** Delete a lecture together with its cards and quizzes. */
export async function removeLecture(id) {
  const db = await open();
  const tx = db.transaction(['lectures', 'cards', 'quizzes'], 'readwrite');
  tx.objectStore('lectures').delete(id);
  for (const store of ['cards', 'quizzes']) {
    const idx = tx.objectStore(store).index('lectureId');
    idx.openKeyCursor(IDBKeyRange.only(id)).onsuccess = (e) => {
      const cur = e.target.result;
      if (cur) {
        tx.objectStore(store).delete(cur.primaryKey);
        cur.continue();
      }
    };
  }
  return done(tx);
}

export async function exportAll() {
  const [lectures, cards, quizzes] = await Promise.all([all('lectures'), all('cards'), all('quizzes')]);
  return { app: 'lecturelab', version: 1, exportedAt: new Date().toISOString(), lectures, cards, quizzes };
}

export async function importAll(data) {
  if (!data || data.app !== 'lecturelab') throw new Error('This file is not a LectureLab backup.');
  const db = await open();
  const tx = db.transaction(['lectures', 'cards', 'quizzes'], 'readwrite');
  for (const store of ['lectures', 'cards', 'quizzes']) {
    for (const item of data[store] || []) if (item && item.id) tx.objectStore(store).put(item);
  }
  await done(tx);
  return { lectures: (data.lectures || []).length, cards: (data.cards || []).length };
}

export async function wipe() {
  const db = await open();
  const tx = db.transaction(['lectures', 'cards', 'quizzes'], 'readwrite');
  ['lectures', 'cards', 'quizzes'].forEach((s) => tx.objectStore(s).clear());
  return done(tx);
}

// Settings are small and synchronous, so they live in localStorage.
const SETTINGS_KEY = 'lecturelab.settings';
export const DEFAULT_SETTINGS = {
  provider: 'gemini',
  apiKey: '',
  model: '',
  url: '',
  language: 'auto',
  cardCount: 12,
  quizCount: 8,
  dailyNew: 20,
  chunkChars: 24000,
};

export function loadSettings() {
  try {
    return { ...DEFAULT_SETTINGS, ...JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}') };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(s) {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(s));
}

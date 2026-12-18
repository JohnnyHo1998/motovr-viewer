// Model library stored inside this device's browser (IndexedDB), so the headset can keep GLB files
// without any server. Files never leave the device.
const DB = 'motovr';
const STORE = 'models';

function open() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'name' });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx(mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const r = fn(t.objectStore(STORE));
    t.oncomplete = () => resolve(r && 'result' in r ? r.result : undefined);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error('儲存空間不足或被拒絕'));
  });
}

export const library = {
  async list() {
    try {
      const all = await tx('readonly', (s) => s.getAll());
      return (all || []).map(({ name, size, added }) => ({ name, size, added })).sort((a, b) => a.name.localeCompare(b.name));
    } catch (e) {
      console.warn('library list failed', e);
      return [];
    }
  },
  async add(file) {
    const blob = new Blob([await file.arrayBuffer()], { type: 'model/gltf-binary' });
    await tx('readwrite', (s) => s.put({ name: file.name, size: blob.size, added: new Date().toISOString(), blob }));
    navigator.storage?.persist?.().catch(() => {});
  },
  async get(name) {
    const rec = await tx('readonly', (s) => s.get(name));
    return rec ? rec.blob : null;
  },
  async remove(name) {
    await tx('readwrite', (s) => s.delete(name));
  },
  async usage() {
    try {
      const e = await navigator.storage.estimate();
      return e;
    } catch {
      return null;
    }
  },
};

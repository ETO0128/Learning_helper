// 基于 IndexedDB 的轻量图片本地存储（避免撑爆 localStorage 5MB 上限）
// 自动保留最近 80 张题目/草稿图，超限自动清理最旧图片。

const DB_NAME = "lh_images_db_v1";
const STORE_NAME = "images";
const MAX_IMAGES = 80;

// 内存缓存，避免同一会话反复读盘闪烁
const memCache = new Map();
let dbPromise = null;

function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB unavailable"));
      return;
    }
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: "id" });
        store.createIndex("createdAt", "createdAt", { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

export async function saveImageToDb(dataUrl) {
  if (!dataUrl) return "";
  const id = `img_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  memCache.set(id, dataUrl);
  try {
    const db = await openDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).put({ id, dataUrl, createdAt: Date.now() });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    pruneOldImages(db).catch(() => {});
  } catch {
    // 降级：仅保留在当前会话内存
  }
  return id;
}

export async function getImageFromDb(id) {
  if (!id) return "";
  if (memCache.has(id)) return memCache.get(id);
  try {
    const db = await openDb();
    const record = await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readonly");
      const req = tx.objectStore(STORE_NAME).get(id);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    if (record?.dataUrl) {
      memCache.set(id, record.dataUrl);
      return record.dataUrl;
    }
  } catch {
    // ignore
  }
  return "";
}

export async function deleteImagesFromDb(ids = []) {
  const valid = ids.filter(Boolean);
  if (valid.length === 0) return;
  valid.forEach((id) => memCache.delete(id));
  try {
    const db = await openDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      valid.forEach((id) => store.delete(id));
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // ignore
  }
}

async function pruneOldImages(db) {
  const keys = await new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readonly");
    const idx = tx.objectStore(STORE_NAME).index("createdAt");
    const req = idx.getAllKeys();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
  if (keys.length <= MAX_IMAGES) return;
  const toDelete = keys.slice(0, keys.length - MAX_IMAGES);
  await deleteImagesFromDb(toDelete);
}

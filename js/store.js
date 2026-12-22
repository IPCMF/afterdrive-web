// Key storage (IndexedDB, as a non-extractable CryptoKey) and decryption of the phone's files.
// File format: "MLE1" + 12-byte IV + AES-GCM(gzip(JSON)), with the file's path as associated data.

const DB = 'afterdrive', STORE = 'keys';

function idb() {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function idbDo(mode, fn) {
  const db = await idb();
  return new Promise((res, rej) => {
    const tx = db.transaction(STORE, mode);
    const req = fn(tx.objectStore(STORE));
    tx.oncomplete = () => res(req && req.result);
    tx.onerror = () => rej(tx.error);
  });
}

function b64urlDecode(s) {
  s = s.replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  return Uint8Array.from(atob(s), c => c.charCodeAt(0));
}

/** Takes the key out of the address (#k=...), saves it on this device and removes it from the address bar. */
export async function takeKeyFromUrl() {
  const m = location.hash.match(/^#k=([A-Za-z0-9_-]{43})/);
  if (!m) return false;
  const raw = b64urlDecode(m[1]);
  const key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['decrypt']);
  raw.fill(0);
  await idbDo('readwrite', s => s.put(key, 'data'));
  history.replaceState(null, '', location.pathname + location.search);
  return true;
}

export const loadKey = () => idbDo('readonly', s => s.get('data'));
export const forgetKey = () => idbDo('readwrite', s => s.delete('data'));

const MAGIC = [77, 76, 69, 49]; // "MLE1"

export async function fetchDecrypted(key, path, { fresh = false, meta = null } = {}) {
  const url = path + (fresh ? '?v=' + Date.now() : '');
  const r = await fetch(url, { cache: fresh ? 'no-store' : 'default' });
  if (!r.ok) throw new Error(r.status === 404 ? 'not-found' : 'HTTP ' + r.status);
  if (meta) meta.lastModified = r.headers.get('Last-Modified');
  const buf = new Uint8Array(await r.arrayBuffer());
  if (!MAGIC.every((b, i) => buf[i] === b)) throw new Error('Not an Afterdrive file');
  let plain;
  try {
    plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: buf.slice(4, 16), additionalData: new TextEncoder().encode(path) }, key, buf.slice(16));
  } catch { throw new Error('wrong-key'); }
  const stream = new Blob([plain]).stream().pipeThrough(new DecompressionStream('gzip'));
  return await new Response(stream).json();
}

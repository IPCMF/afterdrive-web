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

/** What was typed, tidied: capitals, no dashes or spaces, and the letters the phone never uses read as the digits they look like. */
export const tidyCode = t => t.toUpperCase().replace(/[^0-9A-Z]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');

/**
 * Setup without a camera: opens the key file the phone uploaded, using the code it shows.
 * Format (see SetupCode.kt): "MLK1" + 16-byte salt + 12-byte IV + AES-GCM(key), key stretched with PBKDF2.
 */
export async function unlockWithCode(typed) {
  const path = 'data/unlock.bin', enc = new TextEncoder();
  const r = await fetch(path + '?v=' + Date.now(), { cache: 'no-store' });
  if (!r.ok) throw new Error(r.status === 404 ? 'not-found' : 'HTTP ' + r.status);
  const buf = new Uint8Array(await r.arrayBuffer());
  if (String.fromCharCode(...buf.slice(0, 4)) !== 'MLK1') throw new Error('Not a setup file');
  const base = await crypto.subtle.importKey('raw', enc.encode(tidyCode(typed)), 'PBKDF2', false, ['deriveKey']);
  const lock = await crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt: buf.slice(4, 20), iterations: 210000 },
    base, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
  let raw;
  try { raw = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: buf.slice(20, 32), additionalData: enc.encode(path) }, lock, buf.slice(32))); }
  catch { throw new Error('wrong-code'); }
  const key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['decrypt']);
  raw.fill(0);
  await idbDo('readwrite', s => s.put(key, 'data'));
}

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

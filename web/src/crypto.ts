// End-to-end encryption. Everything is encrypted here, in the browser, with keys the server never sees.
//
//   master secret (32 random bytes, made once per person)
//     ├─ wrapped with AES-GCM under PBKDF2-SHA256(passphrase, 600k) → stored on the server as the "vault"
//     ├─ shown once as the recovery key
//     └─ HKDF-SHA256 →  enc key   (AES-256-GCM, non-extractable; encrypts every item)
//                    →  vault token (32 bytes; the server keeps only its SHA-256 and wants it on every call,
//                                    so an SSO session without the key can't read or delete anything)
//
// Each ciphertext is iv(12) || AES-GCM(data) with associated data naming exactly what it is
// (item id, kind, chunk number and count), so the server can't swap, reorder or truncate pieces.

const te = new TextEncoder();
const td = new TextDecoder();
const subtle = crypto.subtle;

export const PBKDF2_ITERATIONS = 600_000;

export interface Vault {
  v: 1;
  kdf: 'PBKDF2-SHA256';
  iter: number;
  salt: string;
  iv: string;
  wrapped: string;
}

export interface Keys {
  enc: CryptoKey;
  token: string; // base64url
}

// ---- encoding helpers ----

export function toB64(b: ArrayBuffer | Uint8Array): string {
  const u = b instanceof Uint8Array ? b : new Uint8Array(b);
  let s = '';
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
}

export function fromB64(s: string): Uint8Array<ArrayBuffer> {
  const bin = atob(s);
  const u = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  return u;
}



const B32 = 'abcdefghijklmnopqrstuvwxyz234567';

function base32(u: Uint8Array): string {
  let bits = 0, value = 0, out = '';
  for (const byte of u) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

function unbase32(s: string): Uint8Array<ArrayBuffer> {
  const clean = s.toLowerCase().replace(/[^a-z2-7]/g, '');
  const out: number[] = [];
  let bits = 0, value = 0;
  for (const ch of clean) {
    value = (value << 5) | B32.indexOf(ch);
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return new Uint8Array(out);
}

/** A new item id: 26 base32 characters (130 random bits). */
export function newId(): string {
  return base32(crypto.getRandomValues(new Uint8Array(17))).slice(0, 26);
}

// ---- keys ----

async function deriveKeys(master: Uint8Array<ArrayBuffer>): Promise<Keys> {
  const hk = await subtle.importKey('raw', master, 'HKDF', false, ['deriveKey', 'deriveBits']);
  const salt = new Uint8Array(32);
  const enc = await subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt, info: te.encode('ferry/enc/v1') },
    hk, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'],
  );
  const bits = await subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info: te.encode('ferry/auth/v1') }, hk, 256);
  return { enc, token: toB64url(bits) };
}

async function passphraseKey(pass: string, salt: Uint8Array<ArrayBuffer>, iter: number): Promise<CryptoKey> {
  const base = await subtle.importKey('raw', te.encode(pass.normalize('NFKC')), 'PBKDF2', false, ['deriveKey']);
  return subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: iter }, base,
    { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

const vaultAAD = (user: string) => te.encode(`ferry/vault/v1/${user}`);

async function wrap(user: string, master: Uint8Array<ArrayBuffer>, pass: string): Promise<Vault> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await passphraseKey(pass, salt, PBKDF2_ITERATIONS);
  const wrapped = await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: vaultAAD(user) }, key, master);
  return { v: 1, kdf: 'PBKDF2-SHA256', iter: PBKDF2_ITERATIONS, salt: toB64(salt), iv: toB64(iv), wrapped: toB64(wrapped) };
}

/** Recovery key text: the master secret in base32, in groups of four. */
export function recoveryText(master: Uint8Array): string {
  return base32(master).toUpperCase().match(/.{1,4}/g)!.join('-');
}

export interface Unlocked {
  keys: Keys;
  master: Uint8Array<ArrayBuffer>;
}

/** First visit: a new master secret wrapped under the passphrase. */
export async function createVault(user: string, pass: string): Promise<Unlocked & { vault: Vault; recovery: string }> {
  const master = crypto.getRandomValues(new Uint8Array(32));
  const vault = await wrap(user, master, pass);
  return { vault, master, keys: await deriveKeys(master), recovery: recoveryText(master) };
}

/** Unlock with the passphrase. Throws if it's wrong. */
export async function unlockWithPassphrase(user: string, vault: Vault, pass: string): Promise<Unlocked> {
  const key = await passphraseKey(pass, fromB64(vault.salt), vault.iter);
  let master: Uint8Array<ArrayBuffer>;
  try {
    master = new Uint8Array(await subtle.decrypt({ name: 'AES-GCM', iv: fromB64(vault.iv), additionalData: vaultAAD(user) }, key, fromB64(vault.wrapped)));
  } catch {
    throw new Error('wrong_passphrase');
  }
  return { master, keys: await deriveKeys(master) };
}

/** Unlock with the recovery key. The caller checks the token against the server. */
export async function unlockWithRecovery(text: string): Promise<Unlocked> {
  const master = unbase32(text);
  if (master.length < 32) throw new Error('bad_recovery_key');
  const m = master.slice(0, 32);
  return { master: m, keys: await deriveKeys(m) };
}

/** Same master secret under a new passphrase. */
export function rewrap(user: string, master: Uint8Array<ArrayBuffer>, pass: string): Promise<Vault> {
  return wrap(user, master, pass);
}

// ---- data ----

export async function encrypt(key: CryptoKey, data: BufferSource, aad: string): Promise<Uint8Array<ArrayBuffer>> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: te.encode(aad) }, key, data));
  const out = new Uint8Array(12 + ct.length);
  out.set(iv);
  out.set(ct, 12);
  return out;
}

export async function decrypt(key: CryptoKey, data: Uint8Array<ArrayBuffer>, aad: string): Promise<ArrayBuffer> {
  if (data.length < 28) throw new Error('ciphertext too short');
  return subtle.decrypt({ name: 'AES-GCM', iv: data.subarray(0, 12), additionalData: te.encode(aad) }, key, data.subarray(12));
}

export const metaAAD = (id: string, kind: string) => `ferry/meta/v1/${id}/${kind}`;
export const chunkAAD = (id: string, n: number, total: number) => `ferry/chunk/v1/${id}/${n}/${total}`;

export async function encryptJSON(key: CryptoKey, v: unknown, aad: string): Promise<Uint8Array<ArrayBuffer>> {
  return encrypt(key, te.encode(JSON.stringify(v)), aad);
}

export async function decryptJSON<T>(key: CryptoKey, data: Uint8Array<ArrayBuffer>, aad: string): Promise<T> {
  return JSON.parse(td.decode(await decrypt(key, data, aad))) as T;
}

export const encodeText = (s: string) => te.encode(s);
export const decodeText = (b: ArrayBuffer) => td.decode(b);

// ---- remembering this device ----
// The enc key is stored as a non-extractable CryptoKey: script on the page can use it,
// but nothing (not even this code) can read the key bytes back out.

// The database name is kept from the first release (Ferry), so remembered computers stay unlocked.
const DB = 'ferry', STORE = 'keys';

function idb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

async function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await idb();
  return new Promise((resolve, reject) => {
    const r = fn(db.transaction(STORE, mode).objectStore(STORE));
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  }).finally(() => db.close()) as Promise<T>;
}

export async function rememberKeys(user: string, keys: Keys): Promise<void> {
  try { await tx('readwrite', (s) => s.put({ enc: keys.enc, token: keys.token }, user)); } catch { /* private window: unlock each visit */ }
}

export async function recallKeys(user: string): Promise<Keys | null> {
  try {
    const v = await tx<{ enc: CryptoKey; token: string } | undefined>('readonly', (s) => s.get(user));
    return v && v.enc && v.token ? v : null;
  } catch {
    return null;
  }
}

export async function forgetKeys(user: string): Promise<void> {
  try { await tx('readwrite', (s) => s.delete(user)); } catch { /* nothing stored */ }
}

// ---- API tokens ----
// A token is lgt_<id>_<secret>. From the secret, HKDF gives an auth value (the server keeps
// its SHA-256) and a wrapping key that seals the master secret, so a script holding the
// token can unlock the vault, while the server, which never sees the secret, cannot.

export interface TokenMaterial {
  token: string;   // shown once to the person
  auth: string;    // base64url, sent to the server
  wrapped: string; // base64 iv||ct of the master secret
}

export function newTokenId(): string {
  return base32(crypto.getRandomValues(new Uint8Array(8))).slice(0, 12);
}

export async function makeTokenMaterial(user: string, master: Uint8Array<ArrayBuffer>, id: string): Promise<TokenMaterial> {
  const secret = crypto.getRandomValues(new Uint8Array(32));
  const hk = await subtle.importKey('raw', secret, 'HKDF', false, ['deriveKey', 'deriveBits']);
  const salt = new Uint8Array(32);
  const auth = await subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info: te.encode('ferry/token-auth/v1') }, hk, 256);
  const wrapKey = await subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt, info: te.encode('ferry/token-wrap/v1') }, hk,
    { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
  const wrapped = await encrypt(wrapKey, master, `ferry/token/v1/${user}/${id}`);
  return { token: `lgt_${id}_${toB64url(secret)}`, auth: toB64url(auth), wrapped: toB64(wrapped) };
}

// ---- share links ----
// A link carries a fresh 32-byte secret after the # (browsers never send that part to a server).
// HKDF turns it, plus PBKDF2 of the password when the link has one, into the AES-GCM key of the
// shared copy. The owner keeps the secret in owner_meta, encrypted under their own key.

export const shareMetaAAD = (id: string, kind: string) => `ferry/share-meta/v1/${id}/${kind}`;
export const shareChunkAAD = (id: string, n: number, total: number) => `ferry/share-chunk/v1/${id}/${n}/${total}`;

export function newShareSecret(): Uint8Array<ArrayBuffer> {
  return crypto.getRandomValues(new Uint8Array(32));
}

export const toB64url = (b: ArrayBuffer | Uint8Array) => toB64(b).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export const fromB64url = (s: string) => fromB64(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4));

/** The key a share is encrypted with, from the link's secret and (optionally) a password. */
export async function shareKey(id: string, secret: Uint8Array<ArrayBuffer>, password = ''): Promise<CryptoKey> {
  let material = secret;
  if (password) {
    const base = await subtle.importKey('raw', te.encode(password.normalize('NFKC')), 'PBKDF2', false, ['deriveBits']);
    const bits = new Uint8Array(await subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: te.encode(`ferry/share-pass/v1/${id}`), iterations: PBKDF2_ITERATIONS }, base, 256));
    material = new Uint8Array(secret.length + bits.length);
    material.set(secret);
    material.set(bits, secret.length);
  }
  const hk = await subtle.importKey('raw', material, 'HKDF', false, ['deriveKey']);
  return subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(32), info: te.encode('ferry/share/v1') }, hk,
    { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

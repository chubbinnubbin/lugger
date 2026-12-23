// Talks to the Lugger server and keeps the decrypted list of items in memory.
import {
  chunkAAD, decrypt, decryptJSON, encrypt, encryptJSON, fromB64, metaAAD, newId, toB64, type Keys, type Vault,
} from './crypto';

export type Kind = 'clip' | 'code' | 'note' | 'file';

/** What's inside an item's encrypted meta. */
export interface Meta {
  title?: string;   // code and notes
  name?: string;    // files and image clips
  type?: string;    // MIME type
  lang?: string;    // code language (Monaco id), '' = auto
  auto?: string;    // detected language when lang is auto, for lists
  text?: boolean;   // clip holds text
  device?: string;  // where it came from
  preview?: string; // first line of a text clip / note, for lists
}

export interface ServerItem {
  id: string;
  kind: Kind;
  meta: string; // base64 ciphertext
  size: number;
  chunks: number;
  complete: boolean;
  pinned: boolean;
  rev: number;
  created: number;
  updated: number;
  folder?: string; // files: folder id; missing = top level
}

export interface Item extends Omit<ServerItem, 'meta'> {
  meta: Meta;
  broken?: boolean; // couldn't decrypt
}

export interface Me {
  user: string;
  displayName: string;
  email: string;
  prefs: Record<string, unknown> | null;
  vault: Vault | null;
  admin: boolean;
  version: string;
  notes: string; // newest version with release notes
  chunkPlain: number;
  maxFileBytes: number;
  quotaBytes: number;
  usedBytes: number;
}

export class ApiError extends Error {
  constructor(public status: number, public code: string, public body?: any) {
    super(code);
  }
}

let keys: Keys | null = null;
let me: Me | null = null;
let onLocked: (() => void) | null = null;

export const setKeys = (k: Keys | null) => { keys = k; };
export const getKeys = () => keys;
export const whenLocked = (fn: () => void) => { onLocked = fn; };
export const meInfo = () => me!;

async function call(method: string, path: string, body?: BodyInit | object, signal?: AbortSignal): Promise<Response> {
  const headers: Record<string, string> = { 'X-Requested-With': 'fetch' };
  if (keys) headers['X-Vault-Token'] = keys.token;
  let payload: BodyInit | undefined;
  if (body instanceof Uint8Array || body instanceof Blob) {
    headers['Content-Type'] = 'application/octet-stream';
    payload = body as BodyInit;
  } else if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const res = await fetch(path, { method, headers, body: payload, signal, credentials: 'same-origin', cache: 'no-store' });
  if (res.status === 401 || (res.redirected && !res.url.startsWith(location.origin))) {
    location.reload(); // SSO session ended: Authentik signs in again
    throw new ApiError(401, 'signed_out');
  }
  if (!res.ok) {
    let data: any = null;
    try { data = await res.json(); } catch { /* not JSON */ }
    const code = data?.error || `http_${res.status}`;
    if (code === 'vault_locked' && keys) onLocked?.();
    throw new ApiError(res.status, code, data);
  }
  return res;
}

const json = async <T>(method: string, path: string, body?: object): Promise<T> => (await call(method, path, body)).json();
/** For other modules (share links) that talk to the server the same way. */
export const request = call;
export const requestJSON = json;

export async function loadMe(): Promise<Me> {
  me = await json<Me>('GET', '/api/me');
  return me;
}

export const createVault = (vault: Vault, token: string) => json('PUT', '/api/vault', { vault, token });
export const replaceVault = (vault: Vault) => json('PUT', '/api/vault', { vault });
export const resetVault = () => json('POST', '/api/vault/reset', { confirm: 'DELETE EVERYTHING' });
export const about = () => json<any>('GET', '/api/about');
export interface Release { version: string; date: string; summary: string; added?: string[]; changed?: string[]; fixed?: string[] }
export const releases = () => json<{ running: string; releases: Release[] }>('GET', '/api/releases');
export const setLogLevel = (level: string) => json('PUT', '/api/log-level', { level });

// ---- profile ----
export const savePrefs = (prefs: Record<string, unknown>) => call('PUT', '/api/profile/prefs', { prefs });

// ---- API tokens ----
export interface ApiToken {
  id: string; name: string; prefix: string; status: 'active' | 'expired' | 'revoked';
  canWrite: boolean; kinds: Kind[]; created: number; updated: number; rotated: number;
  lastUsed: number; lastUsedIp: string; expires: number; revoked: number;
}
export interface TokenFields { name: string; canWrite: boolean; kinds: Kind[]; expires: number }
export const listTokens = async () => (await json<{ tokens: ApiToken[] }>('GET', '/api/tokens')).tokens;
export const createToken = (f: TokenFields & { id: string; auth: string; wrapped: string }) => json<ApiToken>('POST', '/api/tokens', f);
export const updateToken = (id: string, f: TokenFields) => json<ApiToken>('PATCH', `/api/tokens/${id}`, f);
export const rotateToken = (id: string, auth: string, wrapped: string) => json<ApiToken>('POST', `/api/tokens/${id}/rotate`, { auth, wrapped });
export const revokeToken = (id: string) => call('DELETE', `/api/tokens/${id}`);
export const deleteUser = (user: string) => json<StorageView>('DELETE', `/api/admin/users/${encodeURIComponent(user)}`, { confirm: user });

// ---- storage limits (Settings › Storage, admins) ----

export interface Limits { maxFileBytes: number; quotaBytes: number; totalBytes: number; clipRetainDays: number }
export interface UserUsage { user: string; items: number; files: number; bytes: number; quota: number | null; lastSeen: number }
export interface StorageView { limits: Limits; defaults: Limits; usage: UserUsage[]; total: number; disk: { free: number; total: number; minFreePercent: number } }
export const getStorage = () => json<StorageView>('GET', '/api/admin/storage');
export const putStorage = (l: Limits) => json<StorageView>('PUT', '/api/admin/storage', l);
export const putUserQuota = (user: string, quota: number | null) => json<StorageView>('PUT', `/api/admin/users/${encodeURIComponent(user)}/quota`, { quota });

/** Bytes this person stores right now (from the decrypted list, so it's always current). */
export const usedBytes = () => [...items.values()].reduce((s, i) => s + i.size, 0);

/** Why an upload of size bytes won't fit, or '' if it will. Checked before encrypting anything. */
export function wontFit(size: number): string {
  const m = me!;
  if (size > m.maxFileBytes) return 'file_too_large';
  if (m.quotaBytes > 0 && usedBytes() + size > m.quotaBytes) return 'quota_full';
  return '';
}

// ---- item cache ----

const items = new Map<string, Item>();
type Listener = (kind: Kind | null, id?: string) => void;
const listeners = new Set<Listener>();

export function subscribe(fn: Listener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
const emit = (kind: Kind | null, id?: string) => listeners.forEach((f) => f(kind, id));

export function list(kind: Kind): Item[] {
  return [...items.values()].filter((i) => i.kind === kind).sort((a, b) => b.updated - a.updated || a.id.localeCompare(b.id));
}
export const get = (id: string) => items.get(id);

async function open(s: ServerItem): Promise<Item> {
  try {
    const meta = await decryptJSON<Meta>(keys!.enc, fromB64(s.meta), metaAAD(s.id, s.kind));
    return { ...s, meta };
  } catch {
    return { ...s, meta: { title: 'Cannot decrypt', name: 'Cannot decrypt' }, broken: true };
  }
}

export async function refreshAll(): Promise<void> {
  const [res] = await Promise.all([json<{ items: ServerItem[] }>('GET', '/api/items'), refreshFolders(false)]);
  const opened = await Promise.all(res.items.map(open));
  items.clear();
  for (const it of opened) items.set(it.id, it);
  emit(null);
}

// ---- folders (Files) ----
// A folder's name is encrypted like item meta, with AAD ferry/meta/v1/<id>/folder.

export interface Folder { id: string; parent: string; name: string; created: number; updated: number; broken?: boolean }
interface ServerFolder { id: string; parent?: string; meta: string; created: number; updated: number }

const folders = new Map<string, Folder>();

async function openFolder(s: ServerFolder): Promise<Folder> {
  const base = { id: s.id, parent: s.parent || '', created: s.created, updated: s.updated };
  try {
    const m = await decryptJSON<{ name: string }>(keys!.enc, fromB64(s.meta), metaAAD(s.id, 'folder'));
    return { ...base, name: m.name };
  } catch {
    return { ...base, name: 'Cannot decrypt', broken: true };
  }
}

export async function refreshFolders(notify = true): Promise<void> {
  const res = await json<{ folders: ServerFolder[] }>('GET', '/api/folders');
  const opened = await Promise.all(res.folders.map(openFolder));
  folders.clear();
  for (const f of opened) folders.set(f.id, f);
  if (notify) emit('file');
}

export const folder = (id: string) => folders.get(id);
export const allFolders = () => [...folders.values()];
export const subfolders = (parent: string) =>
  allFolders().filter((f) => f.parent === parent).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));

/** The folders from the top down to id (empty for the top level). */
export function folderTrail(id: string): Folder[] {
  const out: Folder[] = [];
  for (let f = folders.get(id); f && out.length < 64; f = folders.get(f.parent)) out.unshift(f);
  return out;
}
export const folderPath = (id: string) => folderTrail(id).map((f) => f.name).join(' / ');

/** True when maybeInside is id or anywhere under it. */
export function isWithin(maybeInside: string, id: string): boolean {
  for (let f = folders.get(maybeInside); f; f = folders.get(f.parent)) if (f.id === id) return true;
  return false;
}

async function sealFolderName(id: string, name: string) {
  return toB64(await encryptJSON(keys!.enc, { name }, metaAAD(id, 'folder')));
}

export async function createFolder(name: string, parent: string): Promise<Folder> {
  const id = newId();
  const s = await json<ServerFolder>('POST', '/api/folders', { id, parent, meta: await sealFolderName(id, name) });
  const f = { id, parent, name, created: s.created, updated: s.updated };
  folders.set(id, f);
  emit('file');
  return f;
}

export async function renameFolder(f: Folder, name: string): Promise<void> {
  await json('PATCH', `/api/folders/${f.id}`, { meta: await sealFolderName(f.id, name) });
  folders.set(f.id, { ...f, name });
  emit('file');
}

export async function moveFolder(f: Folder, parent: string): Promise<void> {
  await json('PATCH', `/api/folders/${f.id}`, { parent });
  folders.set(f.id, { ...f, parent });
  emit('file');
}

/** Deletes a folder, its subfolders and their files. */
export async function deleteFolder(f: Folder): Promise<{ folders: number; files: number }> {
  const r = await json<{ folders: number; files: number }>('DELETE', `/api/folders/${f.id}`);
  const gone = new Set(allFolders().filter((x) => isWithin(x.id, f.id)).map((x) => x.id));
  for (const id of gone) folders.delete(id);
  for (const it of list('file')) if (it.folder && gone.has(it.folder)) dropLocal(it.id);
  emit('file');
  return r;
}

export async function moveItem(it: Item, folderId: string): Promise<void> {
  const s = await json<ServerItem>('PATCH', `/api/items/${it.id}`, { folder: folderId });
  items.set(it.id, { ...it, folder: s.folder });
  emit(it.kind, it.id);
}

async function refreshOne(id: string): Promise<void> {
  try {
    const s = await json<ServerItem>('GET', `/api/items/${id}`);
    if (!s.complete) return;
    const it = await open(s);
    const prev = items.get(id);
    items.set(it.id, it);
    if (!prev || prev.rev !== it.rev) bodyCache.delete(id);
    emit(it.kind, id);
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) dropLocal(id);
  }
}

function dropLocal(id: string) {
  const it = items.get(id);
  if (!it) return;
  items.delete(id);
  bodyCache.delete(id);
  emit(it.kind, id);
}

// ---- bodies ----

const bodyCache = new Map<string, { rev: number; blob: Blob }>(); // decrypted bodies, small ones only
const BODY_CACHE_MAX = 64 << 20;

function remember(id: string, rev: number, blob: Blob) {
  if (blob.size > 8 << 20) return;
  bodyCache.set(id, { rev, blob });
  let total = 0;
  for (const v of bodyCache.values()) total += v.blob.size;
  for (const k of bodyCache.keys()) {
    if (total <= BODY_CACHE_MAX) break;
    total -= bodyCache.get(k)!.blob.size;
    bodyCache.delete(k);
  }
}

async function chunk(it: Item, n: number, signal?: AbortSignal): Promise<ArrayBuffer> {
  const res = await call('GET', `/api/items/${it.id}/chunks/${n}`, undefined, signal);
  const ct = new Uint8Array(await res.arrayBuffer());
  return decrypt(keys!.enc, ct, chunkAAD(it.id, n, it.chunks));
}

/** The whole decrypted body as a Blob. */
export async function body(it: Item, progress?: (done: number) => void, signal?: AbortSignal): Promise<Blob> {
  const hit = bodyCache.get(it.id);
  if (hit && hit.rev === it.rev) return hit.blob;
  const parts: ArrayBuffer[] = new Array(it.chunks);
  let next = 0, done = 0;
  const worker = async () => {
    while (next < it.chunks) {
      const n = next++;
      parts[n] = await chunk(it, n, signal);
      progress?.(++done / it.chunks);
    }
  };
  await Promise.all(Array.from({ length: Math.min(3, it.chunks) }, worker));
  const blob = new Blob(parts, { type: it.meta.type || 'application/octet-stream' });
  remember(it.id, it.rev, blob);
  return blob;
}

export async function bodyText(it: Item): Promise<string> {
  return (await body(it)).text();
}

/** Piece n of the decrypted body (from the in-memory copy when there is one). */
export async function itemChunk(it: Item, n: number, signal?: AbortSignal): Promise<ArrayBuffer> {
  const hit = bodyCache.get(it.id);
  if (hit && hit.rev === it.rev) {
    const plain = me!.chunkPlain;
    return hit.blob.slice(n * plain, Math.min(it.size, (n + 1) * plain)).arrayBuffer();
  }
  return chunk(it, n, signal);
}

/** The decrypted body piece by piece, in order, fetching up to three pieces ahead. For archives. */
export async function* bodyChunks(it: Item, signal?: AbortSignal): AsyncGenerator<Uint8Array> {
  const hit = bodyCache.get(it.id);
  if (hit && hit.rev === it.rev) {
    yield new Uint8Array(await hit.blob.arrayBuffer());
    return;
  }
  const ahead: Promise<ArrayBuffer>[] = [];
  let next = 0;
  const fill = () => { while (next < it.chunks && ahead.length < 3) ahead.push(chunk(it, next++, signal)); };
  try {
    for (fill(); ahead.length; fill()) yield new Uint8Array(await ahead.shift()!);
  } finally {
    // Stopped early: don't leave rejected fetches unobserved.
    for (const p of ahead) p.catch(() => {});
  }
}

/** Streams a large file to disk chunk by chunk (Edge/Chrome: File System Access). */
export async function streamTo(it: Item, writable: FileSystemWritableFileStream, progress?: (d: number) => void, signal?: AbortSignal) {
  for (let n = 0; n < it.chunks; n++) {
    await writable.write(await chunk(it, n, signal));
    progress?.((n + 1) / it.chunks);
  }
  await writable.close();
}

// ---- writing ----

export interface UploadOpts {
  pinned?: boolean;
  folder?: string; // files only
  progress?: (done: number) => void;
  signal?: AbortSignal;
}

/** Encrypts and uploads data as a new item. Small items take one request; big ones go in 4 MiB chunks, 3 at a time. */
export async function create(kind: Kind, meta: Meta, data: Blob, opts: UploadOpts = {}): Promise<Item> {
  const k = keys!.enc;
  const id = newId();
  mine.add(id);
  const size = data.size;
  const plain = me!.chunkPlain;
  const chunks = Math.max(1, Math.ceil(size / plain));
  const metaCT = toB64(await encryptJSON(k, meta, metaAAD(id, kind)));
  const base = { id, kind, meta: metaCT, size, chunks, pinned: !!opts.pinned, ...(opts.folder ? { folder: opts.folder } : {}) };
  let created: ServerItem;
  // The bytes actually sent, for the body cache. Not data itself: a File reads from disk each
  // time, and fails (or hangs, in Safari) once the file there is changed or deleted.
  const sent: ArrayBuffer[] | null = size <= 8 << 20 ? new Array(chunks) : null;
  if (chunks === 1) {
    const buf = await data.arrayBuffer();
    if (sent) sent[0] = buf;
    const ct = await encrypt(k, buf, chunkAAD(id, 0, 1));
    created = await json<ServerItem>('POST', '/api/items', { ...base, body: toB64(ct) });
    opts.progress?.(1);
  } else {
    await json('POST', '/api/items', base);
    let next = 0, done = 0;
    const worker = async () => {
      while (next < chunks) {
        if (opts.signal?.aborted) throw new DOMException('cancelled', 'AbortError');
        const n = next++;
        const slice = await data.slice(n * plain, Math.min(size, (n + 1) * plain)).arrayBuffer();
        if (sent) sent[n] = slice;
        const ct = await encrypt(k, slice, chunkAAD(id, n, chunks));
        for (let attempt = 0; ; attempt++) {
          try {
            await call('PUT', `/api/items/${id}/chunks/${n}`, ct, opts.signal);
            break;
          } catch (e) {
            if (attempt >= 3 || (e instanceof ApiError && e.status < 500 && e.status !== 429) || opts.signal?.aborted) throw e;
            await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
          }
        }
        opts.progress?.(++done / chunks);
      }
    };
    try {
      await Promise.all(Array.from({ length: Math.min(3, chunks) }, worker));
    } catch (e) {
      call('DELETE', `/api/items/${id}`).catch(() => {});
      throw e;
    }
    created = await json<ServerItem>('POST', `/api/items/${id}/complete`);
  }
  const it: Item = { ...created, meta };
  items.set(id, it);
  if (sent) remember(id, it.rev, new Blob(sent, { type: data.type }));
  emit(kind, id);
  return it;
}

/** Saves new meta and (for single-chunk items) a new body. Throws ApiError 409 if it changed elsewhere. */
export async function update(it: Item, meta: Meta, data?: Blob): Promise<Item> {
  const k = keys!.enc;
  const req: Record<string, unknown> = { rev: it.rev, meta: toB64(await encryptJSON(k, meta, metaAAD(it.id, it.kind))) };
  if (data) {
    req.size = data.size;
    req.body = toB64(await encrypt(k, await data.arrayBuffer(), chunkAAD(it.id, 0, 1)));
  }
  const s = await json<ServerItem>('PUT', `/api/items/${it.id}`, req);
  const next: Item = { ...s, meta };
  items.set(it.id, next);
  if (data) remember(it.id, next.rev, data);
  emit(it.kind, it.id);
  return next;
}

export async function pin(it: Item, pinned: boolean): Promise<void> {
  const s = await json<ServerItem>('PATCH', `/api/items/${it.id}`, { pinned });
  items.set(it.id, { ...it, pinned: s.pinned });
  emit(it.kind, it.id);
}

export async function remove(it: Item): Promise<void> {
  await call('DELETE', `/api/items/${it.id}`);
  dropLocal(it.id);
}

export async function clearUnpinned(kind: Kind): Promise<number> {
  const r = await json<{ deleted: number }>('DELETE', `/api/items?kind=${kind}`);
  for (const it of list(kind)) if (!it.pinned) dropLocal(it.id);
  return r.deleted;
}

// ---- live updates ----

let streamAbort: AbortController | null = null;
export type LiveState = 'live' | 'connecting' | 'offline';
let liveListener: ((s: LiveState) => void) | null = null;
export const onLive = (fn: (s: LiveState) => void) => { liveListener = fn; };
let vaultChanged: (() => void) | null = null;
export const onVaultChanged = (fn: () => void) => { vaultChanged = fn; };

/** Reads /api/events with fetch (EventSource can't send the vault token). Reconnects with backoff. */
export function startLive(): void {
  stopLive();
  const ctl = new AbortController();
  streamAbort = ctl;
  let delay = 1000;
  const run = async () => {
    while (!ctl.signal.aborted) {
      liveListener?.('connecting');
      try {
        const res = await call('GET', '/api/events', undefined, ctl.signal);
        liveListener?.('live');
        delay = 1000;
        await refreshAll(); // catch up on anything missed while disconnected
        const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
        let buf = '';
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += value;
          let i;
          while ((i = buf.indexOf('\n\n')) >= 0) {
            const frame = buf.slice(0, i);
            buf = buf.slice(i + 2);
            for (const line of frame.split('\n')) if (line.startsWith('data: ')) handle(JSON.parse(line.slice(6)));
          }
        }
      } catch (e) {
        if (ctl.signal.aborted) return;
        if (e instanceof ApiError && e.code === 'vault_locked') return;
      }
      liveListener?.('offline');
      await new Promise((r) => setTimeout(r, delay));
      delay = Math.min(delay * 2, 30000);
    }
  };
  run();
}

export function stopLive(): void {
  streamAbort?.abort();
  streamAbort = null;
}

function handle(e: { op: string; id?: string; kind?: Kind }) {
  switch (e.op) {
    case 'upsert': {
      const fresh = e.id && !items.has(e.id) && !mine.has(e.id);
      if (e.id) refreshOne(e.id).then(() => { if (fresh && items.has(e.id!)) newArrivals.forEach((f) => f(e.id!)); });
      break;
    }
    case 'delete':
      if (e.id) dropLocal(e.id);
      break;
    case 'resync':
      refreshAll().catch(() => {});
      break;
    case 'folders':
      refreshFolders().catch(() => {});
      break;
    case 'limits':
      loadMe().then(() => emit(null)).catch(() => {});
      break;
    case 'vault':
    case 'reset':
      vaultChanged?.();
      break;
  }
}

const mine = new Set<string>(); // ids this page created, so their echo isn't announced as an arrival
const newArrivals = new Set<(id: string) => void>();
/** Called when an item made on another computer arrives. */
export const onArrival = (fn: (id: string) => void) => { newArrivals.clear(); newArrivals.add(fn); };

export function clearCache(): void {
  items.clear();
  folders.clear();
  bodyCache.clear();
  emit(null);
}

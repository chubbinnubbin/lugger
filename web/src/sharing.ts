// Share links: a copy of one item, re-encrypted here under a fresh key that only the link
// carries (after the #, which browsers never send), so whoever has the link can open it and
// the server still can't. The owner's copy of the key is kept encrypted under their own key.
import * as api from './api';
import { decryptJSON, encrypt, encryptJSON, fromB64, metaAAD, newId, newShareSecret, shareChunkAAD, shareKey, shareMetaAAD, toB64, toB64url } from './crypto';
import { extFor, langFromName } from './lang';
import { ago, bytes, confirmDialog, copyText, errorText, h, icon, toast } from './ui';

/** What the person opening the link sees (encrypted under the link's key). */
export interface ShareMeta { kind: api.Kind; name: string; type: string; text?: boolean; lang?: string }
/** What the owner keeps (encrypted under their own key). */
interface OwnerMeta { name: string; key: string; password: boolean }

export interface Share {
  id: string;
  kind: api.Kind;
  size: number;
  chunks: number;
  password: boolean;
  maxDownloads: number;
  downloads: number;
  created: number;
  expires: number;
  lastOpen?: number;
  name: string;
  url: string; // '' when the owner's copy can't be decrypted
}

export const shareURL = (id: string, key: string) => `${location.origin}/s/${id}#${key}`;

/** A file name for an item, for the person who opens the link. */
export function shareName(it: api.Item): string {
  const m = it.meta;
  if (it.kind === 'file') return m.name || 'file';
  if (it.kind === 'clip') return m.text ? 'Clipboard text.txt' : m.name || 'picture.png';
  if (it.kind === 'note') return `${(m.title || 'Note').replace(/[\\/:*?"<>|]+/g, '-')}.md`;
  const l = m.lang || langFromName(m.title || '') || m.auto || 'plaintext';
  return m.title || `snippet.${extFor(l)}`;
}

function shareMeta(it: api.Item): ShareMeta {
  const name = shareName(it);
  const m = it.meta;
  if (it.kind === 'file') return { kind: 'file', name, type: m.type || 'application/octet-stream' };
  if (it.kind === 'clip') return m.text ? { kind: 'clip', name, type: 'text/plain;charset=utf-8', text: true } : { kind: 'clip', name, type: m.type || 'image/png' };
  if (it.kind === 'note') return { kind: 'note', name, type: 'text/markdown;charset=utf-8', text: true };
  return { kind: 'code', name, type: 'text/plain;charset=utf-8', text: true, lang: m.lang || langFromName(m.title || '') || m.auto || '' };
}

export interface ShareOptions { expiresIn: number; maxDownloads: number; password: string }

/** Makes the encrypted copy and uploads it. Resolves to the link. */
export async function createShare(it: api.Item, o: ShareOptions, progress?: (d: number) => void, signal?: AbortSignal): Promise<string> {
  const keys = api.getKeys();
  if (!keys) throw new Error('vault_locked');
  const id = newId();
  const secret = newShareSecret();
  const key = await shareKey(id, secret, o.password);
  const owner: OwnerMeta = { name: shareName(it), key: toB64url(secret), password: !!o.password };
  const req: Record<string, unknown> = {
    id, kind: it.kind, size: it.size, chunks: it.chunks,
    meta: toB64(await encryptJSON(key, shareMeta(it), shareMetaAAD(id, it.kind))),
    ownerMeta: toB64(await encryptJSON(keys.enc, owner, metaAAD(id, 'share'))),
    expires: Date.now() + o.expiresIn, maxDownloads: o.maxDownloads, password: !!o.password,
  };
  if (it.chunks === 1) {
    req.body = toB64(await encrypt(key, await api.itemChunk(it, 0, signal), shareChunkAAD(id, 0, 1)));
    await api.requestJSON('POST', '/api/shares', req);
    progress?.(1);
    return shareURL(id, owner.key);
  }
  await api.requestJSON('POST', '/api/shares', req);
  let next = 0, done = 0;
  const worker = async () => {
    while (next < it.chunks) {
      signal?.throwIfAborted();
      const n = next++;
      const ct = await encrypt(key, await api.itemChunk(it, n, signal), shareChunkAAD(id, n, it.chunks));
      for (let attempt = 0; ; attempt++) {
        try {
          await api.request('PUT', `/api/shares/${id}/chunks/${n}`, ct, signal);
          break;
        } catch (e) {
          if (attempt >= 3 || (e instanceof api.ApiError && e.status < 500 && e.status !== 429) || signal?.aborted) throw e;
          await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
        }
      }
      progress?.(++done / it.chunks);
    }
  };
  try {
    await Promise.all(Array.from({ length: Math.min(3, it.chunks) }, worker));
    await api.requestJSON('POST', `/api/shares/${id}/complete`);
  } catch (e) {
    api.request('DELETE', `/api/shares/${id}`).catch(() => {});
    throw e;
  }
  return shareURL(id, owner.key);
}

/** This person's links, newest first, with names decrypted. */
export async function listShares(): Promise<Share[]> {
  const keys = api.getKeys();
  const { shares } = await api.requestJSON<{ shares: (Omit<Share, 'name' | 'url'> & { ownerMeta: string })[] }>('GET', '/api/shares');
  return Promise.all(shares.map(async (s) => {
    try {
      const o = await decryptJSON<OwnerMeta>(keys!.enc, fromB64(s.ownerMeta), metaAAD(s.id, 'share'));
      return { ...s, name: o.name, url: shareURL(s.id, o.key) };
    } catch {
      return { ...s, name: 'Cannot decrypt', url: '' };
    }
  }));
}

export const deleteShare = (id: string) => api.request('DELETE', `/api/shares/${id}`);

/** "in 3 days", "in 5 hours", "expired". */
export function until(ms: number): string {
  const d = ms - Date.now();
  if (d <= 0) return 'expired';
  const m = Math.round(d / 60000);
  if (m < 60) return `in ${m} minute${m === 1 ? '' : 's'}`;
  const hrs = Math.round(m / 60);
  if (hrs < 48) return `in ${hrs} hour${hrs === 1 ? '' : 's'}`;
  const days = Math.round(hrs / 24);
  return `in ${days} days`;
}

export function shareStatus(s: Share): 'active' | 'expired' | 'used' {
  if (s.expires <= Date.now()) return 'expired';
  if (s.maxDownloads > 0 && s.downloads >= s.maxDownloads) return 'used';
  return 'active';
}

const EXPIRY: [number, string][] = [[3600e3, '1 hour'], [86400e3, '1 day'], [7 * 86400e3, '7 days'], [30 * 86400e3, '30 days']];
const DOWNLOADS: [number, string][] = [[0, 'No limit'], [1, 'Once, then it’s deleted'], [5, '5 times'], [10, '10 times']];

/** Asks how long the link lasts, how often it opens, and an optional password; then makes it. */
export function shareDialog(it: api.Item) {
  const name = shareName(it);
  const select = (label: string, opts: [number, string][], value: number) => {
    const s = h('select.input.select', { 'aria-label': label }, opts.map(([v, l]) => h('option', { value: String(v), selected: v === value }, l)));
    return s;
  };
  const expires = select('Link works for', EXPIRY, 7 * 86400e3);
  const downloads = select('Can be opened', DOWNLOADS, 0);
  const pass = h('input.input', { type: 'password', autocomplete: 'new-password', placeholder: 'Optional', 'aria-label': 'Password (optional)' });
  const err = h('p.field-error', { role: 'alert' });
  const bar = h('div.progress-bar');
  const prog = h('div.share-progress', { hidden: true }, h('span.muted', 'Encrypting a copy…'), h('div.progress', bar));
  const create = h('button.btn.primary', { type: 'submit' }, icon('link'), h('span', 'Create link'));
  const cancel = h('button.btn', { type: 'button' }, 'Cancel');
  const big = it.size > 10 << 20 ? h('p.muted.small', `This makes an encrypted copy (${bytes(it.size)}) that counts toward your storage until the link expires or is used up.`) : null;
  const form = h('form.share-form',
    h('p.muted', `Anyone with the link can open “${name}”. It’s encrypted end to end: the key is part of the link, so the server can’t read it.`),
    h('label.field', h('span', 'Link works for'), expires),
    h('label.field', h('span', 'Can be opened'), downloads),
    h('label.field', h('span', 'Password'), pass, h('span.setting-hint', 'They’ll need it as well as the link. Send it a different way.')),
    big, err, prog,
    h('div.dialog-actions', cancel, create));
  const d = h('dialog.dialog.share-dialog', h('h2', 'Share a link'), form);
  const ctl = new AbortController();
  cancel.addEventListener('click', () => d.close());
  d.addEventListener('close', () => { ctl.abort(); d.remove(); });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    err.textContent = '';
    create.disabled = true;
    prog.hidden = false;
    for (const c of form.querySelectorAll<HTMLInputElement | HTMLSelectElement>('select, input')) c.disabled = true;
    try {
      const url = await createShare(api.get(it.id) || it, { expiresIn: Number(expires.value), maxDownloads: Number(downloads.value), password: pass.value }, (f) => { bar.style.width = `${(f * 100).toFixed(1)}%`; }, ctl.signal);
      showLink(url);
    } catch (x) {
      if (ctl.signal.aborted) return;
      err.textContent = errorText(x);
      create.disabled = false;
      prog.hidden = true;
      for (const c of form.querySelectorAll<HTMLInputElement | HTMLSelectElement>('select, input')) c.disabled = false;
    }
  });

  function showLink(url: string) {
    const field = h('input.input.share-url', { type: 'text', readonly: true, value: url, 'aria-label': 'Link' });
    const copy = h('button.btn.primary', { type: 'button' }, icon('copy'), h('span', 'Copy link'));
    copy.addEventListener('click', async () => {
      const ok = await copyText(url);
      copy.querySelector('span')!.textContent = ok ? 'Copied' : 'Copy failed';
    });
    const lim = Number(downloads.value);
    const label = EXPIRY.find(([v]) => v === Number(expires.value))?.[1] || '';
    d.replaceChildren(h('h2', 'Link ready'),
      h('p.muted', `Works for ${label}${lim === 1 ? ', and only once' : lim ? `, ${lim} times` : ''}${pass.value ? ', with the password' : ''}. You can copy it again or cancel it in Settings › Shared links.`),
      h('div.share-link-row', field, copy),
      h('div.dialog-actions', h('button.btn', { type: 'button', on: { click: () => d.close() } }, 'Done')));
    field.addEventListener('focus', () => field.select());
    copyText(url).then((ok) => { if (ok) copy.querySelector('span')!.textContent = 'Copied'; });
    field.focus();
  }

  document.body.appendChild(d);
  d.showModal();
}

/** Settings › Shared links. */
export function sharesPanel(): HTMLElement {
  const list = h('div.share-list', h('div.loading', h('span.spinner'), 'Loading…'));
  const summary = h('p.muted');
  const el = h('section.card.settings-group', h('h2', 'Shared links'), summary, list);
  async function load() {
    try {
      const shares = await listShares();
      const size = shares.reduce((s, x) => s + x.size, 0);
      summary.textContent = shares.length
        ? `${shares.length} link${shares.length === 1 ? '' : 's'}, holding ${bytes(size)} of encrypted copies. Expired and used-up links are removed within the hour.`
        : 'No links yet. Use Share link on a file, clip, snippet or note to make one.';
      list.replaceChildren(...shares.map(row));
    } catch (e) {
      list.replaceChildren(h('p.error', errorText(e)));
    }
  }
  function row(s: Share) {
    const st = shareStatus(s);
    const copy = h('button.btn.sm', { type: 'button', disabled: !s.url || st !== 'active' }, icon('copy'), h('span', 'Copy link'));
    copy.addEventListener('click', async () => toast(await copyText(s.url) ? 'Link copied' : 'Copy failed'));
    const del = h('button.btn.sm', { type: 'button' }, icon('trash'), h('span', st === 'active' ? 'Cancel link' : 'Remove'));
    del.addEventListener('click', async () => {
      if (st === 'active' && !(await confirmDialog('Cancel this link?', `“${s.name}” stops opening for anyone who has the link. This can’t be undone.`, 'Cancel link'))) return;
      del.disabled = true;
      try { await deleteShare(s.id); toast(st === 'active' ? 'Link cancelled: it no longer opens' : 'Removed'); load(); } catch (e) { toast(errorText(e), 'error'); del.disabled = false; }
    });
    const opened = s.maxDownloads ? `${s.downloads} of ${s.maxDownloads} downloads` : `${s.downloads} download${s.downloads === 1 ? '' : 's'}`;
    return h('div.share-row', { 'data-share': s.id },
      h('span.share-icon', icon(s.kind === 'file' ? 'file' : s.kind === 'clip' ? 'clip' : s.kind)),
      h('div.share-text',
        h('div.share-name', s.name, s.password ? h('span.pill', 'Password') : null),
        h('div.muted.small', `Made ${ago(s.created)} · ${st === 'expired' ? 'expired' : `expires ${until(s.expires)}`} · ${opened} · ${bytes(s.size)}`)),
      h('span.pill', { class: st === 'active' ? 'active' : 'expired' }, st === 'active' ? 'Active' : st === 'used' ? 'Used up' : 'Expired'),
      h('div.share-actions', copy, del));
  }
  load();
  return el;
}

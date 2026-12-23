// The page a share link opens: /s/<id>#<key>. No sign-in. It fetches the encrypted copy and
// decrypts it here with the key from the address (the part after # never reaches a server).
import './styles.css';
import { decodeText, decrypt, decryptJSON, fromB64, fromB64url, shareChunkAAD, shareKey, shareMetaAAD } from './crypto';
import { renderMarkdown } from './markdown';
import type { ShareMeta } from './sharing';
import { bytes, copyText, h, icon, saveBlob } from './ui';

interface PublicShare { id: string; kind: string; meta: string; size: number; chunks: number; password: boolean; expires: number; downloadsLeft: number }

const root = document.getElementById('share')!;
const SHOW_MAX = 1024 ** 3; // shown in the page (text, pictures, audio, video) up to 1 GB; larger is download only
const TEXT_MAX = 8 << 20;

function page(...children: (Node | null)[]) {
  root.removeAttribute('aria-busy');
  root.replaceChildren(h('div.share-card.card',
    h('div.share-brand', h('img', { src: '/icon.svg', alt: '', width: 28, height: 28 }), h('span', 'Lugger')),
    ...children));
}

function problem(title: string, text: string) {
  page(h('div.share-problem', icon('alert', 28), h('h1', title), h('p.muted', text)));
}

function until(ms: number) {
  const d = ms - Date.now();
  const hrs = Math.round(d / 3600e3);
  if (hrs < 1) return `${Math.max(1, Math.round(d / 60e3))} minutes`;
  if (hrs < 48) return `${hrs} hour${hrs === 1 ? '' : 's'}`;
  return `${Math.round(hrs / 24)} days`;
}

const isText = (m: ShareMeta) => !!m.text;
const isImage = (m: ShareMeta) => /^image\/(png|jpe?g|gif|webp|avif|bmp|svg\+xml)$/.test(m.type);
const isMedia = (m: ShareMeta) => /^(audio|video)\//.test(m.type);

async function main() {
  const id = location.pathname.split('/')[2] || '';
  const secretText = location.hash.slice(1);
  if (!/^[A-Za-z0-9_-]{43}$/.test(secretText)) {
    problem('This link is incomplete', 'The key at the end of the link is missing or cut off. Ask for the link again and copy all of it.');
    return;
  }
  const secret = fromB64url(secretText);

  const res = await fetch(`/api/s/${encodeURIComponent(id)}`, { credentials: 'omit', cache: 'no-store' });
  if (res.status === 404) return problem('This link doesn’t work', 'It was cancelled, or the address is wrong.');
  if (res.status === 410) {
    const { error } = await res.json().catch(() => ({ error: '' }));
    return error === 'used_up'
      ? problem('This link has been used up', 'It could only be opened a set number of times, and that’s been reached. Ask for a new link.')
      : problem('This link has expired', 'Ask the person who sent it for a new one.');
  }
  if (res.status === 429) return problem('Too many tries', 'Wait a minute, then reload the page.');
  if (!res.ok) return problem('Something went wrong', `The server answered ${res.status}. Try again in a moment.`);
  const sh: PublicShare = await res.json();

  const unlock = async (password: string) => {
    const key = await shareKey(sh.id, secret, password);
    const meta = await decryptJSON<ShareMeta>(key, fromB64(sh.meta), shareMetaAAD(sh.id, sh.kind));
    return { key, meta };
  };

  if (!sh.password) {
    try {
      const { key, meta } = await unlock('');
      show(sh, key, meta);
    } catch {
      problem('This link’s key doesn’t match', 'The link was probably changed or cut off. Ask for it again and copy all of it.');
    }
    return;
  }

  const pass = h('input.input', { type: 'password', autocomplete: 'off', 'aria-label': 'Password', placeholder: 'Password' });
  const err = h('p.field-error', { role: 'alert' });
  const go = h('button.btn.primary', { type: 'submit' }, icon('key'), h('span', 'Unlock'));
  const form = h('form.share-pass', pass, go);
  page(h('h1', 'This link has a password'), h('p.muted', 'The person who sent it should have given it to you separately.'), form, err);
  pass.focus();
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!pass.value) return;
    go.disabled = true;
    err.textContent = '';
    go.querySelector('span')!.textContent = 'Checking…';
    try {
      const { key, meta } = await unlock(pass.value);
      show(sh, key, meta);
    } catch {
      err.textContent = 'That password isn’t right.';
      go.disabled = false;
      go.querySelector('span')!.textContent = 'Unlock';
      pass.select();
    }
  });
}

function show(sh: PublicShare, key: CryptoKey, meta: ShareMeta) {
  document.title = `${meta.name} · Lugger`;
  const viewable = sh.size <= SHOW_MAX && (isText(meta) ? sh.size <= TEXT_MAX : isImage(meta) || isMedia(meta));
  const facts = [
    bytes(sh.size),
    `link works for ${until(sh.expires)} more`,
    sh.downloadsLeft === 1 ? 'can be opened once more' : sh.downloadsLeft > 1 ? `can be opened ${sh.downloadsLeft} more times` : '',
  ].filter(Boolean).join(' · ');
  const bar = h('div.progress-bar');
  const prog = h('div.share-progress', { hidden: true }, h('span.muted', 'Downloading and decrypting…'), h('div.progress', bar));
  const err = h('p.field-error', { role: 'alert' });
  const verb = isMedia(meta) ? 'Play' : 'Show';
  const showBtn = viewable ? h('button.btn.primary', { type: 'button' }, icon(isMedia(meta) ? 'play' : 'eye'), h('span', verb)) : null;
  const dlBtn = h('button.btn', { type: 'button', class: viewable ? '' : 'primary' }, icon('download'), h('span', 'Download'));
  const actions = h('div.share-actions', showBtn, dlBtn);
  const out = h('div.share-out');
  page(
    h('div.share-file', h('span.share-icon', icon(meta.kind === 'file' ? (isImage(meta) ? 'image' : 'file') : meta.kind === 'clip' ? 'clip' : meta.kind, 22)),
      h('div', h('h1.share-name', meta.name), h('p.muted.small', facts))),
    sh.downloadsLeft === 1 ? h('p.share-once', icon('info'), h('span', 'This link works once more. After you open it, it stops working, so save what you need.')) : null,
    actions, prog, err, out,
    h('p.muted.small.share-foot', icon('lock'), h('span', 'Encrypted end to end: it’s decrypted here, in your browser. The server only ever had scrambled bytes.')));

  let data: Blob | null = null;
  const blobType = meta.type || 'application/octet-stream';

  /** Counts the download (once) and returns the decrypted bytes, chunk by chunk. */
  let ticket: string | null = null;
  async function openTicket() {
    if (ticket) return ticket;
    const r = await fetch(`/api/s/${sh.id}/open`, { method: 'POST', headers: { 'X-Requested-With': 'fetch' }, credentials: 'omit' });
    if (r.status === 410) {
      const { error } = await r.json().catch(() => ({ error: '' }));
      throw new Error(error === 'used_up' ? 'This link has just been used up.' : 'This link has just expired.');
    }
    if (r.status === 404) throw new Error('This link was just cancelled.');
    if (!r.ok) throw new Error(`The server answered ${r.status}. Try again.`);
    ticket = (await r.json()).ticket as string;
    return ticket;
  }

  async function* chunks(): AsyncGenerator<ArrayBuffer> {
    const t = await openTicket();
    const fetchOne = async (n: number) => {
      for (let attempt = 0; ; attempt++) {
        const r = await fetch(`/api/s/${sh.id}/chunks/${n}?t=${encodeURIComponent(t)}`, { credentials: 'omit', cache: 'no-store' });
        if (r.ok) return decrypt(key, new Uint8Array(await r.arrayBuffer()), shareChunkAAD(sh.id, n, sh.chunks));
        if (attempt >= 3 || (r.status < 500 && r.status !== 429)) throw new Error(r.status === 403 ? 'This download took too long; reload to start again.' : `The server answered ${r.status}.`);
        await new Promise((ok) => setTimeout(ok, 800 * (attempt + 1)));
      }
    };
    const ahead: Promise<ArrayBuffer>[] = [];
    for (let n = 0; n < Math.min(3, sh.chunks); n++) ahead.push(fetchOne(n));
    for (let n = 0; n < sh.chunks; n++) {
      const b = await ahead.shift()!;
      if (n + 3 < sh.chunks) ahead.push(fetchOne(n + 3));
      bar.style.width = `${(((n + 1) / sh.chunks) * 100).toFixed(1)}%`;
      yield b;
    }
  }

  async function fetchAll(): Promise<Blob> {
    if (data) return data;
    const parts: ArrayBuffer[] = [];
    for await (const b of chunks()) parts.push(b);
    data = new Blob(parts, { type: blobType });
    return data;
  }

  const busy = async (fn: () => Promise<void>) => {
    err.textContent = '';
    for (const b of [showBtn, dlBtn]) if (b) b.disabled = true;
    prog.hidden = !!data;
    try {
      await fn();
    } catch (e) {
      if ((e as Error).name === 'AbortError') return;
      err.textContent = (e as Error).name === 'OperationError' ? 'This copy doesn’t decrypt: it may be damaged. Ask for a new link.' : (e as Error).message || 'Something went wrong.';
    } finally {
      prog.hidden = true;
      for (const b of [showBtn, dlBtn]) if (b) b.disabled = false;
    }
  };

  showBtn?.addEventListener('click', () => busy(async () => {
    const blob = await fetchAll();
    showBtn.hidden = true;
    dlBtn.classList.add('primary');
    if (isText(meta)) {
      const text = decodeText(await blob.arrayBuffer());
      const copy = h('button.btn.sm', { type: 'button' }, icon('copy'), h('span', 'Copy'));
      copy.addEventListener('click', async () => { copy.querySelector('span')!.textContent = (await copyText(text)) ? 'Copied' : 'Copy failed'; });
      actions.prepend(copy);
      if (meta.kind === 'note') {
        const md = h('article.prose.share-text');
        renderMarkdown(md, text);
        out.replaceChildren(md);
      } else {
        out.replaceChildren(h('pre.share-text.share-code', h('code', text)));
      }
    } else if (isImage(meta)) {
      out.replaceChildren(h('img.share-img', { src: URL.createObjectURL(blob), alt: meta.name }));
    } else {
      const el = h(meta.type.startsWith('video/') ? 'video' : 'audio', { controls: true, src: URL.createObjectURL(blob), class: 'share-media' });
      el.addEventListener('error', () => { err.textContent = 'This browser can’t play this format. Download it and open it with another app.'; });
      out.replaceChildren(el);
      el.play().catch(() => {});
    }
  }));

  dlBtn.addEventListener('click', () => busy(async () => {
    const picker = (window as any).showSaveFilePicker as undefined | ((o: object) => Promise<any>);
    if (!data && picker && sh.size > 64 << 20) {
      // Large and the browser can write to disk as it goes: nothing big is held in memory.
      const handle = await picker({ suggestedName: meta.name });
      const w = await handle.createWritable();
      try {
        for await (const b of chunks()) await w.write(b);
        await w.close();
      } catch (e) {
        await w.abort().catch(() => {});
        throw e;
      }
      return;
    }
    if (!data && !picker && sh.size > 2 * 1024 ** 3 && !confirm(`This is ${bytes(sh.size)}. This browser has to hold all of it in memory before saving. Continue?`)) return;
    saveBlob(await fetchAll(), meta.name);
  }));
}

// Pasting a different link into this tab only changes the part after #, which doesn't reload by itself.
addEventListener('hashchange', () => location.reload());

main().catch(() => problem('Something went wrong', 'Reload the page to try again.'));

// Files: drop files in on one computer, download them on another. Encrypted in 4 MiB chunks.
import * as api from '../api';
import { agoEl, bytes, confirmDialog, deviceName, errorText, h, icon, iconBtn, saveBlob, toast, usageBar } from '../ui';
import type { View } from './view';

interface Upload { file: File; ctl: AbortController; row: HTMLElement; bar: HTMLElement; pct: HTMLElement }

let uploadsHost: HTMLElement | null = null;
const queue: Upload[] = [];
let running = 0;

/** Starts uploading files (also used by Clipboard for non-images). Two at a time. */
export function uploadFiles(files: File[]) {
  const me = api.meInfo();
  let queued = queue.reduce((s, u) => s + u.file.size, 0);
  for (const file of files) {
    // Check the limits before encrypting anything, so a big file fails in a second, not after minutes.
    if (file.size > me.maxFileBytes) {
      toast(`${file.name} (${bytes(file.size)}) is larger than the ${bytes(me.maxFileBytes)} limit`, 'error');
      continue;
    }
    if (api.wontFit(file.size + queued) === 'quota_full') {
      const left = Math.max(0, me.quotaBytes - api.usedBytes() - queued);
      toast(`${file.name} (${bytes(file.size)}) won't fit: ${bytes(left)} left of your ${bytes(me.quotaBytes)}`, 'error');
      continue;
    }
    queued += file.size;
    const ctl = new AbortController();
    const bar = h('div.progress-bar');
    const pct = h('span.muted', 'Waiting…');
    const row = h('div.upload-row', icon('upload'), h('span.upload-name', file.name), h('span.muted', bytes(file.size)),
      h('div.progress', bar), pct, iconBtn('x', 'Cancel', () => ctl.abort()));
    uploadsHost?.appendChild(row);
    queue.push({ file, ctl, row, bar, pct });
  }
  pump();
}

function pump() {
  while (running < 2 && queue.length) {
    const u = queue.shift()!;
    running++;
    const started = performance.now();
    u.pct.textContent = 'Encrypting…';
    api.create('file', { name: u.file.name, type: u.file.type || 'application/octet-stream', device: deviceName() }, u.file, {
      signal: u.ctl.signal,
      progress: (d) => {
        u.bar.style.width = `${(d * 100).toFixed(1)}%`;
        const secs = (performance.now() - started) / 1000;
        const rate = secs > 0.5 ? (u.file.size * d) / secs : 0;
        u.pct.textContent = `${Math.round(d * 100)}%${rate ? ` · ${bytes(rate)}/s` : ''}`;
      },
    }).then(() => {
      u.row.remove();
    }).catch((e) => {
      u.row.classList.add('failed');
      u.pct.textContent = errorText(e);
      setTimeout(() => u.row.remove(), 5000);
      if ((e as Error).name !== 'AbortError') toast(`${u.file.name}: ${errorText(e)}`, 'error');
    }).finally(() => {
      running--;
      pump();
    });
  }
}

type SortKey = 'name' | 'size' | 'created';

export default function filesView(): View {
  const input = h('input', { type: 'file', multiple: true, hidden: true });
  const drop = h('section.card.dropzone', { tabindex: 0, role: 'button', 'aria-label': 'Choose files to upload' },
    icon('upload', 28),
    h('div', h('strong', 'Drop files here'), h('span.muted', ' or click to choose. Paste works too.')),
    h('span.hint.limit-hint'),
    input);
  const usage = h('div.usage-strip');
  const drawLimits = () => {
    const me = api.meInfo();
    drop.querySelector('.limit-hint')!.textContent = `Encrypted on this computer before upload · up to ${bytes(me.maxFileBytes)} each`;
    usage.replaceChildren(usageBar(api.usedBytes(), me.quotaBytes));
  };
  uploadsHost = h('div.uploads');
  const search = h('input.input.search', { type: 'search', placeholder: 'Search files', 'aria-label': 'Search files' });
  const tbody = h('tbody');
  let sort: SortKey = 'created';
  let asc = false;
  const th = (key: SortKey, label: string, cls = '') => {
    const b = h('button.th-btn', { type: 'button', on: { click: () => { asc = sort === key ? !asc : key === 'name'; sort = key; render(); } } }, label, h('span.sort'));
    return h('th', { class: cls, 'data-key': key }, b);
  };
  const table = h('table.table', h('thead', h('tr', th('name', 'Name'), th('size', 'Size', 'num'), th('created', 'Uploaded'), h('th', 'From'), h('th.actions', h('span.sr', 'Actions')))), tbody);
  const emptyEl = h('div.empty', icon('file', 32), h('h2', 'No files yet'), h('p.muted', 'Files you add here are available on all your computers.'));
  const count = h('span.muted.usage');
  const el = h('div.view.files-view', drop, usage, uploadsHost, h('section.card.table-card', h('div.table-head', search, count), h('div.table-scroll', table), emptyEl));

  drop.addEventListener('click', (e) => { if (e.target !== input) input.click(); });
  drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); } });
  input.addEventListener('change', () => { uploadFiles([...(input.files || [])]); input.value = ''; });
  el.addEventListener('dragover', (e) => { if (e.dataTransfer?.types.includes('Files')) { e.preventDefault(); drop.classList.add('over'); } });
  el.addEventListener('dragleave', (e) => { if (!el.contains(e.relatedTarget as Node)) drop.classList.remove('over'); });
  el.addEventListener('drop', (e) => {
    drop.classList.remove('over');
    if (!e.dataTransfer?.files.length) return;
    e.preventDefault();
    uploadFiles([...e.dataTransfer.files]);
  });

  async function download(it: api.Item, btnEl: HTMLButtonElement) {
    const name = it.meta.name || 'download';
    btnEl.disabled = true;
    const label = btnEl.querySelector('span');
    const progress = (d: number) => { if (label) label.textContent = `${Math.round(d * 100)}%`; };
    try {
      // Big files on Edge/Chrome stream straight to disk; elsewhere they're assembled in memory.
      const picker = (window as any).showSaveFilePicker;
      if (picker && it.size > 256 << 20) {
        let handle;
        try { handle = await picker({ suggestedName: name }); } catch { return; }
        await api.streamTo(it, await handle.createWritable(), progress);
      } else {
        saveBlob(await api.body(it, progress), name);
      }
    } catch (e) {
      toast(`${name}: ${errorText(e)}`, 'error');
    } finally {
      btnEl.disabled = false;
      if (label) label.textContent = 'Download';
    }
  }

  async function del(it: api.Item) {
    if (!(await confirmDialog('Delete this file?', `"${it.meta.name}" will be deleted on all your computers.`))) return;
    try { await api.remove(it); } catch (e) { toast(errorText(e), 'error'); }
  }

  function render() {
    const q = search.value.trim().toLowerCase();
    const items = api.list('file').filter((it) => !q || (it.meta.name || '').toLowerCase().includes(q));
    const dir = asc ? 1 : -1;
    items.sort((a, b) => dir * (sort === 'name' ? (a.meta.name || '').localeCompare(b.meta.name || '', undefined, { numeric: true }) : sort === 'size' ? a.size - b.size : a.created - b.created));
    for (const t of table.querySelectorAll<HTMLElement>('th[data-key]')) t.setAttribute('aria-sort', t.dataset.key === sort ? (asc ? 'ascending' : 'descending') : 'none');
    tbody.replaceChildren(...items.map((it) => {
      const dl = h('button.btn.sm', { type: 'button' }, icon('download'), h('span', 'Download'));
      dl.addEventListener('click', () => download(it, dl));
      return h('tr',
        h('td.name', h('span.file-icon', icon(it.meta.type?.startsWith('image/') ? 'image' : 'file')), h('span.file-name', { 'data-tip': it.meta.name }, it.meta.name || 'Unnamed')),
        h('td.num', bytes(it.size)),
        h('td', agoEl(it.created)),
        h('td.muted', it.meta.device || ''),
        h('td.actions', dl, iconBtn('trash', 'Delete', () => del(it))));
    }));
    const all = api.list('file');
    table.hidden = !items.length;
    emptyEl.hidden = !!all.length;
    const total = all.reduce((s, i) => s + i.size, 0);
    count.textContent = all.length ? `${all.length} file${all.length === 1 ? '' : 's'} · ${bytes(total)}` : '';
    drawLimits();
  }

  search.addEventListener('input', render);
  const unsub = api.subscribe(() => render()); // any kind: the allowance counts everything
  render();

  return {
    title: 'Files',
    el,
    destroy: () => { unsub(); uploadsHost = null; },
    paste: (e) => {
      const files = [...(e.clipboardData?.files || [])];
      if (files.length) uploadFiles(files);
    },
  };
}

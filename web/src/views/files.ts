// Files: drop files in on one computer, download them on another. Encrypted in 4 MiB chunks.
import * as api from '../api';
import { agoEl, bytes, confirmDialog, deviceName, errorText, h, icon, iconBtn, menu, promptDialog, saveBlob, toast, usageBar, type MenuItem } from '../ui';
import type { View } from './view';

interface Upload { file: File; folder: string; ctl: AbortController; row: HTMLElement; bar: HTMLElement; pct: HTMLElement }

let uploadsHost: HTMLElement | null = null;
const queue: Upload[] = [];
let running = 0;

/** The folder Files has open ('' = top level). Kept for the tab so a reload stays put; leaving Files resets it. */
let here = sessionStorage.getItem('lugger.files.folder') || '';
const setHere = (id: string) => {
  here = id;
  try { sessionStorage.setItem('lugger.files.folder', id); } catch { /* private mode */ }
};

/** Starts uploading files into a folder (Clipboard uses the top level for non-images). Two at a time. */
export function uploadFiles(files: File[], folder = '') {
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
    queue.push({ file, folder, ctl, row, bar, pct });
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
      folder: u.folder && api.folder(u.folder) ? u.folder : undefined,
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
type Ref = { kind: 'file' | 'folder'; id: string };
const refKey = (r: Ref) => `${r.kind}:${r.id}`;

/** Runs fn over things a few at a time; returns how many failed (the first error is shown). */
async function eachLimited<T>(list: T[], fn: (x: T) => Promise<unknown>, limit = 4): Promise<number> {
  let next = 0;
  let failed = 0;
  let first: unknown;
  const worker = async () => {
    while (next < list.length) {
      const x = list[next++];
      try { await fn(x); } catch (e) { failed++; first ??= e; }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, list.length) }, worker));
  if (failed) toast(`${failed} failed: ${errorText(first)}`, 'error');
  return failed;
}
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** Folder ids and their total file size and count, including everything nested inside. */
function folderTotals(): Map<string, { size: number; files: number }> {
  const out = new Map<string, { size: number; files: number }>();
  for (const it of api.list('file')) {
    for (let f = it.folder ? api.folder(it.folder) : undefined; f; f = api.folder(f.parent)) {
      const t = out.get(f.id) || { size: 0, files: 0 };
      t.size += it.size;
      t.files++;
      out.set(f.id, t);
    }
  }
  return out;
}

/** Picks a destination folder from a filterable menu. skip hides folders and everything inside them.
 * current (the folder the things are in now) is left out; null when they come from different folders. */
function pickFolder(anchor: HTMLElement, current: string | null, skip: Iterable<string>, go: (id: string) => void) {
  const skipped = new Set(skip);
  const items: MenuItem[] = [];
  if (current !== '') items.push({ label: 'Files (top level)', icon: 'home', run: () => go('') });
  const walk = (parent: string) => {
    for (const f of api.subfolders(parent)) {
      if (skipped.has(f.id)) continue;
      if (f.id !== current) items.push({ label: api.folderPath(f.id), icon: 'folder', run: () => go(f.id) });
      walk(f.id);
    }
  };
  walk('');
  if (!items.length) {
    toast('Make a folder first (New folder).', 'info');
    return;
  }
  menu(anchor, items, { filter: items.length > 8, width: 300 });
}

export default function filesView(): View {
  if (here && !api.folder(here)) setHere('');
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
  const search = h('input.input.search', { type: 'search', placeholder: 'Search all files', 'aria-label': 'Search all files' });
  const crumbs = h('nav.crumbs', { 'aria-label': 'Folder' });
  const newFolder = h('button.btn.sm', { type: 'button' }, icon('folder-plus'), h('span', 'New folder'));
  const tbody = h('tbody');
  let sort: SortKey = 'name';
  let asc = true;
  const th = (key: SortKey, label: string, cls = '') => {
    const b = h('button.th-btn', { type: 'button', on: { click: () => { asc = sort === key ? !asc : key === 'name'; sort = key; render(); } } }, label, h('span.sort'));
    return h('th', { class: cls, 'data-key': key }, b);
  };
  const allBox = h('input', { type: 'checkbox', 'aria-label': 'Select all' });
  const table = h('table.table', h('thead', h('tr', h('th.sel', allBox), th('name', 'Name'), th('size', 'Size', 'num'), th('created', 'Uploaded'), h('th', 'From'), h('th.actions', h('span.sr', 'Actions')))), tbody);
  const emptyEl = h('div.empty', icon('file', 32), h('h2', 'No files yet'), h('p.muted', 'Files you add here are available on all your computers. Use New folder to keep them organised.'));
  const emptyFolder = h('div.empty.small', icon('folder', 28), h('p.muted', 'This folder is empty. Drop files here to add them.'));
  const count = h('span.muted.usage');
  const tools = h('div.table-tools', newFolder, search);
  const selCount = h('strong.sel-count');
  const selSize = h('span.muted');
  const selDownload = h('button.btn.sm', { type: 'button', 'aria-label': 'Download' }, icon('download'), h('span', 'Download'));
  const selMove = h('button.btn.sm', { type: 'button', 'aria-label': 'Move to…' }, icon('move'), h('span', 'Move to…'));
  const selRename = h('button.btn.sm', { type: 'button', 'aria-label': 'Rename' }, icon('edit'), h('span', 'Rename'));
  const selDelete = h('button.btn.sm.danger', { type: 'button', 'aria-label': 'Delete' }, icon('trash'), h('span', 'Delete'));
  const selBar = h('div.sel-bar', { role: 'toolbar', 'aria-label': 'Selected items', hidden: true },
    iconBtn('x', 'Clear selection (Esc)', () => { selected.clear(); render(); }),
    h('span.sel-label', selCount, selSize),
    h('div.sel-actions', selDownload, selMove, selRename, selDelete));
  const el = h('div.view.files-view', drop, usage, uploadsHost,
    h('section.card.table-card', h('div.table-head', crumbs, tools, count, selBar), h('div.table-scroll', table), emptyFolder, emptyEl));

  const open = (id: string) => { setHere(id); search.value = ''; selected.clear(); render(); };

  drop.addEventListener('click', (e) => { if (e.target !== input) input.click(); });
  drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); } });
  input.addEventListener('change', () => { uploadFiles([...(input.files || [])], here); input.value = ''; });
  el.addEventListener('dragover', (e) => { if (e.dataTransfer?.types.includes('Files')) { e.preventDefault(); drop.classList.add('over'); } });
  el.addEventListener('dragleave', (e) => { if (!el.contains(e.relatedTarget as Node)) drop.classList.remove('over'); });
  el.addEventListener('drop', (e) => {
    drop.classList.remove('over');
    if (!e.dataTransfer?.files.length || dragging) return;
    e.preventDefault();
    uploadFiles([...e.dataTransfer.files], here);
  });

  newFolder.addEventListener('click', async () => {
    const name = await promptDialog('New folder', 'Folder name', '', 'Create');
    if (!name) return;
    try { await api.createFolder(name, here); toast(`Created folder ${name}`); } catch (e) { toast(errorText(e), 'error'); }
  });

  // ---- moving by drag: file and folder rows drag onto folder rows and breadcrumbs ----
  let dragging: Ref[] | null = null;
  const DRAG = 'application/x-lugger';
  function draggable(row: HTMLElement, kind: 'file' | 'folder', id: string) {
    row.draggable = true;
    row.addEventListener('dragstart', (e) => {
      // Dragging a selected row moves everything selected with it.
      dragging = selected.has(refKey({ kind, id })) ? selectedRefs() : [{ kind, id }];
      e.dataTransfer!.setData(DRAG, id);
      e.dataTransfer!.effectAllowed = 'move';
      row.classList.add('dragging');
    });
    row.addEventListener('dragend', () => { dragging = null; row.classList.remove('dragging'); });
  }
  function dropTarget(node: HTMLElement, folderId: string) {
    const fits = (d: Ref) => d.kind === 'file' ? (api.get(d.id)?.folder || '') !== folderId
      : d.id !== folderId && !api.isWithin(folderId, d.id) && (api.folder(d.id)?.parent || '') !== folderId;
    // A folder can't go into itself; otherwise fine as long as something actually moves.
    const ok = () => !!dragging && dragging.every((d) => d.kind === 'file' || (d.id !== folderId && !api.isWithin(folderId, d.id))) && dragging.some(fits);
    node.addEventListener('dragover', (e) => { if (ok()) { e.preventDefault(); e.stopPropagation(); node.classList.add('drop-over'); } });
    node.addEventListener('dragleave', () => node.classList.remove('drop-over'));
    node.addEventListener('drop', (e) => {
      node.classList.remove('drop-over');
      if (!ok()) return;
      e.preventDefault();
      e.stopPropagation();
      const d = dragging!;
      dragging = null;
      if (d.length === 1) moveTo(d[0].kind, d[0].id, folderId);
      else moveMany(d, folderId);
    });
  }

  async function moveTo(kind: 'file' | 'folder', id: string, dest: string) {
    const where = dest ? api.folder(dest)?.name : 'Files';
    try {
      if (kind === 'file') {
        const it = api.get(id);
        if (it) { await api.moveItem(it, dest); toast(`Moved ${it.meta.name} to ${where}`); }
      } else {
        const f = api.folder(id);
        if (f) { await api.moveFolder(f, dest); toast(`Moved ${f.name} to ${where}`); }
      }
    } catch (e) {
      toast(errorText(e), 'error');
    }
  }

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

  async function delFolder(f: api.Folder) {
    const t = folderTotals().get(f.id);
    const subs = api.allFolders().filter((x) => x.id !== f.id && api.isWithin(x.id, f.id)).length;
    const inside = [t ? `${t.files} file${t.files === 1 ? '' : 's'} (${bytes(t.size)})` : '', subs ? `${subs} folder${subs === 1 ? '' : 's'}` : ''].filter(Boolean).join(' and ');
    const text = inside ? `"${f.name}" and everything in it (${inside}) will be deleted on all your computers.` : `"${f.name}" is empty.`;
    if (!(await confirmDialog('Delete this folder?', text))) return;
    try {
      const r = await api.deleteFolder(f);
      if (here && !api.folder(here)) setHere(f.parent && api.folder(f.parent) ? f.parent : '');
      toast(r.files ? `Deleted ${f.name} and ${r.files} file${r.files === 1 ? '' : 's'}` : `Deleted ${f.name}`);
    } catch (e) {
      toast(errorText(e), 'error');
    }
  }

  // ---- selection: checkboxes, select all, and actions on everything selected ----
  const selected = new Set<string>();
  let visible: Ref[] = [];
  let lastClicked = '';
  const selectedRefs = (): Ref[] => visible.filter((r) => selected.has(refKey(r)));

  function toggle(r: Ref, on: boolean, range: boolean) {
    const k = refKey(r);
    const from = visible.findIndex((v) => refKey(v) === lastClicked);
    const to = visible.findIndex((v) => refKey(v) === k);
    if (range && from >= 0 && to >= 0) {
      for (const v of visible.slice(Math.min(from, to), Math.max(from, to) + 1)) on ? selected.add(refKey(v)) : selected.delete(refKey(v));
    } else if (on) selected.add(k);
    else selected.delete(k);
    lastClicked = k;
    render();
  }

  function checkbox(r: Ref, name: string) {
    const box = h('input', { type: 'checkbox', 'aria-label': `Select ${name}` });
    box.checked = selected.has(refKey(r));
    box.addEventListener('click', (e) => toggle(r, box.checked, e.shiftKey));
    return h('td.sel', box);
  }

  allBox.addEventListener('change', () => {
    if (allBox.checked) for (const r of visible) selected.add(refKey(r));
    else selected.clear();
    render();
  });

  /** Splits the selection; files inside a selected folder are left out (the folder covers them). */
  function picked() {
    const refs = selectedRefs();
    const dirs = refs.filter((r) => r.kind === 'folder').map((r) => api.folder(r.id)!).filter(Boolean);
    const covered = (folderId: string) => dirs.some((d) => folderId === d.id || api.isWithin(folderId, d.id));
    const topDirs = dirs.filter((d) => !dirs.some((o) => o.id !== d.id && api.isWithin(d.id, o.id)));
    const files = refs.filter((r) => r.kind === 'file').map((r) => api.get(r.id)!).filter((it) => it && !(it.folder && covered(it.folder)));
    return { dirs: topDirs, files };
  }

  function drawSelection() {
    const live = new Set(visible.map(refKey));
    for (const k of [...selected]) if (!live.has(k)) selected.delete(k);
    const n = selected.size;
    allBox.checked = n > 0 && n === visible.length;
    allBox.indeterminate = n > 0 && n < visible.length;
    allBox.disabled = !visible.length;
    selBar.hidden = !n;
    tools.hidden = count.hidden = !!n;
    if (n) crumbs.hidden = true;
    if (!n) return;
    const { dirs, files } = picked();
    const totals = folderTotals();
    const size = files.reduce((s, it) => s + it.size, 0) + dirs.reduce((s, d) => s + (totals.get(d.id)?.size || 0), 0);
    const nf = selectedRefs().filter((r) => r.kind === 'file').length;
    const nd = n - nf;
    selCount.textContent = `${[nf ? plural(nf, 'file') : '', nd ? plural(nd, 'folder') : ''].filter(Boolean).join(', ')} selected`;
    selSize.textContent = size ? ` · ${bytes(size)}` : '';
    selDownload.disabled = !nf;
    selDownload.title = nd && nf ? 'Downloads the selected files (not folders)' : nd ? 'Folders can\'t be downloaded yet: open one and select its files' : '';
    selRename.hidden = n !== 1;
  }

  async function moveMany(refs: Ref[], dest: string) {
    const todo = refs.filter((r) => r.kind === 'file' ? (api.get(r.id)?.folder || '') !== dest
      : (api.folder(r.id)?.parent || '') !== dest && r.id !== dest && !api.isWithin(dest, r.id));
    if (!todo.length) return;
    const failed = await eachLimited(todo, (r) => r.kind === 'file' ? api.moveItem(api.get(r.id)!, dest) : api.moveFolder(api.folder(r.id)!, dest));
    if (todo.length > failed) toast(`Moved ${plural(todo.length - failed, 'item')} to ${dest ? api.folder(dest)?.name : 'Files'}`);
    selected.clear();
    render();
  }

  selMove.addEventListener('click', () => {
    const refs = selectedRefs();
    const parents = new Set(refs.map((r) => r.kind === 'file' ? api.get(r.id)?.folder || '' : api.folder(r.id)?.parent || ''));
    const current = parents.size === 1 ? [...parents][0] : null;
    pickFolder(selMove, current, refs.filter((r) => r.kind === 'folder').map((r) => r.id), (dest) => moveMany(refs, dest));
  });

  selDownload.addEventListener('click', async () => {
    const files = selectedRefs().filter((r) => r.kind === 'file').map((r) => api.get(r.id)!).filter(Boolean);
    const label = selDownload.querySelector('span')!;
    selDownload.disabled = true;
    try {
      // One at a time: each is decrypted in memory, and browsers allow a run of saves from one click.
      for (const [i, it] of files.entries()) {
        label.textContent = `${i + 1} of ${files.length}`;
        try { saveBlob(await api.body(it), it.meta.name || 'download'); } catch (e) { toast(`${it.meta.name}: ${errorText(e)}`, 'error'); }
      }
    } finally {
      label.textContent = 'Download';
      selDownload.disabled = false;
    }
  });

  selRename.addEventListener('click', async () => {
    const [r] = selectedRefs();
    if (!r) return;
    if (r.kind === 'folder') {
      const f = api.folder(r.id)!;
      const name = await promptDialog('Rename folder', 'Folder name', f.name);
      if (name && name !== f.name) api.renameFolder(f, name).catch((e) => toast(errorText(e), 'error'));
      return;
    }
    renameFile(api.get(r.id)!);
  });

  async function renameFile(it: api.Item) {
    const name = await promptDialog('Rename file', 'File name', it.meta.name || '');
    if (!name || name === it.meta.name) return;
    try { await api.update(api.get(it.id) || it, { ...it.meta, name }); } catch (e) { toast(errorText(e), 'error'); }
  }

  selDelete.addEventListener('click', async () => {
    const { dirs, files } = picked();
    const totals = folderTotals();
    const inside = dirs.reduce((s, d) => s + (totals.get(d.id)?.files || 0), 0);
    const size = files.reduce((s, it) => s + it.size, 0) + dirs.reduce((s, d) => s + (totals.get(d.id)?.size || 0), 0);
    const what = [files.length ? plural(files.length, 'file') : '', dirs.length ? plural(dirs.length, 'folder') : ''].filter(Boolean).join(' and ');
    const extra = inside ? ` The folders hold ${plural(inside, 'more file')}.` : '';
    if (!(await confirmDialog(`Delete ${what}?`, `${what}${size ? ` (${bytes(size)})` : ''} will be deleted on all your computers.${extra}`))) return;
    selDelete.disabled = true;
    try {
      const failed = await eachLimited<Ref>([...dirs.map((d) => ({ kind: 'folder' as const, id: d.id })), ...files.map((it) => ({ kind: 'file' as const, id: it.id }))],
        async (r) => {
          if (r.kind === 'folder') { const f = api.folder(r.id); if (f) await api.deleteFolder(f); }
          else { const it = api.get(r.id); if (it) await api.remove(it); }
        });
      const done = dirs.length + files.length - failed;
      if (done) toast(`Deleted ${plural(done, 'item')}`);
    } finally {
      selDelete.disabled = false;
      selected.clear();
      if (here && !api.folder(here)) setHere('');
      render();
    }
  });

  el.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && selected.size && !(e.target as HTMLElement).closest('input[type=search], dialog')) { selected.clear(); render(); }
  });

  function folderMenu(anchor: HTMLElement, f: api.Folder) {
    menu(anchor, [
      { label: 'Open', icon: 'folder', run: () => open(f.id) },
      { label: 'Rename', icon: 'edit', run: async () => {
        const name = await promptDialog('Rename folder', 'Folder name', f.name);
        if (name && name !== f.name) api.renameFolder(f, name).catch((e) => toast(errorText(e), 'error'));
      } },
      { label: 'Move to…', icon: 'move', run: () => pickFolder(anchor, f.parent, [f.id], (dest) => moveTo('folder', f.id, dest)) },
      { label: 'Delete', icon: 'trash', danger: true, run: () => delFolder(f) },
    ]);
  }

  function drawCrumbs() {
    const trail = api.folderTrail(here);
    const nodes: Node[] = [];
    const crumb = (label: string, id: string, current: boolean) => {
      const b = h('button.crumb', { type: 'button', 'aria-current': current ? 'location' : null, on: { click: () => open(id) } }, id ? null : icon('home'), h('span', label));
      dropTarget(b, id);
      return b;
    };
    nodes.push(crumb('Files', '', !trail.length));
    trail.forEach((f, i) => { nodes.push(h('span.crumb-sep', icon('chevron', 12))); nodes.push(crumb(f.name, f.id, i === trail.length - 1)); });
    crumbs.replaceChildren(...nodes);
  }

  function render() {
    if (here && !api.folder(here)) setHere('');
    const q = search.value.trim().toLowerCase();
    const dir = asc ? 1 : -1;
    const totals = folderTotals();
    const byName = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });

    // Searching looks in every folder; otherwise show what's in the open folder.
    const folders = (q ? api.allFolders().filter((f) => f.name.toLowerCase().includes(q)) : api.subfolders(here));
    folders.sort((a, b) => dir * (sort === 'name' ? byName(a.name, b.name) : sort === 'size' ? (totals.get(a.id)?.size || 0) - (totals.get(b.id)?.size || 0) : a.created - b.created));
    const files = api.list('file').filter((it) => q ? (it.meta.name || '').toLowerCase().includes(q) : (it.folder && api.folder(it.folder) ? it.folder : '') === here);
    files.sort((a, b) => dir * (sort === 'name' ? byName(a.meta.name || '', b.meta.name || '') : sort === 'size' ? a.size - b.size : a.created - b.created));
    for (const t of table.querySelectorAll<HTMLElement>('th[data-key]')) t.setAttribute('aria-sort', t.dataset.key === sort ? (asc ? 'ascending' : 'descending') : 'none');

    const where = (folderId: string) => q && folderId ? h('span.file-path.muted', api.folderPath(folderId)) : null;
    const folderRows = folders.map((f) => {
      const t = totals.get(f.id);
      const more = iconBtn('more', 'Folder actions', () => folderMenu(more, f));
      const row = h('tr.folder-row', checkbox({ kind: 'folder', id: f.id }, f.name),
        h('td.name', h('span.file-icon.folder', icon('folder')),
          h('span.name-stack', h('button.link.file-name', { type: 'button', on: { click: () => open(f.id) } }, f.name), where(f.parent),
            h('span.file-meta.muted', t ? `${t.files} file${t.files === 1 ? '' : 's'} · ${bytes(t.size)}` : 'Empty'))),
        h('td.num.muted', t ? bytes(t.size) : '—'),
        h('td', agoEl(f.created)),
        h('td.muted', t ? `${t.files} file${t.files === 1 ? '' : 's'}` : 'Empty'),
        h('td.actions', more));
      row.addEventListener('dblclick', (e) => { if (!(e.target as HTMLElement).closest('button, input')) open(f.id); });
      pickable(row, { kind: 'folder', id: f.id });
      draggable(row, 'folder', f.id);
      dropTarget(row, f.id);
      return row;
    });
    const fileRows = files.map((it) => {
      const dl = h('button.btn.sm', { type: 'button' }, icon('download'), h('span', 'Download'));
      dl.addEventListener('click', () => download(it, dl));
      const mv = iconBtn('move', 'Move to folder', () => pickFolder(mv, it.folder || '', [], (dest) => moveTo('file', it.id, dest)), 'row-move');
      const more = iconBtn('more', 'File actions', () => menu(more, [
        { label: 'Rename', icon: 'edit', run: () => renameFile(it) },
        { label: 'Move to…', icon: 'move', run: () => pickFolder(more, it.folder || '', [], (dest) => moveTo('file', it.id, dest)) },
        { label: 'Delete', icon: 'trash', danger: true, run: () => del(it) },
      ]));
      const row = h('tr', checkbox({ kind: 'file', id: it.id }, it.meta.name || 'Unnamed'),
        h('td.name', h('span.file-icon', icon(it.meta.type?.startsWith('image/') ? 'image' : 'note')),
          h('span.name-stack', h('span.file-name', { 'data-tip': it.meta.name }, it.meta.name || 'Unnamed'), where(it.folder || ''),
            h('span.file-meta.muted', bytes(it.size)))),
        h('td.num', bytes(it.size)),
        h('td', agoEl(it.created)),
        h('td.muted', it.meta.device || ''),
        h('td.actions', dl, mv, more));
      pickable(row, { kind: 'file', id: it.id });
      draggable(row, 'file', it.id);
      return row;
    });
    tbody.replaceChildren(...folderRows, ...fileRows);
    visible = [...folders.map((f) => ({ kind: 'folder' as const, id: f.id })), ...files.map((it) => ({ kind: 'file' as const, id: it.id }))];

    const all = api.list('file');
    const anything = all.length || api.allFolders().length;
    table.hidden = !folderRows.length && !fileRows.length;
    emptyEl.hidden = !!anything;
    emptyFolder.hidden = !anything || !table.hidden || !!q;
    if (q && table.hidden) { emptyFolder.hidden = false; emptyFolder.querySelector('p')!.textContent = 'Nothing matches.'; }
    else emptyFolder.querySelector('p')!.textContent = 'This folder is empty. Drop files here to add them.';
    crumbs.hidden = !!q;
    const total = all.reduce((s, i) => s + i.size, 0);
    count.textContent = all.length ? `${all.length} file${all.length === 1 ? '' : 's'} · ${bytes(total)}` : '';
    drawCrumbs();
    drawLimits();
    drawSelection();
  }

  /** Marks a selected row, and lets Ctrl/Cmd-click (or Shift-click) on the row itself select it. */
  function pickable(row: HTMLElement, r: Ref) {
    const on = selected.has(refKey(r));
    row.classList.toggle('selected', on);
    row.setAttribute('aria-selected', String(on));
    row.addEventListener('click', (e) => {
      if ((e.target as HTMLElement).closest('button, input, a')) return;
      if (e.metaKey || e.ctrlKey || e.shiftKey || selected.size) {
        e.preventDefault();
        toggle(r, !selected.has(refKey(r)), e.shiftKey);
      }
    });
  }

  search.addEventListener('input', render);
  const unsub = api.subscribe(() => render()); // any kind: the allowance counts everything
  render();

  return {
    title: 'Files',
    el,
    // Coming back to Files from another section starts at the top level, not where you left off.
    hide: () => { setHere(''); search.value = ''; selected.clear(); render(); },
    destroy: () => { unsub(); uploadsHost = null; },
    paste: (e) => {
      const files = [...(e.clipboardData?.files || [])];
      if (files.length) uploadFiles(files, here);
    },
  };
}

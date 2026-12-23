// Search everything (Ctrl/⌘+K): clipboard, snippets, notes, files and folders, and the commands
// of the app. Titles and names come from the decrypted list; the insides of snippets, notes and
// text clips are decrypted on demand and kept in memory only while the app is unlocked.
import * as api from './api';
import { langFromName, langName } from './lang';
import { prefs, setPref, SKINS } from './prefs';
import { ago, bytes, copyImage, copyText, errorText, h, icon, modKey, toast } from './ui';

export interface PaletteHost {
  /** Opens a section; if it's already open, shows it again (so it picks up what was asked of it). */
  go: (route: string) => void;
  lock: () => void;
  shortcuts: () => void;
}

interface Entry {
  key: string;
  icon: string;
  title: string;
  sub?: string;
  kind: string;       // shown at the right: Snippet, Note, Go to…
  words: string;      // other searchable text (lowercase)
  item?: api.Item;
  when?: number;
  hint: string;       // what Enter does
  alt?: { hint: string; run: () => void }; // what Shift+Enter does
  run: () => void | Promise<void>;
}

// ---- text of snippets, notes and text clips, for searching inside them ----

const BODY_MAX = 256 << 10;  // longer ones are found by title only
const TEXTS_MAX = 24 << 20;  // all of them together, so a big library can't eat the memory
const texts = new Map<string, { rev: number; text: string; lower: string }>();
let textBytes = 0;
let loading: Promise<void> | null = null;

/** Forgets every decrypted text (on lock). */
export function forgetTexts() {
  texts.clear();
  textBytes = 0;
  loading = null;
}

function searchable(it: api.Item) {
  return !it.broken && it.size <= BODY_MAX && (it.kind === 'code' || it.kind === 'note' || (it.kind === 'clip' && !!it.meta.text));
}

/** Decrypts the texts that aren't loaded yet, a few at a time, calling back as they arrive. */
function loadTexts(onSome: () => void): Promise<void> {
  if (loading) return loading;
  const todo = (['note', 'code', 'clip'] as const).flatMap((k) => api.list(k)).filter((it) => searchable(it) && texts.get(it.id)?.rev !== it.rev).slice(0, 500);
  if (!todo.length) return Promise.resolve();
  let next = 0;
  let since = 0;
  const worker = async () => {
    while (next < todo.length) {
      const it = todo[next++];
      if (textBytes + it.size > TEXTS_MAX) continue;
      try {
        const text = await api.bodyText(it);
        if (!api.getKeys()) return; // locked meanwhile
        textBytes += text.length - (texts.get(it.id)?.text.length || 0);
        texts.set(it.id, { rev: it.rev, text, lower: text.toLowerCase() });
        if (++since >= 8) { since = 0; onSome(); }
      } catch { /* skip it: titles still match */ }
    }
  };
  loading = Promise.all(Array.from({ length: 4 }, worker)).then(() => { loading = null; onSome(); });
  return loading;
}

// ---- matching ----

function score(e: Entry, terms: string[]): { score: number; inBody?: string } {
  const title = e.title.toLowerCase();
  const body = e.item ? texts.get(e.item.id) : undefined;
  let total = 0;
  let inBody: string | undefined;
  for (const t of terms) {
    if (title.startsWith(t)) total += 100;
    else if (new RegExp(`(^|[\\s/._-])${t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`).test(title)) total += 60;
    else if (title.includes(t)) total += 40;
    else if (e.words.includes(t)) total += 20;
    else if (body && body.rev === e.item!.rev && body.lower.includes(t)) { total += 8; inBody ??= t; }
    else return { score: 0 };
  }
  // Recent things first among equals; pinned ones a little more.
  if (e.when) total += Math.max(0, 6 - Math.log10(1 + (Date.now() - e.when) / 3_600_000) * 2);
  if (e.item?.pinned) total += 3;
  return { score: total, inBody };
}

/** A line around the first place term appears in text, for showing why something matched. */
function excerpt(text: string, term: string): string {
  const i = text.toLowerCase().indexOf(term);
  if (i < 0) return '';
  const start = Math.max(0, text.lastIndexOf('\n', i) + 1, i - 50);
  const endNl = text.indexOf('\n', i);
  const end = Math.min(endNl < 0 ? text.length : endNl, i + term.length + 80);
  return (start > 0 && text[start - 1] !== '\n' ? '…' : '') + text.slice(start, end).replace(/\s+/g, ' ').trim();
}

/** text with every term wrapped in <mark>, built as nodes (never HTML). */
function markTerms(text: string, terms: string[]): Node[] {
  if (!terms.length || !text) return [document.createTextNode(text)];
  const re = new RegExp(terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).sort((a, b) => b.length - a.length).join('|'), 'gi');
  const out: Node[] = [];
  let last = 0;
  for (const m of text.matchAll(re)) {
    if (!m[0]) continue;
    if (m.index! > last) out.push(document.createTextNode(text.slice(last, m.index)));
    out.push(h('mark', m[0]));
    last = m.index! + m[0].length;
  }
  if (last < text.length) out.push(document.createTextNode(text.slice(last)));
  return out;
}

// ---- entries ----

function entries(host: PaletteHost, close: () => void): Entry[] {
  const out: Entry[] = [];
  const later = (fn: () => void | Promise<void>) => () => { close(); return fn(); };

  for (const it of api.list('clip')) {
    const text = it.meta.text;
    out.push({
      key: it.id, icon: text ? 'clip' : 'image', item: it, when: it.created, kind: text ? 'Clip' : 'Image',
      title: text ? (it.meta.preview || '').replace(/\s+/g, ' ').trim().slice(0, 140) || 'Text' : it.meta.name || 'Image',
      sub: [it.meta.device, ago(it.created)].filter(Boolean).join(' · '),
      words: `clipboard ${it.meta.device || ''} ${text ? 'text' : 'image screenshot'}`.toLowerCase(),
      hint: text ? 'Copy' : 'Copy image',
      run: async () => {
        // Copy inside the key press or click, while the browser still counts it as the person's action.
        const ok = text ? await copyText(texts.get(it.id)?.text ?? await api.bodyText(it)) : await copyImage(api.body(it));
        close();
        toast(ok ? 'Copied' : 'Copy failed', ok ? 'ok' : 'error');
      },
      alt: { hint: 'Show on Clipboard', run: later(() => host.go('clip')) },
    });
  }
  for (const it of api.list('code')) {
    const l = it.meta.lang || langFromName(it.meta.title || '') || (it.meta.auto !== 'plaintext' ? it.meta.auto : '') || '';
    out.push({
      key: it.id, icon: 'code', item: it, when: it.updated, kind: 'Snippet',
      title: it.meta.title || it.meta.preview || 'Untitled',
      sub: [l ? langName(l) : '', it.meta.title ? it.meta.preview : '', ago(it.updated)].filter(Boolean).join(' · '),
      words: `snippet code ${l} ${langName(l)} ${it.meta.preview || ''}`.toLowerCase(),
      hint: 'Open',
      run: later(() => { sessionStorage.setItem('lugger.open', it.id); host.go('code'); }),
    });
  }
  for (const it of api.list('note')) {
    out.push({
      key: it.id, icon: 'note', item: it, when: it.updated, kind: 'Note',
      title: it.meta.title || 'Untitled',
      sub: [it.meta.preview, ago(it.updated)].filter(Boolean).join(' · '),
      words: `note ${it.meta.preview || ''}`.toLowerCase(),
      hint: 'Open',
      run: later(() => { sessionStorage.setItem('lugger.open', it.id); host.go('note'); }),
    });
  }
  for (const it of api.list('file')) {
    const where = it.folder && api.folder(it.folder) ? api.folderPath(it.folder) : '';
    out.push({
      key: it.id, icon: it.meta.type?.startsWith('image/') ? 'image' : 'note', item: it, when: it.created, kind: 'File',
      title: it.meta.name || 'Unnamed',
      sub: [where ? `Files / ${where}` : 'Files', bytes(it.size), ago(it.created)].join(' · '),
      words: `file ${where} ${it.meta.type || ''}`.toLowerCase(),
      hint: 'Preview',
      run: later(async () => (await import('./views/files')).previewFile(it)),
      alt: { hint: 'Show in folder', run: later(async () => { (await import('./views/files')).revealFolder(it.folder || ''); host.go('file'); }) },
    });
  }
  for (const f of api.allFolders()) {
    out.push({
      key: `folder:${f.id}`, icon: 'folder', when: f.updated, kind: 'Folder',
      title: f.name, sub: `Files / ${api.folderPath(f.id)}`, words: `folder ${api.folderPath(f.id)}`.toLowerCase(),
      hint: 'Open',
      run: later(async () => { (await import('./views/files')).revealFolder(f.id); host.go('file'); }),
    });
  }
  return out;
}

function commands(host: PaletteHost, close: () => void): Entry[] {
  const cmd = (key: string, ic: string, title: string, words: string, run: () => void | Promise<void>, kind = 'Command'): Entry =>
    ({ key: `cmd:${key}`, icon: ic, title, words: words.toLowerCase(), kind, hint: 'Run', run: () => { close(); return run(); } });
  const go = (route: string, ic: string, label: string, keyHint: string) =>
    ({ ...cmd(`go:${route}`, ic, label, `go to open section ${route}`, () => host.go(route), 'Go to'), sub: keyHint, hint: 'Go' });
  const nextMode = prefs.theme === 'system' ? 'light' : prefs.theme === 'light' ? 'dark' : 'system';
  return [
    go('home', 'home', 'Home', 'Alt+1'),
    go('clip', 'clip', 'Clipboard', 'Alt+2'),
    go('code', 'code', 'Code', 'Alt+3'),
    go('note', 'note', 'Notes', 'Alt+4'),
    go('file', 'file', 'Files', 'Alt+5'),
    go('settings', 'settings', 'Settings', ''),
    cmd('new-snippet', 'plus', 'New snippet', 'create code paste', async () => { (await import('./views/code')).openNew(''); host.go('code'); }),
    cmd('new-note', 'plus', 'New note', 'create write', async () => { (await import('./views/notes')).openNewNote(); host.go('note'); }),
    cmd('upload', 'upload', 'Upload files…', 'send add file', async () => { (await import('./views/files')).revealFolder(''); host.go('file'); (await import('./views/files')).pickFiles(); }),
    cmd('mode', prefs.theme === 'dark' ? 'moon' : prefs.theme === 'light' ? 'sun' : 'monitor',
      `Mode: switch to ${nextMode === 'system' ? 'match system' : nextMode}`, 'theme dark light appearance', () => setPref('theme', nextMode)),
    ...SKINS.filter(([id]) => id !== prefs.skin).map(([id, name, about]) =>
      ({ ...cmd(`skin:${id}`, 'eye', `Look: ${name}`, `skin theme appearance ${about}`, () => setPref('skin', id)), sub: about })),
    cmd('shares', 'link', 'Shared links', 'share links public send someone', async () => { (await import('./views/settings')).openSection('shares'); host.go('settings'); }),
    cmd('shortcuts', 'info', 'Keyboard shortcuts', 'keys help hotkeys', () => host.shortcuts()),
    cmd('releases', 'info', 'What’s new in Lugger', 'release notes changelog version updates', () => host.go('releases')),
    cmd('lock', 'lock', 'Lock Lugger on this computer', 'sign out forget', () => host.lock()),
  ];
}

// ---- the dialog ----

let openDialog: HTMLDialogElement | null = null;

export function openPalette(host: PaletteHost, initial = '') {
  if (openDialog?.open) { (openDialog.querySelector('input') as HTMLInputElement).select(); return; }
  const input = h('input.palette-input', {
    type: 'text', placeholder: 'Search clips, snippets, notes, files… or type a command', 'aria-label': 'Search everything',
    autocomplete: 'off', spellcheck: false, role: 'combobox', 'aria-expanded': 'true', 'aria-controls': 'palette-list', value: initial,
  });
  const status = h('span.palette-status.muted');
  const list = h('div.palette-list', { id: 'palette-list', role: 'listbox', 'aria-label': 'Results' });
  const foot = h('footer.palette-foot.muted',
    h('span', h('kbd', '↑'), h('kbd', '↓'), ' move'), h('span', h('kbd', '↵'), ' ', h('span.palette-enter', 'open')),
    h('span.palette-alt-hint', h('kbd', 'Shift ↵'), ' ', h('span.palette-alt', '')), h('span', h('kbd', 'Esc'), ' close'), status);
  const d = h('dialog.palette', { 'aria-label': 'Search everything' },
    h('div.palette-search', icon('search', 18), input), list, foot);
  openDialog = d;

  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    if (openDialog === d) openDialog = null;
    unsub();
    if (d.open) d.close();
    d.remove();
  };
  let all = [...entries(host, close), ...commands(host, close)];
  let shown: Entry[] = [];
  let active = 0;

  function draw() {
    const q = input.value.trim().toLowerCase();
    const terms = q.split(/\s+/).filter(Boolean);
    const rows: Node[] = [];
    if (!terms.length) {
      const recent = all.filter((e) => e.item).sort((a, b) => (b.when || 0) - (a.when || 0)).slice(0, 7);
      const go = all.filter((e) => e.kind === 'Go to');
      const actions = all.filter((e) => e.kind === 'Command' && !e.key.startsWith('cmd:skin:'));
      shown = [...recent, ...go, ...actions];
      const section = (label: string, list: Entry[]) => { if (list.length) rows.push(h('div.palette-group', label), ...list.map((e) => row(e, []))); };
      section('Recent', recent);
      section('Go to', go);
      section('Actions', actions);
    } else {
      const hits = all.map((e) => ({ e, ...score(e, terms) })).filter((x) => x.score > 0).sort((a, b) => b.score - a.score).slice(0, 60);
      shown = hits.map((x) => x.e);
      for (const x of hits) rows.push(row(x.e, terms, x.inBody));
      if (!hits.length) rows.push(h('div.palette-empty', loading ? 'Searching inside your notes and snippets…' : `Nothing matches “${input.value.trim()}”.`));
    }
    list.replaceChildren(...rows);
    active = Math.min(active, Math.max(0, shown.length - 1));
    highlight();
  }

  function row(e: Entry, terms: string[], inBody?: string): HTMLElement {
    const body = inBody && e.item ? texts.get(e.item.id) : undefined;
    const sub = body ? excerpt(body.text, inBody!) : e.sub || '';
    const i = shown.indexOf(e);
    const r = h('div.palette-row', { role: 'option', id: `pal-${i}`, 'data-i': i },
      h('span.palette-icon', icon(e.icon)),
      h('span.palette-text', h('span.palette-title', markTerms(e.title, terms)), sub ? h('span.palette-sub', markTerms(sub, terms)) : null),
      h('span.palette-kind', e.kind));
    r.addEventListener('pointermove', () => { if (active !== i) { active = i; highlight(); } });
    r.addEventListener('click', (ev) => { active = i; run(ev.shiftKey); });
    return r;
  }

  function highlight() {
    for (const r of list.querySelectorAll<HTMLElement>('.palette-row')) {
      const on = Number(r.dataset.i) === active;
      r.setAttribute('aria-selected', String(on));
      if (on) r.scrollIntoView({ block: 'nearest' });
    }
    input.setAttribute('aria-activedescendant', shown.length ? `pal-${active}` : '');
    const e = shown[active];
    (foot.querySelector('.palette-enter') as HTMLElement).textContent = e ? e.hint.toLowerCase() : 'open';
    (foot.querySelector('.palette-alt-hint') as HTMLElement).hidden = !e?.alt;
    (foot.querySelector('.palette-alt') as HTMLElement).textContent = e?.alt?.hint.toLowerCase() || '';
  }

  async function run(alt: boolean) {
    const e = shown[active];
    if (!e) return;
    try {
      if (alt && e.alt) await e.alt.run();
      else await e.run();
    } catch (x) {
      toast(errorText(x), 'error');
    }
  }

  input.addEventListener('input', () => { active = 0; draw(); });
  input.addEventListener('keydown', (e) => {
    const move = (n: number) => { e.preventDefault(); if (shown.length) { active = (active + n + shown.length) % shown.length; highlight(); } };
    if (e.key === 'ArrowDown' || (e.ctrlKey && e.key === 'n')) move(1);
    else if (e.key === 'ArrowUp' || (e.ctrlKey && e.key === 'p')) move(-1);
    else if (e.key === 'PageDown') move(8);
    else if (e.key === 'PageUp') move(-8);
    else if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); run(e.shiftKey); }
  });
  d.addEventListener('click', (e) => { if (e.target === d) close(); });
  d.addEventListener('close', close);

  // Live: new things from other computers show up while the palette is open.
  const unsub = api.subscribe(() => { all = [...entries(host, close), ...commands(host, close)]; draw(); });

  document.body.appendChild(d);
  d.showModal();
  input.focus();
  input.select();
  draw();
  status.textContent = '';
  if (!texts.size) status.textContent = 'Reading notes and snippets…';
  loadTexts(() => { if (d.open) { draw(); status.textContent = ''; } }).finally(() => { status.textContent = ''; });
}

/** The keyboard shortcuts, as a dialog. */
export function shortcutsDialog() {
  const rows: [string[], string][] = [
    [[modKey, 'K'], 'Search everything (also ' + modKey + ' P)'],
    [['Alt', '1…5'], 'Home, Clipboard, Code, Notes, Files'],
    [[modKey, 'V'], 'Paste onto Clipboard or Files (outside a text box)'],
    [[modKey, 'Enter'], 'Send (Clipboard) · Save snippet (quick paste)'],
    [['Alt', 'N'], 'New snippet or note'],
    [[modKey, 'Shift', 'P'], 'Plugins and editor commands (Code)'],
    [['←', '→'], 'Previous and next file (file preview)'],
    [['Shift', 'click'], 'Select a range of files'],
    [['Esc'], 'Clear the selection · close'],
    [['?'], 'This list'],
  ];
  const d = h('dialog.dialog', h('h2', 'Keyboard shortcuts'),
    h('div.shortcuts', rows.map(([keys, what]) => h('div.shortcut', h('span.shortcut-keys', keys.map((k) => h('kbd', k))), h('span', what)))),
    h('div.dialog-actions', h('button.btn.primary', { type: 'button', on: { click: () => d.close() } }, 'Done')));
  d.addEventListener('close', () => d.remove());
  document.body.appendChild(d);
  d.showModal();
}

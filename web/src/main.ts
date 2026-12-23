import './styles.css';
import * as api from './api';
import { forgetKeys, recallKeys } from './crypto';
import { lockScreen } from './views/lock';
import { debounce, deviceName, errorText, h, icon, iconBtn, modKey, toast } from './ui';
import { applyTheme, loadProfilePrefs, onPrefs, prefs, setPref, syncPrefsWith } from './prefs';
import { detect, langFromName } from './lang';
import { forgetTexts, openPalette, shortcutsDialog, type PaletteHost } from './palette';
import type { View } from './views/view';

type Route = 'home' | 'clip' | 'code' | 'note' | 'file' | 'settings' | 'releases';

const NAV: { route: Route; label: string; icon: string; key: string }[] = [
  { route: 'home', label: 'Home', icon: 'home', key: '1' },
  { route: 'clip', label: 'Clipboard', icon: 'clip', key: '2' },
  { route: 'code', label: 'Code', icon: 'code', key: '3' },
  { route: 'note', label: 'Notes', icon: 'note', key: '4' },
  { route: 'file', label: 'Files', icon: 'file', key: '5' },
];

const loaders: Record<Route, () => Promise<{ default: () => View }>> = {
  home: () => import('./views/home'),
  clip: () => import('./views/clip'),
  code: () => import('./views/code'),
  note: () => import('./views/notes'),
  file: () => import('./views/files'),
  settings: () => import('./views/settings'),
  releases: () => import('./views/releases'),
};

const app = document.getElementById('app')!;
const views = new Map<Route, View>();
let current: Route | null = null;
let main: HTMLElement;
let titleEl: HTMLElement;
let actionsEl: HTMLElement;
let liveDot: HTMLElement;

async function boot() {
  let me: api.Me;
  try {
    me = await api.loadMe();
  } catch (e) {
    app.replaceChildren(h('div.center-card', h('h1', 'Lugger is unreachable'), h('p.muted', 'The server did not answer. Reload to try again.'),
      h('button.btn.primary', { on: { click: () => location.reload() } }, 'Reload')));
    app.classList.remove('boot');
    return;
  }
  app.classList.remove('boot');
  app.removeAttribute('aria-busy');
  // The look follows the person: preferences saved in their profile win over this browser's.
  loadProfilePrefs(me.prefs as any);
  syncPrefsWith(debounce((p) => { api.savePrefs(p as any).catch(() => {}); }, 800));

  // A remembered device unlocks straight away, as long as the server still accepts its token.
  const saved = me.vault ? await recallKeys(me.user) : null;
  if (saved) {
    api.setKeys(saved);
    try {
      await api.refreshAll();
      return start();
    } catch (e) {
      api.setKeys(null);
      if (e instanceof api.ApiError && e.code === 'vault_locked') await forgetKeys(me.user);
      else if (!(e instanceof api.ApiError)) return showOffline();
    }
  }
  app.replaceChildren(lockScreen(me, start));
}

function showOffline() {
  app.replaceChildren(h('div.center-card', h('h1', 'Lugger is unreachable'), h('p.muted', 'Check your connection, then reload.'),
    h('button.btn.primary', { on: { click: () => location.reload() } }, 'Reload')));
}

function start() {
  const me = api.meInfo();
  const newBadge = h('span.new-badge', { hidden: true }, 'New');
  titleEl = h('h1.page-title');
  actionsEl = h('div.page-actions');
  liveDot = h('span.live-dot', { 'data-tip': 'Connecting…' });
  main = h('main.main', { id: 'main', tabindex: '-1' });

  const nav = h('nav.nav', { 'aria-label': 'Sections' },
    NAV.map((n) => h('a.nav-link', { href: `#${n.route}`, 'data-route': n.route, 'data-tip': `${n.label} (Alt+${n.key})`, 'data-tip-side': 'right' },
      icon(n.icon, 18), h('span', n.label), h('kbd', `Alt ${n.key}`))));
  const sidebar = h('aside.sidebar',
    h('a.brand', { href: '#home' }, h('img', { src: '/icon.svg', alt: '', width: 26, height: 26 }), h('span', 'Lugger')),
    nav,
    quickPaste(),
    h('div.sidebar-foot',
      h('a.nav-link.whatsnew-link', { href: '#releases', 'data-route': 'releases' }, icon('info', 18), h('span', 'What’s new'), newBadge),
      h('a.nav-link', { href: '#settings', 'data-route': 'settings' }, icon('settings', 18), h('span', 'Settings')),
      h('a.profile-chip', { href: '#settings', 'data-tip': me.email || me.user },
        h('span.avatar', initials(me.displayName || me.user)), h('span.profile-name', me.displayName || me.user), h('span.muted', `v${me.version}`))));

  const modeBtn = iconBtn('sun', '', () => setPref('theme', prefs.theme === 'system' ? 'light' : prefs.theme === 'light' ? 'dark' : 'system'));
  const drawMode = () => {
    modeBtn.replaceChildren(icon(prefs.theme === 'dark' ? 'moon' : prefs.theme === 'light' ? 'sun' : 'monitor'));
    modeBtn.dataset.tip = `Mode: ${prefs.theme === 'system' ? 'match system' : prefs.theme} (click to change)`;
  };
  drawMode();
  onPrefs(drawMode);
  // After an upgrade: "New in v0.6.0" in the header, and a New badge on What's new, until it's opened.
  const newPill = h('a.new-pill', { href: '#releases', hidden: true }, h('span.new-dot', { 'aria-hidden': 'true' }), h('span.new-pill-label'));
  const drawNew = () => {
    const latest = api.meInfo().notes;
    const unseen = !!latest && prefs.seenRelease !== latest;
    newPill.hidden = newBadge.hidden = !unseen;
    newPill.querySelector('.new-pill-label')!.textContent = `New in v${latest}`;
    newPill.dataset.tip = `Lugger v${latest}: see what changed`;
  };
  onPrefs(drawNew);
  const searchBtn = h('button.btn.search-btn', { type: 'button', 'aria-label': 'Search everything', 'aria-keyshortcuts': 'Control+K Meta+K', on: { click: () => openPalette(paletteHost) } },
    icon('search'), h('span.search-label', 'Search'), h('kbd', `${modKey} K`));
  const header = h('header.header',
    titleEl, actionsEl, h('div.header-right', newPill, searchBtn, liveDot, modeBtn,
      iconBtn('lock', 'Lock Lugger on this computer', () => lock(true))));

  app.replaceChildren(h('div.shell', sidebar, h('div.content', header, main)));
  drawNew();

  api.whenLocked(() => lock(false));
  api.onVaultChanged(() => lock(true, 'Your passphrase was changed on another computer. Unlock again.'));
  api.onLive((s) => {
    liveDot.className = `live-dot ${s}`;
    liveDot.dataset.tip = s === 'live' ? 'Live: changes from your other computers appear instantly' : s === 'connecting' ? 'Connecting…' : 'Offline: reconnecting';
  });
  api.onArrival((id) => {
    const it = api.get(id);
    if (!it) return;
    const what = it.kind === 'clip' ? (it.meta.text ? 'Text' : 'Image') : it.kind === 'code' ? 'Snippet' : it.kind === 'note' ? 'Note' : 'File';
    const where = it.meta.device ? ` from ${it.meta.device}` : '';
    if (current !== it.kind) toast(`${what} arrived${where}`, 'info', { label: 'Show', run: () => { location.hash = `#${it.kind}`; } });
  });
  api.startLive();
  receiveShare();

  window.addEventListener('hashchange', route);
  document.addEventListener('keydown', keys, true);
  document.addEventListener('paste', paste);
  route();
}

/** Opens a section. If it's already open, shows it again so it picks up what it was asked to open. */
function go(r: string) {
  if (r === current) views.get(current)?.show?.();
  else location.hash = `#${r}`;
}

const paletteHost: PaletteHost = { go, lock: () => lock(true), shortcuts: shortcutsDialog };

async function route() {
  const want = (location.hash.slice(1) || 'home') as Route;
  const r: Route = want in loaders ? want : 'home';
  if (r === current) return;
  if (current) views.get(current)?.hide?.();
  current = r;
  for (const a of document.querySelectorAll<HTMLElement>('[data-route]')) a.toggleAttribute('aria-current', a.dataset.route === r);
  let v = views.get(r);
  if (!v) {
    main.replaceChildren(h('div.loading', h('span.spinner'), 'Loading…'));
    const mod = await loaders[r]();
    if (current !== r) return;
    v = mod.default();
    views.set(r, v);
  }
  titleEl.textContent = v.title;
  actionsEl.replaceChildren(...(v.actions?.() || []));
  main.replaceChildren(v.el);
  v.show?.();
  document.title = `${v.title} · Lugger`;
}

function keys(e: KeyboardEvent) {
  if (document.querySelector('dialog[open]')) {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'p') e.preventDefault(); // not the print dialog
    return;
  }
  const t = e.target as HTMLElement;
  const typing = !!t.closest?.('input, textarea, select, [contenteditable], .monaco-editor');
  // Ctrl/⌘+K searches everything (inside the code editor it stays Monaco's chord key; Ctrl/⌘+P works there).
  if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && (e.key.toLowerCase() === 'p' || (e.key.toLowerCase() === 'k' && !t.closest?.('.monaco-editor')))) {
    e.preventDefault();
    e.stopPropagation();
    openPalette(paletteHost);
    return;
  }
  if (e.key === '?' && !typing && !e.ctrlKey && !e.metaKey && !e.altKey) {
    e.preventDefault();
    shortcutsDialog();
    return;
  }
  if (e.altKey && !e.ctrlKey && !e.metaKey) {
    const n = NAV.find((x) => e.code === `Digit${x.key}`);
    if (n) {
      e.preventDefault();
      location.hash = `#${n.route}`;
    }
  }
}

// Pasting anywhere (outside a text box) on Clipboard or Files sends it straight away.
function paste(e: ClipboardEvent) {
  const t = e.target as HTMLElement;
  if (t.closest('input, textarea, [contenteditable], .monaco-editor')) {
    // An image pasted into the clipboard composer still goes straight to the clipboard.
    if (!(current === 'clip' && t.closest('.composer') && [...(e.clipboardData?.items || [])].some((i) => i.kind === 'file'))) return;
  }
  const v = current ? views.get(current) : undefined;
  if (v?.paste) {
    e.preventDefault();
    v.paste(e);
  }
}

async function lock(forget: boolean, message?: string) {
  const me = api.meInfo();
  api.stopLive();
  for (const v of views.values()) v.destroy?.();
  views.clear();
  api.setKeys(null);
  api.clearCache();
  forgetTexts();
  document.querySelectorAll('dialog').forEach((d) => d.close());
  if (forget) await forgetKeys(me.user);
  current = null;
  window.removeEventListener('hashchange', route);
  document.removeEventListener('keydown', keys, true);
  document.removeEventListener('paste', paste);
  try { await api.loadMe(); } catch { /* keep old */ }
  app.replaceChildren(lockScreen(api.meInfo(), start, message));
}

window.addEventListener('keydown', (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') e.preventDefault(); // everything autosaves
});

// Tooltips: one style everywhere (data-tip), drawn as a floating label.
let tipEl: HTMLElement | null = null;
document.addEventListener('pointerover', (e) => {
  if (e.pointerType === 'touch') return; // a tap shouldn't leave a tooltip hanging
  const t = (e.target as HTMLElement).closest<HTMLElement>('[data-tip]');
  if (!t || !t.dataset.tip) return;
  tipEl ??= document.body.appendChild(h('div.tip', { role: 'tooltip' }));
  tipEl.textContent = t.dataset.tip;
  const r = t.getBoundingClientRect();
  tipEl.style.display = 'block';
  const tw = tipEl.offsetWidth, th = tipEl.offsetHeight;
  let x: number, y: number;
  if (t.dataset.tipSide === 'right') { x = r.right + 8; y = r.top + r.height / 2 - th / 2; }
  else { x = Math.min(Math.max(8, r.left + r.width / 2 - tw / 2), innerWidth - tw - 8); y = r.bottom + 6; if (y + th > innerHeight - 8) y = r.top - th - 6; }
  tipEl.style.left = `${x}px`;
  tipEl.style.top = `${y}px`;
});
document.addEventListener('pointerout', (e) => {
  if ((e.target as HTMLElement).closest?.('[data-tip]') && tipEl) tipEl.style.display = 'none';
});
document.addEventListener('pointerdown', () => { if (tipEl) tipEl.style.display = 'none'; });

// Android's share sheet opens /?share-title=…&share-text=…&share-url=… (manifest share_target).
// The text is encrypted here like anything else and lands on the clipboard.
async function receiveShare() {
  const q = new URLSearchParams(location.search);
  const parts = ['share-title', 'share-text', 'share-url'].map((k) => q.get(k)?.trim()).filter(Boolean) as string[];
  if (!q.has('share-text') && !q.has('share-url') && !q.has('share-title')) return;
  history.replaceState(null, '', '/#clip');
  location.hash = '#clip';
  // A shared link usually repeats in the text; send each piece once.
  const text = [...new Set(parts)].join('\n');
  if (!text) return;
  try {
    await api.create('clip', { text: true, type: 'text/plain;charset=utf-8', device: deviceName(), preview: text.slice(0, 200) }, new Blob([text], { type: 'text/plain' }));
    toast('Shared to your clipboard');
  } catch (e) {
    toast(errorText(e), 'error');
  }
}

// Pastefy-style quick paste: name it, paste, save. The name's extension picks the language.
function quickPaste(): HTMLElement {
  const name = h('input.input.qp-name', { placeholder: 'name.ext (optional)', 'aria-label': 'Snippet file name', spellcheck: false });
  const text = h('textarea.input.qp-text', { placeholder: 'Paste code here', 'aria-label': 'Code to save', spellcheck: false, rows: 7 });
  const save = h('button.btn.primary.wide', { type: 'submit' }, icon('plus'), h('span', 'Save snippet'));
  const form = h('form.quick-paste', {
    on: {
      submit: async (e: Event) => {
        e.preventDefault();
        if (!text.value.trim()) return text.focus();
        save.disabled = true;
        try {
          const first = text.value.split('\n').find((l) => l.trim())?.trim().slice(0, 120) || '';
          const auto = langFromName(name.value) ? undefined : await detect(text.value);
          const it = await api.create('code', { title: name.value.trim(), lang: '', auto, device: deviceName(), preview: first }, new Blob([text.value], { type: 'text/plain' }));
          name.value = '';
          text.value = '';
          sessionStorage.setItem('lugger.open', it.id);
          location.hash = '#code';
          views.get('code')?.show?.();
          toast('Snippet saved');
        } catch (x) {
          toast(errorText(x), 'error');
        } finally {
          save.disabled = false;
        }
      },
    },
  }, h('div.qp-label', icon('code', 14), 'Quick paste'), name, text, save);
  text.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); form.requestSubmit(); } });
  return form;
}

function initials(name: string) {
  const parts = name.replace(/[@._-]+/g, ' ').trim().split(/\s+/);
  return ((parts[0]?.[0] || '?') + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
}

applyTheme();
void modKey;
boot();

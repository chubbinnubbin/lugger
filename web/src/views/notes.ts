// Notes: a quiet notepad for long text, with Markdown preview. Autosaves, encrypted.
import * as api from '../api';
import { shareDialog } from '../sharing';
import { Doc, STATE_LABEL, type SaveState } from '../doc';
import { renderMarkdown, toggleTask } from '../markdown';
import { onPrefs, prefs, setPref } from '../prefs';
import { agoEl, confirmDialog, copyText, deviceName, errorText, h, icon, iconBtn, menu, saveBlob, toast } from '../ui';
import type { View } from './view';
import { takeOpen } from './view';

let active: { newNote: () => void } | null = null;
let wantNew = false;

/** Starts a new note (from search). Happens when Notes is shown, or right away if it is. */
export function openNewNote() {
  if (active) active.newNote();
  else wantNew = true;
}

const titleOf = (text: string) => (text.split('\n').find((l) => l.trim()) || '').replace(/^#+\s*/, '').trim().slice(0, 120);

export default function notesView(): View {
  const search = h('input.input.search', { type: 'search', placeholder: 'Search notes', 'aria-label': 'Search notes' });
  const listEl = h('div.doc-list', { role: 'listbox', 'aria-label': 'Notes' });
  const side = h('aside.doc-side',
    h('div.doc-side-head', search, iconBtn('plus', 'New note (Alt+N)', () => newNote(), 'primary')),
    listEl);

  const ta = h('textarea.note-text', { spellcheck: true, placeholder: 'Start typing. The first line is the title. Markdown works: # heading, **bold**, - lists, - [ ] tasks, ``` code.', 'aria-label': 'Note' });
  const preview = h('article.note-preview.prose', { hidden: true });
  const stateEl = h('span.save-state');
  const counts = h('span.muted.counts');
  const seg = h('div.segmented', { role: 'tablist' },
    h('button', { type: 'button', role: 'tab', 'aria-selected': 'true', on: { click: () => mode('edit') } }, icon('edit'), 'Write'),
    h('button', { type: 'button', role: 'tab', 'aria-selected': 'false', on: { click: () => mode('preview') } }, icon('eye'), 'Preview'));
  const copyBtn = h('button.btn', { type: 'button', on: { click: async () => { if (await copyText(ta.value)) toast('Note copied'); } } }, icon('copy'), h('span', 'Copy'));
  const moreBtn = iconBtn('settings', 'More', () => moreMenu());
  const conflictBar = h('div.conflict', { hidden: true });
  const bar = h('div.editor-bar', seg, h('span.spacer'), counts, stateEl, copyBtn, moreBtn);
  const pane = h('section.editor-pane.note-pane', bar, conflictBar, h('div.note-scroll', h('div.note-page', ta, preview)));
  const el = h('div.view.doc-view.notes-view', side, pane);

  let selectedId: string | null = null;
  const applyFont = () => ta.classList.toggle('mono', prefs.noteFont === 'mono');
  applyFont();
  const offPrefs = onPrefs(applyFont);

  const doc = new Doc({
    kind: 'note',
    getText: () => ta.value,
    setText: (t) => {
      const { selectionStart, selectionEnd } = ta;
      ta.value = t;
      ta.setSelectionRange(selectionStart, selectionEnd);
      afterText();
    },
    getMeta: () => ({ title: titleOf(ta.value), device: deviceName(), preview: (ta.value.split('\n').filter((l) => l.trim())[1] || '').slice(0, 160) }),
    onState: (s: SaveState) => {
      stateEl.textContent = STATE_LABEL[s];
      stateEl.dataset.state = s;
      if (s !== 'conflict') conflictBar.hidden = true;
    },
    onConflict: (theirs) => {
      conflictBar.hidden = false;
      conflictBar.replaceChildren(icon('alert'),
        h('span', `This note changed on ${theirs.meta.device || 'another computer'} while you were editing.`),
        h('button.btn.sm', { type: 'button', on: { click: () => doc.takeTheirs() } }, 'Load theirs'),
        h('button.btn.sm.primary', { type: 'button', on: { click: () => doc.keepMine() } }, 'Keep mine'));
    },
    onCreated: (it) => { selectedId = it.id; renderList(); },
  });

  function afterText() {
    const t = ta.value;
    const words = (t.match(/\S+/g) || []).length;
    counts.textContent = t ? `${words.toLocaleString()} word${words === 1 ? '' : 's'}` : '';
    if (!preview.hidden) renderPreview();
  }

  ta.addEventListener('input', () => { doc.changed(); afterText(); });
  ta.addEventListener('keydown', (e) => {
    // Tab indents instead of leaving the page; Shift+Tab un-indents.
    if (e.key === 'Tab' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      const { selectionStart: s, selectionEnd: end, value } = ta;
      if (e.shiftKey) {
        const lineStart = value.lastIndexOf('\n', s - 1) + 1;
        if (value.startsWith('  ', lineStart)) {
          ta.setRangeText('', lineStart, lineStart + 2, 'preserve');
          ta.setSelectionRange(s - 2, end - 2);
        }
      } else ta.setRangeText('  ', s, end, 'end');
      doc.changed();
    }
  });

  function renderPreview() {
    // Ticking a box in the preview ticks it in the text, and saves like any other edit.
    renderMarkdown(preview, ta.value || '*Nothing here yet.*', (i, checked) => {
      const next = toggleTask(ta.value, i, checked);
      if (next === ta.value) return;
      ta.value = next;
      doc.changed();
      afterText();
    });
  }

  function mode(m: 'edit' | 'preview') {
    const p = m === 'preview';
    preview.hidden = !p;
    ta.hidden = p;
    seg.children[0].setAttribute('aria-selected', String(!p));
    seg.children[1].setAttribute('aria-selected', String(p));
    if (p) renderPreview(); else ta.focus();
  }

  function moreMenu() {
    const it = doc.item;
    menu(moreBtn, [
      { label: prefs.noteFont === 'mono' ? 'Use proportional font' : 'Use monospace font', icon: 'note', run: () => setPref('noteFont', prefs.noteFont === 'mono' ? 'sans' : 'mono') },
      { label: 'Download as Markdown', icon: 'download', run: () => saveBlob(new Blob([ta.value], { type: 'text/markdown' }), `${(titleOf(ta.value) || 'note').replace(/[\\/:*?"<>|]+/g, '-')}.md`) },
      { label: 'Open in Code', icon: 'code', run: async () => { (await import('./code')).openNew(ta.value, `${(titleOf(ta.value) || 'note').replace(/[\\/:*?"<>|]+/g, '-')}.md`); location.hash = '#code'; } },
      ...(it ? [
        { label: 'Share link…', icon: 'link', hint: 'Last saved version', run: () => shareDialog(it) },
        { label: it.pinned ? 'Unpin' : 'Pin to top', icon: 'pin', run: () => api.pin(it, !it.pinned).catch((e) => toast(errorText(e), 'error')) },
        { label: 'Delete note', icon: 'trash', danger: true, run: () => del(it) },
      ] : []),
    ]);
  }

  async function del(it: api.Item) {
    if (!(await confirmDialog('Delete this note?', `"${it.meta.title || 'Untitled'}" will be deleted on all your computers.`))) return;
    try {
      await api.remove(it);
      selectedId = null;
      const next = api.list('note')[0];
      next ? select(next) : newNote();
    } catch (e) {
      toast(errorText(e), 'error');
    }
  }

  function renderList() {
    const q = search.value.trim().toLowerCase();
    const items = api.list('note')
      .filter((it) => !q || `${it.meta.title} ${it.meta.preview}`.toLowerCase().includes(q))
      .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updated - a.updated);
    listEl.replaceChildren(...items.map((it) => h('button.doc-item', {
      type: 'button', role: 'option', 'aria-selected': it.id === selectedId ? 'true' : 'false', on: { click: () => select(it) },
    },
    h('span.doc-title', it.pinned ? icon('pin', 12) : null, it.meta.title || 'Untitled'),
    it.meta.preview ? h('span.doc-preview', it.meta.preview) : null,
    h('span.doc-meta', agoEl(it.updated)))));
    if (!items.length) listEl.replaceChildren(h('p.list-empty', q ? 'No matches' : 'No notes yet'));
  }

  async function select(it: api.Item) {
    selectedId = it.id;
    renderList();
    await doc.open(it);
    mode('edit');
  }

  async function newNote() {
    selectedId = null;
    renderList();
    await doc.open(null, '');
    afterText();
    mode('edit');
  }

  search.addEventListener('input', renderList);
  const unsub = api.subscribe((kind) => { if (kind === null || kind === 'note') renderList(); });
  renderList();
  const first = api.list('note')[0];
  active = { newNote };
  if (wantNew) { wantNew = false; newNote(); } else if (first) select(first); else newNote();

  const onKey = (e: KeyboardEvent) => {
    if (e.altKey && e.code === 'KeyN' && el.isConnected) { e.preventDefault(); newNote(); }
  };
  document.addEventListener('keydown', onKey);

  return {
    title: 'Notes',
    el,
    hide: () => { doc.flush(); },
    show: () => {
      const want = takeOpen('note');
      if (want) select(want); if (ta.hidden === false) ta.focus({ preventScroll: true }); },
    destroy: () => { active = null; doc.destroy(); unsub(); offPrefs(); document.removeEventListener('keydown', onKey); },
  };
}

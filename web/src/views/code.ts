// Code: a VS Code editor with language detection, syntax errors and plugins.
import * as api from '../api';
import { shareDialog } from '../sharing';
import { check, checkedLanguages } from '../checks';
import { Doc, STATE_LABEL, type SaveState } from '../doc';
import { detect, extFor, langFromName, langName, LANGUAGES } from '../lang';
import { applyEditorTheme, monaco } from '../monaco';
import { allPlugins, pluginsFor, runPlugin, type Plugin } from '../plugins/index';
import { onPrefs, prefs } from '../prefs';
import { agoEl, confirmDialog, copyText, debounce, deviceName, dialog, errorText, h, icon, iconBtn, menu, modKey, saveBlob, toast } from '../ui';
import type { View } from './view';
import { takeOpen } from './view';

let active: { openNew: (text: string, name?: string) => void } | null = null;
let pending: { text: string; name?: string } | null = null;

/** Opens text as a new snippet (from the clipboard or the quick paste box). */
export function openNew(text: string, name?: string) {
  if (active) active.openNew(text, name);
  else pending = { text, name };
}

export default function codeView(): View {
  // ---- list ----
  const search = h('input.input.search', { type: 'search', placeholder: 'Search snippets', 'aria-label': 'Search snippets' });
  const listEl = h('div.doc-list', { role: 'listbox', 'aria-label': 'Snippets' });
  const side = h('aside.doc-side',
    h('div.doc-side-head', search, iconBtn('plus', `New snippet (Alt+N)`, () => newSnippet(), 'primary')),
    listEl);

  // ---- toolbar ----
  const nameIn = h('input.input.name-input', { placeholder: 'untitled.txt', 'aria-label': 'File name', spellcheck: false, 'data-tip': 'The extension sets the language: deploy.yml, main.go, query.sql…' });
  const langBtn = h('button.btn.lang-btn', { type: 'button', 'data-tip': 'Language' });
  const problemsBtn = h('button.btn.problems-btn', { type: 'button', hidden: true, on: { click: () => problemsPanel.classList.toggle('open') } });
  const stateEl = h('span.save-state');
  const pluginBtn = h('button.btn', { type: 'button', 'data-tip': `Plugins: convert, format, encode (${modKey}+Shift+P for all)` }, icon('wrap'), h('span', 'Transform'));
  const copyBtn = h('button.btn.primary', { type: 'button' }, icon('copy'), h('span', 'Copy'));
  const moreBtn = iconBtn('settings', 'More', () => moreMenu());
  const toolbar = h('div.editor-bar', nameIn, langBtn, problemsBtn, h('span.spacer'), stateEl, pluginBtn, copyBtn, moreBtn);

  const host = h('div.editor-host');
  const problemsPanel = h('div.problems', { role: 'region', 'aria-label': 'Problems' });
  const conflictBar = h('div.conflict', { hidden: true });
  const empty = h('div.editor-empty',
    h('h2', 'Paste or type code'),
    h('p.muted', `Lugger works out the language, highlights it and flags syntax errors. ${modKey}+Shift+P runs plugins like YAML → JSON.`),
    h('div.kbds', h('span', h('kbd', 'Alt N'), ' new snippet'), h('span', h('kbd', `${modKey} Shift P`), ' commands'), h('span', h('kbd', 'Alt ↑/↓'), ' move lines')));
  const pane = h('section.editor-pane', toolbar, conflictBar, h('div.editor-wrap', host, empty), problemsPanel);
  const el = h('div.view.doc-view.code-view', side, pane);

  // ---- editor ----
  const model = monaco.editor.createModel('', 'plaintext');
  const editor = monaco.editor.create(host, {
    model, automaticLayout: true, fontFamily: getComputedStyle(document.documentElement).getPropertyValue('--mono'),
    fontSize: prefs.fontSize, minimap: { enabled: prefs.minimap }, wordWrap: prefs.wordWrap ? 'on' : 'off',
    scrollBeyondLastLine: false, renderLineHighlight: 'all', smoothScrolling: true, padding: { top: 12, bottom: 12 },
    bracketPairColorization: { enabled: true }, guides: { bracketPairs: 'active' }, stickyScroll: { enabled: true },
    fixedOverflowWidgets: true, tabSize: 2, detectIndentation: true, formatOnPaste: false,
  } as monaco.editor.IStandaloneEditorConstructionOptions);
  applyEditorTheme();
  const offPrefs = onPrefs(() => {
    applyEditorTheme();
    editor.updateOptions({ fontSize: prefs.fontSize, minimap: { enabled: prefs.minimap }, wordWrap: prefs.wordWrap ? 'on' : 'off' });
  });

  let alive = true;    // false once disposed (locked): late timers must not touch the model
  let lang = '';       // chosen language; '' = auto
  let detected = 'plaintext';
  let settingText = false;
  let selectedId: string | null = null;

  const effective = () => lang || langFromName(nameIn.value) || detected;

  const doc = new Doc({
    kind: 'code',
    getText: () => model.getValue(),
    setText: (t) => {
      settingText = true;
      // keep the cursor where it was when the other computer's version arrives
      const pos = editor.getPosition();
      model.pushEditOperations([], [{ range: model.getFullModelRange(), text: t }], () => null);
      if (pos) editor.setPosition(pos);
      settingText = false;
      afterText(true);
    },
    getMeta: () => {
      const text = model.getValue();
      const first = text.split('\n').find((l) => l.trim())?.trim().slice(0, 120) || '';
      return { title: nameIn.value.trim(), lang, auto: lang ? undefined : effective(), device: deviceName(), preview: first };
    },
    setMeta: (m) => {
      nameIn.value = m.title || '';
      lang = m.lang || '';
      syncLang();
    },
    onState: showState,
    onConflict: showConflict,
    onCreated: (it) => { selectedId = it.id; renderList(); },
  });

  model.onDidChangeContent(() => {
    if (settingText) return;
    doc.changed();
    afterText(false);
  });

  const redetect = debounce(async () => {
    if (!alive || lang || langFromName(nameIn.value)) return;
    const got = await detect(model.getValue());
    if (!alive) return;
    if (got !== detected) {
      detected = got;
      syncLang();
    }
  }, 350);

  function afterText(loaded: boolean) {
    if (!alive) return;
    const has = model.getValueLength() > 0;
    empty.hidden = has;
    if (loaded) {
      detected = 'plaintext';
      if (!lang && !langFromName(nameIn.value) && has) redetect();
      else syncLang();
      redetect.flush();
      if (!lang && !langFromName(nameIn.value) && has) detect(model.getValue()).then((d) => { if (alive) { detected = d; syncLang(); } });
    } else {
      redetect();
    }
    runChecks();
  }

  function syncLang() {
    if (!alive) return;
    const eff = effective();
    if (model.getLanguageId() !== eff) monaco.editor.setModelLanguage(model, eff);
    const auto = !lang;
    langBtn.replaceChildren(h('span.lang-dot'), h('span', langName(eff)), ...(auto ? [h('span.auto', langFromName(nameIn.value) ? 'from name' : 'auto')] : []));
    runChecks();
  }

  nameIn.addEventListener('input', () => { syncLang(); doc.changed(); });
  nameIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') editor.focus(); });

  langBtn.addEventListener('click', () => menu(langBtn, [
    { label: 'Auto-detect', hint: lang ? '' : 'on', icon: 'search', run: () => { lang = ''; detected = 'plaintext'; syncLang(); redetect(); doc.changed(); } },
    ...LANGUAGES.map(([id, name]) => ({ label: name, hint: id === lang ? 'on' : '', group: 'Languages', run: () => { lang = id; syncLang(); doc.changed(); } })),
  ], { filter: true, width: 240 }));

  // ---- problems ----
  const OWNER = 'lugger-check';
  const runChecks = debounce(async () => {
    if (!alive) return;
    const eff = effective();
    const version = model.getVersionId();
    const problems = await check(model.getValue(), eff);
    if (!alive || version !== model.getVersionId()) return;
    monaco.editor.setModelMarkers(model, OWNER, (problems || []).map((p) => ({
      startLineNumber: p.line, startColumn: p.col, endLineNumber: p.endLine, endColumn: p.endCol,
      message: p.message, severity: p.severity === 'error' ? monaco.MarkerSeverity.Error : monaco.MarkerSeverity.Warning, source: 'Lugger',
    })));
  }, 400);

  const offMarkers = monaco.editor.onDidChangeMarkers((uris) => {
    if (uris.some((u) => u.toString() === model.uri.toString())) drawProblems();
  });

  function drawProblems() {
    if (!alive) return;
    const markers = monaco.editor.getModelMarkers({ resource: model.uri })
      .filter((m) => m.severity >= monaco.MarkerSeverity.Warning)
      .sort((a, b) => a.startLineNumber - b.startLineNumber || a.startColumn - b.startColumn);
    const errors = markers.filter((m) => m.severity === monaco.MarkerSeverity.Error).length;
    const warnings = markers.length - errors;
    const checked = checkedLanguages.has(effective());
    problemsBtn.hidden = !model.getValueLength() || effective() === 'plaintext';
    problemsBtn.className = `btn problems-btn ${errors ? 'bad' : warnings ? 'warn' : 'ok'}`;
    problemsBtn.replaceChildren(icon(errors || warnings ? 'alert' : 'check'),
      h('span', errors || warnings ? `${errors ? `${errors} error${errors > 1 ? 's' : ''}` : ''}${errors && warnings ? ', ' : ''}${warnings ? `${warnings} warning${warnings > 1 ? 's' : ''}` : ''}` : checked ? 'No problems' : 'Highlight only'));
    problemsBtn.dataset.tip = checked ? 'Syntax check for this language' : `${langName(effective())}: highlighted, but not checked for errors`;
    problemsPanel.replaceChildren(...markers.slice(0, 100).map((m) => h('button.problem', {
      type: 'button', class: m.severity === monaco.MarkerSeverity.Error ? 'error' : 'warning', on: {
        click: () => {
          editor.revealLineInCenter(m.startLineNumber);
          editor.setPosition({ lineNumber: m.startLineNumber, column: m.startColumn });
          editor.focus();
        },
      },
    }, icon('alert', 14), h('span', m.message), h('span.muted', `Ln ${m.startLineNumber}, Col ${m.startColumn}`))));
    if (!markers.length) problemsPanel.classList.remove('open');
  }

  // ---- saving state and conflicts ----
  function showState(s: SaveState) {
    stateEl.textContent = STATE_LABEL[s];
    stateEl.dataset.state = s;
    if (s !== 'conflict') conflictBar.hidden = true;
  }

  function showConflict(theirs: api.Item) {
    conflictBar.hidden = false;
    conflictBar.replaceChildren(icon('alert'),
      h('span', `This snippet changed on ${theirs.meta.device || 'another computer'} while you were editing.`),
      h('button.btn.sm', { type: 'button', on: { click: () => doc.takeTheirs() } }, 'Load theirs'),
      h('button.btn.sm.primary', { type: 'button', on: { click: () => doc.keepMine() } }, 'Keep mine'));
  }

  // ---- actions ----
  copyBtn.addEventListener('click', async () => {
    const sel = editor.getSelection();
    const text = sel && !sel.isEmpty() ? model.getValueInRange(sel) : model.getValue();
    const ok = await copyText(text);
    const label = copyBtn.querySelector('span')!;
    label.textContent = ok ? 'Copied' : 'Copy failed';
    copyBtn.classList.toggle('done', ok);
    setTimeout(() => { label.textContent = 'Copy'; copyBtn.classList.remove('done'); }, 1400);
  });

  function fileName() {
    return nameIn.value.trim() || `snippet.${extFor(effective())}`;
  }

  function moreMenu() {
    const it = doc.item;
    menu(moreBtn, [
      { label: 'Format document', icon: 'wrap', hint: 'Shift+Alt+F', run: () => editor.getAction('editor.action.formatDocument')?.run() },
      { label: prefs.wordWrap ? 'Word wrap: on' : 'Word wrap: off', icon: 'wrap', run: () => editor.updateOptions({ wordWrap: editor.getRawOptions().wordWrap === 'on' ? 'off' : 'on' }) },
      { label: 'Download', icon: 'download', run: () => saveBlob(new Blob([model.getValue()], { type: 'text/plain' }), fileName()) },
      ...(it ? [
        { label: 'Share link…', icon: 'link', hint: 'Last saved version', run: () => shareDialog(it) },
        { label: it.pinned ? 'Unpin' : 'Pin to top', icon: 'pin', run: () => api.pin(it, !it.pinned).catch((e) => toast(errorText(e), 'error')) },
        { label: 'Delete snippet', icon: 'trash', danger: true, run: () => del(it) },
      ] : []),
    ]);
  }

  async function del(it: api.Item) {
    if (!(await confirmDialog('Delete this snippet?', `"${it.meta.title || it.meta.preview || 'Untitled'}" will be deleted on all your computers.`))) return;
    try {
      await api.remove(it);
      selectedId = null;
      const next = api.list('code')[0];
      next ? select(next) : newSnippet();
    } catch (e) {
      toast(errorText(e), 'error');
    }
  }

  // ---- plugins ----
  async function applyPlugin(p: Plugin) {
    const sel = editor.getSelection();
    const useSel = !!sel && !sel.isEmpty();
    const input = useSel ? model.getValueInRange(sel!) : model.getValue();
    if (!input.trim()) return toast('Nothing to transform yet', 'info');
    try {
      const r = await runPlugin(p, input, { lang: effective(), selection: useSel });
      if (r.info !== undefined) {
        const box = h('pre.info-box', r.info);
        dialog(p.name, box, [{ label: 'Copy', cls: '', run: () => { copyText(r.info!); toast('Copied'); } }, { label: 'Done', cls: 'primary' }]);
        return;
      }
      if (r.newSnippet) {
        const base = fileName().replace(/\.[^.]+$/, '');
        return newSnippet(r.text, r.lang ? `${base}.${extFor(r.lang)}` : undefined);
      }
      editor.pushUndoStop();
      editor.executeEdits(p.id, [{ range: useSel ? sel! : model.getFullModelRange(), text: r.text, forceMoveMarkers: true }]);
      editor.pushUndoStop();
      if (r.lang && !useSel) {
        // rename the extension too, so the name and language agree
        const n = nameIn.value.trim();
        if (n && langFromName(n)) nameIn.value = n.replace(/\.[^.]+$/, `.${extFor(r.lang)}`);
        lang = langFromName(nameIn.value) === r.lang ? '' : r.lang;
        syncLang();
        doc.changed();
      }
      toast(`${p.name} done · ${modKey}+Z undoes it`);
    } catch (e) {
      toast(`${p.name}: ${(e as Error).message}`, 'error');
    }
  }

  pluginBtn.addEventListener('click', () => {
    const eff = effective();
    menu(pluginBtn, pluginsFor(eff).map((p) => ({
      label: p.name, hint: p.langs?.includes(eff) ? 'suggested' : '', group: p.langs?.includes(eff) ? 'For this language' : p.group, run: () => applyPlugin(p),
    })), { filter: true, width: 280 });
  });

  // Plugins also live in Monaco's command palette (F1 / Ctrl+Shift+P) and right-click menu.
  const actions = allPlugins.map((p, i) => editor.addAction({
    id: `lugger.plugin.${p.id}`, label: `Lugger: ${p.name}`,
    contextMenuGroupId: '9_lugger', contextMenuOrder: i,
    run: () => applyPlugin(p),
  }));
  editor.addAction({
    id: 'lugger.palette', label: 'Command palette',
    keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.KeyP],
    run: () => { editor.trigger('lugger', 'editor.action.quickCommand', null); },
  });
  editor.addCommand(monaco.KeyMod.Alt | monaco.KeyCode.KeyN, () => newSnippet());

  // ---- list ----
  function renderList() {
    const q = search.value.trim().toLowerCase();
    const items = api.list('code')
      .filter((it) => !q || [it.meta.title, it.meta.preview, langName(it.meta.lang || langFromName(it.meta.title || '') || it.meta.auto || '')].join(' ').toLowerCase().includes(q))
      .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updated - a.updated);
    listEl.replaceChildren(...items.map((it) => {
      const l = it.meta.lang || langFromName(it.meta.title || '') || (it.meta.auto !== 'plaintext' ? it.meta.auto : '');
      return h('button.doc-item', {
        type: 'button', role: 'option', 'aria-selected': it.id === selectedId ? 'true' : 'false', on: { click: () => select(it) },
      },
      h('span.doc-title', it.pinned ? icon('pin', 12) : null, it.meta.title || it.meta.preview || 'Untitled'),
      h('span.doc-meta', l ? h('span.lang-tag', langName(l)) : null, agoEl(it.updated)));
    }));
    if (!items.length) listEl.replaceChildren(h('p.list-empty', q ? 'No matches' : 'No snippets yet'));
  }

  async function select(it: api.Item) {
    selectedId = it.id;
    renderList();
    await doc.open(it);
    editor.focus();
  }

  async function newSnippet(text = '', name = '') {
    selectedId = null;
    renderList();
    nameIn.value = name;
    lang = '';
    detected = 'plaintext';
    syncLang();
    await doc.open(null, text);
    if (name) doc.changed();
    editor.focus();
  }

  search.addEventListener('input', renderList);
  const unsub = api.subscribe((kind) => { if (kind === null || kind === 'code') renderList(); });
  renderList();

  active = { openNew: (t, n) => newSnippet(t, n) };
  const first = api.list('code')[0];
  if (pending) {
    const p = pending;
    pending = null;
    newSnippet(p.text, p.name);
  } else if (first) select(first);
  else newSnippet();

  const onKey = (e: KeyboardEvent) => {
    if (e.altKey && e.code === 'KeyN' && el.isConnected) { e.preventDefault(); newSnippet(); }
  };
  document.addEventListener('keydown', onKey);

  return {
    title: 'Code',
    el,
    show: () => {
      const want = takeOpen('code');
      if (want) select(want); editor.layout(); applyEditorTheme(); },
    hide: () => { doc.flush(); },
    destroy: () => {
      alive = false;
      redetect.flush();
      runChecks.flush();
      doc.destroy();
      unsub();
      offPrefs();
      offMarkers.dispose();
      actions.forEach((a) => a.dispose());
      editor.dispose();
      model.dispose();
      document.removeEventListener('keydown', onKey);
      active = null;
    },
  };
}

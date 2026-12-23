// Settings: appearance, this computer, plugins, security and (for admins) About.
import * as api from '../api';
import { sharesPanel } from '../sharing';
import { forgetKeys, makeTokenMaterial, newTokenId, rememberKeys, rewrap, unlockWithPassphrase, recoveryText } from '../crypto';
import { allPlugins, isEnabled, setEnabled } from '../plugins/index';
import { EDITOR_THEMES, PALETTES, SKINS, prefs, setPref, type ThemeMode } from '../prefs';
import { agoEl, bytes, confirmDialog, copyText, deviceName, dialog, errorText, fullTime, h, icon, meter, toast, usageBar } from '../ui';
import type { View } from './view';

type Section = 'appearance' | 'computer' | 'plugins' | 'security' | 'tokens' | 'shares' | 'storage' | 'about';

let wanted: Section | null = null;
/** Makes Settings open on a section the next time it shows (the palette uses it). */
export const openSection = (s: Section) => { wanted = s; };

export default function settingsView(): View {
  const me = api.meInfo();
  const tabs: [Section, string, string][] = [
    ['computer', 'Profile', 'user'], ['appearance', 'Appearance', 'sun'], ['plugins', 'Plugins', 'wrap'], ['security', 'Security', 'lock'], ['tokens', 'API tokens', 'key'], ['shares', 'Shared links', 'link'],
    ...(me.admin ? [['storage', 'Storage', 'file'] as [Section, string, string], ['about', 'About', 'info'] as [Section, string, string]] : []),
  ];
  const body = h('div.settings-body');
  const nav = h('nav.settings-nav', { 'aria-label': 'Settings sections' });
  const el = h('div.view.settings-view', nav, body);
  let section: Section = 'computer';

  function show(s: Section) {
    section = s;
    nav.replaceChildren(...tabs.map(([id, label, ic]) => h('button.settings-tab', { type: 'button', 'aria-current': id === s ? 'true' : 'false', on: { click: () => show(id) } }, icon(ic), label)));
    body.replaceChildren(({ appearance, computer, plugins, security, tokens, shares: sharesPanel, storage, about } as Record<Section, () => Node>)[s]());
  }

  const group = (title: string, desc: string, ...rows: Node[]) => h('section.card.settings-group', h('h2', title), desc ? h('p.muted', desc) : null, ...rows);
  const row = (label: string, hint: string, control: Node) => h('div.setting-row', h('div', h('div.setting-label', label), hint ? h('div.setting-hint', hint) : null), control);

  function segmented<T extends string>(value: T, options: [T, string][], set: (v: T) => void) {
    const seg = h('div.segmented', { role: 'radiogroup' });
    const draw = (v: T) => seg.replaceChildren(...options.map(([id, label]) => h('button', { type: 'button', role: 'radio', 'aria-checked': String(id === v), 'aria-selected': String(id === v), on: { click: () => { set(id); draw(id); } } }, label)));
    draw(value);
    return seg;
  }

  // ---- appearance ----
  function appearance() {
    const skins = h('div.skin-grid', SKINS.map(([id, name, desc]) => h('button.skin-card', {
      type: 'button', 'aria-pressed': String(prefs.skin === id), 'data-skin-preview': id,
      on: { click: () => { setPref('skin', id); show('appearance'); } },
    }, h('span.skin-swatch', h('span'), h('span'), h('span')), h('span.skin-name', name), h('span.skin-desc', desc))));

    const swatches = h('div.swatches', PALETTES.map(([id, color]) => h('button.swatch', {
      type: 'button', 'aria-label': id, 'data-tip': id[0].toUpperCase() + id.slice(1), 'aria-pressed': String(prefs.palette === id),
      'data-color': color, on: { click: () => { setPref('palette', id); show('appearance'); } },
    })));
    for (const s of swatches.querySelectorAll<HTMLElement>('.swatch')) s.style.background = s.dataset.color!;

    const size = h('select.input.select', { on: { change: (e: Event) => setPref('fontSize', +(e.target as HTMLSelectElement).value) } },
      [12, 13, 14, 15, 16, 18].map((n) => h('option', { value: n, selected: prefs.fontSize === n }, `${n} px`)));
    const editorTheme = h('select.input.select', { on: { change: (e: Event) => setPref('editorTheme', (e.target as HTMLSelectElement).value as typeof prefs.editorTheme) } },
      EDITOR_THEMES.map(([id, name]) => h('option', { value: id, selected: prefs.editorTheme === id }, name)));
    const toggle = (key: 'wordWrap' | 'minimap') => {
      const c = h('input.switch', { type: 'checkbox', checked: prefs[key], role: 'switch' });
      c.addEventListener('change', () => setPref(key, c.checked));
      return c;
    };
    return h('div.stack-lg',
      group('Look', 'Pick a style. Each comes in light and dark.', skins),
      group('Mode and colour', '',
        row('Mode', 'Match system follows your computer\'s light or dark setting.', segmented<ThemeMode>(prefs.theme, [['system', 'Match system'], ['light', 'Light'], ['dark', 'Dark']], (v) => setPref('theme', v))),
        row('Accent', 'Used for the main button and highlights.', swatches)),
      group('Code editor', '',
        row('Editor colours', 'Lugger matches the look you picked above.', editorTheme),
        row('Font size', '', size),
        row('Word wrap', 'Wrap long lines instead of scrolling sideways.', toggle('wordWrap')),
        row('Minimap', 'The code overview strip on the right.', toggle('minimap'))),
    );
  }

  // ---- this computer ----
  function computer() {
    const name = h('input.input', { value: deviceName(), maxlength: 40, 'aria-label': 'Computer name' });
    name.addEventListener('change', () => {
      try { localStorage.setItem('lugger.device', name.value.trim()); } catch { /* storage blocked */ }
      toast('Saved');
    });
    const m = api.meInfo();
    return h('div.stack-lg',
      h('section.card.settings-group', h('div.profile-head', h('span.avatar.lg', (m.displayName || m.user).replace(/[@._-]+/g, ' ').trim().split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase()),
        h('div', h('div.name', m.displayName || m.user), h('div.muted', [m.email, m.user].filter(Boolean).join(' · ')))),
        h('p.muted', 'Your profile comes from single sign-on. Everything you store is yours alone and encrypted with your own key; your look and settings follow you to every computer.')),
      group('This computer', 'Shown next to things you send, so you can tell where they came from.',
      row('Name', 'Only this browser uses it.', name)),
    group('Your storage', '', usageBar(api.usedBytes(), api.meInfo().quotaBytes),
      row('Largest file', 'Set by an admin in Settings › Storage.', h('strong', bytes(api.meInfo().maxFileBytes)))),
    group('Lugger', '', row(`Version ${/^\d/.test(m.version) ? 'v' : ''}${m.version}`, 'What this version and each before it added and fixed.',
      h('a.btn', { href: '#releases' }, icon('info'), h('span', 'What’s new')))));
  }

  // ---- plugins ----
  function plugins() {
    const groups = [...new Set(allPlugins.map((p) => p.group))];
    return h('div.stack-lg',
      group('Plugins', 'Plugins transform text in the code editor: Transform button, right-click menu, or Ctrl+Shift+P. They run in your browser, so your data stays encrypted on the server.'),
      ...groups.map((g) => group(g, '', ...allPlugins.filter((p) => p.group === g).map((p) => {
        const c = h('input.switch', { type: 'checkbox', checked: isEnabled(p.id), role: 'switch', 'aria-label': p.name });
        c.addEventListener('change', () => setEnabled(p.id, c.checked));
        return row(p.name, p.description, c);
      }))),
      group('Add your own', '', h('p.muted', 'Drop a file in web/src/plugins/ that exports a list of plugins (see builtin.ts for the shape: id, name, group, run(text) → text) and rebuild. Lugger picks it up automatically.')),
    );
  }

  // ---- security ----
  function security() {
    const changePass = () => {
      const cur = h('input.input', { type: 'password', placeholder: 'Current passphrase', autocomplete: 'current-password' });
      const next = h('input.input', { type: 'password', placeholder: 'New passphrase (10+ characters)', autocomplete: 'new-password' });
      const again = h('input.input', { type: 'password', placeholder: 'New passphrase again', autocomplete: 'new-password' });
      const err = h('p.error');
      dialog('Change passphrase', h('div.stack', h('p.muted', 'Your data stays as it is; only the lock on your key changes. Other computers will ask for the new passphrase.'), cur, next, again, err), [
        { label: 'Cancel' },
        {
          label: 'Change', cls: 'primary', run: async () => {
            err.textContent = '';
            if (next.value.length < 10) { err.textContent = 'Use at least 10 characters.'; return false; }
            if (next.value !== again.value) { err.textContent = 'The new passphrases don\'t match.'; return false; }
            try {
              const u = await unlockWithPassphrase(me.user, (await api.loadMe()).vault!, cur.value);
              await api.replaceVault(await rewrap(me.user, u.master, next.value));
              toast('Passphrase changed');
            } catch (e) {
              err.textContent = (e as Error).message === 'wrong_passphrase' ? 'The current passphrase isn\'t right.' : errorText(e);
              return false;
            }
          },
        },
      ]);
      cur.focus();
    };
    const showRecovery = () => {
      const cur = h('input.input', { type: 'password', placeholder: 'Passphrase', autocomplete: 'current-password' });
      const out = h('div');
      const err = h('p.error');
      dialog('Recovery key', h('div.stack', h('p.muted', 'Enter your passphrase to show your recovery key.'), cur, err, out), [
        { label: 'Close' },
        {
          label: 'Show', cls: 'primary', run: async () => {
            try {
              const u = await unlockWithPassphrase(me.user, (await api.loadMe()).vault!, cur.value);
              const text = recoveryText(u.master);
              out.replaceChildren(h('div.recovery', text), h('button.btn', { type: 'button', on: { click: async () => { if (await copyText(text)) toast('Copied'); } } }, icon('copy'), 'Copy'));
              err.textContent = '';
            } catch {
              err.textContent = 'That passphrase isn\'t right.';
            }
            return false;
          },
        },
      ]);
      cur.focus();
    };
    const remember = h('input.switch', { type: 'checkbox', role: 'switch' });
    import('../crypto').then(async (c) => { remember.checked = !!(await c.recallKeys(me.user)); });
    remember.addEventListener('change', async () => {
      if (remember.checked) await rememberKeys(me.user, api.getKeys()!);
      else await forgetKeys(me.user);
      toast(remember.checked ? 'This computer will stay unlocked' : 'You\'ll enter your passphrase next time');
    });
    return h('div.stack-lg',
      group('Encryption', 'Your data is encrypted with AES-256-GCM in this browser. The key is protected by your passphrase (PBKDF2-SHA256, 600,000 rounds). The server only stores ciphertext.',
        row('Passphrase', 'Change the passphrase that unlocks your key.', h('button.btn', { type: 'button', on: { click: changePass } }, 'Change…')),
        row('Recovery key', 'The only way back in if you forget your passphrase.', h('button.btn', { type: 'button', on: { click: showRecovery } }, 'Show…')),
        row('Remember this computer', 'Keep the key in this browser (it can\'t be read back out, only used).', remember)),
      group('Signed in', '', row('Account', 'From your single sign-on.', h('strong', me.user))),
    );
  }

  // ---- API tokens ----
  function tokens() {
    const box = h('div.stack-lg', h('div.loading', h('span.spinner'), 'Loading…'));
    const origin = location.origin;
    const draw = (list: api.ApiToken[]) => {
      const active = list.filter((t) => t.status === 'active');
      box.replaceChildren(
        group('API tokens', 'Let scripts, the lugger CLI or an assistant read and write your things. A token carries its own key: it unlocks your vault for the program holding it, while the server still never sees anything it could decrypt with. Treat it like a password.',
          h('div.row.end', h('button.btn.primary', { type: 'button', on: { click: () => tokenDialog(null, refresh) } }, icon('plus'), 'Create token'))),
        ...(list.length ? [h('section.card.settings-group', h('div.table-scroll', h('table.table.token-table',
          h('thead', h('tr', h('th', 'Name'), h('th', 'Access'), h('th', 'Last used'), h('th', 'Expires'), h('th', 'Status'), h('th.actions', h('span.sr', 'Actions')))),
          h('tbody', list.map((t) => tokenRow(t, refresh))))))] : []),
        group('Use it', '', h('pre.codeblock', `# once per computer
mkdir -p ~/.config/lugger && chmod 700 ~/.config/lugger
echo '${origin}' > ~/.config/lugger/url
echo 'lgt_…' > ~/.config/lugger/token && chmod 600 ~/.config/lugger/token

lugger api whoami
lugger api clip "hello from the terminal"
lugger api code deploy.yaml
lugger api upload report.pdf
lugger api ls code
lugger api cat <id>`), h('p.muted', `${active.length} active of 50 allowed. The lugger binary is the same one the server runs: \`lugger api help\` lists every command.`)),
      );
    };
    const refresh = () => api.listTokens().then(draw).catch((e) => box.replaceChildren(h('p.error', errorText(e))));
    refresh();
    return box;
  }

  function tokenRow(t: api.ApiToken, refresh: () => void) {
    const live = t.status === 'active';
    const kinds: Record<string, string> = { clip: 'Clipboard', code: 'Code', note: 'Notes', file: 'Files' };
    return h('tr', { class: live ? '' : 'dim' },
      h('td', h('strong', t.name), h('div.mono.muted', `${t.prefix}_…`)),
      h('td', h('div.chips', h('span.pill', { class: t.canWrite ? 'write' : '' }, t.canWrite ? 'Read & write' : 'Read only'), ...t.kinds.map((k) => h('span.pill', kinds[k] || k)))),
      h('td', t.lastUsed ? h('span', agoEl(t.lastUsed * 1000), t.lastUsedIp ? h('div.setting-hint', t.lastUsedIp) : null) : h('span.muted', 'Never')),
      h('td', t.expires ? new Date(t.expires * 1000).toLocaleDateString() : h('span.muted', 'Never')),
      h('td', h('span.pill', { class: t.status }, t.status === 'active' ? (t.rotated ? 'Active · rotated' : 'Active') : t.status === 'expired' ? 'Expired' : 'Revoked')),
      h('td.actions', live ? [
        h('button.btn.sm', { type: 'button', on: { click: () => tokenDialog(t, refresh) } }, 'Edit'),
        h('button.btn.sm', { type: 'button', on: { click: () => rotateDialog(t, refresh) } }, 'Rotate'),
        h('button.btn.sm', { type: 'button', on: { click: async () => {
          if (!(await confirmDialog(`Revoke "${t.name}"?`, 'Anything using this token stops working at once. This can\'t be undone; make a new token if you need one.', 'Revoke'))) return;
          try { await api.revokeToken(t.id); toast('Token revoked'); refresh(); } catch (e) { toast(errorText(e), 'error'); }
        } } }, 'Revoke'),
      ] : null));
  }

  /** Asks for the passphrase (needed to wrap the vault key for a token) and returns the master secret. */
  async function masterFrom(pass: string) {
    return (await unlockWithPassphrase(me.user, (await api.loadMe()).vault!, pass)).master;
  }

  function tokenDialog(t: api.ApiToken | null, refresh: () => void) {
    const name = h('input.input', { value: t?.name || '', placeholder: 'e.g. laptop CLI, backup script, Claude', maxlength: 80 });
    const write = h('input', { type: 'radio', name: 'access', checked: !!t?.canWrite });
    const read = h('input', { type: 'radio', name: 'access', checked: !t?.canWrite });
    const kindBoxes = (['clip', 'code', 'note', 'file'] as api.Kind[]).map((k) => {
      const c = h('input', { type: 'checkbox', value: k, checked: t ? t.kinds.includes(k) : true });
      return { k, c, el: h('label', c, { clip: 'Clipboard', code: 'Code', note: 'Notes', file: 'Files' }[k]) };
    });
    const exp = h('select.input.select', h('option', { value: '0' }, 'Never'), h('option', { value: '30' }, '30 days'), h('option', { value: '90' }, '90 days'), h('option', { value: '365' }, '1 year'),
      t?.expires ? h('option', { value: 'keep', selected: true }, `Keep (${new Date(t.expires * 1000).toLocaleDateString()})`) : null);
    if (!t) exp.value = '90';
    const pass = h('input.input', { type: 'password', placeholder: 'Your passphrase', autocomplete: 'current-password' });
    const err = h('p.error');
    const fields = (): api.TokenFields | null => {
      const kinds = kindBoxes.filter((b) => b.c.checked).map((b) => b.k);
      if (!name.value.trim()) { err.textContent = 'Give the token a name.'; return null; }
      if (!kinds.length) { err.textContent = 'Pick at least one section.'; return null; }
      const days = exp.value;
      const expires = days === 'keep' ? t!.expires : days === '0' ? 0 : Math.floor(Date.now() / 1000) + +days * 86400;
      return { name: name.value.trim(), canWrite: write.checked, kinds, expires };
    };
    const body = h('div.stack',
      h('label.field', h('span', 'Name'), name),
      h('div.field', h('span', 'Access'), h('div.checks', h('label', read, 'Read only'), h('label', write, 'Read and write (add, change, delete)'))),
      h('div.field', h('span', 'Sections'), h('div.checks', kindBoxes.map((b) => b.el))),
      h('label.field', h('span', 'Expires'), exp),
      t ? null : h('label.field', h('span', 'Passphrase'), pass, h('span.setting-hint', 'Needed once, to give the token its own copy of your key.')),
      err);
    const d = dialog(t ? 'Edit token' : 'Create API token', body, [
      { label: 'Cancel' },
      {
        label: t ? 'Save' : 'Create', cls: 'primary', run: async () => {
          err.textContent = '';
          const f = fields();
          if (!f) return false;
          try {
            if (t) {
              await api.updateToken(t.id, f);
              toast('Token saved');
            } else {
              const id = newTokenId();
              const master = await masterFrom(pass.value);
              const m = await makeTokenMaterial(me.user, master, id);
              master.fill(0);
              await api.createToken({ ...f, id, auth: m.auth, wrapped: m.wrapped });
              revealToken(f.name, m.token);
            }
            refresh();
          } catch (e) {
            err.textContent = (e as Error).message === 'wrong_passphrase' ? 'That passphrase isn\'t right.' : errorText(e);
            return false;
          }
        },
      },
    ]);
    d.classList.add('wide');
    name.focus();
  }

  function rotateDialog(t: api.ApiToken, refresh: () => void) {
    const pass = h('input.input', { type: 'password', placeholder: 'Your passphrase', autocomplete: 'current-password' });
    const err = h('p.error');
    dialog(`Rotate "${t.name}"?`, h('div.stack', h('p.muted', 'Makes a new secret for this token. Its name, access and history stay; the old secret stops working at once, so update wherever it is used.'), pass, err), [
      { label: 'Cancel' },
      {
        label: 'Rotate', cls: 'primary', run: async () => {
          try {
            const master = await masterFrom(pass.value);
            const m = await makeTokenMaterial(me.user, master, t.id);
            master.fill(0);
            await api.rotateToken(t.id, m.auth, m.wrapped);
            revealToken(t.name, m.token);
            refresh();
          } catch (e) {
            err.textContent = (e as Error).message === 'wrong_passphrase' ? 'That passphrase isn\'t right.' : errorText(e);
            return false;
          }
        },
      },
    ]);
    pass.focus();
  }

  function revealToken(name: string, token: string) {
    const d = dialog(`Token "${name}"`, h('div.stack',
      h('p', 'Copy it now: Lugger shows it only once and can\'t show it again.'),
      h('div.token-reveal', token),
      h('button.btn', { type: 'button', on: { click: async () => { if (await copyText(token)) toast('Token copied'); } } }, icon('copy'), 'Copy token'),
      h('pre.codeblock', `echo '${token}' > ~/.config/lugger/token\nchmod 600 ~/.config/lugger/token\nlugger api whoami`)), [{ label: 'Done', cls: 'primary' }]);
    d.classList.add('wide');
  }

  // ---- storage (admins) ----
  function storage() {
    const box = h('div.stack-lg', h('div.loading', h('span.spinner'), 'Loading…'));
    const draw = (v: api.StorageView) => {
      const maxFile = sizeInput(v.limits.maxFileBytes, false);
      const quota = sizeInput(v.limits.quotaBytes, true);
      const total = sizeInput(v.limits.totalBytes, true);
      const days = h('input.input.num-input', { type: 'number', min: 0, max: 36500, value: v.limits.clipRetainDays, 'aria-label': 'Days' });
      const err = h('p.error', { role: 'alert' });
      const save = h('button.btn.primary', { type: 'button' }, 'Save');
      save.addEventListener('click', async () => {
        err.textContent = '';
        const l = { maxFileBytes: maxFile.get(), quotaBytes: quota.get(), totalBytes: total.get(), clipRetainDays: Math.max(0, Math.floor(+days.value || 0)) };
        if (l.maxFileBytes < 1 << 20) { err.textContent = 'The largest file must be at least 1 MB.'; return; }
        save.disabled = true;
        try {
          draw(await api.putStorage(l));
          toast('Storage limits saved; they apply now');
        } catch (e) {
          err.textContent = errorText(e);
        } finally {
          save.disabled = false;
        }
      });
      const pct = v.disk.total ? (v.disk.free / v.disk.total) * 100 : 0;
      box.replaceChildren(
        h('div.tiles',
          h('div.card.tile', h('div.tile-label', 'Stored in Lugger'), h('div.tile-value', bytes(v.total)), h('div.tile-sub', v.limits.totalBytes ? `of ${bytes(v.limits.totalBytes)} allowed` : 'No total limit'),
            v.limits.totalBytes ? meter(v.total, v.limits.totalBytes) : null),
          h('div.card.tile', h('div.tile-label', 'Disk free'), h('div.tile-value', `${pct.toFixed(0)}%`), h('div.tile-sub', `${bytes(v.disk.free)} of ${bytes(v.disk.total)} · uploads stop under ${v.disk.minFreePercent}%`), meter(v.disk.total - v.disk.free, v.disk.total)),
          h('div.card.tile', h('div.tile-label', 'People'), h('div.tile-value', String(v.usage.length)), h('div.tile-sub', `${v.usage.reduce((s, u) => s + u.files, 0)} files in total`))),
        group('Limits', 'Changes apply at once, on every computer. Lowering a limit never deletes anything; it only stops new uploads until there is room.',
          row('Largest file', `One file, screenshot or snippet. Server default: ${bytes(v.defaults.maxFileBytes)}.`, maxFile.el),
          row('Storage per person', 'What each person may store in total, unless you set their own below.', quota.el),
          row('Total for Lugger', 'Everything, all people together. The disk is always a limit too.', total.el),
          row('Keep clipboard items', 'Unpinned clipboard items older than this are deleted. 0 keeps them forever.', h('div.row', days, h('span.muted', 'days'))),
          h('div.row.end', err, save)),
        group('People', 'What each person stores (sizes before encryption). Give someone more or less than the default here.',
          h('div.table-scroll', h('table.table', h('thead', h('tr', h('th', 'Person'), h('th.num', 'Files'), h('th', 'Used'), h('th', 'Allowance'), h('th.actions', h('span.sr', 'Save')))),
            h('tbody', v.usage.map((u) => personRow(u, v.limits.quotaBytes, draw)))))),
      );
    };
    api.getStorage().then(draw).catch((e) => box.replaceChildren(h('p.error', errorText(e))));
    return box;
  }

  function personRow(u: api.UserUsage, def: number, redraw: (v: api.StorageView) => void) {
    const mode = h('select.input.select', { 'aria-label': `Allowance for ${u.user}` },
      h('option', { value: 'default', selected: u.quota === null }, `Default (${def ? bytes(def) : 'no limit'})`),
      h('option', { value: 'none', selected: u.quota === 0 }, 'No limit'),
      h('option', { value: 'custom', selected: !!u.quota }, 'Custom'));
    const custom = sizeInput(u.quota || 10 * 2 ** 30, false);
    custom.el.hidden = !u.quota;
    const save = h('button.btn.sm', { type: 'button', hidden: true }, 'Save');
    const changed = () => { custom.el.hidden = mode.value !== 'custom'; save.hidden = false; };
    mode.addEventListener('change', changed);
    custom.el.addEventListener('input', changed);
    custom.el.addEventListener('change', changed);
    save.addEventListener('click', async () => {
      const q = mode.value === 'default' ? null : mode.value === 'none' ? 0 : custom.get();
      try {
        redraw(await api.putUserQuota(u.user, q));
        toast(`${u.user}: allowance saved`);
      } catch (e) {
        toast(errorText(e), 'error');
      }
    });
    const limit = u.quota === null ? def : u.quota;
    return h('tr',
      h('td', h('strong', u.user), u.lastSeen ? h('div.setting-hint', `seen ${new Date(u.lastSeen * 1000).toLocaleDateString()}`) : null),
      h('td.num', String(u.files)),
      h('td.usage-cell', h('div', bytes(u.bytes), limit ? h('span.muted', ` of ${bytes(limit)}`) : null), limit ? meter(u.bytes, limit) : null),
      h('td', h('div.row', mode, custom.el)),
      h('td.actions', save, u.user !== me.user ? h('button.btn.sm', { type: 'button', on: { click: () => removePerson(u.user, redraw) } }, 'Remove…') : null));
  }

  function removePerson(user: string, redraw: (v: api.StorageView) => void) {
    const typed = h('input.input', { placeholder: user, autocomplete: 'off' });
    dialog(`Remove ${user}?`, h('div.stack',
      h('p', `Deletes ${user}'s vault, tokens and everything they stored in Lugger. If they sign in again they start fresh.`),
      h('p.muted', `Type ${user} to confirm.`), typed), [
      { label: 'Cancel' },
      {
        label: 'Remove', cls: 'danger', run: async () => {
          if (typed.value !== user) { typed.focus(); return false; }
          try { redraw(await api.deleteUser(user)); toast(`${user} removed`); } catch (e) { toast(errorText(e), 'error'); return false; }
        },
      },
    ]);
  }

  // ---- about ----
  function about() {
    const box = h('div.stack-lg', h('div.loading', h('span.spinner'), 'Loading…'));
    api.about().then((a) => {
      const pct = a.disk.total ? (a.disk.free / a.disk.total) * 100 : 0;
      const tile = (label: string, value: string, sub: string, spark?: { at: number; value: number }[]) =>
        h('div.card.tile', h('div.tile-label', label), h('div.tile-value', value), h('div.tile-sub', sub), spark && spark.length > 1 ? sparkline(spark) : null);
      const counts = Object.fromEntries((a.items as { kind: string; items: number; bytes: number }[]).map((k) => [k.kind, k]));
      const kinds: [string, string][] = [['clip', 'Clipboard'], ['code', 'Snippets'], ['note', 'Notes'], ['file', 'Files']];
      const up = Math.floor(Date.now() / 1000 - a.started);
      const banner = pct < 20 ? h('div.notice', icon('alert'), `Disk is ${pct.toFixed(0)}% free. Add space before it fills.`) : null;
      const pending = a.migrations.applied < a.migrations.shipped ? h('div.notice', icon('alert'), 'Database migrations are pending.') : null;
      box.replaceChildren(
        ...[banner, pending].filter(Boolean) as Node[],
        h('div.tiles',
          tile('Version', a.version, [a.commit?.slice(0, 7), a.built].filter(Boolean).join(' · ') || 'development build'),
          tile('Running for', dur(up), `${a.host} · ${a.goVersion}`),
          tile('Database', bytes(a.database.bytes), `${a.database.name} · ${a.database.engine}`, a.database.series),
          tile('Disk free', `${pct.toFixed(0)}%`, `${bytes(a.disk.free)} of ${bytes(a.disk.total)}`, a.disk.series),
          tile('Runs out in', a.disk.runsOutDays < 0 ? '—' : `about ${Math.round(a.disk.runsOutDays)} days`, 'From the last 14 days of disk use'),
          tile('Backups', a.backup?.ok ? 'OK' : a.backup ? 'Failed' : 'None yet', a.backup ? `${fullTime(a.backup.time * 1000)} · ${bytes(a.backup.bytes)}` : 'Nightly copy of the database'),
        ),
        group('Stored', `${a.users} ${a.users === 1 ? 'person' : 'people'} · encrypted, sizes are before encryption`,
          ...kinds.map(([k, label]) => row(label, '', h('span', `${counts[k]?.items ?? 0} · ${bytes(counts[k]?.bytes ?? 0)}`)))),
        group('Server settings', 'Set in the container\'s environment.',
          row('Clipboard retention', 'LUGGER_CLIP_RETAIN_DAYS', h('span', a.settings.clipRetainDays ? `${a.settings.clipRetainDays} days (pinned kept)` : 'Keep forever')),
          row('Largest file', 'LUGGER_MAX_FILE_MB', h('span', bytes(a.settings.maxFileBytes))),
          row('Per-person quota', 'LUGGER_USER_QUOTA_MB', h('span', a.settings.userQuotaBytes ? bytes(a.settings.userQuotaBytes) : 'None')),
          row('Log level', 'Changes at once, no restart', logLevel(a.settings.logLevel)),
          row('Schema', '', h('span', `${a.migrations.applied} of ${a.migrations.shipped} migrations applied`))),
      );
    }).catch((e) => box.replaceChildren(h('p.error', errorText(e))));
    return box;
  }

  function logLevel(cur: string) {
    const s = h('select.input.select', ['debug', 'info', 'warn', 'error'].map((l) => h('option', { value: l, selected: l === cur }, l)));
    s.addEventListener('change', () => api.setLogLevel(s.value).then(() => toast(`Log level: ${s.value}`)).catch((e) => toast(errorText(e), 'error')));
    return s;
  }

  show(wanted || section);
  wanted = null;
  return { title: 'Settings', el, show: () => { show(wanted || section); wanted = null; } };
}

function dur(s: number) {
  const d = Math.floor(s / 86400), hr = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  return d ? `${d}d ${hr}h` : hr ? `${hr}h ${m}m` : `${m}m`;
}

function sparkline(points: { at: number; value: number }[]): SVGSVGElement {
  const w = 160, hgt = 32;
  const xs = points.map((p) => p.at), ys = points.map((p) => p.value);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const d = points.map((p, i) => `${i ? 'L' : 'M'}${(((p.at - x0) / (x1 - x0 || 1)) * w).toFixed(1)},${(hgt - 2 - ((p.value - y0) / (y1 - y0 || 1)) * (hgt - 4)).toFixed(1)}`).join('');
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', `0 0 ${w} ${hgt}`);
  svg.setAttribute('class', 'spark');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', d);
  svg.appendChild(path);
  return svg;
}

const UNITS: [string, number][] = [['MB', 1 << 20], ['GB', 1 << 30], ['TB', 2 ** 40]];

/** A size field: number + MB/GB/TB, optionally with "No limit" (0). */
function sizeInput(value: number, allowNone: boolean) {
  const unit = value >= 2 ** 40 && value % 2 ** 40 === 0 ? 2 : value >= 1 << 30 && value % (1 << 30) === 0 ? 1 : value >= 1 << 30 ? 1 : 0;
  const num = h('input.input.num-input', { type: 'number', min: 0, step: 'any', 'aria-label': 'Size' });
  const sel = h('select.input.select.unit', { 'aria-label': 'Unit' }, UNITS.map(([n], i) => h('option', { value: i, selected: i === unit }, n)));
  num.value = value ? String(+(value / UNITS[unit][1]).toFixed(2)) : '';
  const none = h('input', { type: 'checkbox', checked: allowNone && !value });
  const noneLabel = allowNone ? h('label.check.inline', none, h('span', 'No limit')) : null;
  const sync = () => { num.disabled = sel.disabled = none.checked; };
  none.addEventListener('change', () => { if (!none.checked && !num.value) num.value = '10'; sync(); });
  sync();
  return {
    el: h('div.size-input', num, sel, noneLabel),
    get: () => (allowNone && none.checked ? 0 : Math.round((+num.value || 0) * UNITS[+sel.value][1])),
  };
}


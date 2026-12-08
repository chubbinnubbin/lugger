// First-time setup and unlock. The passphrase never leaves this page.
import * as api from '../api';
import { createVault, rememberKeys, rewrap, unlockWithPassphrase, unlockWithRecovery, type Unlocked } from '../crypto';
import { copyText, dialog, h, icon, saveBlob, toast } from '../ui';

const MIN_PASS = 10;

export function lockScreen(me: api.Me, onReady: () => void, message?: string): HTMLElement {
  const box = h('div.center-card');
  const wrap = h('div.lock', h('div.lock-brand', h('img', { src: '/icon.svg', alt: '', width: 44, height: 44 }), h('span', 'Lugger')), box);

  const remember = h('input', { type: 'checkbox', id: 'remember', checked: true });
  const rememberRow = h('label.check', remember, h('span', 'Remember on this computer'),
    h('span.hint', 'Keeps the key in this browser so you don\'t retype the passphrase. Lock clears it.'));

  async function finish(u: Unlocked) {
    api.setKeys(u.keys);
    if (remember.checked) await rememberKeys(me.user, u.keys);
    await api.refreshAll();
    onReady();
  }

  function busy(button: HTMLButtonElement, on: boolean, label: string) {
    button.disabled = on;
    button.replaceChildren(on ? h('span.spinner') : '', label);
  }

  // ---- setup ----
  function setup() {
    const p1 = h('input.input', { type: 'password', autocomplete: 'new-password', placeholder: 'Passphrase', required: true, minlength: MIN_PASS });
    const p2 = h('input.input', { type: 'password', autocomplete: 'new-password', placeholder: 'Type it again', required: true });
    const err = h('p.error', { role: 'alert' });
    const go = h('button.btn.primary.wide', { type: 'submit' }, 'Create my vault');
    const form = h('form.stack', {
      on: {
        submit: async (e: Event) => {
          e.preventDefault();
          err.textContent = '';
          if (p1.value.length < MIN_PASS) return void (err.textContent = `Use at least ${MIN_PASS} characters. A few random words work well.`);
          if (p1.value !== p2.value) return void (err.textContent = 'The two passphrases don\'t match.');
          busy(go, true, 'Creating…');
          try {
            const v = await createVault(me.user, p1.value);
            await api.createVault(v.vault, v.keys.token);
            showRecovery(v);
          } catch {
            busy(go, false, 'Create my vault');
            err.textContent = 'Could not create the vault. Reload and try again.';
          }
        },
      },
    }, p1, p2, rememberRow, err, go);
    box.replaceChildren(
      h('h1', 'Set up Lugger'),
      h('p.muted', 'Everything you put in Lugger is encrypted on this computer before it is sent. Pick a passphrase: you\'ll type it once on each computer you use.'),
      form,
      h('p.fine', icon('lock', 14), ` Signed in as ${me.user}. The server never sees your passphrase or your data.`),
    );
    p1.focus();
  }

  function showRecovery(v: Unlocked & { recovery: string }) {
    const saved = h('input', { type: 'checkbox', id: 'saved' });
    const go = h('button.btn.primary.wide', { type: 'button', disabled: true, on: { click: () => finish(v) } }, 'Open Lugger');
    saved.addEventListener('change', () => { go.disabled = !saved.checked; });
    box.replaceChildren(
      h('h1', 'Save your recovery key'),
      h('p.muted', 'If you forget your passphrase, this key is the only way back in. Nobody else (not even the server admin) can recover your data.'),
      h('div.recovery', v.recovery),
      h('div.row',
        h('button.btn', { type: 'button', on: { click: async () => { if (await copyText(v.recovery)) toast('Recovery key copied'); } } }, icon('copy'), 'Copy'),
        h('button.btn', { type: 'button', on: { click: () => saveBlob(new Blob([`Lugger recovery key for ${me.user}\n\n${v.recovery}\n`], { type: 'text/plain' }), 'lugger-recovery-key.txt') } }, icon('download'), 'Download')),
      h('label.check', saved, h('span', 'I saved it somewhere safe (a password manager is ideal)')),
      go,
    );
  }

  // ---- unlock ----
  function unlock() {
    const pass = h('input.input', { type: 'password', autocomplete: 'current-password', placeholder: 'Passphrase', required: true });
    const err = h('p.error', { role: 'alert' });
    const go = h('button.btn.primary.wide', { type: 'submit' }, 'Unlock');
    const form = h('form.stack', {
      on: {
        submit: async (e: Event) => {
          e.preventDefault();
          err.textContent = '';
          busy(go, true, 'Unlocking…');
          try {
            await finish(await unlockWithPassphrase(me.user, me.vault!, pass.value));
          } catch (x) {
            busy(go, false, 'Unlock');
            api.setKeys(null);
            err.textContent = (x as Error).message === 'wrong_passphrase' ? 'That passphrase isn\'t right.' : 'Could not unlock. Check your connection and try again.';
            pass.select();
          }
        },
      },
    }, pass, rememberRow, err, go);
    box.replaceChildren(
      h('h1', 'Unlock Lugger'),
      message ? h('p.notice', message) : h('p.muted', `Signed in as ${me.user}. Enter your Lugger passphrase to decrypt your things on this computer.`),
      form,
      h('div.row.links',
        h('button.btn.link', { type: 'button', on: { click: recovery } }, 'Use recovery key'),
        h('button.btn.link', { type: 'button', on: { click: reset } }, 'Lost both?')),
    );
    pass.focus();
  }

  function recovery() {
    const key = h('textarea.input.mono', { rows: 3, placeholder: 'XXXX-XXXX-…', spellcheck: false, autocomplete: 'off' });
    const p1 = h('input.input', { type: 'password', autocomplete: 'new-password', placeholder: 'New passphrase' });
    const err = h('p.error', { role: 'alert' });
    const go = h('button.btn.primary.wide', { type: 'submit' }, 'Unlock and set passphrase');
    box.replaceChildren(
      h('h1', 'Use your recovery key'),
      h('p.muted', 'Paste the recovery key you saved when you set up Lugger, then choose a new passphrase.'),
      h('form.stack', {
        on: {
          submit: async (e: Event) => {
            e.preventDefault();
            err.textContent = '';
            if (p1.value.length < MIN_PASS) return void (err.textContent = `Use at least ${MIN_PASS} characters.`);
            busy(go, true, 'Checking…');
            try {
              const u = await unlockWithRecovery(key.value);
              api.setKeys(u.keys);
              await api.refreshAll(); // the server checks the token: a wrong key fails here
              await api.replaceVault(await rewrap(me.user, u.master, p1.value));
              await finish(u);
            } catch {
              api.setKeys(null);
              busy(go, false, 'Unlock and set passphrase');
              err.textContent = 'That recovery key doesn\'t match this account.';
            }
          },
        },
      }, key, p1, rememberRow, err, go),
      h('button.btn.link', { type: 'button', on: { click: unlock } }, 'Back'),
    );
    key.focus();
  }

  function reset() {
    const typed = h('input.input', { placeholder: 'DELETE EVERYTHING', autocomplete: 'off' });
    dialog('Start over?', h('div.stack',
      h('p', 'Without your passphrase or recovery key, your data can\'t be decrypted by anyone. Starting over deletes everything you stored in Lugger and sets up a new vault.'),
      h('p.muted', 'Type DELETE EVERYTHING to confirm.'), typed), [
      { label: 'Cancel' },
      {
        label: 'Delete and start over', cls: 'danger', run: async () => {
          if (typed.value !== 'DELETE EVERYTHING') { typed.focus(); return false; }
          await api.resetVault();
          me = await api.loadMe();
          setup();
        },
      },
    ]);
  }

  if (me.vault) unlock();
  else setup();
  return wrap;
}

// Home: the latest of everything, one click from copying or opening it.
import * as api from '../api';
import { langFromName, langName } from '../lang';
import { agoEl, bytes, copyImage, copyText, h, icon, modKey, toast } from '../ui';
import type { View } from './view';

export default function homeView(): View {
  const grid = h('div.bento');
  const el = h('div.view.home-view', grid);

  function card(title: string, ic: string, href: string, body: Node, extra?: string) {
    return h('section.card.bento-card', h('header.bento-head', h('a.bento-title', { href }, icon(ic, 18), h('span', title)), extra ? h('span.muted', extra) : null,
      h('a.btn.sm', { href }, 'Open')), body);
  }

  function render() {
    const clips = api.list('clip').slice(0, 4);
    const code = api.list('code').slice(0, 6);
    const notes = api.list('note').slice(0, 5);
    const files = api.list('file');

    const clipBody = clips.length ? h('div.mini-list', clips.map((c) => {
      const copy = h('button.btn.sm', { type: 'button' }, icon('copy'), h('span', 'Copy'));
      copy.addEventListener('click', async () => {
        const ok = c.meta.text ? await copyText(await api.bodyText(c)) : await copyImage(api.body(c));
        toast(ok ? 'Copied' : 'Copy failed', ok ? 'ok' : 'error');
      });
      return h('div.mini-row', h('span.mini-icon', icon(c.meta.text ? 'clip' : 'image')),
        h('span.mini-text', c.meta.text ? (c.meta.preview || '').replace(/\s+/g, ' ').trim().slice(0, 140) || 'Text' : c.meta.name || 'Image'),
        h('span.muted.mini-when', agoEl(c.created)), copy);
    })) : h('p.muted.pad', `Nothing yet. Press ${modKey}+V on the Clipboard page to send text or a screenshot.`);

    const codeBody = code.length ? h('div.mini-list', code.map((c) => {
      const l = c.meta.lang || langFromName(c.meta.title || '') || (c.meta.auto !== 'plaintext' ? c.meta.auto : '');
      return h('a.mini-row', { href: '#code', on: { click: () => sessionStorage.setItem('lugger.open', c.id) } },
        h('span.mini-icon', icon('code')), h('span.mini-text', c.meta.title || c.meta.preview || 'Untitled'),
        l ? h('span.lang-tag', langName(l)) : null, h('span.muted.mini-when', agoEl(c.updated)));
    })) : h('p.muted.pad', 'Paste code in the box on the left, or open Code.');

    const notesBody = notes.length ? h('div.mini-list', notes.map((n) => h('a.mini-row', { href: '#note', on: { click: () => sessionStorage.setItem('lugger.open', n.id) } },
      h('span.mini-icon', icon('note')), h('span.mini-text', n.meta.title || 'Untitled'), h('span.muted.mini-when', agoEl(n.updated)))))
      : h('p.muted.pad', 'Long notes that follow you between computers.');

    const filesBody = files.length ? h('div.mini-list', files.slice(0, 5).map((f) => h('a.mini-row', { href: '#file' },
      h('span.mini-icon', icon(f.meta.type?.startsWith('image/') ? 'image' : 'file')), h('span.mini-text', f.meta.name || 'File'),
      h('span.muted', bytes(f.size)), h('span.muted.mini-when', agoEl(f.created)))))
      : h('p.muted.pad', 'Drop files on the Files page to move them between computers.');

    const total = files.reduce((s, f) => s + f.size, 0);
    grid.replaceChildren(
      card('Clipboard', 'clip', '#clip', clipBody),
      card('Snippets', 'code', '#code', codeBody, code.length ? `${api.list('code').length}` : undefined),
      card('Notes', 'note', '#note', notesBody, notes.length ? `${api.list('note').length}` : undefined),
      card('Files', 'file', '#file', filesBody, files.length ? `${files.length} · ${bytes(total)}` : undefined),
      h('section.card.bento-card.secure',
        h('div.secure-icon', icon('lock', 22)),
        h('div', h('h3', 'End-to-end encrypted'), h('p.muted', 'Everything is encrypted in this browser before it is sent. The server stores only ciphertext and never sees your passphrase.'))),
    );
  }

  const unsub = api.subscribe(() => render());
  render();
  return { title: 'Home', el, destroy: unsub, show: render };
}

// Clipboard: paste text or a screenshot on one computer, copy it on the other.
import * as api from '../api';
import { shareDialog } from '../sharing';
import { agoEl, bytes, confirmDialog, copyImage, copyText, deviceName, errorText, h, icon, iconBtn, modKey, saveBlob, toast, btn } from '../ui';
import type { View } from './view';

const touch = matchMedia('(pointer: coarse)').matches;

export default function clipView(): View {
  const input = h('textarea.composer-input', {
    rows: 3, placeholder: touch
      ? 'Type or paste here, then tap Send. Paste sends what\'s on your clipboard; Image sends a photo or screenshot.'
      : `Paste or type here, then ${modKey}+Enter to send. Screenshots: just press ${modKey}+V anywhere on this page.`,
    spellcheck: false, 'aria-label': 'Text to send',
  });
  const fileInput = h('input', { type: 'file', accept: 'image/*', multiple: true, hidden: true });
  const sendBtn = h('button.btn.primary', { type: 'button', on: { click: sendText } }, icon('send'), h('span', 'Send'));
  // Phones have no Ctrl+V: read the system clipboard on a tap (iOS shows its own "Paste" bubble).
  const pasteBtn = h('button.btn', { type: 'button', hidden: !navigator.clipboard?.read, 'data-tip': 'Send what\'s on this device\'s clipboard', on: { click: pasteFromDevice } }, icon('clip'), h('span', 'Paste'));
  const composer = h('section.card.composer',
    input,
    h('div.composer-bar',
      touch ? null : h('span.hint', `${modKey}+V anywhere sends a screenshot instantly`),
      h('div.row',
        pasteBtn,
        h('button.btn', { type: 'button', on: { click: () => fileInput.click() } }, icon('image'), h('span', 'Image')),
        sendBtn)),
    fileInput);
  const feed = h('div.feed', { 'aria-live': 'polite' });
  const empty = h('div.empty',
    icon('clip', 32),
    h('h2', 'Nothing here yet'),
    h('p.muted', `Copy something on another computer and press ${modKey}+V here, or type above. It shows up on every computer you're signed in on, live.`));
  const el = h('div.view.clip-view', composer, feed);

  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      sendText();
    }
  });
  fileInput.addEventListener('change', () => {
    for (const f of fileInput.files || []) sendFile(f);
    fileInput.value = '';
  });
  // Drag an image onto the page.
  el.addEventListener('dragover', (e) => { if (e.dataTransfer?.types.includes('Files')) { e.preventDefault(); el.classList.add('dragging'); } });
  el.addEventListener('dragleave', (e) => { if (e.target === el) el.classList.remove('dragging'); });
  el.addEventListener('drop', (e) => {
    el.classList.remove('dragging');
    if (!e.dataTransfer?.files.length) return;
    e.preventDefault();
    for (const f of e.dataTransfer.files) sendFile(f);
  });

  async function sendText() {
    const text = input.value;
    if (!text.trim()) return input.focus();
    sendBtn.disabled = true;
    try {
      await sendString(text);
      // Only clear what was sent: anything typed while it was on its way stays.
      if (input.value === text) input.value = '';
      else if (input.value.startsWith(text)) input.value = input.value.slice(text.length).replace(/^\n/, '');
    } finally {
      sendBtn.disabled = false;
      input.focus();
    }
  }

  async function pasteFromDevice() {
    try {
      const items = await navigator.clipboard.read();
      for (const item of items) {
        const img = item.types.find((t) => t.startsWith('image/'));
        if (img) {
          const blob = await item.getType(img);
          await sendFile(new File([blob], `pasted-${new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-')}.${img.split('/')[1] || 'png'}`, { type: img }));
          return;
        }
        if (item.types.includes('text/plain')) {
          const text = await (await item.getType('text/plain')).text();
          if (text.trim()) return void (await sendString(text));
        }
      }
      toast('The clipboard is empty', 'info');
    } catch (e) {
      if ((e as Error)?.name === 'NotAllowedError') toast('Paste was not allowed. Tap Paste again and choose "Paste".', 'info');
      else toast(errorText(e), 'error');
    }
  }

  async function sendString(text: string) {
    try {
      await api.create('clip', { text: true, type: 'text/plain;charset=utf-8', device: deviceName(), preview: text.slice(0, 200) }, new Blob([text], { type: 'text/plain' }));
      toast('Sent');
    } catch (e) {
      toast(errorText(e), 'error');
      throw e;
    }
  }

  async function sendFile(f: File) {
    if (!f.type.startsWith('image/')) {
      // Anything that isn't an image belongs in Files.
      const files = await import('./files');
      files.uploadFiles([f]);
      toast(`${f.name} sent to Files`, 'info', { label: 'Show', run: () => { location.hash = '#file'; } });
      return;
    }
    const pending = h('div.card.clip.pending', h('span.spinner'), h('span', `Encrypting ${f.name || 'image'}…`));
    feed.prepend(pending);
    empty.remove();
    try {
      const name = f.name && f.name !== 'image.png' ? f.name : `screenshot-${new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-')}.png`;
      await api.create('clip', { name, type: f.type, device: deviceName() }, f, {
        progress: (d) => { pending.lastChild!.textContent = d < 1 ? `Uploading ${Math.round(d * 100)}%` : 'Done'; },
      });
      toast('Image sent');
    } catch (e) {
      toast(errorText(e), 'error');
    } finally {
      pending.remove();
      render();
    }
  }

  // ---- feed ----
  const cards = new Map<string, { el: HTMLElement; rev: number; pinned: boolean }>();

  function render() {
    const items = api.list('clip').sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.created - a.created);
    const keep = new Set(items.map((i) => i.id));
    for (const [id, c] of cards) if (!keep.has(id)) { c.el.remove(); cards.delete(id); }
    let prev: Element | null = null;
    for (const it of items) {
      let c = cards.get(it.id);
      if (!c || c.rev !== it.rev || c.pinned !== it.pinned) {
        const fresh = card(it);
        if (c) c.el.replaceWith(fresh);
        c = { el: fresh, rev: it.rev, pinned: it.pinned };
        cards.set(it.id, c);
      }
      // keep order without rebuilding: move only if out of place
      const want: Element | null = prev ? prev.nextElementSibling : feed.querySelector('.clip:not(.pending)');
      if (want !== c.el) prev ? prev.after(c.el) : feed.prepend(c.el);
      prev = c.el;
    }
    if (!items.length && !feed.querySelector('.pending')) feed.replaceChildren(empty);
    else empty.remove();
    clearBtn.hidden = !items.some((i) => !i.pinned);
  }

  function card(it: api.Item): HTMLElement {
    const head = h('div.clip-head',
      h('span.badge', it.meta.text ? 'Text' : 'Image'),
      it.meta.device ? h('span.muted', it.meta.device) : null,
      h('span.dot-sep'), agoEl(it.created),
      h('span.dot-sep'), h('span.muted', bytes(it.size)),
      it.pinned ? h('span.pinned', icon('pin', 13), 'Pinned') : null);
    const bodyEl = h('div.clip-body', h('div.skeleton'));
    const actions = h('div.clip-actions');
    const el = h('article.card.clip', { 'data-id': it.id }, head, bodyEl, actions);
    if (it.broken) {
      bodyEl.replaceChildren(h('p.error', 'This item could not be decrypted.'));
      actions.append(iconBtn('trash', 'Delete', () => del(it)));
      return el;
    }

    if (it.meta.text) {
      let text = it.meta.preview || '';
      const pre = h('pre.clip-text', text);
      bodyEl.replaceChildren(pre);
      api.bodyText(it).then((t) => {
        text = t;
        pre.textContent = t;
        if (pre.scrollHeight > pre.clientHeight + 4) {
          const more = h('button.btn.link.more', { type: 'button', on: { click: () => { pre.classList.toggle('open'); more.textContent = pre.classList.contains('open') ? 'Show less' : 'Show all'; } } }, 'Show all');
          bodyEl.append(more);
        }
      }).catch(() => bodyEl.replaceChildren(h('p.error', 'Could not load this item.')));
      const copy = h('button.btn.primary.sm', {
        type: 'button', on: {
          click: async () => {
            const ok = await copyText(text || (await api.bodyText(it)));
            flash(copy, ok);
          },
        },
      }, icon('copy'), h('span', 'Copy'));
      actions.append(copy,
        btn('Open in Code', () => openInCode(it), { icon: 'code', cls: 'sm' }),
        h('span.spacer'),
        iconBtn('link', 'Share link', () => shareDialog(it)),
        iconBtn('pin', it.pinned ? 'Unpin' : 'Pin (pinned items stay when you clear)', () => api.pin(it, !it.pinned).catch((e) => toast(errorText(e), 'error')), it.pinned ? 'on' : ''),
        iconBtn('trash', 'Delete', () => del(it)));
    } else {
      const blobP = api.body(it);
      const img = h('img.clip-img', { alt: it.meta.name || 'Image', loading: 'lazy', decoding: 'async' });
      blobP.then((b) => {
        img.src = URL.createObjectURL(b);
        bodyEl.replaceChildren(h('button.img-btn', { type: 'button', 'aria-label': 'View full size', on: { click: () => lightbox(img.src, it) } }, img));
      }).catch(() => bodyEl.replaceChildren(h('p.error', 'Could not load this image.')));
      const copy = h('button.btn.primary.sm', {
        type: 'button', on: {
          click: async () => flash(copy, await copyImage(blobP)),
        },
      }, icon('copy'), h('span', 'Copy image'));
      actions.append(copy,
        btn('Download', async () => saveBlob(await blobP, it.meta.name || 'image.png'), { icon: 'download', cls: 'sm' }),
        h('span.spacer'),
        iconBtn('link', 'Share link', () => shareDialog(it)),
        iconBtn('pin', it.pinned ? 'Unpin' : 'Pin (pinned items stay when you clear)', () => api.pin(it, !it.pinned).catch((e) => toast(errorText(e), 'error')), it.pinned ? 'on' : ''),
        iconBtn('trash', 'Delete', () => del(it)));
    }
    return el;
  }

  function flash(b: HTMLButtonElement, ok: boolean) {
    const label = b.querySelector('span')!;
    const was = label.textContent;
    label.textContent = ok ? 'Copied' : 'Copy failed';
    b.classList.toggle('done', ok);
    if (!ok) toast('Your browser blocked the copy. Use Download, or right-click the image.', 'error');
    setTimeout(() => { label.textContent = was; b.classList.remove('done'); }, 1400);
  }

  async function del(it: api.Item) {
    try {
      await api.remove(it);
    } catch (e) {
      toast(errorText(e), 'error');
    }
  }

  async function openInCode(it: api.Item) {
    const text = await api.bodyText(it);
    const code = await import('./code');
    code.openNew(text);
    location.hash = '#code';
  }

  function lightbox(src: string, it: api.Item) {
    const d = h('dialog.lightbox', { on: { click: () => d.close() } }, h('img', { src, alt: it.meta.name || 'Image' }));
    d.addEventListener('close', () => d.remove());
    document.body.appendChild(d);
    d.showModal();
  }

  const clearBtn = btn('Clear', async () => {
    if (!(await confirmDialog('Clear the clipboard?', 'Deletes every item that isn\'t pinned, on all your computers.', 'Clear'))) return;
    try {
      const n = await api.clearUnpinned('clip');
      toast(`Cleared ${n} item${n === 1 ? '' : 's'}`);
    } catch (e) {
      toast(errorText(e), 'error');
    }
  }, { icon: 'trash', tip: 'Delete everything that isn\'t pinned' });

  const unsub = api.subscribe((kind) => { if (kind === null || kind === 'clip') render(); });
  render();

  return {
    title: 'Clipboard',
    el,
    actions: () => [clearBtn],
    show: () => { if (!matchMedia('(pointer: coarse)').matches) input.focus({ preventScroll: true }); },
    destroy: unsub,
    paste: (e) => {
      const files = [...(e.clipboardData?.files || [])];
      if (files.length) return files.forEach(sendFile);
      const text = e.clipboardData?.getData('text/plain');
      if (text) sendString(text).catch(() => {});
    },
  };
}

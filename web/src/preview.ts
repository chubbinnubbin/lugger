// Looks inside a file without downloading it: pictures, text and code, Markdown, audio, video and PDF.
// Everything is decrypted here in memory; nothing is written to disk.
import * as api from './api';
import { shareDialog } from './sharing';
import { langFromName } from './lang';
import { renderMarkdown } from './markdown';
import type { PdfView } from './pdfview';
import { agoEl, bytes, copyText, errorText, h, icon, iconBtn, saveBlob, toast } from './ui';

const TEXT_MAX = 2 << 20;   // larger text files show their first 2 MiB
const IMAGE_MAX = 64 << 20; // pictures larger than this aren't worth decoding in a dialog
const TEXT_TYPES = /^(text\/|application\/(json|xml|javascript|x-sh|x-yaml|yaml|toml|x-toml|sql|graphql|x-httpd-php|ld\+json|x-ndjson))/;
const TEXT_EXT = /\.(txt|log|md|markdown|csv|tsv|ini|cfg|conf|env|toml|ya?ml|json|jsonc|xml|svg|html?|css|scss|less|[cm]?[jt]sx?|py|go|rs|rb|php|java|kts?|swift|c|h|cc|cpp|hpp|cs|sh|bash|zsh|ps1|sql|lua|pl|r|dart|scala|tf|hcl|gitignore|dockerfile|properties|srt|vtt)$/i;
const MEDIA_MAX = 1024 ** 3; // audio and video play from memory, so up to 1 GiB
const PDF_MAX = 256 << 20;
const AUDIO = /^audio\/|\.(mp3|m4a|aac|wav|ogg|oga|opus|flac|weba)$/i;
const VIDEO = /^video\/|\.(mp4|m4v|webm|mov|ogv)$/i;
const IMAGE_TYPES = /^image\/(png|jpe?g|gif|webp|avif|bmp|svg\+xml|x-icon|vnd\.microsoft\.icon)$/;

export type PreviewKind = 'image' | 'text' | 'markdown' | 'audio' | 'video' | 'pdf' | 'none';

/** What kind of preview a file gets, from its type and name. */
export function previewKind(it: api.Item): PreviewKind {
  const type = (it.meta.type || '').toLowerCase();
  const name = (it.meta.name || '').toLowerCase();
  if (IMAGE_TYPES.test(type) && it.size <= IMAGE_MAX) return 'image';
  if (type === 'application/pdf' || name.endsWith('.pdf')) return it.size <= PDF_MAX ? 'pdf' : 'none';
  if (VIDEO.test(type) || (!type.startsWith('audio/') && VIDEO.test(name))) return it.size <= MEDIA_MAX ? 'video' : 'none';
  if (AUDIO.test(type) || AUDIO.test(name)) return it.size <= MEDIA_MAX ? 'audio' : 'none';
  if (/\.(md|markdown)$/.test(name)) return 'markdown';
  if (TEXT_TYPES.test(type) || TEXT_EXT.test(name) || langFromName(name) || /^(dockerfile|makefile|readme|license|changelog)$/i.test(name)) return 'text';
  return 'none';
}

/** Some bytes look like text if there are no NUL bytes and they decode as UTF-8. */
function looksLikeText(b: Uint8Array): boolean {
  if (b.includes(0)) return false;
  try { new TextDecoder('utf-8', { fatal: true }).decode(b.subarray(0, Math.min(b.length, 4096)), { stream: true }); return true; } catch { return false; }
}

/**
 * Opens a preview of it. siblings (usually the files listed beside it) give ← and → navigation.
 * onOpenInCode, when given, adds an Open in Code button for text.
 */
export function openPreview(it: api.Item, siblings: api.Item[] = [it], onOpenInCode?: (text: string, name: string) => void) {
  const list = siblings.some((s) => s.id === it.id) ? siblings : [it];
  let index = list.findIndex((s) => s.id === it.id);
  let url = '';
  let ctl: AbortController | null = null;
  let mode: 'rendered' | 'source' = 'rendered';
  let text = '';

  const title = h('h2.preview-title');
  const sub = h('div.preview-sub.muted');
  const prev = iconBtn('chevron', 'Previous (←)', () => go(-1), 'flip');
  const next = iconBtn('chevron', 'Next (→)', () => go(1));
  const pos = h('span.muted.preview-pos');
  const sourceBtn = h('button.btn.sm', { type: 'button', hidden: true }, icon('code'), h('span', 'Source'));
  const copyBtn = h('button.btn.sm', { type: 'button', hidden: true }, icon('copy'), h('span', 'Copy'));
  const codeBtn = h('button.btn.sm', { type: 'button', hidden: true }, icon('code'), h('span', 'Open in Code'));
  const dlBtn = h('button.btn.sm.primary', { type: 'button' }, icon('download'), h('span', 'Download'));
  const shareBtn = iconBtn('link', 'Share link', () => shareDialog(list[index]));
  const body = h('div.preview-body');
  const d = h('dialog.preview', { 'aria-label': 'Preview' },
    h('header.preview-head',
      h('div.preview-names', title, sub),
      h('div.preview-tools', list.length > 1 ? [prev, pos, next] : null, sourceBtn, copyBtn, codeBtn, shareBtn, dlBtn,
        iconBtn('x', 'Close (Esc)', () => d.close()))),
    body);

  let pdf: PdfView | null = null;
  const cleanup = () => {
    ctl?.abort();
    pdf?.destroy();
    pdf = null;
    if (url) URL.revokeObjectURL(url);
    url = '';
  };
  d.addEventListener('close', () => { cleanup(); d.remove(); });
  d.addEventListener('click', (e) => { if (e.target === d) d.close(); }); // click on the backdrop
  d.addEventListener('keydown', (e) => {
    if ((e.target as HTMLElement).closest('input, textarea, video, audio, .pdf-container')) return;
    if (e.key === 'ArrowLeft') { e.preventDefault(); go(-1); }
    if (e.key === 'ArrowRight') { e.preventDefault(); go(1); }
  });

  sourceBtn.addEventListener('click', () => {
    mode = mode === 'rendered' ? 'source' : 'rendered';
    sourceBtn.querySelector('span')!.textContent = mode === 'rendered' ? 'Source' : 'Rendered';
    showText(list[index], text, true);
  });
  copyBtn.addEventListener('click', async () => { const ok = await copyText(text); toast(ok ? 'Copied' : 'Copy failed', ok ? 'ok' : 'error'); });
  codeBtn.addEventListener('click', () => { onOpenInCode?.(text, list[index].meta.name || 'file.txt'); d.close(); });
  dlBtn.addEventListener('click', async () => {
    const cur = list[index];
    dlBtn.disabled = true;
    try { saveBlob(await api.body(cur), cur.meta.name || 'download'); } catch (e) { toast(errorText(e), 'error'); } finally { dlBtn.disabled = false; }
  });

  function go(step: number) {
    if (list.length < 2) return;
    index = (index + step + list.length) % list.length;
    show();
  }

  function showText(cur: api.Item, t: string, truncated: boolean) {
    const kind = previewKind(cur);
    const note = truncated && cur.size > TEXT_MAX ? h('p.preview-note.muted', `Showing the first ${bytes(TEXT_MAX)} of ${bytes(cur.size)}. Download it for the rest.`) : null;
    if (kind === 'markdown' && mode === 'rendered') {
      const art = h('article.prose.preview-prose');
      renderMarkdown(art, t);
      body.replaceChildren(h('div.preview-scroll', note, art));
    } else {
      body.replaceChildren(h('div.preview-scroll', note, h('pre.preview-text', t)));
    }
  }

  async function show() {
    cleanup();
    const cur = list[index];
    ctl = new AbortController();
    const signal = ctl.signal;
    mode = 'rendered';
    text = '';
    title.textContent = cur.meta.name || 'File';
    sub.replaceChildren(bytes(cur.size), ' · ', agoEl(cur.created), cur.meta.device ? ` · from ${cur.meta.device}` : '', cur.folder && api.folder(cur.folder) ? ` · ${api.folderPath(cur.folder)}` : '');
    pos.textContent = `${index + 1} of ${list.length}`;
    sourceBtn.hidden = copyBtn.hidden = codeBtn.hidden = true;
    sourceBtn.querySelector('span')!.textContent = 'Source';
    let kind = previewKind(cur);
    const bar = h('div.progress-bar');
    body.replaceChildren(h('div.preview-loading', h('span.spinner'), h('span', 'Decrypting…'), cur.chunks > 2 ? h('div.progress', bar) : null));
    const progress = (f: number) => { bar.style.width = `${(f * 100).toFixed(1)}%`; };

    if (kind === 'none' && cur.size > 256 << 10) return nothing(cur);
    try {
      if (kind === 'image') {
        const blob = await api.body(cur, progress, signal);
        if (signal.aborted) return;
        url = URL.createObjectURL(blob);
        const img = h('img.preview-img', { src: url, alt: cur.meta.name || 'Image' });
        img.addEventListener('error', () => { if (!signal.aborted) nothing(cur, 'This picture could not be shown here.'); });
        body.replaceChildren(h('div.preview-stage', img));
        return;
      }
      if (kind === 'audio' || kind === 'video') {
        const blob = await api.body(cur, progress, signal);
        if (signal.aborted) return;
        // Give the player a type it recognises; uploads from some systems have none.
        url = URL.createObjectURL(blob.type ? blob : new Blob([blob], { type: cur.meta.type || '' }));
        const el = h(kind, { src: url, controls: true, preload: 'metadata', class: `preview-${kind}` });
        el.addEventListener('error', () => { if (!signal.aborted) nothing(cur, 'This browser can’t play this format. Download it and open it in another app.'); });
        body.replaceChildren(h('div.preview-stage', kind === 'audio' ? h('div.preview-audio-box', icon('note', 40), h('div.preview-audio-name', cur.meta.name || ''), el) : el));
        el.focus();
        return;
      }
      if (kind === 'pdf') {
        const blob = await api.body(cur, progress, signal);
        if (signal.aborted) return;
        body.replaceChildren(h('div.preview-loading', h('span.spinner'), h('span', 'Opening the PDF…')));
        const view = await (await import('./pdfview')).openPdf(new Uint8Array(await blob.arrayBuffer()), signal).catch((e) => {
          if (!signal.aborted) nothing(cur, (e as Error)?.name === 'PasswordException' ? 'This PDF has a password. Download it to open it.' : 'This PDF could not be shown here.');
          return null;
        });
        if (!view || signal.aborted) { view?.destroy(); return; }
        pdf = view;
        const findIn = h('input.input.pdf-find', { type: 'search', placeholder: 'Find in PDF', 'aria-label': 'Find in PDF' });
        findIn.addEventListener('input', () => view.find(findIn.value));
        findIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); view.find(findIn.value, true, e.shiftKey); } });
        const tools = h('div.pdf-tools',
          h('span.muted', `${view.pages} page${view.pages === 1 ? '' : 's'}`), h('span.spacer'), findIn,
          iconBtn('minus', 'Zoom out', () => view.zoom(-1)), iconBtn('plus', 'Zoom in', () => view.zoom(1)), iconBtn('wrap', 'Fit width', () => view.zoom(0)));
        body.replaceChildren(h('div.pdf-pane', tools, h('div.pdf-stage', view.el)));
        return;
      }
      // Text: read only what's shown. One chunk is 4 MiB, so the first chunk usually covers it.
      const parts: Uint8Array[] = [];
      let got = 0;
      for await (const part of api.bodyChunks(cur, signal)) {
        parts.push(part);
        got += part.length;
        progress(Math.min(1, got / Math.min(cur.size, TEXT_MAX)));
        if (got >= TEXT_MAX) break;
      }
      if (signal.aborted) return;
      const all = new Uint8Array(Math.min(got, TEXT_MAX));
      let o = 0;
      for (const p of parts) { const take = Math.min(p.length, all.length - o); all.set(p.subarray(0, take), o); o += take; if (o >= all.length) break; }
      if (kind === 'none') {
        if (!looksLikeText(all)) return nothing(cur);
        kind = 'text';
      }
      text = new TextDecoder().decode(all);
      copyBtn.hidden = false;
      codeBtn.hidden = !onOpenInCode || cur.size > TEXT_MAX;
      sourceBtn.hidden = kind !== 'markdown';
      showText(cur, text, true);
    } catch (e) {
      if (signal.aborted) return;
      body.replaceChildren(h('div.preview-empty', icon('alert', 28), h('p', errorText(e))));
    }
  }

  function nothing(cur: api.Item, why = 'There’s no preview for this kind of file.') {
    body.replaceChildren(h('div.preview-empty', icon('file', 32), h('p', why), h('p.muted', `${cur.meta.type || 'Unknown type'} · ${bytes(cur.size)}`)));
  }

  document.body.appendChild(d);
  d.tabIndex = -1;
  d.showModal();
  d.focus(); // not the first button: ← and → should page through files straight away
  show();
  return d;
}

// Small DOM helpers, icons, toasts and dialogs. No framework: the page stays light.

type Child = Node | string | number | false | null | undefined | Child[];
type Attrs = Record<string, unknown> & { class?: string; on?: Record<string, (e: any) => void> };

/** h('button.primary', {on:{click}}, 'Save') builds an element. Text is always set as text, never HTML. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K | `${K}.${string}`, attrs?: Attrs | Child, ...children: Child[]): HTMLElementTagNameMap[K] {
  const [name, ...classes] = tag.split('.');
  const el = document.createElement(name) as HTMLElementTagNameMap[K];
  if (classes.length) el.className = classes.join(' ');
  if (attrs && typeof attrs === 'object' && !(attrs instanceof Node) && !Array.isArray(attrs)) {
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'on') for (const [ev, fn] of Object.entries(v as Record<string, (e: Event) => void>)) el.addEventListener(ev, fn);
      else if (k === 'class') el.className = [el.className, v].filter(Boolean).join(' ');
      else if (v === true) el.setAttribute(k, '');
      else if (v !== false && v != null) {
        if (k in el && typeof v !== 'string') (el as any)[k] = v;
        else el.setAttribute(k, String(v));
      }
    }
  } else if (attrs !== undefined) {
    children.unshift(attrs as Child);
  }
  append(el, children);
  return el;
}

function append(el: Node, children: Child[]) {
  for (const c of children) {
    if (c == null || c === false) continue;
    if (Array.isArray(c)) append(el, c);
    else el.appendChild(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

export const $ = <T extends Element = HTMLElement>(sel: string, root: ParentNode = document) => root.querySelector(sel) as T | null;

// ---- icons (24px line icons, drawn here so nothing loads from elsewhere) ----

const paths: Record<string, string> = {
  home: 'M3 11l9-7 9 7M5 9.5V20h5v-6h4v6h5V9.5',
  user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21a8 8 0 0 1 16 0',
  monitor: 'M3 5h18v11H3zM8 20h8M12 16v4',
  clip: 'M9 4h6a1 1 0 0 1 1 1v1H8V5a1 1 0 0 1 1-1zM8 5H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2',
  code: 'M8 7l-5 5 5 5M16 7l5 5-5 5M14 4l-4 16',
  note: 'M6 3h9l5 5v13H6zM15 3v5h5M9 13h7M9 17h7M9 9h3',
  file: 'M4 7a2 2 0 0 1 2-2h4l2 2h6a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2zM12 10v6M9 13l3-3 3 3',
  settings: 'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM19.4 15a1.6 1.6 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.6 1.6 0 0 0-1.8-.3 1.6 1.6 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.6 1.6 0 0 0-1-1.5 1.6 1.6 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.6 1.6 0 0 0 .3-1.8 1.6 1.6 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.6 1.6 0 0 0 1.5-1 1.6 1.6 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.6 1.6 0 0 0 1.8.3H9a1.6 1.6 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.6 1.6 0 0 0 1 1.5 1.6 1.6 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.6 1.6 0 0 0-.3 1.8V9a1.6 1.6 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.6 1.6 0 0 0-1.5 1z',
  lock: 'M6 11h12v10H6zM8 11V7a4 4 0 0 1 8 0v4',
  copy: 'M9 9h11v11H9zM5 15H4V4h11v1',
  check: 'M5 12l5 5L20 7',
  trash: 'M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3',
  pin: 'M12 17v5M8 3h8l-1 6 3 4H6l3-4z',
  download: 'M12 4v12M7 11l5 5 5-5M5 20h14',
  upload: 'M12 20V8M7 13l5-5 5 5M5 4h14',
  plus: 'M12 5v14M5 12h14',
  minus: 'M5 12h14',
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4-4',
  x: 'M6 6l12 12M18 6L6 18',
  send: 'M4 12l16-8-6 16-2-7z',
  image: 'M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4M15 9h.01',
  open: 'M14 4h6v6M20 4l-9 9M18 14v6H4V6h6',
  eye: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z',
  edit: 'M4 20h4L19 9l-4-4L4 16zM14 6l4 4',
  alert: 'M12 3l10 18H2zM12 10v4M12 17h.01',
  info: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 11v5M12 8h.01',
  key: 'M14 10a4 4 0 1 0-3.5 4L9 16H7v2H5v2H3v-3l6.5-6.5A4 4 0 0 0 14 10z',
  sun: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4',
  moon: 'M20 14.5A8 8 0 0 1 9.5 4 8 8 0 1 0 20 14.5z',
  folder: 'M4 7a2 2 0 0 1 2-2h4l2 2h6a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z',
  'folder-plus': 'M4 7a2 2 0 0 1 2-2h4l2 2h6a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2zM12 10v6M9 13h6',
  move: 'M4 7a2 2 0 0 1 2-2h4l2 2h6a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2zM9 13h6M13 10l3 3-3 3',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  chevron: 'M9 6l6 6-6 6',
  link: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',
  play: 'M7 4l13 8-13 8z',
  wrap: 'M4 6h16M4 12h13a3 3 0 0 1 0 6h-4M14 16l-2 2 2 2M4 18h5',
};

export function icon(name: keyof typeof paths | string, size = 16): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'icon');
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  p.setAttribute('d', paths[name] || paths.info);
  svg.appendChild(p);
  return svg;
}

/** An icon button with a tooltip. */
export function iconBtn(name: string, tip: string, onClick: (e: MouseEvent) => void, cls = ''): HTMLButtonElement {
  return h('button.btn.icon-btn', { class: cls, type: 'button', 'aria-label': tip, 'data-tip': tip, on: { click: onClick } }, icon(name));
}

export function btn(label: string, onClick: (e: MouseEvent) => void, opts: { icon?: string; cls?: string; tip?: string } = {}): HTMLButtonElement {
  return h('button.btn', { class: opts.cls || '', type: 'button', 'data-tip': opts.tip, on: { click: onClick } }, opts.icon ? icon(opts.icon) : null, h('span', label));
}

// ---- formatting ----

export function bytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const u = ['KB', 'MB', 'GB', 'TB'];
  let i = -1;
  do { n /= 1024; i++; } while (n >= 1024 && i < u.length - 1);
  return `${n >= 100 ? n.toFixed(0) : n.toFixed(1)} ${u[i]}`;
}

const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
export function ago(ms: number): string {
  const s = (ms - Date.now()) / 1000;
  const a = Math.abs(s);
  if (a < 45) return 'just now';
  if (a < 3600) return rtf.format(Math.round(s / 60), 'minute');
  if (a < 86400) return rtf.format(Math.round(s / 3600), 'hour');
  if (a < 86400 * 7) return rtf.format(Math.round(s / 86400), 'day');
  return new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: a > 86400 * 300 ? 'numeric' : undefined });
}
export const fullTime = (ms: number) => new Date(ms).toLocaleString();

/** Keeps "2 minutes ago" labels current without re-rendering lists. */
setInterval(() => {
  for (const el of document.querySelectorAll<HTMLElement>('[data-ago]')) el.textContent = ago(Number(el.dataset.ago));
}, 30000);
export const agoEl = (ms: number) => h('time', { 'data-ago': ms, 'data-tip': fullTime(ms), datetime: new Date(ms).toISOString() }, ago(ms));

// ---- device ----

export function deviceName(): string {
  try {
    const saved = localStorage.getItem('lugger.device');
    if (saved) return saved;
  } catch { /* storage blocked */ }
  const ua = navigator.userAgent;
  // iPhone and iPad first: their user agent also says "Mac OS X".
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Windows/.test(ua) ? 'Windows' : /Mac OS X|Macintosh/.test(ua) ? (navigator.maxTouchPoints > 1 ? 'iPad' : 'Mac') : /Android/.test(ua) ? 'Android' : /Linux/.test(ua) ? 'Linux' : 'Computer';
  const br = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
  return `${os} · ${br}`;
}

// ---- toasts ----

let toastBox: HTMLElement | null = null;
export function toast(msg: string, kind: 'ok' | 'error' | 'info' = 'ok', action?: { label: string; run: () => void }) {
  if (!toastBox) {
    toastBox = h('div.toasts', { role: 'status', 'aria-live': 'polite' });
    document.body.appendChild(toastBox);
  }
  const t = h('div.toast', { class: kind },
    icon(kind === 'error' ? 'alert' : kind === 'info' ? 'info' : 'check'),
    h('span', msg),
    action ? h('button.btn.link', { type: 'button', on: { click: () => { action.run(); t.remove(); } } }, action.label) : null,
  );
  toastBox.appendChild(t);
  setTimeout(() => t.classList.add('out'), kind === 'error' ? 6000 : 2600);
  setTimeout(() => t.remove(), kind === 'error' ? 6400 : 3000);
}

// ---- dialogs ----

export function dialog(title: string, body: Node, actions: { label: string; cls?: string; run?: () => boolean | void | Promise<boolean | void> }[]): HTMLDialogElement {
  const d = h('dialog.dialog', h('h2', title), body,
    h('div.dialog-actions', actions.map((a) => h('button.btn', {
      class: a.cls || '', type: 'button', on: {
        click: async () => {
          if (a.run && (await a.run()) === false) return;
          d.close();
        },
      },
    }, a.label))));
  d.addEventListener('close', () => d.remove());
  document.body.appendChild(d);
  d.showModal();
  return d;
}

/** Asks for a name. Resolves to the trimmed text, or null when cancelled. */
export function promptDialog(title: string, label: string, value = '', ok = 'Save'): Promise<string | null> {
  return new Promise((resolve) => {
    let answer: string | null = null;
    const input = h('input.input', { type: 'text', value, 'aria-label': label, maxlength: 255, autocomplete: 'off', spellcheck: false });
    const err = h('p.field-error', { role: 'alert' });
    const check = () => {
      const v = input.value.trim();
      err.textContent = !v ? 'Enter a name.' : v.includes('/') ? 'Names can’t contain “/”.' : '';
      return err.textContent ? null : v;
    };
    const d = dialog(title, h('label.field', h('span', label), input, err), [
      { label: 'Cancel' },
      { label: ok, cls: 'primary', run: () => { const v = check(); if (v === null) return false; answer = v; } },
    ]);
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); (d.querySelector('.btn.primary') as HTMLButtonElement).click(); } });
    d.addEventListener('close', () => resolve(answer));
    input.focus();
    input.select();
  });
}

export function confirmDialog(title: string, text: string, ok = 'Delete', danger = true): Promise<boolean> {
  return new Promise((resolve) => {
    let answer = false;
    const d = dialog(title, h('p.muted', text), [
      { label: 'Cancel' },
      { label: ok, cls: danger ? 'danger' : 'primary', run: () => { answer = true; } },
    ]);
    d.addEventListener('close', () => resolve(answer));
  });
}

// ---- clipboard ----

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Older Safari outside a gesture, or a blocked API: fall back to a hidden textarea.
    const ta = h('textarea', { 'aria-hidden': 'true', class: 'offscreen' });
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  }
}

/** Copies an image. Safari needs the ClipboardItem built inside the click, so the PNG is passed as a promise. */
export async function copyImage(blob: Blob | Promise<Blob>): Promise<boolean> {
  try {
    const png = Promise.resolve(blob).then(toPNG);
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
    return true;
  } catch {
    return false;
  }
}

async function toPNG(blob: Blob): Promise<Blob> {
  if (blob.type === 'image/png') return blob;
  const bmp = await createImageBitmap(blob);
  const c = document.createElement('canvas');
  c.width = bmp.width;
  c.height = bmp.height;
  c.getContext('2d')!.drawImage(bmp, 0, 0);
  return new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('png'))), 'image/png'));
}

export function saveBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: name });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

/** Debounce. */
export function debounce<A extends unknown[]>(fn: (...a: A) => void, ms: number) {
  let t: ReturnType<typeof setTimeout> | undefined;
  const d = (...a: A) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...a), ms);
  };
  d.flush = () => { if (t) { clearTimeout(t); t = undefined; } };
  return d as typeof d & { flush: () => void };
}

export const isMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
export const modKey = isMac ? '⌘' : 'Ctrl';

export function errorText(e: unknown): string {
  const code = (e as any)?.code || (e as Error)?.message || String(e);
  const map: Record<string, string> = {
    quota_full: 'That would go over your storage allowance. Delete something or ask an admin for more.',
    storage_full: 'Lugger\'s total storage limit is reached. An admin can raise it in Settings › Storage.',
    file_too_large: 'That file is larger than the limit set in Settings › Storage.',
    disk_full: 'The server is almost out of disk space.',
    changed_elsewhere: 'This changed on another computer.',
    vault_locked: 'Lugger is locked.',
    chunk_too_large: 'Upload chunk too large.',
    bad_item: 'The server refused this item.',
    AbortError: 'Cancelled.',
    signed_out: 'Signed out.',
    browser_only: 'Links can only be made on the page, not with an API token.',
    bad_share: 'The server refused this link.',
    expired: 'This link has expired.',
    used_up: 'This link has been used up.',
  };
  if ((e as any)?.name === 'AbortError') return map.AbortError;
  return map[code] || (code.startsWith('http_') ? `Server error (${code.slice(5)})` : 'Something went wrong. Try again.');
}

// ---- menus ----

export interface MenuItem {
  label: string;
  hint?: string;
  icon?: string;
  group?: string;
  danger?: boolean;
  run: () => void;
}

/** A popover menu under anchor, with type-to-filter when it's long. Arrow keys, Enter and Escape work. */
export function menu(anchor: HTMLElement, items: MenuItem[], opts: { filter?: boolean; width?: number } = {}) {
  document.querySelector('.menu')?.remove();
  const list = h('div.menu-list', { role: 'menu' });
  const filter = opts.filter ? h('input.input.menu-filter', { placeholder: 'Filter…', 'aria-label': 'Filter' }) : null;
  const box = h('div.menu', filter, list);
  if (opts.width) box.style.width = `${opts.width}px`;
  let buttons: HTMLButtonElement[] = [];
  const draw = (q = '') => {
    const ql = q.toLowerCase();
    const shown = items.filter((i) => !ql || i.label.toLowerCase().includes(ql) || (i.hint || '').toLowerCase().includes(ql) || (i.group || '').toLowerCase().includes(ql));
    let group: string | undefined;
    const nodes: Node[] = [];
    buttons = [];
    for (const it of shown) {
      if (it.group && it.group !== group) {
        group = it.group;
        nodes.push(h('div.menu-group', group));
      }
      const b = h('button.menu-item', {
        type: 'button', role: 'menuitem', class: it.danger ? 'danger' : '',
        on: { click: () => { close(); it.run(); } },
      }, it.icon ? icon(it.icon) : null, h('span.menu-label', it.label), it.hint ? h('span.menu-hint', it.hint) : null);
      buttons.push(b);
      nodes.push(b);
    }
    if (!shown.length) nodes.push(h('div.menu-empty', 'Nothing matches'));
    list.replaceChildren(...nodes);
  };
  draw();
  document.body.appendChild(box);
  const r = anchor.getBoundingClientRect();
  const bw = box.offsetWidth, bh = box.offsetHeight;
  box.style.left = `${Math.max(8, Math.min(r.right - bw, innerWidth - bw - 8))}px`;
  box.style.top = `${r.bottom + bh + 8 > innerHeight ? Math.max(8, r.top - bh - 6) : r.bottom + 6}px`;
  const close = () => {
    box.remove();
    document.removeEventListener('pointerdown', outside, true);
    document.removeEventListener('keydown', key, true);
    anchor.focus({ preventScroll: true });
  };
  const outside = (e: Event) => { if (!box.contains(e.target as Node) && e.target !== anchor && !anchor.contains(e.target as Node)) close(); };
  const key = (e: KeyboardEvent) => {
    const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); buttons[(i + 1) % buttons.length]?.focus(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); buttons[(i - 1 + buttons.length) % buttons.length]?.focus(); }
    else if (e.key === 'Enter' && document.activeElement === filter) { e.preventDefault(); buttons[0]?.click(); }
  };
  filter?.addEventListener('input', () => draw(filter.value));
  setTimeout(() => {
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('keydown', key, true);
  });
  (filter || buttons[0])?.focus();
  return close;
}

/** A thin usage bar; turns amber at 80% and red at 95%. */
export function meter(used: number, of: number) {
  const pct = Math.min(100, (used / of) * 100);
  const bar = h('div.meter-bar');
  bar.style.width = `${pct}%`;
  return h('div.meter', { class: pct >= 95 ? 'bad' : pct >= 80 ? 'warn' : '', role: 'meter', 'aria-valuenow': Math.round(pct), 'aria-valuemin': 0, 'aria-valuemax': 100 }, bar);
}

/** "1.2 GB of 10 GB" with a bar, for the person's own storage. */
export function usageBar(used: number, quota: number) {
  return h('div.usage-bar',
    h('div.usage-text', h('strong', bytes(used)), h('span.muted', quota ? ` of ${bytes(quota)} used` : ' used · no limit')),
    quota ? meter(used, quota) : null);
}

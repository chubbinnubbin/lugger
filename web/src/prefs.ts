// Per-person, per-browser preferences. Only looks are stored here; data lives on the server, encrypted.

export type ThemeMode = 'system' | 'light' | 'dark';
export const PALETTES: [string, string][] = [
  ['blue', '#2563eb'], ['teal', '#0f766e'], ['violet', '#6d3fd1'], ['orange', '#b45309'],
  ['green', '#2f6f3e'], ['rose', '#b4234a'], ['graphite', '#3b4250'],
];

/** Whole-app looks. Each has light and dark variants (styles.css, [data-skin]). */
export const SKINS: [string, string, string][] = [
  ['sightline', 'Sightline', 'Calm greys, true-black dark. Matches your other apps.'],
  ['midnight', 'Midnight', 'Deep navy and soft glass, rounded and roomy.'],
  ['paper', 'Paper', 'Warm off-white, serif headings, ink-dark text.'],
  ['terminal', 'Terminal', 'Monospace everywhere, sharp corners, phosphor green.'],
  ['nord', 'Nord', 'Cool arctic blues and frost greys.'],
];

export type EditorThemeId = 'lugger' | 'monokai' | 'solarized' | 'contrast';
export const EDITOR_THEMES: [EditorThemeId, string][] = [['lugger', 'Match the look'], ['solarized', 'Solarized'], ['monokai', 'Monokai (dark)'], ['contrast', 'High contrast']];

interface Prefs {
  theme: ThemeMode;
  skin: string;
  palette: string;
  editorTheme: EditorThemeId;
  fontSize: number;
  wordWrap: boolean;
  minimap: boolean;
  noteFont: 'sans' | 'mono';
  seenRelease: string; // newest release notes this person has opened
}

const defaults: Prefs = { theme: 'system', skin: 'sightline', palette: 'blue', editorTheme: 'lugger', fontSize: 14, wordWrap: false, minimap: false, noteFont: 'sans', seenRelease: '' };

function read(): Prefs {
  const p = { ...defaults };
  try {
    p.theme = (localStorage.getItem('lugger.theme') as ThemeMode) || p.theme;
    p.palette = localStorage.getItem('lugger.palette') || p.palette;
    p.skin = localStorage.getItem('lugger.skin') || p.skin;
    Object.assign(p, JSON.parse(localStorage.getItem('lugger.prefs') || '{}'));
  } catch { /* storage blocked */ }
  return p;
}

export const prefs: Prefs = read();
const listeners = new Set<() => void>();
export const onPrefs = (fn: () => void) => { listeners.add(fn); return () => listeners.delete(fn); };

let saver: ((p: Prefs) => void) | null = null;
/** Saves preferences to the person's profile, so the look follows them to every computer. */
export const syncPrefsWith = (fn: (p: Prefs) => void) => { saver = fn; };

/** Applies preferences saved in the profile (on sign-in). */
export function loadProfilePrefs(p: Partial<Prefs> | null) {
  if (!p) return;
  for (const k of Object.keys(defaults) as (keyof Prefs)[]) {
    if (k in p && typeof p[k] === typeof defaults[k]) (prefs as any)[k] = p[k];
  }
  persist();
  applyTheme();
  listeners.forEach((f) => f());
}

// theme, palette and skin also have their own keys: theme.js reads them before first paint
function persist() {
  try {
    localStorage.setItem('lugger.theme', prefs.theme);
    localStorage.setItem('lugger.palette', prefs.palette);
    localStorage.setItem('lugger.skin', prefs.skin);
    const { theme: _t, palette: _p, skin: _s, ...rest } = prefs;
    localStorage.setItem('lugger.prefs', JSON.stringify(rest));
  } catch { /* storage blocked */ }
}

export function setPref<K extends keyof Prefs>(key: K, value: Prefs[K]) {
  prefs[key] = value;
  saver?.({ ...prefs });
  persist();
  applyTheme();
  listeners.forEach((f) => f());
}

export function applyTheme() {
  const d = document.documentElement;
  d.dataset.theme = prefs.theme;
  if (prefs.skin === 'sightline') delete d.dataset.skin;
  else d.dataset.skin = prefs.skin;
  if (prefs.palette === 'blue') delete d.dataset.palette;
  else d.dataset.palette = prefs.palette;
  // The phone's status bar and the installed app's frame match the page's background.
  const ground = getComputedStyle(d).getPropertyValue('--ground').trim();
  if (ground) for (const m of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')) { m.content = ground; m.removeAttribute('media'); }
}

// Follow the OS when set to "match system".
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { applyTheme(); listeners.forEach((f) => f()); });

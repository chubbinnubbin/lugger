// Monaco (the editor inside VS Code), its workers and Lugger's editor themes.
import * as monaco from 'monaco-editor';
import EditorWorker from 'monaco-editor/editor/editor.worker?worker';
import JsonWorker from 'monaco-editor/language/json/json.worker?worker';
import CssWorker from 'monaco-editor/language/css/css.worker?worker';
import HtmlWorker from 'monaco-editor/language/html/html.worker?worker';
import TsWorker from 'monaco-editor/language/typescript/ts.worker?worker';
import { prefs } from './prefs';

self.MonacoEnvironment = {
  getWorker(_id: string, label: string) {
    if (label === 'json') return new JsonWorker();
    if (label === 'css' || label === 'scss' || label === 'less') return new CssWorker();
    if (label === 'html' || label === 'handlebars' || label === 'razor') return new HtmlWorker();
    if (label === 'typescript' || label === 'javascript') return new TsWorker();
    return new EditorWorker();
  },
};

// Snippets are fragments, so "cannot find name" errors would be noise: check syntax, not types.
const ts = (monaco as any).typescript ?? (monaco.languages as any).typescript;
if (ts) {
  for (const d of [ts.typescriptDefaults, ts.javascriptDefaults]) {
    d.setDiagnosticsOptions({ noSemanticValidation: true, noSyntaxValidation: false });
    d.setCompilerOptions({ target: ts.ScriptTarget.ESNext, allowNonTsExtensions: true, jsx: ts.JsxEmit.Preserve, allowJs: true });
  }
}
((monaco as any).json ?? (monaco.languages as any).json)?.jsonDefaults?.setDiagnosticsOptions({ validate: true, allowComments: true, trailingCommas: 'warning' });

// ---- themes ----

const css = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

function hex(color: string): string {
  if (/^#[0-9a-f]{6}$/i.test(color)) return color;
  const c = document.createElement('canvas').getContext('2d')!;
  c.fillStyle = color;
  return c.fillStyle.startsWith('#') ? c.fillStyle : '#888888';
}


const monokai: monaco.editor.IStandaloneThemeData = {
  base: 'vs-dark', inherit: true,
  rules: [
    { token: 'comment', foreground: '88846f', fontStyle: 'italic' }, { token: 'keyword', foreground: 'f92672' },
    { token: 'string', foreground: 'e6db74' }, { token: 'number', foreground: 'ae81ff' }, { token: 'type', foreground: '66d9ef', fontStyle: 'italic' },
    { token: 'identifier', foreground: 'f8f8f2' }, { token: 'delimiter', foreground: 'f8f8f2' }, { token: 'tag', foreground: 'f92672' },
    { token: 'attribute.name', foreground: 'a6e22e' }, { token: 'variable', foreground: 'fd971f' },
  ],
  colors: { 'editor.background': '#272822', 'editor.foreground': '#f8f8f2', 'editor.lineHighlightBackground': '#3e3d32', 'editorLineNumber.foreground': '#90908a', 'editor.selectionBackground': '#49483e' },
};

const solarized = (dark: boolean): monaco.editor.IStandaloneThemeData => ({
  base: dark ? 'vs-dark' : 'vs', inherit: true,
  rules: [
    { token: 'comment', foreground: '93a1a1', fontStyle: 'italic' }, { token: 'keyword', foreground: '859900' },
    { token: 'string', foreground: '2aa198' }, { token: 'number', foreground: 'd33682' }, { token: 'type', foreground: 'b58900' },
    { token: 'tag', foreground: '268bd2' }, { token: 'attribute.name', foreground: 'b58900' }, { token: 'variable', foreground: '268bd2' },
  ],
  colors: dark
    ? { 'editor.background': '#002b36', 'editor.foreground': '#93a1a1', 'editor.lineHighlightBackground': '#073642', 'editorLineNumber.foreground': '#586e75' }
    : { 'editor.background': '#fdf6e3', 'editor.foreground': '#586e75', 'editor.lineHighlightBackground': '#eee8d5', 'editorLineNumber.foreground': '#93a1a1' },
});

export function isDark(): boolean {
  const t = document.documentElement.dataset.theme;
  return t === 'dark' || (t !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches);
}

/** (Re)applies the chosen editor theme, matched to the page's light or dark mode. */
export function applyEditorTheme() {
  const dark = isDark();
  const choice = prefs.editorTheme;
  if (choice === 'monokai') {
    monaco.editor.defineTheme('lugger-monokai', monokai);
    return monaco.editor.setTheme('lugger-monokai');
  }
  if (choice === 'solarized') {
    monaco.editor.defineTheme('lugger-solarized', solarized(dark));
    return monaco.editor.setTheme('lugger-solarized');
  }
  if (choice === 'contrast') return monaco.editor.setTheme(dark ? 'hc-black' : 'hc-light');
  const surface = hex(css('--surface')), text = hex(css('--text')), hue = hex(css('--hue'));
  monaco.editor.defineTheme('lugger', {
    base: dark ? 'vs-dark' : 'vs', inherit: true, rules: [],
    colors: {
      'editor.background': surface, 'editor.foreground': text,
      'editorCursor.foreground': hue, 'editor.lineHighlightBackground': dark ? '#ffffff0a' : '#0000000a',
      'editorLineNumber.foreground': dark ? '#6e6e73' : '#a1a1a6', 'editorLineNumber.activeForeground': text,
      'editor.selectionBackground': hue + '40', 'editorIndentGuide.background1': dark ? '#ffffff12' : '#0000000f',
      'editorWidget.background': surface, 'focusBorder': hue,
    },
  });
  monaco.editor.setTheme('lugger');
}

export { monaco };

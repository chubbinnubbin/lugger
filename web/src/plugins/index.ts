// Plugins turn text into other text: YAML → JSON, Base64, JWT decode, sort lines and so on.
// They run in the browser on decrypted text, so nothing leaves the page.
//
// Add one: create src/plugins/<name>.ts that exports `plugins: Plugin[]` (see builtin.ts), rebuild.
// Every file in this folder is picked up automatically.

export interface PluginContext {
  lang: string;        // the snippet's language (Monaco id)
  selection: boolean;  // true when running on a selection, not the whole text
}

export interface PluginResult {
  text: string;
  lang?: string;       // switch the snippet to this language (e.g. 'json' after YAML → JSON)
  newSnippet?: boolean; // open the result as a new snippet instead of replacing
  info?: string;       // show this instead of changing anything (e.g. counts)
}

export interface Plugin {
  id: string;
  name: string;
  group: string;       // menu section: Convert, Format, Encode, Lines, Case, Inspect
  description: string;
  /** Languages this applies to; omit for any text. Used to put relevant plugins first. */
  langs?: string[];
  run(text: string, ctx: PluginContext): PluginResult | string | Promise<PluginResult | string>;
}

const modules = import.meta.glob<{ plugins: Plugin[] }>('./*.ts', { eager: true });

export const allPlugins: Plugin[] = Object.entries(modules)
  .filter(([path]) => !path.endsWith('/index.ts'))
  .flatMap(([, m]) => m.plugins || []);

const KEY = 'lugger.plugins.disabled';

function disabledSet(): Set<string> {
  try { return new Set(JSON.parse(localStorage.getItem(KEY) || '[]')); } catch { return new Set(); }
}

export function isEnabled(id: string): boolean {
  return !disabledSet().has(id);
}

export function setEnabled(id: string, on: boolean) {
  const s = disabledSet();
  if (on) s.delete(id); else s.add(id);
  try { localStorage.setItem(KEY, JSON.stringify([...s])); } catch { /* storage blocked */ }
}

/** Enabled plugins, the ones made for lang first. */
export function pluginsFor(lang: string): Plugin[] {
  const on = allPlugins.filter((p) => isEnabled(p.id));
  const fit = (p: Plugin) => (p.langs ? (p.langs.includes(lang) ? 0 : 2) : 1);
  return on.sort((a, b) => fit(a) - fit(b) || a.group.localeCompare(b.group) || a.name.localeCompare(b.name));
}

export async function runPlugin(p: Plugin, text: string, ctx: PluginContext): Promise<PluginResult> {
  const r = await p.run(text, ctx);
  return typeof r === 'string' ? { text: r } : r;
}

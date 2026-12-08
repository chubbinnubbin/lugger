// Syntax checks for languages Monaco doesn't check itself.
// Monaco already reports errors for JavaScript, TypeScript, JSON, CSS, SCSS and Less.
// Here: tree-sitter (WebAssembly) for Python, Go, Bash, Rust, Java, C, C++, C#, PHP, Ruby, TOML, Lua;
// js-yaml for YAML; the browser's XML parser for XML.

export interface Problem {
  line: number;    // 1-based
  col: number;     // 1-based
  endLine: number;
  endCol: number;
  message: string;
  severity: 'error' | 'warning';
}

const GRAMMAR: Record<string, string> = {
  python: 'python', go: 'go', shell: 'bash', rust: 'rust', java: 'java', c: 'c', cpp: 'cpp',
  csharp: 'c_sharp', php: 'php', ruby: 'ruby', lua: 'lua',
};

export const checkedLanguages = new Set([...Object.keys(GRAMMAR), 'yaml', 'xml', 'javascript', 'typescript', 'json', 'css', 'scss', 'less']);

type TS = typeof import('web-tree-sitter');
let parserMod: Promise<TS> | null = null;
const languages = new Map<string, Promise<any>>();

function treeSitter(): Promise<TS> {
  parserMod ??= import('web-tree-sitter').then(async (m) => {
    const Parser = (m as any).default ?? m;
    await Parser.init({ locateFile: () => '/ts/tree-sitter.wasm' });
    return Parser;
  });
  return parserMod;
}

async function grammar(name: string) {
  const Parser: any = await treeSitter();
  if (!languages.has(name)) languages.set(name, Parser.Language.load(`/ts/${name}.wasm`));
  return languages.get(name)!;
}

const MAX_PROBLEMS = 50;

async function treeSitterProblems(text: string, lang: string): Promise<Problem[]> {
  const Parser: any = await treeSitter();
  const parser = new Parser();
  try {
    parser.setLanguage(await grammar(GRAMMAR[lang]));
    const tree = parser.parse(text);
    const out: Problem[] = [];
    const walk = (node: any) => {
      if (out.length >= MAX_PROBLEMS) return;
      if (!node.hasError() && !node.isMissing()) return;
      if (node.isMissing()) {
        const p = node.startPosition;
        out.push({ line: p.row + 1, col: p.column + 1, endLine: p.row + 1, endCol: p.column + 2, message: `Missing ${pretty(node.type)}`, severity: 'error' });
        return;
      }
      if (node.type === 'ERROR') {
        const s = node.startPosition, e = node.endPosition;
        const snippet = text.slice(node.startIndex, Math.min(node.endIndex, node.startIndex + 30)).split('\n')[0].trim();
        out.push({
          line: s.row + 1, col: s.column + 1,
          // keep multi-line errors to their first line so the squiggle points at the cause
          endLine: s.row + 1, endCol: e.row === s.row ? e.column + 1 : s.column + 1 + Math.max(1, snippet.length),
          message: snippet ? `Syntax error near "${snippet}"` : 'Syntax error', severity: 'error',
        });
        return;
      }
      for (let i = 0; i < node.childCount; i++) walk(node.child(i));
    };
    walk(tree.rootNode);
    tree.delete();
    return out;
  } finally {
    parser.delete();
  }
}

const pretty = (t: string) => (/^[a-z_]+$/.test(t) ? t.replace(/_/g, ' ') : `"${t}"`);

async function yamlProblems(text: string): Promise<Problem[]> {
  const yaml = await import('js-yaml');
  try {
    yaml.loadAll(text, () => {});
    return [];
  } catch (e: any) {
    const m = e?.mark;
    const line = (m?.line ?? 0) + 1, col = (m?.column ?? 0) + 1;
    return [{ line, col, endLine: line, endCol: col + 1, message: String(e?.reason || e?.message || 'YAML error'), severity: 'error' }];
  }
}

function xmlProblems(text: string): Problem[] {
  if (!text.trim()) return [];
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  const err = doc.querySelector('parsererror');
  if (!err) return [];
  const msg = (err.textContent || 'XML error').replace(/\s+/g, ' ').trim();
  // Chrome: "line 3 at column 5"; Firefox: "Line Number 3, Column 5"; Safari: "line 3 at column 5".
  const m = /line(?: number)?\s*(\d+)[^\d]+column\s*(\d+)/i.exec(msg);
  const line = m ? +m[1] : 1, col = m ? +m[2] : 1;
  return [{ line, col, endLine: line, endCol: col + 1, message: msg.replace(/^This page contains the following errors:\s*/i, '').replace(/Below is a rendering.*$/i, '').slice(0, 300), severity: 'error' }];
}

/** Problems for text in lang, or null when this module doesn't check that language (Monaco may). */
export async function check(text: string, lang: string): Promise<Problem[] | null> {
  if (text.length > 500_000) return null;
  if (GRAMMAR[lang]) {
    try { return await treeSitterProblems(text, lang); } catch (e) { console.warn('syntax check unavailable', e); return null; }
  }
  if (lang === 'yaml') return yamlProblems(text);
  if (lang === 'xml') return xmlProblems(text);
  return null;
}

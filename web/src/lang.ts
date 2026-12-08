// Works out a snippet's language: from the file name's extension first (like Pastefy),
// then from the content with VS Code's own language-detection model.

/** Monaco language ids offered in the picker, with display names. */
export const LANGUAGES: [string, string][] = [
  ['plaintext', 'Plain text'], ['bat', 'Batch'], ['c', 'C'], ['cpp', 'C++'], ['csharp', 'C#'], ['css', 'CSS'],
  ['dart', 'Dart'], ['dockerfile', 'Dockerfile'], ['go', 'Go'], ['graphql', 'GraphQL'], ['hcl', 'HCL / Terraform'],
  ['html', 'HTML'], ['ini', 'INI'], ['java', 'Java'], ['javascript', 'JavaScript'], ['json', 'JSON'],
  ['kotlin', 'Kotlin'], ['less', 'Less'], ['lua', 'Lua'], ['markdown', 'Markdown'], ['objective-c', 'Objective-C'],
  ['perl', 'Perl'], ['php', 'PHP'], ['powershell', 'PowerShell'], ['python', 'Python'], ['r', 'R'],
  ['ruby', 'Ruby'], ['rust', 'Rust'], ['scala', 'Scala'], ['scss', 'SCSS'], ['shell', 'Shell / Bash'],
  ['sql', 'SQL'], ['swift', 'Swift'], ['typescript', 'TypeScript'], ['vb', 'Visual Basic'], ['xml', 'XML'], ['yaml', 'YAML'],
];
const NAMES = new Map(LANGUAGES);
export const langName = (id: string) => NAMES.get(id) || id;

const EXT: Record<string, string> = {
  bat: 'bat', cmd: 'bat', c: 'c', h: 'c', cc: 'cpp', cpp: 'cpp', cxx: 'cpp', hpp: 'cpp', cs: 'csharp', css: 'css',
  dart: 'dart', dockerfile: 'dockerfile', go: 'go', graphql: 'graphql', gql: 'graphql', tf: 'hcl', hcl: 'hcl',
  html: 'html', htm: 'html', ini: 'ini', cfg: 'ini', conf: 'ini', env: 'ini', java: 'java', js: 'javascript', mjs: 'javascript',
  cjs: 'javascript', jsx: 'javascript', json: 'json', jsonc: 'json', kt: 'kotlin', kts: 'kotlin', less: 'less', lua: 'lua',
  md: 'markdown', markdown: 'markdown', m: 'objective-c', pl: 'perl', pm: 'perl', php: 'php', ps1: 'powershell',
  psm1: 'powershell', psd1: 'powershell', py: 'python', pyw: 'python', r: 'r', rb: 'ruby', rs: 'rust', scala: 'scala',
  scss: 'scss', sh: 'shell', bash: 'shell', zsh: 'shell', sql: 'sql', swift: 'swift', ts: 'typescript', tsx: 'typescript',
  mts: 'typescript', vb: 'vb', xml: 'xml', svg: 'xml', xaml: 'xml', csproj: 'xml', yaml: 'yaml', yml: 'yaml', toml: 'ini',
  txt: 'plaintext', log: 'plaintext',
};

/** Language from a file name like "deploy.yml" or "Dockerfile". '' when unknown. */
export function langFromName(name: string): string {
  const n = name.trim().toLowerCase();
  if (!n) return '';
  if (n === 'dockerfile' || n.startsWith('dockerfile.') || n === 'containerfile') return 'dockerfile';
  if (n === 'makefile') return 'shell';
  const dot = n.lastIndexOf('.');
  return dot >= 0 ? EXT[n.slice(dot + 1)] || '' : '';
}

/** A file extension for downloads. */
export function extFor(lang: string): string {
  const pref: Record<string, string> = { javascript: 'js', typescript: 'ts', python: 'py', shell: 'sh', csharp: 'cs', powershell: 'ps1', markdown: 'md', yaml: 'yaml', plaintext: 'txt', ruby: 'rb', rust: 'rs', kotlin: 'kt', perl: 'pl', 'objective-c': 'm', hcl: 'tf', dockerfile: 'Dockerfile' };
  if (pref[lang]) return pref[lang];
  const hit = Object.entries(EXT).find(([, v]) => v === lang);
  return hit ? hit[0] : 'txt';
}

// The model's ids → Monaco's.
const MODEL: Record<string, string> = {
  bat: 'bat', c: 'c', cpp: 'cpp', cs: 'csharp', css: 'css', dart: 'dart', dockerfile: 'dockerfile', go: 'go',
  html: 'html', ini: 'ini', java: 'java', js: 'javascript', json: 'json', kt: 'kotlin', lua: 'lua', md: 'markdown',
  mm: 'objective-c', php: 'php', pl: 'perl', ps1: 'powershell', py: 'python', r: 'r', rb: 'ruby', rs: 'rust',
  scala: 'scala', sh: 'shell', sql: 'sql', swift: 'swift', toml: 'ini', ts: 'typescript', vba: 'vb', xml: 'xml', yaml: 'yaml',
};

let model: Promise<import('@vscode/vscode-languagedetection').ModelOperations> | null = null;

function loadModel() {
  model ??= import('@vscode/vscode-languagedetection').then(({ ModelOperations }) => new ModelOperations({
    modelJsonLoaderFunc: async () => (await fetch('/ld/model.json')).json(),
    weightsLoaderFunc: async () => (await fetch('/ld/group1-shard1of1.bin')).arrayBuffer(),
  }));
  return model;
}

/** Quick, certain answers before asking the model. */
function sniff(text: string): string {
  const t = text.trim();
  if (!t) return 'plaintext';
  const first = t.split('\n', 1)[0];
  if (/^#!.*\b(ba|z)?sh\b/.test(first)) return 'shell';
  if (/^#!.*python/.test(first)) return 'python';
  if (/^#!.*(node|deno|bun)/.test(first)) return 'javascript';
  if (/^<\?xml/.test(t)) return 'xml';
  if (/^<\?php/.test(t)) return 'php';
  if (/^<!doctype html|^<html/i.test(t)) return 'html';
  if (/^(FROM|ARG)\s+\S+/m.test(first) && /^(RUN|COPY|CMD|ENTRYPOINT|WORKDIR)\s/m.test(t)) return 'dockerfile';
  if ((t.startsWith('{') && t.endsWith('}')) || (t.startsWith('[') && t.endsWith(']'))) {
    try { JSON.parse(t); return 'json'; } catch { /* not JSON */ }
  }
  if (/^---\s*$/m.test(first) || /^(apiVersion|kind|services|version|name|on|jobs):\s/m.test(t) && !/[;{}]\s*$/m.test(t)) {
    if (/^\s*[\w.-]+:\s/m.test(t)) return 'yaml';
  }
  if (/^(SELECT|INSERT|UPDATE|DELETE|CREATE|ALTER|WITH)\s/i.test(t) && /\b(FROM|INTO|TABLE|SET|AS)\b/i.test(t)) return 'sql';
  if (/^(Get|Set|New|Remove|Add|Invoke|Import|Export|Start|Stop)-[A-Z]\w+/m.test(t) || /\$PSVersionTable|\[CmdletBinding/.test(t)) return 'powershell';
  return '';
}

/** Strong signs of a language, used when the model isn't sure (short snippets). */
function hints(t: string): string {
  const noBraces = !/[{};]\s*$/m.test(t);
  if (noBraces && (/^\s*(async\s+)?def \w+\(.*\)\s*(->.*)?:\s*$/m.test(t) || /^(from [\w.]+ import |import [\w.]+(\s+as \w+)?\s*$)/m.test(t) || /^\s*(elif|except\b|with .+:\s*$)/m.test(t))) return 'python';
  if (/^package \w+\s*$/m.test(t) || /^func (\(\w+ \*?\w+\) )?\w+\(/m.test(t) || /:= /.test(t) && /\bfunc\b/.test(t)) return 'go';
  if (/^\s*(pub )?fn \w+/m.test(t) || /\blet mut\b/.test(t) || /^use \w+(::\w+)+;/m.test(t)) return 'rust';
  if (/^using System(\.\w+)*;/m.test(t) || /\bnamespace [\w.]+/.test(t) && /\b(public|private|internal) (static )?(class|void|async)/.test(t)) return 'csharp';
  if (/\bpublic (static )?(class|void) /.test(t) || /System\.out\.print/.test(t)) return 'java';
  if (/^#include\s*[<"]/m.test(t)) return /\bstd::|\bclass \w+|\bnamespace\b|\btemplate</.test(t) ? 'cpp' : 'c';
  if (/^<\?php/m.test(t)) return 'php';
  if (/\b(interface|type) \w+ = |: (string|number|boolean)\b|\bimport .* from ['"]/.test(t) && /[:;{}]/.test(t)) return /: (string|number|boolean)\b|\binterface \w+/.test(t) ? 'typescript' : 'javascript';
  if (/\b(const|let|var) \w+ = |=> |\bfunction\s*\w*\(|console\.log\(|document\.|require\(/.test(t)) return 'javascript';
  if (/^\s*(echo|export|if \[|for \w+ in|sudo|apt|dnf|yum|systemctl|cd|mkdir|chmod|curl|grep)\b/m.test(t) && !/[{};]\s*$/m.test(t)) return 'shell';
  if (/^\s*<\w+[\s>]/.test(t) && /<\/\w+>\s*$/.test(t)) return 'html';
  if (/^\s*[\w.-]+\s*\{[^}]*:[^}]*;/m.test(t)) return 'css';
  if (/^\s*\[[\w. -]+\]\s*$/m.test(t) && /^\s*\w+\s*=/m.test(t)) return 'ini';
  return '';
}

/** Best guess for the content. Resolves to 'plaintext' when unsure. */
export async function detect(text: string): Promise<string> {
  const quick = sniff(text);
  if (quick) return quick;
  if (text.trim().length < 20) return 'plaintext';
  try {
    const results = await (await loadModel()).runModel(text.slice(0, 20000));
    const top = results[0];
    if (top && top.confidence > 0.35 && MODEL[top.languageId]) return MODEL[top.languageId];
    const hint = hints(text);
    if (hint) return hint;
    if (top && top.confidence > 0.15 && MODEL[top.languageId]) return MODEL[top.languageId];
  } catch (e) {
    console.warn('language detection unavailable', e);
    return hints(text) || 'plaintext';
  }
  return 'plaintext';
}

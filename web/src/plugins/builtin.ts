// Lugger's built-in plugins. Each is a pure function from text to text.
import * as yaml from 'js-yaml';
import type { Plugin } from './index';

const lines = (t: string) => t.split(/\r?\n/);
const keepEOL = (src: string, out: string) => (src.endsWith('\n') && !out.endsWith('\n') ? out + '\n' : out);

function parseJSON(t: string): unknown {
  try {
    return JSON.parse(t);
  } catch (e) {
    throw new Error(`Not valid JSON: ${(e as Error).message}`);
  }
}

function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === 'object') {
    return Object.fromEntries(Object.keys(v as object).sort().map((k) => [k, sortKeys((v as Record<string, unknown>)[k])]));
  }
  return v;
}

// RFC 4180 CSV.
function parseCSV(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], field = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') q = false;
      else field += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += c;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.length > 1 || r[0] !== '');
}

const csvCell = (v: unknown) => {
  const s = v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

function b64urlDecode(s: string): string {
  const b = atob(s.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(s.length / 4) * 4, '='));
  return new TextDecoder().decode(Uint8Array.from(b, (c) => c.charCodeAt(0)));
}

const utf8ToB64 = (s: string) => {
  const u = new TextEncoder().encode(s);
  let bin = '';
  for (const b of u) bin += String.fromCharCode(b);
  return btoa(bin);
};

async function hash(algo: string, text: string): Promise<string> {
  const d = await crypto.subtle.digest(algo, new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function words(s: string): string[] {
  return s.replace(/([a-z0-9])([A-Z])/g, '$1 $2').split(/[^A-Za-z0-9]+/).filter(Boolean);
}

function prettyXML(xml: string): string {
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  if (doc.querySelector('parsererror')) throw new Error('Not valid XML');
  const out: string[] = [];
  const walk = (n: Node, depth: number) => {
    const pad = '  '.repeat(depth);
    if (n.nodeType === Node.ELEMENT_NODE) {
      const el = n as Element;
      const attrs = [...el.attributes].map((a) => ` ${a.name}="${a.value.replace(/"/g, '&quot;')}"`).join('');
      const kids = [...el.childNodes].filter((c) => !(c.nodeType === Node.TEXT_NODE && !c.textContent!.trim()));
      if (!kids.length) out.push(`${pad}<${el.tagName}${attrs}/>`);
      else if (kids.length === 1 && kids[0].nodeType === Node.TEXT_NODE) out.push(`${pad}<${el.tagName}${attrs}>${escapeXML(kids[0].textContent!.trim())}</${el.tagName}>`);
      else {
        out.push(`${pad}<${el.tagName}${attrs}>`);
        kids.forEach((k) => walk(k, depth + 1));
        out.push(`${pad}</${el.tagName}>`);
      }
    } else if (n.nodeType === Node.TEXT_NODE) out.push(pad + escapeXML(n.textContent!.trim()));
    else if (n.nodeType === Node.COMMENT_NODE) out.push(`${pad}<!--${n.textContent}-->`);
    else if (n.nodeType === Node.CDATA_SECTION_NODE) out.push(`${pad}<![CDATA[${n.textContent}]]>`);
  };
  const decl = /^\s*(<\?xml[^>]*\?>)/.exec(xml)?.[1];
  if (decl) out.push(decl);
  doc.childNodes.forEach((c) => walk(c, 0));
  return out.join('\n') + '\n';
}
const escapeXML = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export const plugins: Plugin[] = [
  // ---- Convert ----
  {
    id: 'yaml-to-json', name: 'YAML → JSON', group: 'Convert', langs: ['yaml'],
    description: 'Parse YAML (several documents become an array) and write it as formatted JSON.',
    run: (t) => {
      const docs: unknown[] = [];
      yaml.loadAll(t, (d) => docs.push(d));
      return { text: JSON.stringify(docs.length === 1 ? docs[0] : docs, null, 2) + '\n', lang: 'json' };
    },
  },
  {
    id: 'json-to-yaml', name: 'JSON → YAML', group: 'Convert', langs: ['json'],
    description: 'Write JSON as YAML.',
    run: (t) => ({ text: yaml.dump(parseJSON(t), { lineWidth: 120, noRefs: true }), lang: 'yaml' }),
  },
  {
    id: 'csv-to-json', name: 'CSV → JSON', group: 'Convert', langs: ['plaintext'],
    description: 'First row is the header; each other row becomes an object.',
    run: (t) => {
      const [head, ...rows] = parseCSV(t);
      if (!head) throw new Error('No rows found');
      return { text: JSON.stringify(rows.map((r) => Object.fromEntries(head.map((k, i) => [k, r[i] ?? '']))), null, 2) + '\n', lang: 'json' };
    },
  },
  {
    id: 'json-to-csv', name: 'JSON → CSV', group: 'Convert', langs: ['json'],
    description: 'An array of objects becomes CSV with a header row.',
    run: (t) => {
      const data = parseJSON(t);
      const arr = Array.isArray(data) ? data : [data];
      const cols = [...new Set(arr.flatMap((o) => (o && typeof o === 'object' ? Object.keys(o) : ['value'])))];
      const rows = arr.map((o) => cols.map((c) => csvCell(o && typeof o === 'object' ? (o as Record<string, unknown>)[c] : o)).join(','));
      return { text: [cols.map(csvCell).join(','), ...rows].join('\n') + '\n', lang: 'plaintext' };
    },
  },
  {
    id: 'epoch-to-iso', name: 'Timestamps → dates', group: 'Convert',
    description: 'Unix timestamps (seconds or milliseconds) become ISO 8601 dates in UTC.',
    run: (t) => t.replace(/\b(\d{10}|\d{13})\b/g, (m) => new Date(m.length === 13 ? +m : +m * 1000).toISOString()),
  },
  {
    id: 'iso-to-epoch', name: 'Dates → timestamps', group: 'Convert',
    description: 'ISO 8601 dates become Unix timestamps (seconds).',
    run: (t) => t.replace(/\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?/g, (m) => {
      const ms = Date.parse(m);
      return Number.isNaN(ms) ? m : String(Math.floor(ms / 1000));
    }),
  },

  // ---- Format ----
  {
    id: 'json-format', name: 'Format JSON', group: 'Format', langs: ['json'],
    description: 'Pretty-print with two-space indents.',
    run: (t) => ({ text: JSON.stringify(parseJSON(t), null, 2) + '\n', lang: 'json' }),
  },
  {
    id: 'json-minify', name: 'Minify JSON', group: 'Format', langs: ['json'],
    description: 'Remove all whitespace.',
    run: (t) => ({ text: JSON.stringify(parseJSON(t)), lang: 'json' }),
  },
  {
    id: 'json-sort', name: 'Sort JSON keys', group: 'Format', langs: ['json'],
    description: 'Sort object keys alphabetically, all the way down.',
    run: (t) => ({ text: JSON.stringify(sortKeys(parseJSON(t)), null, 2) + '\n', lang: 'json' }),
  },
  {
    id: 'xml-format', name: 'Format XML', group: 'Format', langs: ['xml', 'html'],
    description: 'Indent XML two spaces per level.',
    run: (t) => ({ text: prettyXML(t), lang: 'xml' }),
  },
  {
    id: 'yaml-format', name: 'Format YAML', group: 'Format', langs: ['yaml'],
    description: 'Re-write YAML with consistent indents (comments are dropped).',
    run: (t) => {
      const docs: unknown[] = [];
      yaml.loadAll(t, (d) => docs.push(d));
      return docs.map((d) => yaml.dump(d, { lineWidth: 120, noRefs: true })).join('---\n');
    },
  },

  // ---- Encode ----
  { id: 'b64-encode', name: 'Base64 encode', group: 'Encode', description: 'UTF-8 text to Base64.', run: (t) => utf8ToB64(t) },
  {
    id: 'b64-decode', name: 'Base64 decode', group: 'Encode', description: 'Base64 (or Base64URL) to UTF-8 text.',
    run: (t) => {
      try { return b64urlDecode(t.trim().replace(/\s+/g, '')); } catch { throw new Error('Not valid Base64'); }
    },
  },
  { id: 'url-encode', name: 'URL encode', group: 'Encode', description: 'Percent-encode for a URL component.', run: (t) => encodeURIComponent(t) },
  {
    id: 'url-decode', name: 'URL decode', group: 'Encode', description: 'Decode percent-encoding (+ becomes a space).',
    run: (t) => { try { return decodeURIComponent(t.replace(/\+/g, ' ')); } catch { throw new Error('Not valid URL encoding'); } },
  },
  {
    id: 'html-escape', name: 'HTML escape', group: 'Encode', description: 'Escape & < > " \' as entities.',
    run: (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;'),
  },
  {
    id: 'html-unescape', name: 'HTML unescape', group: 'Encode', description: 'Turn entities back into characters.',
    run: (t) => new DOMParser().parseFromString(`<!doctype html><body><textarea>${t.replace(/</g, '&lt;')}</textarea>`, 'text/html').querySelector('textarea')!.value,
  },
  {
    id: 'jwt-decode', name: 'Decode JWT', group: 'Inspect',
    description: 'Show a JSON Web Token\'s header and payload (the signature is not checked).',
    run: (t) => {
      const tok = t.trim().replace(/^Bearer\s+/i, '');
      const parts = tok.split('.');
      if (parts.length < 2) throw new Error('Not a JWT');
      const header = JSON.parse(b64urlDecode(parts[0]));
      const payload = JSON.parse(b64urlDecode(parts[1]));
      for (const k of ['exp', 'iat', 'nbf', 'auth_time']) {
        if (typeof payload[k] === 'number') payload[`${k}_utc`] = new Date(payload[k] * 1000).toISOString();
      }
      return { text: JSON.stringify({ header, payload }, null, 2) + '\n', lang: 'json', newSnippet: true };
    },
  },

  // ---- Inspect ----
  {
    id: 'sha256', name: 'SHA-256 hash', group: 'Inspect', description: 'Hex SHA-256 of the UTF-8 text.',
    run: async (t) => ({ text: t, info: await hash('SHA-256', t) }),
  },
  { id: 'sha1', name: 'SHA-1 hash', group: 'Inspect', description: 'Hex SHA-1 of the UTF-8 text (for checksums, not security).', run: async (t) => ({ text: t, info: await hash('SHA-1', t) }) },
  {
    id: 'count', name: 'Count', group: 'Inspect', description: 'Characters, words and lines.',
    run: (t) => ({ text: t, info: `${t.length.toLocaleString()} characters · ${(t.match(/\S+/g) || []).length.toLocaleString()} words · ${lines(t).length.toLocaleString()} lines` }),
  },

  // ---- Lines ----
  { id: 'sort-lines', name: 'Sort lines', group: 'Lines', description: 'A to Z, numbers in order.', run: (t) => keepEOL(t, lines(t.replace(/\n$/, '')).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).join('\n')) },
  { id: 'unique-lines', name: 'Remove duplicate lines', group: 'Lines', description: 'Keep the first of each line.', run: (t) => keepEOL(t, [...new Set(lines(t.replace(/\n$/, '')))].join('\n')) },
  { id: 'reverse-lines', name: 'Reverse lines', group: 'Lines', description: 'Last line first.', run: (t) => keepEOL(t, lines(t.replace(/\n$/, '')).reverse().join('\n')) },
  { id: 'trim-lines', name: 'Trim trailing spaces', group: 'Lines', description: 'Remove spaces and tabs at line ends.', run: (t) => t.replace(/[ \t]+$/gm, '') },
  { id: 'remove-blank', name: 'Remove blank lines', group: 'Lines', description: 'Drop empty and whitespace-only lines.', run: (t) => keepEOL(t, lines(t).filter((l) => l.trim()).join('\n')) },

  // ---- Case ----
  { id: 'upper', name: 'UPPER CASE', group: 'Case', description: 'All capitals.', run: (t) => t.toUpperCase() },
  { id: 'lower', name: 'lower case', group: 'Case', description: 'No capitals.', run: (t) => t.toLowerCase() },
  { id: 'title', name: 'Title Case', group: 'Case', description: 'Capitalise each word.', run: (t) => t.toLowerCase().replace(/\b\p{L}/gu, (c) => c.toUpperCase()) },
  { id: 'camel', name: 'camelCase', group: 'Case', description: 'Each line to camelCase.', run: (t) => lines(t).map((l) => words(l).map((w, i) => (i ? w[0].toUpperCase() + w.slice(1).toLowerCase() : w.toLowerCase())).join('')).join('\n') },
  { id: 'snake', name: 'snake_case', group: 'Case', description: 'Each line to snake_case.', run: (t) => lines(t).map((l) => words(l).map((w) => w.toLowerCase()).join('_')).join('\n') },
  { id: 'kebab', name: 'kebab-case', group: 'Case', description: 'Each line to kebab-case.', run: (t) => lines(t).map((l) => words(l).map((w) => w.toLowerCase()).join('-')).join('\n') },
];

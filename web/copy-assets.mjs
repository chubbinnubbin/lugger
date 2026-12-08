// Copies the language-detection model and the tree-sitter grammars into public/ before a build.
// They load on demand from /ld/ and /ts/, so the first paint never waits for them.
import { mkdirSync, copyFileSync, rmSync } from 'node:fs';

const grammars = ['python', 'go', 'bash', 'rust', 'java', 'c', 'cpp', 'c_sharp', 'php', 'ruby', 'toml', 'lua'];
rmSync('public/ld', { recursive: true, force: true });
rmSync('public/ts', { recursive: true, force: true });
mkdirSync('public/ld', { recursive: true });
mkdirSync('public/ts', { recursive: true });
for (const f of ['model.json', 'group1-shard1of1.bin']) copyFileSync(`node_modules/@vscode/vscode-languagedetection/model/${f}`, `public/ld/${f}`);
copyFileSync('node_modules/web-tree-sitter/tree-sitter.wasm', 'public/ts/tree-sitter.wasm');
for (const g of grammars) copyFileSync(`node_modules/tree-sitter-wasms/out/tree-sitter-${g}.wasm`, `public/ts/${g}.wasm`);
console.log(`copied model and ${grammars.length} grammars`);

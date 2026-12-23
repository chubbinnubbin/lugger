// Search everything (Ctrl/⌘+K), file previews, ZIP downloads and Markdown task lists.
// usage: node features.mjs <chromium|firefox|webkit> [--shots dir]
import { chromium, firefox, webkit } from 'playwright';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const args = process.argv.slice(2);
const engineName = args[0] || 'chromium';
const shots = args.includes('--shots') ? args[args.indexOf('--shots') + 1] : '';
const engine = { chromium, firefox, webkit }[engineName];
const user = `feat-${engineName}-${Date.now()}`;
const BASE = 'http://127.0.0.1:8099';
const PASS = 'correct horse battery staple';
const out = `out/${user}`;
mkdirSync(out, { recursive: true });
if (shots) mkdirSync(shots, { recursive: true });
const problems = [];
const ok = (cond, msg) => { if (!cond) { problems.push(msg); console.log('  FAIL', msg); } else console.log('  ok  ', msg); };
const mod = engineName === 'webkit' ? 'Meta' : 'Control';
const sha = (b) => createHash('sha256').update(b).digest('hex');

const browser = await engine.launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, extraHTTPHeaders: { 'X-authentik-username': user, 'X-authentik-name': 'Ada Lovelace' }, acceptDownloads: true });
if (engineName === 'chromium') await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: BASE });
const p = await ctx.newPage();
p.on('console', (m) => { if (m.type() === 'error' && !/status of 403|interactive-widget/.test(m.text())) problems.push(`console: ${m.text()}`); });
p.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
const shot = async (name) => { if (shots) await p.screenshot({ path: `${shots}/${name}.png` }); };

await p.goto(BASE);
await p.getByRole('heading', { name: 'Set up Lugger' }).waitFor();
await p.getByPlaceholder('Passphrase').fill(PASS);
await p.getByPlaceholder('Type it again').fill(PASS);
await p.getByRole('button', { name: 'Create my vault' }).click();
await p.getByLabel(/I saved it/).check({ timeout: 20000 });
await p.getByRole('button', { name: 'Open Lugger' }).click();
await p.locator('.bento').waitFor();

// ---- what's new ----
const pill = p.locator('.new-pill');
await pill.waitFor();
ok(/New in v\d+\.\d+\.\d+/.test(await pill.textContent()), `header says what's new (${await pill.textContent()})`);
ok(await p.locator('.whatsnew-link .new-badge').isVisible(), 'sidebar What’s new has a New badge');
await shot('whatsnew-pill');
await pill.click();
await p.locator('.release.latest').waitFor();
ok(await p.locator('.release').count() >= 9, `release notes list every version (${await p.locator('.release').count()})`);
await shot('whatsnew');
await p.locator('.releases-find input').fill('folders');
ok(await p.locator('.release:not([hidden])').count() < await p.locator('.release').count(), 'find narrows the versions');
await p.locator('.releases-find input').fill('v0.4');
ok(await p.locator('.release:not([hidden])').count() === 1 && await p.locator('.release:not([hidden]) h2').textContent().then((t) => t.startsWith('v0.4.0')), 'find by version number');
ok(await pill.isHidden() && await p.locator('.whatsnew-link .new-badge').isHidden(), 'opening it clears New');
await p.waitForTimeout(1200); // the profile save is debounced
await p.reload();
await p.locator('.search-btn').waitFor();
await p.waitForTimeout(500);
ok(await pill.isHidden(), 'New stays gone after a reload (kept in the profile)');

// ---- some things to find ----
await p.goto(`${BASE}/#clip`);
for (const t of ['ssh deploy@10.10.5.3 -p 2222', 'The wifi password is in the blue folder']) {
  await p.locator('.composer-input').fill(t);
  await p.keyboard.press(`${mod}+Enter`);
}
await p.locator('.clip').nth(1).waitFor();

const snippets = [
  ['deploy.yml', 'services:\n  web:\n    image: ghcr.io/example/web:1.4\n    ports: ["8080:80"]\n'],
  ['retry.go', 'package main\n\nfunc retry(n int, fn func() error) (err error) {\n\tfor i := 0; i < n; i++ {\n\t\tif err = fn(); err == nil {\n\t\t\treturn nil\n\t\t}\n\t}\n\treturn err\n}\n'],
];
for (const [name, text] of snippets) {
  await p.locator('.qp-name').fill(name);
  await p.locator('.qp-text').fill(text);
  await p.locator('.quick-paste button[type=submit]').click();
  await p.waitForFunction((n) => [...document.querySelectorAll('.doc-item .doc-title')].some((e) => e.textContent.includes(n)), name);
}

// A note with a task list (typed into Notes so it saves through the normal path).
await p.goto(`${BASE}/#note`);
await p.locator('.note-text').waitFor();
await p.locator('.note-text').fill('Trip to Lisbon\n\nPacking:\n- [ ] passport\n- [x] charger\n- [ ] the zebra adapter\n\n```\n- [ ] not a task, inside code\n```\n');
await p.waitForFunction(() => document.querySelector('.save-state')?.dataset.state === 'saved', null, { timeout: 15000 });

// Files in folders.
await p.goto(`${BASE}/#file`);
writeFileSync(`${out}/readme.md`, '# Release notes\n\n- [x] ZIP downloads\n- [ ] video previews\n\n**Bold** text and `code`.\n');
writeFileSync(`${out}/config.json`, JSON.stringify({ name: 'lugger', port: 8080, zebra: true }, null, 2));
const pngBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAEAAAAAgCAIAAAAt/+nTAAAAP0lEQVR4nO3PQQ0AIBDAsIF/z4cKHkuroMvMjp+dzxoGrAZEDYgaEDUgakDUgKgBUQOiBkQNiBoQNSBqQNSAqAFRA+gC7wEBPmPBtAAAAABJRU5ErkJggg==', 'base64');
writeFileSync(`${out}/photo.png`, pngBytes);
const blob = Buffer.alloc(5 * 1024 * 1024 + 123);
for (let i = 0; i < blob.length; i++) blob[i] = (i * 2654435761) >>> 24;
writeFileSync(`${out}/data.bin`, blob);
await p.getByRole('button', { name: 'New folder' }).click();
await p.getByLabel('Folder name').fill('Projects');
await p.getByRole('button', { name: 'Create' }).click();
await p.locator('tr.folder-row', { hasText: 'Projects' }).waitFor();
await p.locator('.dropzone input[type=file]').setInputFiles([`${out}/readme.md`, `${out}/photo.png`]);
await p.locator('tr', { hasText: 'photo.png' }).waitFor({ timeout: 20000 });
await p.locator('tr', { hasText: 'readme.md' }).waitFor({ timeout: 20000 });
await p.locator('tr.folder-row button.file-name', { hasText: 'Projects' }).click();
await p.getByRole('button', { name: 'New folder' }).click();
await p.getByLabel('Folder name').fill('Lugger');
await p.getByRole('button', { name: 'Create' }).click();
await p.locator('tr.folder-row', { hasText: 'Lugger' }).waitFor();
await p.locator('tr.folder-row button.file-name', { hasText: 'Lugger' }).click();
await p.locator('.dropzone input[type=file]').setInputFiles([`${out}/config.json`, `${out}/data.bin`]);
await p.locator('tr', { hasText: 'data.bin' }).waitFor({ timeout: 30000 });
await p.locator('tr', { hasText: 'config.json' }).waitFor({ timeout: 30000 });
await p.waitForFunction(() => !document.querySelector('.upload-row'), null, { timeout: 30000 });

// ---- search everything ----
await p.goto(`${BASE}/#home`);
await p.locator('.bento').waitFor();
await p.locator('.search-btn').waitFor();
await p.keyboard.press(`${mod}+k`);
const pal = p.locator('dialog.palette');
await pal.waitFor();
ok(await pal.locator('.palette-group', { hasText: 'Recent' }).isVisible(), 'palette opens with recent items');
await p.keyboard.type('zebra');
// "zebra" is only inside a note body, a JSON file name? no: inside config.json (not indexed) and the note text.
await pal.locator('.palette-row', { hasText: 'Trip to Lisbon' }).waitFor({ timeout: 15000 });
ok(await pal.locator('.palette-row', { hasText: 'Trip to Lisbon' }).locator('mark').count() > 0, 'finds a note by a word inside it, and marks it');
await shot('search-inside');
await p.keyboard.press('Escape');
await pal.waitFor({ state: 'detached' });

await p.keyboard.press(`${mod}+k`);
await p.keyboard.type('retry');
await pal.locator('.palette-row[aria-selected=true]', { hasText: 'retry.go' }).waitFor();
ok(true, 'snippet title ranks first');
await p.keyboard.press('Enter');
await p.waitForFunction(() => location.hash === '#code');
await p.waitForFunction(() => document.querySelector('.name-input')?.value === 'retry.go', null, { timeout: 10000 });
ok(true, 'Enter opens the snippet in Code');

// Ctrl/⌘+P works inside the code editor too.
await p.locator('.monaco-editor .view-lines').click();
await p.keyboard.press(`${mod}+p`);
await pal.waitFor();
await p.keyboard.type('deploy.yml');
await p.keyboard.press('Enter');
await p.waitForFunction(() => document.querySelector('.name-input')?.value === 'deploy.yml', null, { timeout: 10000 });
ok(true, `${mod}+P from inside the editor switches snippet`);

// Focus is back in the editor, where Ctrl/⌘+K is Monaco's chord key: Ctrl/⌘+P searches.
await p.keyboard.press(`${mod}+p`);
await pal.waitFor();
await p.keyboard.type('lugger');
await pal.locator('.palette-row', { hasText: 'Lugger' }).filter({ hasText: 'Folder' }).first().waitFor();
await shot('search');
await pal.locator('.palette-row', { hasText: 'Folder' }).filter({ hasText: 'Files / Projects / Lugger' }).click();
await p.waitForFunction(() => location.hash === '#file');
await p.locator('.crumb[aria-current=location]', { hasText: 'Lugger' }).waitFor();
ok(await p.locator('tr', { hasText: 'data.bin' }).isVisible(), 'a folder opens from search, nested two deep');

if (engineName === 'chromium') {
  await p.keyboard.press(`${mod}+k`);
  await p.keyboard.type('ssh deploy');
  await pal.locator('.palette-row[aria-selected=true]', { hasText: 'ssh deploy' }).waitFor();
  await p.keyboard.press('Enter');
  await p.locator('.toast', { hasText: 'Copied' }).waitFor();
  ok((await p.evaluate(() => navigator.clipboard.readText())) === 'ssh deploy@10.10.5.3 -p 2222', 'Enter on a clip copies it');
}

await p.keyboard.press(`${mod}+k`);
await p.keyboard.type('new note');
await pal.locator('.palette-row[aria-selected=true]', { hasText: 'New note' }).waitFor();
await p.keyboard.press('Enter');
await p.waitForFunction(() => location.hash === '#note' && document.querySelector('.note-text')?.value === '');
ok(true, 'commands run from search (New note)');

await p.locator('body').click({ position: { x: 700, y: 30 } });
await p.keyboard.press('Shift+?');
await p.locator('dialog', { hasText: 'Keyboard shortcuts' }).waitFor();
ok(true, '? shows the keyboard shortcuts');
await shot('shortcuts');
await p.keyboard.press('Escape');

// ---- previews ----
await p.goto(`${BASE}/#file`);
await p.locator('.crumb[aria-current=location]').waitFor();
await p.locator('tr', { hasText: 'readme.md' }).getByRole('button', { name: 'readme.md' }).click();
const pv = p.locator('dialog.preview');
await pv.locator('.preview-prose h1', { hasText: 'Release notes' }).waitFor({ timeout: 15000 });
ok(await pv.locator('.preview-prose input[type=checkbox]:checked').count() === 1, 'Markdown file previews rendered, task boxes shown');
await shot('preview-markdown');
await pv.getByRole('button', { name: 'Source' }).click();
ok((await pv.locator('.preview-text').textContent()).startsWith('# Release notes'), 'Source shows the raw text');
await p.keyboard.press('ArrowRight');
await pv.locator('.preview-title', { hasText: 'photo.png' }).waitFor();
await pv.locator('img.preview-img').waitFor();
ok(await pv.locator('img.preview-img').evaluate((i) => i.complete && i.naturalWidth === 64), '→ goes to the next file, a picture, decoded');
await shot('preview-image');
await p.keyboard.press('Escape');
await pv.waitFor({ state: 'detached' });

await p.locator('tr.folder-row button.file-name', { hasText: 'Projects' }).click();
await p.locator('tr.folder-row button.file-name', { hasText: 'Lugger' }).click();
await p.locator('tr', { hasText: 'config.json' }).getByRole('button', { name: 'config.json' }).click();
await pv.locator('.preview-text').waitFor({ timeout: 15000 });
ok((await pv.locator('.preview-text').textContent()).includes('"zebra": true'), 'JSON previews as text');
await shot('preview-text');
await p.keyboard.press('ArrowRight');
await pv.locator('.preview-title', { hasText: 'data.bin' }).waitFor();
await pv.locator('.preview-empty').waitFor();
ok(await pv.locator('.preview-empty').textContent().then((t) => t.includes('no preview')), 'binary file says there is no preview');
await p.keyboard.press('Escape');

// ---- ZIP downloads ----
const expectZip = (file, want) => {
  const list = execFileSync('unzip', ['-Z1', file]).toString().trim().split('\n').sort();
  ok(JSON.stringify(list) === JSON.stringify([...want].sort()), `ZIP lists ${want.length} entries (${list.join(', ')})`);
  execFileSync('unzip', ['-tq', file]);
  ok(true, 'ZIP passes unzip -t');
};
// 1. The in-memory path (Firefox, Safari; Chromium without the picker).
await p.evaluate(() => { window.__picker = window.showSaveFilePicker; delete window.showSaveFilePicker; window.showSaveFilePicker = undefined; });
await p.locator('.crumb', { hasText: 'Files' }).click();
const projects = p.locator('tr.folder-row', { hasText: 'Projects' });
await projects.getByRole('button', { name: 'Folder actions' }).click();

const [dl] = await Promise.all([p.waitForEvent('download', { timeout: 60000 }), p.getByRole('menuitem', { name: 'Download as ZIP' }).click()]);
ok(dl.suggestedFilename() === 'Projects.zip', 'folder ZIP named after the folder');
await dl.saveAs(`${out}/Projects.zip`);
expectZip(`${out}/Projects.zip`, ['Projects/', 'Projects/Lugger/', 'Projects/Lugger/config.json', 'Projects/Lugger/data.bin']);
const unzipped = execFileSync('unzip', ['-p', `${out}/Projects.zip`, 'Projects/Lugger/data.bin'], { maxBuffer: 64 << 20 });
ok(sha(unzipped) === sha(blob), 'file inside the ZIP is byte for byte the original (5 MiB, two chunks)');

// 2. Select a folder and two files: one ZIP for everything.
await p.getByLabel('Select all').check();
await p.locator('.sel-bar').waitFor();
ok((await p.locator('.sel-bar').getByRole('button', { name: 'Download' }).textContent()).includes('ZIP'), 'selection with a folder offers Download ZIP');
await shot('files-selection');
const [dl2] = await Promise.all([p.waitForEvent('download', { timeout: 60000 }), p.locator('.sel-bar').getByRole('button', { name: 'Download' }).click()]);
await dl2.saveAs(`${out}/sel.zip`);
expectZip(`${out}/sel.zip`, ['Projects/', 'Projects/Lugger/', 'Projects/Lugger/config.json', 'Projects/Lugger/data.bin', 'photo.png', 'readme.md']);
await p.keyboard.press('Escape');

// 3. Chromium's save picker: streamed to disk through a FileSystemWritableFileStream (stubbed here).
if (engineName === 'chromium') {
  await p.evaluate(() => {
    window.__written = [];
    window.showSaveFilePicker = async () => ({
      createWritable: async () => ({
        write: async (b) => { window.__written.push(new Uint8Array(b.buffer ? b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) : b)); },
        close: async () => { window.__closed = true; },
        abort: async () => {},
      }),
    });
  });
  await projects.getByRole('button', { name: 'Folder actions' }).click();
  await p.getByRole('menuitem', { name: 'Download as ZIP' }).click();
  await p.waitForFunction(() => window.__closed === true, null, { timeout: 60000 });
  const b64 = await p.evaluate(async () => {
    const blob = new Blob(window.__written);
    const u = new Uint8Array(await blob.arrayBuffer());
    let s = '';
    for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
    return btoa(s);
  });
  writeFileSync(`${out}/streamed.zip`, Buffer.from(b64, 'base64'));
  expectZip(`${out}/streamed.zip`, ['Projects/', 'Projects/Lugger/', 'Projects/Lugger/config.json', 'Projects/Lugger/data.bin']);
  const streamed = execFileSync('unzip', ['-p', `${out}/streamed.zip`, 'Projects/Lugger/data.bin'], { maxBuffer: 64 << 20 });
  ok(sha(streamed) === sha(blob), 'streamed ZIP holds the same bytes');
}

// ---- Markdown task boxes tick the note's text ----
await p.goto(`${BASE}/#note`);
await p.locator('.doc-item', { hasText: 'Trip to Lisbon' }).click();
await p.getByRole('tab', { name: 'Preview' }).click();
const boxes = p.locator('.note-preview input[type=checkbox]');
ok(await boxes.count() === 3, 'three task boxes (the one in a code block is left alone)');
await boxes.nth(2).check();
await p.waitForFunction(() => document.querySelector('.save-state')?.dataset.state === 'saved', null, { timeout: 15000 });
await shot('note-tasks');
await p.getByRole('tab', { name: 'Write' }).click();
const text = await p.locator('.note-text').inputValue();
ok(text.includes('- [x] the zebra adapter') && text.includes('- [ ] not a task, inside code') && text.includes('- [ ] passport'), 'ticking a box in Preview ticks it in the text, and saves');

if (shots) {
  await p.emulateMedia({ colorScheme: 'dark' });
  await p.goto(`${BASE}/#file`);
  await p.locator('.dropzone').waitFor();
  await p.keyboard.press(`${mod}+k`);
  await p.keyboard.type('pro');
  await p.locator('dialog.palette .palette-row').nth(2).waitFor();
  await p.waitForTimeout(300);
  await shot('search-dark');
  await p.keyboard.press('Escape');
}

// ---- lock forgets the decrypted search text ----
await p.locator('[aria-label="Lock Lugger on this computer"]').click();
await p.getByRole('button', { name: 'Unlock' }).waitFor();
ok(!(await p.locator('dialog.palette').count()), 'locking closes everything');

await browser.close();
if (problems.length) {
  console.log(`\n${engineName}: ${problems.length} problem(s)`);
  for (const x of problems) console.log(' -', x);
  process.exit(1);
}
console.log(`\n${engineName}: all good`);

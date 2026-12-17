// End-to-end check of Lugger in Chromium (Edge), Firefox and WebKit (Safari).
// usage: node e2e.mjs <chromium|firefox|webkit> <user>
import { chromium, firefox, webkit } from 'playwright';
import { createHash, randomBytes } from 'node:crypto';
import { writeFileSync, readFileSync, mkdirSync } from 'node:fs';

const [engineName = 'chromium', user = `e2e-${engineName}-${Date.now()}`] = process.argv.slice(2);
const engine = { chromium, firefox, webkit }[engineName];
const BASE = 'http://127.0.0.1:8099';
const PASS = 'correct horse battery staple';
const out = `out/${engineName}`;
mkdirSync(out, { recursive: true });
const problems = [];
const ok = (cond, msg) => { if (!cond) { problems.push(msg); console.log('  FAIL', msg); } else console.log('  ok  ', msg); };

const browser = await engine.launch();
async function computer(name) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, extraHTTPHeaders: { 'X-authentik-username': user }, acceptDownloads: true });
  if (engineName === 'chromium') await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: BASE });
  const page = await ctx.newPage();
  page.on('console', (m) => { if (m.type() === 'error' && !/status of 403|interactive-widget/.test(m.text())) problems.push(`[${name}] console: ${m.text()}`); });
  page.on('pageerror', (e) => problems.push(`[${name}] pageerror: ${e.message}`));
  return { ctx, page };
}

const A = await computer('A');
const p = A.page;
await p.goto(BASE);
await p.getByRole('heading', { name: 'Set up Lugger' }).waitFor();
await p.getByPlaceholder('Passphrase').fill(PASS);
await p.getByPlaceholder('Type it again').fill(PASS);
await p.getByRole('button', { name: 'Create my vault' }).click();
await p.getByRole('heading', { name: 'Save your recovery key' }).waitFor({ timeout: 20000 });
const recovery = await p.locator('.recovery').textContent();
ok(/^[A-Z2-7]{4}(-[A-Z2-7]{1,4})+$/.test(recovery), 'recovery key shown');
await p.getByLabel(/I saved it/).check();
await p.getByRole('button', { name: 'Open Lugger' }).click();
await p.locator('.bento').waitFor();
ok(true, 'vault created, home shown');

// ---- clipboard: text ----
await p.goto(`${BASE}/#clip`);
await p.locator('.composer-input').fill('kubectl get pods -A --field-selector=status.phase!=Running');
await p.keyboard.press(engineName === 'webkit' ? 'Meta+Enter' : 'Control+Enter');
await p.locator('.clip .clip-text').first().waitFor();
ok((await p.locator('.clip .clip-text').first().textContent()).includes('kubectl'), 'text clip sent');

// ---- clipboard: image via the picker ----
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAEAAAAAgCAIAAAAt/+nTAAAAP0lEQVR4nO3PQQ0AIBDAsIF/z4cKHkuroMvMjp+dzxoGrAZEDYgaEDUgakDUgKgBUQOiBkQNiBoQNSBqQNSAqAFRA+gC7wEBPmPBtAAAAABJRU5ErkJggg==', 'base64');
writeFileSync('shot.png', png);
await p.locator('.composer input[type=file]').setInputFiles('shot.png');
await p.locator('.clip img.clip-img').first().waitFor({ timeout: 15000 });
ok(true, 'image clip sent and decrypted');

// ---- second computer sees it live ----
const B = await computer('B');
const q = B.page;
await q.goto(`${BASE}/#clip`);
await q.getByPlaceholder('Passphrase').fill(PASS);
await q.getByRole('button', { name: 'Unlock' }).click();
await q.locator('.clip').first().waitFor({ timeout: 20000 });
ok(await q.locator('.clip').count() === 2, 'second computer unlocks and sees both clips');
await p.locator('.composer-input').fill('sent live from A');
await p.getByRole('button', { name: 'Send' }).click();
await q.locator('.clip-text', { hasText: 'sent live from A' }).waitFor({ timeout: 10000 });
ok(true, 'live update arrives on the other computer');

// ---- code: language detection, syntax errors, plugin ----
await p.locator('.qp-text').fill('import os\n\ndef total(items):\n    s = 0\n    for i in items\n        s += i\n    return s\n');
await p.getByRole('button', { name: 'Save snippet' }).click();
await p.locator('.monaco-editor').waitFor({ timeout: 30000 });
await p.waitForTimeout(2500);
const langText = await p.locator('.lang-btn').textContent();
ok(/Python/.test(langText), `language detected as Python (${langText})`);
await p.waitForTimeout(1500);
const probs = await p.locator('.problems-btn').textContent();
ok(/error/.test(probs), `syntax error flagged (${probs})`);
await p.screenshot({ path: `${out}/code-python.png` });
ok(await p.locator('.doc-item').count() === 1, 'quick paste saved one snippet');

// YAML → JSON with the plugin, in a new snippet
await p.locator('.qp-name').fill('deploy.yaml');
await p.locator('.qp-text').fill('services:\n  web:\n    image: nginx:1.27\n    ports:\n      - "80:80"\n');
await p.getByRole('button', { name: 'Save snippet' }).click();
await p.waitForFunction(() => document.querySelector('.name-input')?.value === 'deploy.yaml');
await p.waitForTimeout(800);
await p.getByRole('button', { name: 'Transform' }).click();
await p.locator('.menu-item', { hasText: 'YAML → JSON' }).click();
await p.waitForTimeout(800);
const val = await p.evaluate(() => document.querySelector('.view-lines')?.textContent || '');
ok(/"services"/.test(val.replace(/ /g, ' ')), 'YAML → JSON plugin converted the text');
ok(/deploy\.json/.test(await p.locator('.name-input').inputValue()), 'file name followed the language');
await p.waitForTimeout(1200);
ok((await p.locator('.save-state').textContent()) === 'Saved', 'snippet autosaved');

// ---- notes ----
await p.goto(`${BASE}/#note`);
await p.locator('.note-text').fill('# Trip checklist\n\n- passport\n- **chargers**\n- `ssh` keys\n');
await p.waitForTimeout(1200);
ok((await p.locator('.notes-view .save-state').textContent()) === 'Saved', 'note autosaved');
await p.getByRole('tab', { name: 'Preview' }).click();
ok(await p.locator('.prose h1').textContent() === 'Trip checklist', 'markdown preview renders');

// ---- files: 9 MB = 3 chunks, round trip ----
const big = randomBytes(9 * 1024 * 1024 + 123);
writeFileSync('big.bin', big);
await p.goto(`${BASE}/#file`);
await p.locator('.dropzone input[type=file]').setInputFiles('big.bin');
await p.locator('td.name', { hasText: 'big.bin' }).waitFor({ timeout: 60000 });
const [dl] = await Promise.all([p.waitForEvent('download', { timeout: 60000 }), p.locator('tr', { hasText: 'big.bin' }).getByRole('button', { name: 'Download' }).click()]);
const got = readFileSync(await dl.path());
ok(createHash('sha256').update(got).digest('hex') === createHash('sha256').update(big).digest('hex'), 'file round-trips byte for byte (3 encrypted chunks)');

// ---- folders: make, open, upload into, move, rename, live on B, delete ----
await p.getByRole('button', { name: 'New folder' }).click();
await p.locator('dialog').getByLabel('Folder name').fill('Projects');
await p.locator('dialog').getByRole('button', { name: 'Create' }).click();
await p.locator('tr.folder-row', { hasText: 'Projects' }).waitFor();
ok(true, 'folder created');
await q.goto(`${BASE}/#file`);
await q.locator('tr.folder-row', { hasText: 'Projects' }).waitFor({ timeout: 15000 });
ok(true, 'folder shows up live on the other computer');
await p.locator('tr.folder-row').getByRole('button', { name: 'Projects' }).click();
await p.locator('.crumb[aria-current]', { hasText: 'Projects' }).waitFor();
writeFileSync('inside.txt', 'in a folder');
await p.locator('.dropzone input[type=file]').setInputFiles('inside.txt');
await p.locator('td.name', { hasText: 'inside.txt' }).waitFor({ timeout: 20000 });
ok(!(await p.locator('td.name', { hasText: 'big.bin' }).count()), 'upload lands in the open folder only');
// leaving Files and coming back starts at the top level again
await p.goto(`${BASE}/#clip`);
await p.goto(`${BASE}/#file`);
await p.locator('td.name', { hasText: 'big.bin' }).waitFor();
ok(!(await p.locator('.crumb[aria-current]', { hasText: 'Projects' }).count()), 'coming back to Files opens the top level');
await p.locator('tr.folder-row').getByRole('button', { name: 'Projects' }).click();
await p.locator('.crumb[aria-current]', { hasText: 'Projects' }).waitFor();
await p.locator('.crumb', { hasText: 'Files' }).click();
ok(await p.locator('td.name', { hasText: 'inside.txt' }).count() === 0 && await p.locator('td.name', { hasText: 'big.bin' }).count() === 1, 'top level shows its own files');
// move big.bin into Projects with the Move button
await p.locator('tr', { hasText: 'big.bin' }).getByRole('button', { name: 'Move to folder' }).click();
await p.locator('.menu-item', { hasText: 'Projects' }).click();
await p.locator('td.name', { hasText: 'big.bin' }).waitFor({ state: 'detached' });
ok((await p.locator('tr.folder-row', { hasText: 'Projects' }).textContent()).includes('2 files'), 'file moved into folder (folder shows 2 files)');
// search finds files in folders and shows where they are
await p.locator('.files-view input.search').fill('inside');
ok((await p.locator('tr', { hasText: 'inside.txt' }).textContent()).includes('Projects'), 'search finds files inside folders, with their path');
await p.locator('.files-view input.search').fill('');
// rename
await p.locator('tr.folder-row', { hasText: 'Projects' }).getByRole('button', { name: 'Folder actions' }).click();
await p.locator('.menu-item', { hasText: 'Rename' }).click();
await p.locator('dialog').getByLabel('Folder name').fill('Work');
await p.locator('dialog').getByRole('button', { name: 'Save' }).click();
await p.locator('tr.folder-row', { hasText: 'Work' }).waitFor();
await q.locator('tr.folder-row', { hasText: 'Work' }).waitFor({ timeout: 15000 });
ok(true, 'rename shows on both computers');
await p.screenshot({ path: `${out}/files-folders.png` });
// delete takes the files with it
await p.locator('tr.folder-row', { hasText: 'Work' }).getByRole('button', { name: 'Folder actions' }).click();
await p.locator('.menu-item', { hasText: 'Delete' }).click();
ok((await p.locator('dialog').textContent()).includes('2 files'), 'delete warns how many files go with it');
await p.locator('dialog').getByRole('button', { name: 'Delete' }).click();
await p.locator('tr.folder-row').waitFor({ state: 'detached' });
await q.locator('tr.folder-row').waitFor({ state: 'detached', timeout: 15000 });
ok(await p.locator('.files-view tbody tr').count() === 0, 'folder and its files deleted everywhere');

// ---- multi-select: select all, shift-range, bulk move, rename, bulk delete ----
for (const n of ['a.txt', 'b.txt', 'c.txt']) writeFileSync(n, `file ${n}`);
await p.locator('.dropzone input[type=file]').setInputFiles(['a.txt', 'b.txt', 'c.txt']);
await p.locator('td.name', { hasText: 'c.txt' }).waitFor({ timeout: 20000 });
await p.locator('td.name', { hasText: 'a.txt' }).waitFor({ timeout: 20000 });
await p.locator('td.name', { hasText: 'b.txt' }).waitFor({ timeout: 20000 });
await p.getByRole('button', { name: 'New folder' }).click();
await p.locator('dialog').getByLabel('Folder name').fill('Batch');
await p.locator('dialog').getByRole('button', { name: 'Create' }).click();
await p.locator('tr.folder-row', { hasText: 'Batch' }).waitFor();
await p.getByLabel('Select all').check();
ok(/3 files, 1 folder selected/.test(await p.locator('.sel-bar').textContent()), 'select all picks every row');
await p.getByLabel('Select all').uncheck();
ok(await p.locator('.sel-bar').isHidden(), 'unchecking select all clears the selection');
await p.getByLabel('Select a.txt').check();
await p.getByLabel('Select b.txt').click({ modifiers: ['Shift'] });
ok(/2 files selected/.test(await p.locator('.sel-bar').textContent()), 'shift-click selects a range');
await p.locator('.sel-bar').getByRole('button', { name: 'Move to…' }).click();
await p.locator('.menu-item', { hasText: 'Batch' }).click();
await p.locator('td.name', { hasText: 'b.txt' }).waitFor({ state: 'detached' });
ok((await p.locator('tr.folder-row', { hasText: 'Batch' }).textContent()).includes('2 files') && await p.locator('.sel-bar').isHidden(), 'bulk move puts both files in the folder');
await p.getByLabel('Select c.txt').check();
await p.locator('.sel-bar').getByRole('button', { name: 'Rename' }).click();
await p.locator('dialog').getByLabel('File name').fill('renamed.txt');
await p.locator('dialog').getByRole('button', { name: 'Save' }).click();
await p.locator('td.name', { hasText: 'renamed.txt' }).waitFor();
await q.locator('td.name', { hasText: 'renamed.txt' }).waitFor({ timeout: 15000 });
ok(true, 'file rename shows on both computers');
await p.screenshot({ path: `${out}/files-select.png` });
await p.getByLabel('Select all').check();
await p.locator('.sel-bar').getByRole('button', { name: 'Delete' }).click();
ok(/1 file and 1 folder/.test(await p.locator('dialog').textContent()) && /2 more files/.test(await p.locator('dialog').textContent()), 'bulk delete says what goes');
await p.locator('dialog').getByRole('button', { name: 'Delete' }).click();
await p.locator('.files-view tbody tr').first().waitFor({ state: 'detached' });
await q.locator('.files-view tbody tr').first().waitFor({ state: 'detached', timeout: 15000 });
ok(await p.locator('.files-view tbody tr').count() === 0, 'bulk delete removes everything, on both computers');

// ---- server only holds ciphertext ----
const raw = await p.evaluate(async () => {
  const r = await fetch('/api/items?kind=code', { headers: { 'X-Vault-Token': 'x'.repeat(43) } });
  return r.status;
});
ok(raw === 403, 'API refuses a wrong vault token');

// ---- lock and unlock ----
await p.getByRole('button', { name: 'Lock Lugger on this computer' }).click();
await p.getByRole('heading', { name: 'Unlock Lugger' }).waitFor();
await p.getByPlaceholder('Passphrase').fill('wrong passphrase!!');
await p.getByRole('button', { name: 'Unlock' }).click();
await p.getByText('That passphrase isn\'t right.').waitFor({ timeout: 15000 });
ok(true, 'wrong passphrase refused');
await p.getByPlaceholder('Passphrase').fill(PASS);
await p.getByRole('button', { name: 'Unlock' }).click();
await p.locator('.shell').waitFor({ timeout: 15000 });
ok(true, 'unlock works');

await browser.close();
const real = problems.filter((x) => !/FAIL/.test(x));
console.log(`\n${engineName}: ${problems.length ? problems.length + ' problem(s)' : 'all good'}`);
for (const x of problems) console.log(' -', x);
process.exit(problems.length ? 1 : 0);

// Share links: make links from Files and the clipboard, open them as someone with no account,
// one-time and password links, a broken key, and cancelling from Settings › Shared links.
// usage: node shares.mjs <chromium|firefox|webkit> [--shots dir]
import { chromium, firefox, webkit } from 'playwright';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const args = process.argv.slice(2);
const engineName = args[0] || 'chromium';
const shots = args.includes('--shots') ? args[args.indexOf('--shots') + 1] : '';
const engine = { chromium, firefox, webkit }[engineName];
const user = `share-${engineName}-${Date.now()}`;
const BASE = 'http://127.0.0.1:8099';
const PASS = 'correct horse battery staple';
const out = `out/${user}`;
mkdirSync(out, { recursive: true });
if (shots) mkdirSync(shots, { recursive: true });
const problems = [];
const ok = (cond, msg) => { if (!cond) { problems.push(msg); console.log('  FAIL', msg); } else console.log('  ok  ', msg); };
const mod = engineName === 'webkit' ? 'Meta' : 'Control';
const sha = (b) => createHash('sha256').update(b).digest('hex');
const watch = (page, who) => {
  page.on('console', (m) => { if (m.type() === 'error' && !/status of (403|404|410)|interactive-widget/.test(m.text())) problems.push(`${who} console: ${m.text()}`); });
  page.on('pageerror', (e) => problems.push(`${who} pageerror: ${e.message}`));
};

const browser = await engine.launch();
const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, extraHTTPHeaders: { 'X-authentik-username': user }, acceptDownloads: true });
const p = await ctx.newPage();
watch(p, 'owner');
const shot = async (page, name) => { if (shots) await page.screenshot({ path: `${shots}/${name}.png` }); };

await p.goto(BASE);
await p.getByRole('heading', { name: 'Set up Lugger' }).waitFor();
await p.getByPlaceholder('Passphrase').fill(PASS);
await p.getByPlaceholder('Type it again').fill(PASS);
await p.getByRole('button', { name: 'Create my vault' }).click();
await p.getByLabel(/I saved it/).check({ timeout: 20000 });
await p.getByRole('button', { name: 'Open Lugger' }).click();
await p.locator('.bento').waitFor();

// ---- a file in several chunks, shared once ----
const data = Buffer.alloc(9 * 1024 * 1024 + 77);
for (let i = 0; i < data.length; i++) data[i] = (i * 2654435761) >>> 24;
writeFileSync(`${out}/report.bin`, data);
await p.goto(`${BASE}/#file`);
await p.locator('.dropzone input[type=file]').setInputFiles([`${out}/report.bin`]);
const row = p.locator('tr', { hasText: 'report.bin' });
await row.waitFor({ timeout: 30000 });
await row.getByRole('button', { name: 'File actions' }).click();
await p.getByRole('menuitem', { name: 'Share link…' }).click();
const dlg = p.locator('dialog.share-dialog');
await dlg.waitFor();
await dlg.getByLabel('Can be opened').selectOption({ label: 'Once, then it’s deleted' });
await dlg.getByLabel('Link works for').selectOption({ label: '1 day' });
await shot(p, 'share-dialog');
await dlg.getByRole('button', { name: 'Create link' }).click();
await dlg.locator('.share-url').waitFor({ timeout: 30000 });
const onceURL = await dlg.locator('.share-url').inputValue();
ok(/^http:\/\/127\.0\.0\.1:8099\/s\/[A-Za-z0-9_-]+#[A-Za-z0-9_-]{43}$/.test(onceURL), `link looks right (${onceURL.slice(0, 48)}…)`);
await shot(p, 'share-ready');
await dlg.getByRole('button', { name: 'Done' }).click();

// ---- a clipboard text with a password ----
await p.goto(`${BASE}/#clip`);
const secretText = 'Door code is 4417#, gate code 0902. — shared ✓';
await p.locator('.composer-input').fill(secretText);
await p.keyboard.press(`${mod}+Enter`);
const card = p.locator('.clip', { hasText: 'Door code' });
await card.waitFor();
await card.getByRole('button', { name: 'Share link' }).click();
await dlg.waitFor();
await dlg.getByLabel('Password (optional)').fill('hunter2 hunter2');
await dlg.getByRole('button', { name: 'Create link' }).click();
await dlg.locator('.share-url').waitFor({ timeout: 30000 });
const passURL = await dlg.locator('.share-url').inputValue();
await dlg.getByRole('button', { name: 'Done' }).click();

// ---- a snippet, from the Code view's More menu ----
await p.goto(`${BASE}/#home`);
await p.locator('.qp-name').fill('hello.py');
await p.locator('.qp-text').fill('def hello(name):\n    return f"hi {name}"\n');
await p.locator('.quick-paste button[type=submit]').click();
await p.waitForFunction(() => location.hash === '#code');
await p.waitForTimeout(800);
await p.getByRole('button', { name: 'More' }).click();
await p.getByRole('menuitem', { name: /Share link/ }).click();
await dlg.getByRole('button', { name: 'Create link' }).click();
await dlg.locator('.share-url').waitFor({ timeout: 30000 });
const codeURL = await dlg.locator('.share-url').inputValue();
await dlg.getByRole('button', { name: 'Done' }).click();

// ---- someone else opens them: no account, no headers ----
const guest = await browser.newContext({ viewport: { width: 900, height: 800 }, acceptDownloads: true });
const g = await guest.newPage();
watch(g, 'guest');

await g.goto(onceURL);
await g.locator('.share-name').waitFor();
ok((await g.locator('.share-name').textContent()) === 'report.bin', 'guest sees the file name (decrypted in their browser)');
ok(await g.locator('.share-once').isVisible(), 'guest is warned it works once');
await shot(g, 'share-page-file');
const [download] = await Promise.all([g.waitForEvent('download', { timeout: 60000 }), g.getByRole('button', { name: 'Download' }).click()]);
await download.saveAs(`${out}/got.bin`);
ok(sha(readFileSync(`${out}/got.bin`)) === sha(data), `download decrypts to the same bytes (${data.length} bytes, 3 chunks)`);
ok((await download.suggestedFilename()) === 'report.bin', 'download keeps the name');
await g.reload();
await g.getByRole('heading', { name: 'This link has been used up' }).waitFor();
ok(true, 'a one-time link stops working after one download');

await g.goto(passURL);
await g.getByRole('heading', { name: 'This link has a password' }).waitFor();
await shot(g, 'share-page-password');
await g.getByLabel('Password').fill('wrong one');
await g.getByRole('button', { name: 'Unlock' }).click();
await g.getByText('That password isn’t right.').waitFor({ timeout: 20000 });
ok(true, 'wrong password is refused');
await g.getByLabel('Password').fill('hunter2 hunter2');
await g.getByRole('button', { name: 'Unlock' }).click();
await g.getByRole('button', { name: 'Show' }).click();
await g.locator('.share-code').waitFor();
ok((await g.locator('.share-code').textContent()) === secretText, 'password link shows the exact text');

await g.goto(codeURL);
await g.getByRole('button', { name: 'Show' }).click();
await g.locator('.share-code').waitFor();
ok((await g.locator('.share-code').textContent()).includes('return f"hi {name}"'), 'snippet link shows the code');
ok((await g.locator('.share-name').textContent()) === 'hello.py', 'snippet keeps its file name');
await shot(g, 'share-page-code');

// a damaged or missing key
const [base, key] = codeURL.split('#');
await g.goto(`${base}#${key[0] === 'A' ? 'B' : 'A'}${key.slice(1)}`);
await g.getByRole('heading', { name: 'This link’s key doesn’t match' }).waitFor();
ok(true, 'a changed key is caught');
await g.goto(base);
await g.getByRole('heading', { name: 'This link is incomplete' }).waitFor();
ok(true, 'a link without its key says so');

// ---- the owner's list, and cancelling ----
await p.goto(`${BASE}/#settings`);
await p.getByRole('button', { name: 'Shared links' }).click();
await p.locator('.share-row').nth(2).waitFor();
ok(await p.locator('.share-row').count() === 3, 'Settings lists all three links');
ok(await p.locator('.share-row', { hasText: 'report.bin' }).getByText('Used up').isVisible(), 'the one-time link shows Used up');
ok(await p.locator('.share-row', { hasText: 'Clipboard text.txt' }).getByText('Password').isVisible(), 'the password link is marked');
await shot(p, 'share-settings');
await p.locator('.share-row', { hasText: 'hello.py' }).getByRole('button', { name: 'Cancel link' }).click();
await p.locator('dialog.dialog').getByRole('button', { name: 'Cancel link' }).click();
await p.waitForFunction(() => document.querySelectorAll('.share-row').length === 2);
await g.goto(codeURL);
await g.getByRole('heading', { name: 'This link doesn’t work' }).waitFor();
ok(true, 'a cancelled link stops working at once');

// ---- the palette finds it ----
await p.keyboard.press(`${mod}+k`);
await p.keyboard.type('shared links');
await p.keyboard.press('Enter');
await p.locator('.share-row').first().waitFor();
ok(true, 'search opens Shared links');

await browser.close();
if (problems.length) {
  console.log(`\n${engineName}: ${problems.length} problem(s)`);
  for (const x of problems) console.log(' -', x);
  process.exit(1);
}
console.log(`\n${engineName}: all good`);

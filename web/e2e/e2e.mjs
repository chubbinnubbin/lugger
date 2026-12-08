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

import { chromium, firefox, webkit } from 'playwright';
import { execFileSync } from 'node:child_process';
import { writeFileSync, readFileSync, rmSync } from 'node:fs';
import { randomBytes, createHash } from 'node:crypto';
const engine = { chromium, firefox, webkit }[process.argv[2] || 'chromium'];
const BASE = 'http://127.0.0.1:8099', PASS = 'correct horse battery staple';
const errs = [];
const TAG = (process.argv[2] || 'chromium') + '-' + Date.now();
const ok = (c, m) => { console.log(c ? '  ok  ' : '  FAIL', m); if (!c) errs.push('FAIL ' + m); };
const cli = (token, ...args) => {
  try { return { out: execFileSync('./lugger-cli', ['api', ...args], { env: { ...process.env, LUGGER_URL: BASE, LUGGER_TOKEN: token, HOME: '/tmp' }, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }), ok: true }; }
  catch (e) { return { out: String(e.stderr || e.message), ok: false }; }
};
const b = await engine.launch();
const ctx = await b.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1.5, extraHTTPHeaders: { 'X-authentik-username': 'ada', 'X-authentik-name': 'Ada Lovelace', 'X-authentik-email': 'ada@example.com' } });
if (process.argv[2] !== 'firefox' && process.argv[2] !== 'webkit') await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: BASE });
const p = await ctx.newPage();
p.on('pageerror', (e) => errs.push(e.message));
p.on('console', (m) => { if (m.type() === 'error' && !/status of (401|403)|interactive-widget/.test(m.text())) errs.push(m.text()); });
await p.goto(BASE);
await p.getByPlaceholder('Passphrase').fill(PASS);
await p.getByRole('button', { name: 'Unlock' }).click();
await p.locator('.shell').waitFor();
ok((await p.locator('.profile-name').textContent()) === 'Ada Lovelace', 'profile name from SSO in sidebar');

// create a token
await p.goto(`${BASE}/#settings`);
await p.getByRole('button', { name: 'API tokens' }).click();
await p.getByRole('button', { name: 'Create token' }).click();
await p.locator('.dialog label.field', { hasText: 'Name' }).locator('input').fill('Claude ' + TAG);
await p.getByLabel('Read and write (add, change, delete)').check();
await p.locator('.dialog select').selectOption('0');
await p.locator('.dialog input[type=password]').fill(PASS);
await p.getByRole('dialog').getByRole('button', { name: 'Create' }).click();
await p.locator('.token-reveal').waitFor({ timeout: 15000 });
const token = (await p.locator('.token-reveal').textContent()).trim();
ok(/^lgt_[a-z2-7]{12}_[A-Za-z0-9_-]{43}$/.test(token), 'token shown once in the right format');
await p.screenshot({ path: `screens/17-token-created-${process.argv[2]}.png` });
await p.getByRole('button', { name: 'Done' }).click();

// CLI ↔ browser
let r = cli(token, 'whoami');
ok(r.ok && /ada via token/.test(r.out), `CLI whoami: ${r.out.split('\n')[0]}`);
r = cli(token, 'clip', 'hello from the CLI ' + TAG);
ok(r.ok, 'CLI sends a clip');
await p.goto(`${BASE}/#clip`);
await p.locator('.clip-text', { hasText: 'hello from the CLI ' + TAG }).waitFor({ timeout: 10000 });
ok(true, 'browser decrypts the CLI clip');
await p.locator('.composer-input').fill('from the browser ' + TAG);
await p.getByRole('button', { name: 'Send' }).click();
await p.waitForTimeout(800);
r = cli(token, 'ls', 'clip');
const id = r.out.split('\n').find((l) => l.includes('from the browser ' + TAG))?.split(/\s+/)[0];
ok(!!id, 'CLI lists the browser clip with its decrypted text');
r = cli(token, 'cat', id || 'x');
ok(r.out === 'from the browser ' + TAG, 'CLI decrypts the browser clip byte for byte');
const big = randomBytes(9 * 1024 * 1024 + 7); writeFileSync('cli-big.bin', big);
r = cli(token, 'upload', 'cli-big.bin');
const fid = r.out.split(/\s+/)[0];
rmSync('cli-big.back', { force: true });
r = cli(token, 'get', fid, 'cli-big.back');
ok(r.ok && createHash('sha256').update(readFileSync('cli-big.back')).digest('hex') === createHash('sha256').update(big).digest('hex'), 'CLI 9 MB upload/download round trip');
await p.goto(`${BASE}/#file`);
await p.locator('td.name', { hasText: 'cli-big.bin' }).waitFor({ timeout: 10000 });
const [dl] = await Promise.all([p.waitForEvent('download'), p.locator('tr', { hasText: 'cli-big.bin' }).getByRole('button', { name: 'Download' }).click()]);
ok(createHash('sha256').update(readFileSync(await dl.path())).digest('hex') === createHash('sha256').update(big).digest('hex'), 'browser decrypts the CLI-uploaded file');
cli(token, 'rm', fid);

// edit to read-only code: writes refused
await p.goto(`${BASE}/#settings`);
await p.getByRole('button', { name: 'API tokens' }).click();
const row = p.locator('tr', { hasText: 'Claude ' + TAG });
await row.getByRole('button', { name: 'Edit' }).click();
await p.getByLabel('Read only').check();
await p.locator('.dialog label', { hasText: 'Clipboard' }).locator('input').uncheck();
await p.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
await p.getByText('Token saved').last().waitFor();
r = cli(token, 'code', '-', '--name', 'x.py');
ok(!r.ok && /read_only_token/.test(r.out), 'read-only token cannot write');
r = cli(token, 'ls', 'clip');
ok(!r.ok && /kind_not_allowed/.test(r.out), 'token without Clipboard cannot list clips');
await p.waitForTimeout(400);
await p.screenshot({ path: `screens/18-tokens-${process.argv[2]}.png` });

// rotate: old fails, new works
await row.getByRole('button', { name: 'Rotate' }).click();
await p.locator('.dialog input[type=password]').fill(PASS);
await p.getByRole('dialog').getByRole('button', { name: 'Rotate' }).click();
await p.locator('.token-reveal').waitFor();
const token2 = (await p.locator('.token-reveal').textContent()).trim();
await p.getByRole('button', { name: 'Done' }).click();
ok(!cli(token, 'whoami').ok, 'old secret stops after rotate');
ok(cli(token2, 'whoami').ok, 'new secret works after rotate');

// revoke
await row.getByRole('button', { name: 'Revoke' }).click();
await p.getByRole('dialog').getByRole('button', { name: 'Revoke' }).click();
await p.getByText('Token revoked').waitFor();
ok(!cli(token2, 'whoami').ok, 'revoked token refused');
await p.waitForTimeout(300);
await p.screenshot({ path: `screens/19-tokens-revoked-${process.argv[2]}.png` });
console.log(errs.length ? errs : 'no errors');
await b.close();
process.exit(errs.length ? 1 : 0);

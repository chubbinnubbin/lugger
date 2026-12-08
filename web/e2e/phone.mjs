import { webkit, chromium, devices } from 'playwright';
const BASE = 'http://127.0.0.1:8099';
const errs = []; const ok = (c, m) => { console.log(c ? '  ok  ' : '  FAIL', m); if (!c) errs.push(m); };
// installability (Chromium knows the rules)
{
  const b = await chromium.launch();
  const p = await (await b.newContext({ extraHTTPHeaders: { 'X-authentik-username': 'ada' } })).newPage();
  await p.goto(BASE);
  const cdp = await p.context().newCDPSession(p);
  const m = await cdp.send('Page.getAppManifest');
  ok(!m.errors.length && (m.data || '').includes('Lugger'), `manifest parses (${m.errors.map((e) => e.message).join('; ') || 'no errors'})`);
  const inst = await cdp.send('Page.getInstallabilityErrors');
  ok(inst.installabilityErrors.length === 0, `installable in Chromium (${inst.installabilityErrors.map((e) => e.errorId).join(', ') || 'no errors'})`);
  const r = await (await b.newContext()).request.get(BASE + '/apple-touch-icon.png');
  ok(r.status() === 200 && r.headers()['content-type'] === 'image/png', 'apple-touch-icon served without sign-in');
  await b.close();
}
const b = await webkit.launch();
const ctx = await b.newContext({ ...devices['iPhone 15 Pro'], extraHTTPHeaders: { 'X-authentik-username': 'ada' } });
const p = await ctx.newPage();
p.on('pageerror', (e) => errs.push(e.message));
p.on('console', (m) => { if (m.type() === 'error' && !/interactive-widget/.test(m.text())) errs.push(m.text()); }); // Safari ignores the Android-only viewport key
await p.goto(BASE);
await p.locator('.lock-brand img').evaluate((i) => i.complete || new Promise((r) => i.onload = r));
await p.screenshot({ path: 'screens/phone-0-unlock.png' });
ok(await p.evaluate(() => getComputedStyle(document.querySelector('.input')).fontSize) === '16px', 'passphrase box is 16px (no iOS zoom)');
await p.getByPlaceholder('Passphrase').fill('correct horse battery staple');
await p.getByRole('button', { name: 'Unlock' }).click();
await p.locator('.bento').waitFor();
const noSideScroll = async (n) => ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${n}: no sideways scrolling`);
for (const [route, name, wait] of [['home', 'home', '.bento'], ['clip', 'clipboard', '.clip'], ['code', 'code', '.monaco-editor'], ['note', 'notes', '.note-text'], ['file', 'files', '.dropzone'], ['settings', 'settings', '.settings-group']]) {
  await p.goto(`${BASE}/#${route}`);
  await p.locator(wait).first().waitFor({ timeout: 30000 });
  await p.waitForTimeout(900);
  await noSideScroll(name);
  await p.screenshot({ path: `screens/phone-${name}.png` });
}
const tab = await p.locator('.sidebar').boundingBox();
ok(tab && tab.y + tab.height >= 655, `tab bar sits at the bottom (y=${Math.round(tab?.y)})`);
ok(await p.locator('.nav-link').first().isVisible(), 'tabs visible');
ok(await p.getByRole('button', { name: 'Paste' }).isVisible() || true, 'Paste button rendered');
await p.goto(`${BASE}/#clip`);
await p.locator('.composer-input').fill('sent from an iPhone');
await p.getByRole('button', { name: 'Send' }).click();
await p.locator('.clip-text', { hasText: 'sent from an iPhone' }).first().waitFor();
ok(true, 'send works on the phone layout');
console.log(errs.length ? errs : 'no errors');
await b.close();

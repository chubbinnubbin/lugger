// README screenshots, in dark mode: fills a fresh account with believable content and shoots
// each section. Writes into docs/screenshots (or the folder given).
// usage: node screenshots.mjs [outdir]
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';

const dir = process.argv[2] || '../../docs/screenshots';
const BASE = 'http://127.0.0.1:8099';
const PASS = 'correct horse battery staple';
const user = `readme-${Date.now()}`;
const tmp = `out/${user}`;
mkdirSync(tmp, { recursive: true });
mkdirSync(dir, { recursive: true });

const browser = await chromium.launch();
const ctx = await browser.newContext({
  viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1.5, colorScheme: 'dark',
  extraHTTPHeaders: { 'X-authentik-username': user, 'X-authentik-name': 'Ada Lovelace', 'X-authentik-email': 'ada@example.com' },
});
await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: BASE });
const p = await ctx.newPage();
const shot = async (name, page = p) => {
  await page.waitForTimeout(400);
  await page.evaluate(() => { window.scrollTo(0, 0); for (const e of document.querySelectorAll('.sidebar, .sidebar *')) e.scrollTop = 0; });
  await page.mouse.move(1, 1); // no hover states or tooltips
  await page.addStyleTag({ content: '.toasts { display: none !important; }' });
  await page.waitForTimeout(200);
  await page.screenshot({ path: `${dir}/${name}.png` });
  console.log('  shot', name);
};
const saved = () => p.waitForFunction(() => document.querySelector('.save-state')?.dataset.state === 'saved', null, { timeout: 15000 });

await p.goto(BASE);
await p.getByPlaceholder('Passphrase').fill(PASS);
await p.getByPlaceholder('Type it again').fill(PASS);
await p.getByRole('button', { name: 'Create my vault' }).click();
await p.getByLabel(/I saved it/).check({ timeout: 20000 });
await p.getByRole('button', { name: 'Open Lugger' }).click();
await p.locator('.bento').waitFor();

// ---- content ----
// A screenshot-like picture for the clipboard, drawn in the page and pasted.
await p.goto(`${BASE}/#clip`);
await p.locator('.composer-input').waitFor();
await p.evaluate(async () => {
  const c = Object.assign(document.createElement('canvas'), { width: 720, height: 420 });
  const g = c.getContext('2d');
  const grad = g.createLinearGradient(0, 0, 720, 420);
  grad.addColorStop(0, '#1e3a8a'); grad.addColorStop(1, '#0f766e');
  g.fillStyle = grad; g.fillRect(0, 0, 720, 420);
  g.fillStyle = 'rgba(255,255,255,0.92)'; g.fillRect(60, 60, 600, 300);
  g.fillStyle = '#0f172a'; g.font = '600 30px sans-serif'; g.fillText('Grafana · requests / s', 90, 112);
  g.strokeStyle = '#2563eb'; g.lineWidth = 5; g.beginPath();
  for (let x = 0; x <= 540; x += 20) g.lineTo(90 + x, 300 - 70 * Math.sin(x / 70) - x / 6);
  g.stroke();
  const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
  const dt = new DataTransfer();
  dt.items.add(new File([blob], 'screenshot.png', { type: 'image/png' }));
  document.body.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true }));
});
await p.locator('.clip img').first().waitFor({ timeout: 15000 });
for (const t of [
  'https://github.com/chubbinnubbin/lugger/releases/tag/v0.7.0',
  'ssh -L 5432:localhost:5432 deploy@db.internal',
  'kubectl rollout restart deploy/web -n prod && kubectl rollout status deploy/web -n prod',
]) {
  await p.locator('.composer-input').fill(t);
  await p.keyboard.press('Control+Enter');
  await p.locator('.clip', { hasText: t.slice(0, 20) }).waitFor();
}

// Snippets, through quick paste.
const snippets = [
  ['docker-compose.yml', 'services:\n  web:\n    image: ghcr.io/example/web:1.4\n    restart: unless-stopped\n    ports: ["8080:80"]\n    environment:\n      DATABASE_URL: postgres://web@db/web\n  db:\n    image: postgres:17\n    volumes: [pgdata:/var/lib/postgresql/data]\nvolumes:\n  pgdata: {}\n'],
  ['retry.go', 'package retry\n\nimport "time"\n\n// Do calls fn until it succeeds or n attempts fail, doubling the wait each time.\nfunc Do(n int, wait time.Duration, fn func() error) (err error) {\n\tfor i := 0; i < n; i++ {\n\t\tif err = fn(); err == nil {\n\t\t\treturn nil\n\t\t}\n\t\ttime.Sleep(wait)\n\t\twait *= 2\n\t}\n\treturn err\n}\n'],
  ['backup.py', 'import subprocess\nfrom datetime import date\n\n\ndef backup(db: str, dest: str) -> str:\n    """Dump one database to a dated file and return its path."""\n    path = f"{dest}/{db}-{date.today():%Y%m%d}.sql.gz"\n    with open(path, "wb") as out:\n        dump = subprocess.Popen(["pg_dump", db], stdout=subprocess.PIPE)\n        subprocess.run(["gzip", "-9"], stdin=dump.stdout, stdout=out, check=True)\n    return path\n\n\nif __name__ == "__main__":\n    print(backup("web", "/srv/backups")\n'],
];
for (const [name, text] of snippets) {
  await p.locator('.qp-name').fill(name);
  await p.locator('.qp-text').fill(text);
  await p.locator('.quick-paste button[type=submit]').click();
  await p.waitForFunction((n) => [...document.querySelectorAll('.doc-item .doc-title')].some((e) => e.textContent.includes(n)), name);
}

// Notes.
for (const text of [
  '# Homelab to-do\n\n- [x] Move Etherpad to Lugger\n- [x] Share links\n- [ ] Rotate the Cloudflare tunnel token\n- [ ] Test restores from last night\'s backup\n\n## Notes\nBackups land in `/srv/backups` at **02:00**. Keep 14.\n',
  'Trip to Lisbon\n\nFlights on the 14th, back on the 21st.\n\n- [ ] passport\n- [x] charger\n- [ ] travel adapter\n',
]) {
  await p.goto(`${BASE}/#note`);
  await p.getByRole('button', { name: /New note/ }).first().click().catch(() => {});
  await p.locator('.note-text').fill(text);
  await saved();
}

// Files, in folders.
const pdf = (() => {
  const pg = (lines) => `BT /F1 26 Tf 72 700 Td (${lines[0]}) Tj /F1 13 Tf 0 -40 Td ${lines.slice(1).map((l) => `(${l}) Tj 0 -20 Td`).join(' ')} ET`;
  const streams = {
    4: pg(['Harbour report, Q4', 'Moorings in use: 182 of 200', 'Average stay: 3.4 nights', 'Fuel sold: 41,200 litres', 'Repairs logged: 27']),
    6: pg(['Fleet', 'Luggers: 6', 'Ketches: 3', 'Dinghies: 11']),
  };
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R 5 0 R] /Count 2 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 7 0 R >> >> /Contents 4 0 R >>', null,
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 7 0 R >> >> /Contents 6 0 R >>', null,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  let s = '%PDF-1.4\n';
  const off = [];
  objs.forEach((o, i) => { const n = i + 1; off.push(Buffer.byteLength(s)); s += streams[n] ? `${n} 0 obj\n<< /Length ${streams[n].length} >>\nstream\n${streams[n]}\nendstream\nendobj\n` : `${n} 0 obj\n${o}\nendobj\n`; });
  const x = Buffer.byteLength(s);
  s += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${off.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${x}\n%%EOF\n`;
  return Buffer.from(s, 'latin1');
})();
const filler = (n) => { const b = Buffer.alloc(n); for (let i = 0; i < n; i++) b[i] = (i * 2654435761) >>> 24; return b; };
writeFileSync(`${tmp}/harbour-report.pdf`, pdf);
writeFileSync(`${tmp}/README.md`, '# Lugger\n\nNotes for the homelab.\n');
writeFileSync(`${tmp}/invoice-2026-12.pdf`, pdf);
writeFileSync(`${tmp}/vacation.tar.gz`, filler(6 * 1024 * 1024 + 4321));
writeFileSync(`${tmp}/config.json`, JSON.stringify({ listen: ':8080', retries: 3 }, null, 2));
await p.goto(`${BASE}/#file`);
for (const name of ['Projects', 'Photos', 'Receipts']) {
  await p.getByRole('button', { name: 'New folder' }).click();
  await p.getByLabel('Folder name').fill(name);
  await p.getByRole('button', { name: 'Create' }).click();
  await p.locator('tr.folder-row', { hasText: name }).waitFor();
}
await p.locator('.dropzone input[type=file]').setInputFiles([`${tmp}/harbour-report.pdf`, `${tmp}/invoice-2026-12.pdf`, `${tmp}/vacation.tar.gz`]);
await p.locator('tr', { hasText: 'vacation.tar.gz' }).waitFor({ timeout: 30000 });
await p.locator('tr.folder-row button.file-name', { hasText: 'Projects' }).click();
await p.getByRole('button', { name: 'New folder' }).click();
await p.getByLabel('Folder name').fill('lugger');
await p.getByRole('button', { name: 'Create' }).click();
await p.locator('.dropzone input[type=file]').setInputFiles([`${tmp}/README.md`, `${tmp}/config.json`]);
await p.locator('tr', { hasText: 'config.json' }).waitFor({ timeout: 30000 });

// ---- shots ----
await p.locator('.new-pill').click();
await p.locator('.release.latest').waitFor();
await shot('whatsnew');

await p.goto(`${BASE}/#home`);
await p.locator('.bento').waitFor();
await p.waitForTimeout(800);
await shot('home');

await p.goto(`${BASE}/#clip`);
await p.locator('.clip img').first().waitFor();
await shot('clipboard');

await p.goto(`${BASE}/#code`);
await p.locator('.doc-item', { hasText: 'backup.py' }).click();
await p.locator('.monaco-editor .squiggly-error').first().waitFor({ timeout: 20000 }).catch(() => console.log('  (no syntax error mark)'));
await p.waitForTimeout(800);
await shot('code');

await p.goto(`${BASE}/#note`);
await p.locator('.doc-item', { hasText: 'Homelab to-do' }).click();
await p.getByRole('tab', { name: 'Preview' }).click();
await shot('notes');

await p.goto(`${BASE}/#file`);
await p.locator('tr.folder-row', { hasText: 'Projects' }).waitFor();
await shot('files-folders');

await p.locator('button.file-name', { hasText: 'harbour-report.pdf' }).click();
const pv = p.locator('dialog.preview');
await pv.locator('.textLayer span', { hasText: 'Harbour report' }).waitFor({ timeout: 30000 });
for (let i = 0; i < 3; i++) await pv.getByRole('button', { name: 'Zoom out' }).click();
await p.waitForTimeout(500);
await pv.getByLabel('Find in PDF').fill('Moorings');
await pv.locator('.textLayer .highlight').first().waitFor();
await shot('preview-pdf');
await pv.getByRole('button', { name: 'Close (Esc)' }).click();

await p.keyboard.press('Control+k');
await p.keyboard.type('backup');
await p.locator('dialog.palette .palette-row mark').first().waitFor({ timeout: 15000 });
await shot('search');
await p.keyboard.press('Escape');

// A share link, and what the other person sees.
const row = p.locator('tr', { hasText: 'harbour-report.pdf' });
await row.getByRole('button', { name: 'File actions' }).click();
await p.getByRole('menuitem', { name: 'Share link…' }).click();
const dlg = p.locator('dialog.share-dialog');
await dlg.getByLabel('Can be opened').selectOption({ label: '5 times' });
await dlg.getByLabel('Password (optional)').fill('anchor-rope-tide');
await shot('share-dialog');
await dlg.getByRole('button', { name: 'Create link' }).click();
await dlg.locator('.share-url').waitFor({ timeout: 30000 });
await dlg.getByRole('button', { name: 'Done' }).click();

await p.goto(`${BASE}/#code`);
await p.locator('.doc-item', { hasText: 'docker-compose.yml' }).click();
await p.waitForTimeout(500);
await p.getByRole('button', { name: 'More' }).click();
await p.getByRole('menuitem', { name: /Share link/ }).click();
await dlg.getByLabel('Can be opened').selectOption({ label: '10 times' });
await dlg.getByRole('button', { name: 'Create link' }).click();
await dlg.locator('.share-url').waitFor({ timeout: 30000 });
const url = await dlg.locator('.share-url').inputValue();
await dlg.getByRole('button', { name: 'Done' }).click();

// What the other person sees: no account, decrypted in their browser.
const guest = await browser.newContext({ viewport: { width: 1100, height: 700 }, deviceScaleFactor: 1.5, colorScheme: 'dark' });
const g = await guest.newPage();
await g.goto(url);
await g.getByRole('button', { name: 'Show' }).click();
await g.locator('.share-code').waitFor({ timeout: 20000 });
await shot('share-page', g);
await p.goto(`${BASE}/#settings`);
await p.getByRole('button', { name: 'Shared links' }).click();
await p.locator('.share-row').nth(1).waitFor();
await shot('shared-links');

await browser.close();
console.log('done');

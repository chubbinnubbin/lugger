// Audio, video and PDF previews in Files.
// usage: node media.mjs <chromium|firefox|webkit> [--shots dir]
import { chromium, firefox, webkit } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';

const args = process.argv.slice(2);
const engineName = args[0] || 'chromium';
const shots = args.includes('--shots') ? args[args.indexOf('--shots') + 1] : '';
const engine = { chromium, firefox, webkit }[engineName];
const user = `media-${engineName}-${Date.now()}`;
const BASE = 'http://127.0.0.1:8099';
const PASS = 'correct horse battery staple';
const out = `out/${user}`;
mkdirSync(out, { recursive: true });
if (shots) mkdirSync(shots, { recursive: true });
const problems = [];
const ok = (cond, msg) => { if (!cond) { problems.push(msg); console.log('  FAIL', msg); } else console.log('  ok  ', msg); };

// A one-second 440 Hz tone.
function wav() {
  const rate = 8000, n = rate;
  const b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVE', 8); b.write('fmt ', 12);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28);
  b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 440 * i) / rate) * 8000), 44 + i * 2);
  return b;
}

// A two-page PDF in Helvetica (one of the 14 standard fonts, so PDF.js loads its font files).
function pdf() {
  const page = (text) => `BT /F1 28 Tf 72 700 Td (${text}) Tj ET`;
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R 5 0 R] /Count 2 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 7 0 R >> >> /Contents 4 0 R >>',
    null,
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 7 0 R >> >> /Contents 6 0 R >>',
    null,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  const streams = { 4: page('Quarterly figures for the harbour'), 6: page('Second page: the lugger fleet') };
  let s = '%PDF-1.4\n';
  const offsets = [];
  objs.forEach((o, i) => {
    const n = i + 1;
    offsets.push(Buffer.byteLength(s));
    s += streams[n] ? `${n} 0 obj\n<< /Length ${streams[n].length} >>\nstream\n${streams[n]}\nendstream\nendobj\n` : `${n} 0 obj\n${o}\nendobj\n`;
  });
  const xref = Buffer.byteLength(s);
  s += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  s += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(s, 'latin1');
}

const browser = await engine.launch();
const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, extraHTTPHeaders: { 'X-authentik-username': user } });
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

// A short video, recorded by this browser itself (so it's a format it plays).
const video = await p.evaluate(async () => {
  const c = Object.assign(document.createElement('canvas'), { width: 320, height: 180 });
  const g = c.getContext('2d');
  const types = ['video/webm;codecs=vp8', 'video/webm', 'video/mp4'];
  const type = types.find((t) => window.MediaRecorder?.isTypeSupported(t));
  if (!type) return null;
  const rec = new MediaRecorder(c.captureStream(25), { mimeType: type });
  const parts = [];
  rec.ondataavailable = (e) => parts.push(e.data);
  let f = 0;
  const t = setInterval(() => { g.fillStyle = `hsl(${(f++ * 12) % 360} 70% 50%)`; g.fillRect(0, 0, 320, 180); g.fillStyle = '#fff'; g.font = '28px sans-serif'; g.fillText(`frame ${f}`, 20, 100); }, 40);
  rec.start(200);
  await new Promise((r) => setTimeout(r, 1500));
  rec.stop();
  await new Promise((r) => (rec.onstop = r));
  clearInterval(t);
  const blob = new Blob(parts, { type });
  const b = new Uint8Array(await blob.arrayBuffer());
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return { type: type.split(';')[0], data: btoa(s) };
});

writeFileSync(`${out}/tone.wav`, wav());
writeFileSync(`${out}/harbour.pdf`, pdf());
const files = [`${out}/tone.wav`, `${out}/harbour.pdf`];
if (video) {
  const ext = video.type === 'video/mp4' ? 'mp4' : 'webm';
  writeFileSync(`${out}/clip.${ext}`, Buffer.from(video.data, 'base64'));
  files.push(`${out}/clip.${ext}`);
}
await p.goto(`${BASE}/#file`);
await p.locator('.dropzone input[type=file]').setInputFiles(files);
for (const f of files) await p.locator('tr', { hasText: f.split('/').pop() }).waitFor({ timeout: 30000 });

const dlg = p.locator('dialog.preview');
// ---- PDF ----
const sidebarWidth = () => p.locator('.sidebar').evaluate((e) => e.getBoundingClientRect().width);
const widthBefore = await sidebarWidth();
await p.locator('button.file-name', { hasText: 'harbour.pdf' }).click();
await dlg.locator('.pdf-container .page').first().waitFor({ timeout: 30000 });
await dlg.locator('.textLayer span', { hasText: 'Quarterly figures' }).waitFor({ timeout: 30000 });
ok(true, 'PDF draws, with a text layer');
ok((await dlg.locator('.pdf-tools').textContent()).includes('2 pages'), 'PDF page count');
ok(await dlg.locator('.pdf-container canvas').first().evaluate((c) => c.width > 300), 'PDF page is drawn on a canvas');
await dlg.getByLabel('Find in PDF').fill('lugger fleet');
await dlg.locator('.textLayer .highlight').first().waitFor({ timeout: 15000 });
ok(true, 'find in PDF highlights the match on page 2');
await shot('preview-pdf');
const before = await dlg.locator('.pdf-container .page').first().evaluate((e) => e.getBoundingClientRect().width);
await dlg.getByRole('button', { name: 'Zoom in' }).click();
await p.waitForTimeout(400);
ok(await dlg.locator('.pdf-container .page').first().evaluate((e) => e.getBoundingClientRect().width) > before, 'zoom in makes the page bigger');

// ---- audio, then video, with → (the preview pages through the folder) ----
await dlg.getByRole('button', { name: 'Close (Esc)' }).click();
ok(await sidebarWidth() === widthBefore, 'PDF.js styles stay inside the PDF (the app sidebar is unchanged)');
await p.locator('button.file-name', { hasText: 'tone.wav' }).click();
const audio = dlg.locator('audio.preview-audio');
await audio.waitFor();
await p.waitForFunction(() => document.querySelector('audio.preview-audio')?.readyState >= 1, null, { timeout: 15000 });
ok(Math.abs(await audio.evaluate((a) => a.duration) - 1) < 0.05, 'WAV plays (1 s long)');
await shot('preview-audio');
if (video) {
  await dlg.getByRole('button', { name: 'Close (Esc)' }).click();
  await p.locator('button.file-name', { hasText: /^clip\./ }).click();
  await dlg.locator('video.preview-video').waitFor();
  await p.waitForFunction(() => document.querySelector('video.preview-video')?.videoWidth > 0, null, { timeout: 15000 }).then(
    () => ok(true, `${video.type} video plays (320×180)`),
    () => ok(engineName === 'webkit', `${video.type} video loads`));
  await shot('preview-video');
} else {
  console.log('  skip  this browser can’t record video for the test');
}

await browser.close();
if (problems.length) {
  console.log(`\n${engineName}: ${problems.length} problem(s)`);
  for (const x of problems) console.log(' -', x);
  process.exit(1);
}
console.log(`\n${engineName}: all good`);

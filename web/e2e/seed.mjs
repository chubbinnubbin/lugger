// Sets up the vault for the fixed test user the other scripts unlock as (default "ada").
// usage: node seed.mjs [user]
import { chromium } from 'playwright';

const BASE = 'http://127.0.0.1:8099', PASS = 'correct horse battery staple';
const user = process.argv[2] || 'ada';
const b = await chromium.launch();
const p = await (await b.newContext({ extraHTTPHeaders: { 'X-authentik-username': user, 'X-authentik-name': 'Ada Lovelace', 'X-authentik-email': 'ada@example.com' } })).newPage();
await p.goto(BASE);
const setup = p.getByRole('heading', { name: 'Set up Lugger' });
const unlock = p.getByRole('button', { name: 'Unlock' });
await Promise.race([setup.waitFor(), unlock.waitFor()]);
if (await setup.isVisible()) {
  await p.getByPlaceholder('Passphrase').fill(PASS);
  await p.getByPlaceholder('Type it again').fill(PASS);
  await p.getByRole('button', { name: 'Create my vault' }).click();
  await p.getByLabel(/I saved it/).check();
  await p.getByRole('button', { name: 'Open Lugger' }).click();
  await p.locator('.shell').waitFor();
  console.log(`vault ready for ${user}`);
} else {
  console.log(`${user} already has a vault`);
}
await b.close();

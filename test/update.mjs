// On Windows: installs the public 0.4.0, saves a key and a chat, installs this version over it, then lets the app update itself.
// node test/update.mjs dist dist-next
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { existsSync, promises as fs, readFileSync } from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';

const { _electron } = createRequire(import.meta.url)('playwright');
const [now, next] = process.argv.slice(2);
const version = JSON.parse(readFileSync('package.json', 'utf8')).version;
const home = path.join(process.env.LOCALAPPDATA, 'Programs', 'ninjactrl-harness');
const exe = path.join(home, 'NinjaCtrl Harness.exe');
const wait = async (what, fn, seconds = 120) => { for (let i = 0; i < seconds; i++) { if (await fn()) return; await new Promise((r) => setTimeout(r, 1000)); } throw new Error(`Waited too long for ${what}`); };
const run = (file, ...args) => execFileSync(file, args, { encoding: 'utf8', timeout: 180_000 });
const installed = () => (existsSync(exe) ? run('powershell', '-NoProfile', '-Command', `(Get-Item '${exe}').VersionInfo.ProductVersion`).trim() : '');
const running = () => run('tasklist', '/FI', 'IMAGENAME eq NinjaCtrl Harness.exe').includes('NinjaCtrl');

const keys = [];
const server = createServer(async (req, res) => {
  if (req.url === '/v1/models') { keys.push(req.headers.authorization); res.setHeader('content-type', 'application/json'); return res.end('{"data":[{"id":"kept-model"}]}'); }
  const file = path.join(next, path.basename(decodeURIComponent(new URL(req.url, 'http://x').pathname)));
  if (!/\.(yml|exe)$/.test(file) || !existsSync(file)) { res.writeHead(404); return res.end(); }
  res.setHeader('content-length', (await fs.stat(file)).size);
  res.end(await fs.readFile(file));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const at = `http://127.0.0.1:${server.address().port}`;

async function withApp(fn) {
  const app = await _electron.launch({ executablePath: exe, args: [] });
  try { const page = await app.firstWindow(); page.setDefaultTimeout(60_000); await page.getByRole('button', { name: 'Settings', exact: true }).waitFor(); await fn(page, app); } finally { await app.close().catch(() => {}); }
}
/** The key must still open: the service has to receive it word for word. */
async function check(page) {
  await page.locator('#chats .chat').first().waitFor();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const box = page.locator('#settings-body section').filter({ has: page.getByRole('heading', { name: 'Kept', exact: true }) });
  keys.length = 0;
  await box.getByRole('button', { name: 'Test' }).click();
  await box.getByText('Found 1 model').waitFor();
  assert.deepEqual(keys, ['Bearer key-to-keep']);
}

const old = path.resolve('old-setup.exe');
// A download can fail or arrive cut off. Only the file that was really published is run.
for (let i = 1; ; i++) {
  const res = await fetch('https://github.com/ninjactrl/harness/releases/download/v0.4.0/NinjaCtrl-Harness-Setup.exe').catch((err) => ({ ok: false, status: err.message }));
  const data = res.ok ? Buffer.from(await res.arrayBuffer().catch(() => new ArrayBuffer(0))) : Buffer.alloc(0);
  if (createHash('sha256').update(data).digest('hex') === '6817f25f75f9524ebf151d1d27b752df172501bd3361e827882cc587ea67a491') { await fs.writeFile(old, data); break; }
  assert.ok(i < 4, `0.4.0 could not be downloaded whole: ${res.status}, ${data.length} bytes`);
  await new Promise((r) => setTimeout(r, 5000 * i));
}
run(old, '/S');
await wait('0.4.0 to install', () => installed().startsWith('0.4.0'));
await withApp(async (page) => {
  await page.getByRole('button', { name: 'New chat without files' }).click();
  await page.locator('#chats .chat').first().waitFor();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByLabel('Service name').fill('Kept');
  await page.getByLabel('Service address').fill(`${at}/v1`);
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await page.getByLabel('Kept key').fill('key-to-keep');
  await page.getByLabel('Kept key').press('Enter');
  await wait('the key to reach the service', () => keys.includes('Bearer key-to-keep'));
});
console.log('Set up in 0.4.0');

run(path.resolve(now, 'NinjaCtrl-Harness-Setup.exe'), '/S');
await wait('this version to install', () => installed().startsWith(version));
assert.match(await fs.readFile(path.join(home, 'resources', 'app-update.yml'), 'utf8'), /owner: ninjactrl/);
await fs.writeFile(path.join(home, 'resources', 'app-update.yml'), `provider: generic\nurl: ${at}\nupdaterCacheDirName: ninjactrl-harness-updater\n`);
await withApp(async (page, app) => {
  await check(page);
  console.log(`Kept after installing ${version} over it`);
  await page.getByRole('button', { name: 'About', exact: true }).click();
  await page.getByText(`Version ${version}`).waitFor();
  await page.getByRole('button', { name: 'Check for updates' }).click({ timeout: 5000 }).catch(() => {});
  await page.locator('#updates').getByRole('button', { name: 'Restart to update' }).waitFor({ timeout: 180_000 });
  if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, '30-update.png') });
  const closed = new Promise((r) => { app.once('close', r); });
  await page.locator('#updates').getByRole('button', { name: 'Restart to update' }).click().catch(() => {});
  await closed;
});
await wait('the update to go in', () => installed().startsWith('99.0.0'));
await wait('the app to open again', running);
await new Promise((r) => setTimeout(r, 5000));
run('taskkill', '/F', '/T', '/IM', 'NinjaCtrl Harness.exe');
await wait('it to close', () => !running());
await withApp(check);
console.log('Kept after the app updated itself');
server.closeAllConnections();
server.close();

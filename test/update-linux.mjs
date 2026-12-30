// On GitHub's Linux machine: the AppImage and the installed .deb each update themselves, and keep the chat and the key.
// It builds copies that look for updates on this computer. Never run it on someone's own computer: it installs a package.
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { existsSync, promises as fs, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

assert.ok(process.env.CI, 'only for GitHub\'s test machine');
const { _electron } = createRequire(import.meta.url)('playwright');
const { version, build } = JSON.parse(readFileSync('package.json', 'utf8'));
const wait = async (what, fn, seconds = 90) => { for (let i = 0; i < seconds * 2; i++) { if (await fn()) return; await new Promise((r) => setTimeout(r, 500)); } throw new Error(`Waited too long for ${what}`); };
const run = (file, ...args) => execFileSync(file, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], timeout: 600_000 });

const say = (text) => console.log(`${new Date().toISOString().slice(11, 19)} ${text}`);
/** Gives up on something that never ends, and shows what was still running. */
async function within(what, job, seconds = 60) {
  let timer;
  const late = new Promise((_, no) => { timer = setTimeout(() => { console.log(run('ps', '-eo', 'pid,ppid,stat,etimes,args', '--cols', '220').split('\n').filter((l) => /harness|AppImage|mount_|dpkg|pkexec/i.test(l)).join('\n')); no(new Error(`Waited too long for ${what}`)); }, seconds * 1000); });
  try { return await Promise.race([job, late]); } finally { clearTimeout(timer); }
}

const keys = [];
const server = createServer(async (req, res) => {
  if (req.url === '/v1/models') { keys.push(req.headers.authorization); res.setHeader('content-type', 'application/json'); return res.end('{"data":[{"id":"kept-model"}]}'); }
  const file = path.join('dist-next', path.basename(decodeURIComponent(new URL(req.url, 'http://x').pathname)));
  if (!/\.(yml|deb|AppImage)$/.test(file) || !existsSync(file)) { res.writeHead(404); return res.end(); }
  const data = await fs.readFile(file);
  res.setHeader('content-length', data.length);
  res.end(data);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const at = `http://127.0.0.1:${server.address().port}`;
for (const [out, v] of [['dist-now', version], ['dist-next', '99.0.0']]) {
  await fs.writeFile(`${out}.json`, JSON.stringify({ ...build, publish: { provider: 'generic', url: at }, directories: { output: out }, extraMetadata: { version: v } }));
  run('npx', 'electron-builder', '--linux', '--publish', 'never', '--config', `${out}.json`);
}
// Nobody can type a password here, so asking for it always succeeds.
await fs.writeFile('pkexec', '#!/bin/bash\n[ "$1" = --disable-internal-agent ] && shift\nexec sudo -n "$@"\n', { mode: 0o755 });
run('sudo', 'cp', 'pkexec', '/usr/bin/pkexec');

async function tryUpdate(kind, exe, installed, running) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), `${kind}-`));
  const env = { ...process.env, HARNESS_DATA: path.join(home, 'data'), XDG_CACHE_HOME: path.join(home, 'cache'), XDG_CONFIG_HOME: path.join(home, 'config') };
  const withApp = async (fn) => {
    say(`${kind}: opening`);
    const app = await _electron.launch({ executablePath: exe, args: [], env });
    app.process().stderr?.on('data', (d) => { if (/error|cannot|fail/i.test(d) && !/dbus|gpu|vaapi/i.test(d)) say(`app: ${String(d).trim().slice(0, 500)}`); });
    const gone = new Promise((r) => { app.process().once('exit', r); });
    try { const page = await app.firstWindow(); page.setDefaultTimeout(60_000); await page.getByRole('button', { name: 'Settings', exact: true }).click(); await fn(page, gone); } finally { say(`${kind}: closing`); app.close().catch(() => {}); await within('the app to close', gone); say(`${kind}: closed`); }
  };
  const check = async (page, v) => {
    await page.locator('#chats .chat').first().waitFor();
    const box = page.locator('#settings-body section').filter({ has: page.getByRole('heading', { name: 'Kept', exact: true }) });
    keys.length = 0;
    await box.getByRole('button', { name: 'Test' }).click();
    await box.getByText('Found 1 model').waitFor();
    assert.deepEqual(keys, ['Bearer key-to-keep']);
    await page.getByRole('button', { name: 'About', exact: true }).click();
    await page.getByText(`Version ${v}`, { exact: true }).waitFor();
  };
  await withApp(async (page) => {
    await page.locator('#settings [data-close]').click();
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
  await withApp(async (page, gone) => {
    await check(page, version);
    await page.getByRole('button', { name: 'Check for updates' }).click({ timeout: 5000 }).catch(() => {});
    const go = page.locator('#updates').getByRole('button', { name: 'Restart to update' });
    await go.waitFor({ timeout: 120_000 });
    if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, `60-update-${kind}.png`) });
    say(`ready to update`);
    go.click().catch(() => {});
    await within('the app to make way for the new version', gone);
  });
  await wait('the update to go in', installed);
  await wait('the app to open again', running);
  await new Promise((r) => setTimeout(r, 4000));
  assert.ok(running(), 'the app stays open');
  try { run('pkill', '-f', 'ninjactrl-harness'); } catch { /* checked below */ }
  await wait('it to close', () => !running());
  await withApp((page) => check(page, '99.0.0'));
  console.log(`The ${kind} updates itself and keeps the chat and the key.`);
}
/** The app that opened again, not this test or its parents. */
const open = (start) => { try { return run('pgrep', '-af', 'ninjactrl-harness').split('\n').some((l) => l.replace(/^\d+ /, '').startsWith(start)); } catch { return false; } };

const image = path.join(await fs.mkdtemp(path.join(os.tmpdir(), 'my apps ')), 'Harness.AppImage');
await fs.copyFile('dist-now/NinjaCtrl-Harness.AppImage', image);
await fs.chmod(image, 0o755);
const next = (await fs.stat('dist-next/NinjaCtrl-Harness.AppImage')).size;
await tryUpdate('AppImage', image, async () => (await fs.stat(image).catch(() => null))?.size === next, () => open('/tmp/.mount_'));

run('sudo', 'dpkg', '-i', 'dist-now/NinjaCtrl-Harness.deb');
await tryUpdate('deb', '/opt/NinjaCtrl Harness/ninjactrl-harness', () => run('dpkg-query', '-W', '-f', '${Version}', 'ninjactrl-harness') === '99.0.0', () => open('/opt/NinjaCtrl'));
server.closeAllConnections();
server.close();

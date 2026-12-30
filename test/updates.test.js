import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { Updates } from '../src/core/updates.js';

const require = createRequire(import.meta.url);

function setup(check) {
  const updater = Object.assign(new EventEmitter(), { installed: null, quitAndInstall(...a) { this.installed = a; }, checkForUpdates: () => check(updater) });
  const seen = [];
  const u = new Updates({ updater, current: '1.0.0', changed: () => seen.push(u.state().status) });
  return { u, updater, seen };
}

test('an update downloads, shows its notes as text, and goes in only when asked', async () => {
  const info = { version: '1.1.0', releaseNotes: '<ul><li>Faster <b>chats</b></li></ul><script>x()</script>' };
  const { u, updater, seen } = setup(async (e) => {
    e.emit('update-available', info);
    e.emit('download-progress', { percent: 40.4 });
    return { downloadPromise: Promise.resolve().then(() => e.emit('update-downloaded', info)) };
  });
  assert.throws(() => u.install(), /no update/);
  await u.check();
  assert.deepEqual([...new Set(seen)], ['checking', 'downloading', 'ready']);
  assert.deepEqual([u.state().version, u.state().notes, updater.installed], ['1.1.0', '- Faster chats', null]);
  u.install();
  // The answer goes out first.
  await new Promise((r) => setTimeout(r, 600));
  assert.deepEqual(updater.installed, [true, true]);
});

test('1.2.0 on Linux finds nothing new in a release for Windows only, and no error', async (t) => {
  const { HttpError } = require('builder-util-runtime');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'harness-linux-'));
  const before = { APPIMAGE: process.env.APPIMAGE, TEST_UPDATER_ARCH: process.env.TEST_UPDATER_ARCH };
  Object.assign(process.env, { APPIMAGE: path.join(dir, 'app.AppImage'), TEST_UPDATER_ARCH: 'x64' });
  t.after(async () => {
    for (const [k, v] of Object.entries(before)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    await fs.rm(dir, { recursive: true, force: true });
  });
  const file = await fs.readFile(new URL('../build/latest-linux.yml', import.meta.url), 'utf8');
  const feed = '<feed><entry><title>1.3.0</title><link href="https://github.com/ninjactrl/harness/releases/tag/v1.3.0"/><content>New</content></entry></feed>';

  /** The updater that 1.2.0 really uses, with a stand-in for GitHub where 1.3.0 is the newest release. */
  const look = async (kind, linuxFile) => {
    const Updater = require(`electron-updater/out/${kind}`)[kind];
    const updater = new Updater(null, { version: '1.2.0', name: 'harness', isPackaged: true, userDataPath: dir, baseCachePath: dir, whenReady: async () => {}, onQuit() {} });
    const asked = [];
    updater._testOnlyOptions = { platform: 'linux' };
    updater.httpExecutor = { request: async (o) => {
      asked.push(o.path.split('?')[0]);
      if (o.path.includes('.atom')) return feed;
      if (o.path.endsWith('/releases/latest')) return '{"tag_name":"v1.3.0"}';
      if (o.path.includes('/v1.3.0/latest-linux.yml') && linuxFile) return linuxFile;
      throw new HttpError(404);
    } };
    updater.setFeedURL({ provider: 'github', owner: 'ninjactrl', repo: 'harness' });
    const u = new Updates({ updater, current: '1.2.0' });
    await u.check();
    assert.ok(asked.includes('/ninjactrl/harness/releases/download/v1.3.0/latest-linux.yml'), asked.join(' '));
    return u.state();
  };

  for (const kind of ['AppImageUpdater', 'DebUpdater']) {
    const s = await look(kind, file);
    assert.deepEqual([s.status, s.error], ['latest', null], kind);
    // Without the file, the person sees an error.
    assert.equal((await look(kind, null)).status, 'error', kind);
  }
  const flow = await fs.readFile(new URL('../.github/workflows/windows.yml', import.meta.url), 'utf8');
  assert.match(flow, /gh release create "\$v" app\/\* build\/latest-linux\.yml /);
});

test('no internet is only mentioned when the person asked', async (t) => {
  const { u } = setup(async () => { throw Object.assign(new Error('getaddrinfo ENOTFOUND github.com'), { code: 'ENOTFOUND' }); });
  await u.check();
  assert.match(u.state().error, /can't be reached/);
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const quiet = setup(async () => { throw new Error('boom'); });
  quiet.u.start();
  t.mock.timers.tick(6000);
  await new Promise((r) => setImmediate(r));
  quiet.u.stop();
  assert.deepEqual([quiet.seen, quiet.u.state().error], [['checking', 'idle'], null]);
  assert.throws(() => new Updates({ updater: null, current: '1' }).check(), /installed app/);
});

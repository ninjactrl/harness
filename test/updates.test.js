import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Updates } from '../src/core/updates.js';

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

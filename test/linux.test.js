import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import { cleanEnv, knowsKeyring, setAutostart, shellPath } from '../src/core/linux.js';
import { Updates } from '../src/core/updates.js';
import { phoneCalls } from '../src/core/remote.js';

const linux = process.platform === 'linux';

test('commands don\'t get an AppImage\'s own libraries', () => {
  const env = { APPDIR: '/tmp/.mount_x', APPIMAGE: '/home/a/app.AppImage', PATH: '/tmp/.mount_x:/tmp/.mount_x/usr/sbin:/usr/bin', LD_LIBRARY_PATH: '/tmp/.mount_x/usr/lib', XDG_DATA_DIRS: '/tmp/.mount_x/usr/share/::/usr/share/', HOME: '/home/a' };
  cleanEnv(env);
  assert.deepEqual(env, { APPIMAGE: '/home/a/app.AppImage', PATH: '/usr/bin', XDG_DATA_DIRS: '/usr/share/', HOME: '/home/a' });
  const plain = { PATH: '/usr/bin', LD_LIBRARY_PATH: '/mine' };
  cleanEnv(plain);
  assert.deepEqual(plain, { PATH: '/usr/bin', LD_LIBRARY_PATH: '/mine' });
});

test('the keyring is looked for on lesser known desktops too', () => {
  assert.equal(knowsKeyring({ XDG_CURRENT_DESKTOP: 'ubuntu:GNOME' }), true);
  assert.equal(knowsKeyring({ XDG_CURRENT_DESKTOP: 'KDE' }), true);
  assert.equal(knowsKeyring({ XDG_CURRENT_DESKTOP: 'sway' }), false);
  assert.equal(knowsKeyring({}), false);
});

test('the app starts with the desktop, and stops doing so', async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'config-'));
  const file = path.join(home, 'autostart', 'ninjactrl-harness.desktop');
  await setAutostart(true, '/opt/NinjaCtrl Harness/100% $x', { XDG_CONFIG_HOME: home });
  assert.match(await fs.readFile(file, 'utf8'), /^Exec="\/opt\/NinjaCtrl Harness\/100%% \\\\\$x" --hidden$/m);
  if (linux) try { execFileSync('desktop-file-validate', [file]); } catch (err) { if (err.code !== 'ENOENT') throw err; }
  await setAutostart(false, '', { XDG_CONFIG_HOME: home });
  await setAutostart(false, '', { XDG_CONFIG_HOME: home });
  await assert.rejects(fs.stat(file));
});

test('programs from the shell\'s own settings are found', { skip: !linux }, async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'home-'));
  await fs.writeFile(path.join(home, '.bashrc'), 'echo hello\nexport PATH="/from/nvm:$PATH"\n');
  await fs.writeFile(path.join(home, '.bash_profile'), '. ~/.bashrc\n');
  const found = (await shellPath({ HOME: home, SHELL: '/bin/bash', PATH: '/usr/bin:/only/here' })).split(':');
  assert.ok(found.indexOf('/from/nvm') < found.indexOf('/usr/bin') && found.includes('/only/here'), found.join(':'));
  // A shell that hangs or is missing changes nothing.
  assert.equal(await shellPath({ SHELL: '/nothing', PATH: '/usr/bin' }), '/usr/bin');
  await fs.writeFile(path.join(home, '.bash_profile'), 'sleep 30\n');
  assert.equal(await shellPath({ HOME: home, SHELL: '/bin/bash', PATH: '/usr/bin' }, 0.5), '/usr/bin');
});

test('an update that needs the computer\'s password isn\'t started from a phone or when closing', () => {
  const on = {};
  const updater = { on: (e, fn) => { on[e] = fn; }, quitAndInstall: () => assert.fail('not from a phone') };
  const updates = new Updates({ updater, current: '1.0.0', password: true });
  assert.equal(updater.autoInstallOnAppQuit, false);
  on['update-downloaded']({ version: '1.1.0' });
  assert.equal(updates.state().password, true);
  assert.throws(() => phoneCalls({ state: () => ({}) }, () => updates).updateInstall(), /at your computer/);
});

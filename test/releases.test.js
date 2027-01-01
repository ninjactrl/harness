import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { Harness } from '../src/core/harness.js';
import { phoneCalls } from '../src/core/remote.js';
import { RECIPE, repoOf } from '../src/core/releases.js';

const tmp = () => fs.mkdtemp(path.join(os.tmpdir(), 'harness-'));
const lock = { available: () => true, encrypt: (s) => Buffer.from(s).toString('base64'), decrypt: (s) => Buffer.from(s, 'base64').toString() };
/** GitHub runs a release's steps in bash. On Windows it comes with Git, where even the smallest copy has it under the name sh. */
const bash = () => (process.platform === 'win32' ? path.resolve(execFileSync('git', ['--exec-path'], { encoding: 'utf8' }).trim(), '../../../usr/bin/sh.exe') : 'bash');
const NANO = { model: { provider: 'nano', id: 'cloud' } };

async function repo(url) {
  const folder = await tmp();
  await fs.mkdir(path.join(folder, '.git'));
  await fs.writeFile(path.join(folder, '.git', 'config'), `[core]\n\tbare = false\n[remote "other"]\n\turl = https://github.com/wrong/one.git\n[remote "origin"]\n\turl = ${url}\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n[branch "main"]\n\tremote = origin\n`);
  return folder;
}

test('the GitHub repository of a folder is found', async () => {
  for (const url of ['https://github.com/octo/my.app.git', 'https://github.com/octo/my.app', 'https://octo@github.com/octo/my.app.git', 'git@github.com:octo/my.app.git', 'ssh://git@github.com/octo/my.app']) assert.equal(repoOf(await repo(url)), 'octo/my.app', url);
  for (const url of ['https://gitlab.com/octo/app.git', 'https://github.com.evil.example/octo/app.git', '/srv/app']) assert.equal(repoOf(await repo(url)), null, url);
  assert.equal(repoOf(await tmp()), null);
  const folder = await repo('https://github.com/octo/app.git');
  await fs.mkdir(path.join(folder, 'src', 'deep'), { recursive: true });
  assert.equal(repoOf(path.join(folder, 'src', 'deep')), 'octo/app');
  // A second working copy, as "git worktree" makes it.
  const inner = path.join(folder, '.git', 'worktrees', 'two');
  await fs.mkdir(inner, { recursive: true });
  await fs.writeFile(path.join(inner, 'commondir'), '../..\n');
  const two = await tmp();
  await fs.writeFile(path.join(two, '.git'), `gitdir: ${inner}\n`);
  assert.equal(repoOf(two), 'octo/app');
});

test('the switch counts for one repository, from a phone too, and stays after a restart', async (t) => {
  const seen = [];
  const events = [];
  const fetch = async (url, o) => {
    if (String(url).includes('/models')) return Response.json({ data: [{ id: 'cloud' }] });
    seen.push(JSON.parse(o.body));
    return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } });
  };
  const options = { dataDir: await tmp(), lock, fetch, presets: [{ id: 'nano', name: 'Nano', type: 'openai', baseURL: 'https://nano.test/v1' }], emit: (e) => events.push(e) };
  let h = new Harness(options);
  await h.start();
  t.after(() => h.close());
  const app = await repo('https://github.com/Octo/App.git');
  const one = await h.createChat({ folder: app });
  const two = await h.createChat({ folder: app });
  const other = await h.createChat({ folder: await repo('https://github.com/octo/site.git') });
  const plain = await h.createChat({ folder: await tmp() });
  const told = async (id) => {
    await h.send(id, 'go', NANO);
    const { messages, tools } = seen.at(-1);
    const says = messages[0].content.includes('Test and release on GitHub');
    assert.equal(tools.some((x) => x.function.name === 'release_recipe'), says);
    return says;
  };
  assert.deepEqual(h.chat(one).releases, { repo: 'Octo/App', on: false });
  assert.equal(await told(one), false);

  await phoneCalls(h).setReleases(one, true);
  assert.deepEqual(events.findLast((e) => e.type === 'releases'), { type: 'releases', repo: 'Octo/App', on: true });
  assert.deepEqual([await told(one), await told(two), await told(other), await told(plain)], [true, true, false, false]);
  assert.match(seen.at(-4).messages[0].content, /this repository, Octo\/App/);
  await assert.rejects(h.setReleases(plain, true), /isn't in a GitHub repository/);

  h.close();
  h = new Harness(options);
  await h.start();
  assert.deepEqual([h.chat(two).releases.on, h.chat(other).releases.on], [true, false]);
  await h.setReleases(two, false);
  assert.equal(await told(one), false);
});

test('a chat opened from a repository has the switch on, until the person turns it off', async (t) => {
  const dataDir = await tmp();
  const options = { dataDir, lock, fetch: async () => Response.json([]) };
  let h = new Harness(options);
  t.after(() => h.close());
  await h.start();
  // Stands in for downloading the repository.
  const folder = await repo('https://github.com/Octo/App.git');
  const plain = await tmp();
  h.github.open = async (name) => (name === 'octo/app' ? folder : plain);
  const open = async (name = 'octo/app') => h.chat((await h.openRepo(name)).chat).releases;
  assert.deepEqual(await open(), { repo: 'Octo/App', on: true });
  assert.deepEqual(await open('no/remote'), { repo: null, on: false });
  // A chat started from a folder doesn't turn it on by itself.
  assert.equal(h.chat(await h.createChat({ folder: await repo('https://github.com/octo/other.git') })).releases.on, false);
  const id = (await h.openRepo('octo/app')).chat;
  await h.setReleases(id, false);
  h.close();
  h = new Harness(options);
  await h.start();
  h.github.open = async () => folder;
  assert.equal((await open()).on, false, 'a no is remembered');
  await h.setReleases((await h.openRepo('octo/app')).chat, true);
  assert.equal((await open()).on, true);
});

test('the workflow for new projects publishes a new version once, with its notes', async () => {
  const flow = RECIPE.split('.github/workflows/windows.yml:\n\n')[1];
  assert.match(flow, /needs: build/);
  assert.match(flow, /GH_TOKEN: '\$\{\{ github\.token \}\}'/);
  const script = flow.split('      - run: |\n')[1].replace(/^ {10}/gm, '');
  const dir = await tmp();
  await fs.mkdir(path.join(dir, 'app'));
  await fs.writeFile(path.join(dir, 'app', 'Setup.exe'), '');
  await fs.writeFile(path.join(dir, 'package.json'), '{"version":"1.2.0"}');
  await fs.writeFile(path.join(dir, 'CHANGELOG.md'), '# Changes\r\n\r\n## 1.2.0\r\n\r\n- New button\r\n\r\n## 1.1.0\r\n\r\n- Old\r\n');
  // Stands in for gh: a version is out once it was made.
  await fs.writeFile(path.join(dir, 'gh'), '#!/bin/sh\nif [ "$2" = view ]; then test -f "out-$3"; else echo "$@" > "out-$3"; fi\n', { mode: 0o755 });
  await fs.writeFile(path.join(dir, 'step.sh'), script);
  const shell = bash();
  const run = () => execFileSync(shell, ['-e', 'step.sh'], { cwd: dir, encoding: 'utf8', stdio: 'pipe', env: { ...process.env, PATH: [dir, path.dirname(shell), process.env.PATH].join(path.delimiter), GITHUB_SHA: 'abc', GITHUB_REPOSITORY: 'octo/app' } });
  run();
  assert.match(await fs.readFile(path.join(dir, 'out-v1.2.0'), 'utf8'), /release create v1\.2\.0 app\/Setup\.exe --target abc --title app 1\.2\.0/);
  assert.equal((await fs.readFile(path.join(dir, 'notes.md'), 'utf8')).trim(), '- New button');
  assert.match(run(), /already out/);
  await fs.writeFile(path.join(dir, 'package.json'), '{"version":"1.3.0"}');
  assert.throws(run, (err) => /says nothing about 1\.3\.0/.test(err.stdout));
});

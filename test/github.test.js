import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { GitHub } from '../src/core/github.js';
import { Harness } from '../src/core/harness.js';
import { phoneCalls } from '../src/core/remote.js';
import { Node } from '../src/core/node.js';
import { runCommand } from '../src/core/tools.js';
import { bareComputer } from './bare.mjs';
import { standIn } from './stand-in.mjs';

const windows = process.platform === 'win32';
const tmp = () => fs.mkdtemp(path.join(os.tmpdir(), 'harness-'));
const lock = { available: () => true, encrypt: (s) => Buffer.from(s).toString('base64'), decrypt: (s) => Buffer.from(s, 'base64').toString() };
const until = async (fn) => { for (let i = 0; i < 400; i++) { if (await fn()) return; await new Promise((r) => setTimeout(r, 20)); } assert.fail('waited too long'); };

function setEnv(t, values) {
  for (const [k, v] of Object.entries(values)) { const before = process.env[k]; process.env[k] = v; t.after(() => { if (before === undefined) delete process.env[k]; else process.env[k] = before; }); }
}

/** The computer running the tests may have its own GitHub key set. */
function noKey(t) { for (const k of ['GH_TOKEN', 'GITHUB_TOKEN']) { const before = process.env[k]; delete process.env[k]; if (before !== undefined) t.after(() => { process.env[k] = before; }); } }

const REPOS = {
  octo: [{ full_name: 'octo/app', private: true, pushed_at: '2026-01-02' }, { full_name: 'other/site', private: false, pushed_at: '2026-01-05' }],
  other: [{ full_name: 'other/site', private: false, pushed_at: '2026-01-05' }, { full_name: 'team/tool', private: true, pushed_at: '2026-01-01' }],
};
const answer = (url, login) => Response.json(url.includes('/repos') ? REPOS[login] : { id: login.length, login, name: `The ${login}` });

/** Puts a stand-in for Git, and one for gh that prints its key, first on the path. */
async function setup(t, accounts = [], signIn = '0') {
  noKey(t);
  const bin = await tmp();
  const home = await tmp();
  await standIn(bin, 'git', await fs.readFile(new URL('fake-git.mjs', import.meta.url), 'utf8'));
  await standIn(bin, 'gh', 'console.log(`key ${process.env.GH_TOKEN ?? ""}`);\n');
  await fs.writeFile(path.join(home, 'accounts.json'), JSON.stringify(accounts));
  setEnv(t, { PATH: `${bin}${path.delimiter}${process.env.PATH}`, FAKE_GIT: home, FAKE_SIGNIN: signIn });
  let picked = null;
  const asked = [];
  const fetch = async (url, { headers }) => { asked.push([url, headers.authorization]); return answer(url, headers.authorization.split('_').at(-1)); };
  const g = new GitHub({ dataDir: await tmp(), fetch, node: null, chosen: () => picked, choose: async (l) => { picked = l; } });
  t.after(() => g.cancel());
  return { g, asked, log: async () => (await fs.readFile(path.join(home, 'log'), 'utf8')).trim().split('\n').map((l) => JSON.parse(l)) };
}

test('someone who already uses Git with GitHub is signed in from the start', async (t) => {
  const { g, asked } = await setup(t, ['octo', 'other']);
  await g.refresh();
  assert.deepEqual([g.state().status, g.state().login], ['in', 'octo']);
  await g.use('other');
  await g.refresh();
  assert.equal(g.state().login, 'other');
  assert.deepEqual(await g.repos(), [{ name: 'other/site', private: false, account: 'other' }, { name: 'octo/app', private: true, account: 'octo' }, { name: 'team/tool', private: true, account: 'other' }]);
  assert.deepEqual(asked.map((a) => a[1]).sort(), ['Bearer gho_secret_octo', 'Bearer gho_secret_other']);
  await g.signOut('other');
  assert.equal(g.state().login, 'octo');
  assert.doesNotMatch(JSON.stringify(g.state()), /gho_/);
});

test('signing in waits for the browser, uses the new account, and can be cancelled', async (t) => {
  const { g, log } = await setup(t, ['octo'], '200');
  await g.refresh();
  const job = g.signIn();
  await until(() => g.state().status === 'signin');
  await assert.rejects(g.signIn(), /Already/);
  assert.equal(await job, 'second');
  assert.equal(g.state().login, 'second');
  process.env.FAKE_SIGNIN = 'never';
  const stop = new AbortController();
  const again = g.signIn(stop.signal);
  await until(() => g.state().status === 'signin');
  // Cancelled once the sign-in is really waiting.
  await until(async () => (await log()).filter((l) => l.args.includes('login')).length === 2);
  stop.abort();
  await assert.rejects(again, /Cancelled/);
  assert.deepEqual([g.state().status, g.state().error], ['in', null]);
});

test('commands get the account and a name for commits, only gh gets the key, and nobody sees it', async (t) => {
  const { g, log } = await setup(t, ['octo']);
  const folder = await tmp();
  const run = async (command) => runCommand(command, { ...await g.prepare(command, folder), folder });
  assert.match((await run('git push')).output, /git ran push/);
  const push = (await log()).at(-1);
  // Settings that were already there stay.
  assert.partialDeepStrictEqual(push.config, { 'credential.https://github.com.helper': 'manager', 'credential.https://github.com.username': 'octo', 'user.name': 'The octo', 'user.email': '4+octo@users.noreply.github.com' });
  assert.equal(push.token, undefined);
  assert.equal((await run('gh auth token')).output, 'key [key]\n[Exit code 0]');
  assert.equal((await run(windows ? 'echo "$env:GH_TOKEN" .github' : 'echo "$GH_TOKEN" .github')).output, '.github\n[Exit code 0]');
});

test('several repositories are worked on side by side, each with its own account', async (t) => {
  const { g, log } = await setup(t, ['octo', 'other']);
  await g.refresh();
  const base = await tmp();
  const [app, tool, site] = [await g.open('octo/app', 'octo', base), await g.open('team/tool', 'other', base), await g.open('https://github.com/other/site.git', null, base)];
  assert.deepEqual([app, tool, site], ['octo/app', 'team/tool', 'other/site'].map((r) => path.join(base, r)));
  const used = async (folder) => { await runCommand('git push', { ...await g.prepare('git push', folder), folder }); return (await log()).at(-1).config['credential.https://github.com.username']; };
  assert.deepEqual([await used(app), await used(tool), await used(site)], ['octo', 'other', 'other']);
  // A folder from elsewhere goes to its owner.
  await fs.rm(path.join(site, '.git', 'user'));
  assert.equal(await used(site), 'other');
  const clones = (await log()).filter((l) => l.args[0] === 'clone').length;
  assert.equal(await g.open('octo/app', 'octo', base), app);
  assert.equal((await log()).filter((l) => l.args[0] === 'clone').length, clones);
  await assert.rejects(g.open('octo/missing', 'octo', base), /not found/);
  assert.deepEqual(await fs.readdir(path.join(base, 'octo')), ['app']);
  await fs.mkdir(path.join(base, 'octo', 'full'));
  await fs.writeFile(path.join(base, 'octo', 'full', 'x'), '');
  await assert.rejects(g.open('octo/full', 'octo', base), /already has other files/);
  for (const bad of ['app', 'a/..', '../b', '--upload-pack=x/y z', 'https://evil.example/a/b']) await assert.rejects(g.open(bad, null, base), /owner\/name/);
});

test('a phone opens a repository, also when the download outlasts its connection', async (t) => {
  await setup(t, ['octo']);
  const h = new Harness({ dataDir: await tmp(), lock, fetch: async () => Response.json([]) });
  t.after(() => h.close());
  await h.start();
  await h.setRepoFolder(await tmp());
  await until(() => h.state().github);
  const phone = phoneCalls(h);
  assert.equal(phone.state().github, true);
  assert.deepEqual(await h.openRepo('octo/app', 'octo', 0), { waiting: true });
  const { chat } = await phone.openRepo('octo/app', 'octo');
  assert.equal(h.chat(chat).folder, path.join(h.repoFolder, 'octo', 'app'));
  assert.equal(h.state().chats.length, 1);
});

test('a model can ask to sign in, which always asks first', async (t) => {
  await setup(t, []);
  const events = [];
  const replies = [{ tool_calls: [{ index: 0, id: 'c1', function: { name: 'github_sign_in', arguments: '{}' } }] }, { content: 'ok' }];
  const fetch = async (url) => {
    if (String(url).includes('/models')) return Response.json({ data: [{ id: 'cloud' }] });
    const delta = replies.shift();
    return new Response(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: delta.content ? 'stop' : 'tool_calls' }] })}\n\ndata: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } });
  };
  const h = new Harness({ dataDir: await tmp(), lock, fetch, presets: [{ id: 'nano', name: 'Nano', type: 'openai', baseURL: 'https://nano.test/v1' }], emit: (e) => { events.push(e); if (e.type === 'ask') setImmediate(() => h.approve(e.id, true)); } });
  await h.start();
  t.after(() => h.close());
  const id = await h.createChat({ folder: await tmp() });
  await h.send(id, 'push it', { model: { provider: 'nano', id: 'cloud' }, mode: 'full' });
  assert.equal(events.filter((e) => e.type === 'ask').length, 1);
  assert.match(h.chat(id).messages[2].results[0].output, /Signed in to GitHub as octo/);
});

test('opening a repository again brings the newest files, and keeps work that never reached GitHub', async (t) => {
  noKey(t);
  const base = await tmp();
  const remote = await tmp();
  const other = await tmp();
  const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', '-c', 'core.autocrlf=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const write = (dir, name, text) => fs.writeFile(path.join(dir, name), text);
  const text = async (dir, name) => (await fs.readFile(path.join(dir, name), 'utf8')).replaceAll('\r', '');
  git(remote, 'init', '--quiet', '--bare', '--initial-branch=main');
  git(other, 'clone', '--quiet', remote, '.');
  await write(other, 'a.txt', 'one\n');
  git(other, 'add', '-A');
  git(other, 'commit', '--quiet', '-m', 'first');
  git(other, 'push', '--quiet', 'origin', 'HEAD:main');
  const folder = path.join(base, 'octo', 'app');
  await fs.mkdir(folder, { recursive: true });
  git(folder, 'clone', '--quiet', remote, '.');
  // The app and this test have to agree on line endings.
  git(folder, 'config', 'core.autocrlf', 'false');
  // Work that stayed here: a commit, a change and a new file. Meanwhile GitHub moved on.
  await write(folder, 'mine.txt', 'committed\n');
  git(folder, 'add', '-A');
  git(folder, 'commit', '--quiet', '-m', 'only here');
  await write(folder, 'a.txt', 'changed here\n');
  await write(folder, 'new.txt', 'new\n');
  await write(other, 'a.txt', 'two\n');
  git(other, 'commit', '--quiet', '-am', 'second');
  git(other, 'push', '--quiet', 'origin', 'HEAD:main');

  const g = new GitHub({ dataDir: await tmp(), fetch: async () => Response.json([]), node: null, chosen: () => null, choose: async () => {} });
  const notes = [];
  assert.equal(await g.open('octo/app', null, base, { notes, busy: () => true }), folder);
  assert.match(notes.pop(), /still working/);
  assert.equal(await text(folder, 'a.txt'), 'changed here\n');

  await g.open('octo/app', null, base, { notes });
  assert.equal(await text(folder, 'a.txt'), 'two\n');
  assert.equal(git(folder, 'rev-parse', 'HEAD'), git(other, 'rev-parse', 'HEAD'));
  assert.equal(git(folder, 'status', '--porcelain'), '');
  const backup = /branch (harness-backup\/\d+)/.exec(notes[0])[1];
  assert.equal(git(folder, 'show', `${backup}:mine.txt`).trim(), 'committed');
  // The change and the new file are in the stash. a.txt changed on GitHub too, so putting it back is for the person or a model to decide.
  assert.deepEqual([git(folder, 'show', 'stash@{0}:a.txt'), git(folder, 'show', 'stash@{0}^3:new.txt')].map((t) => t.trim()), ['changed here', 'new']);

  // Nothing of its own: it just updates. Without GitHub, it opens the old copy and says so.
  notes.length = 0;
  await g.open('octo/app', null, base, { notes });
  assert.deepEqual(notes, []);
  // A file Git was told to ignore here is not overwritten, even when GitHub now has one by that name.
  await write(folder, '.git/info/exclude', 'keys.txt\n');
  await write(folder, 'keys.txt', 'mine\n');
  await write(other, 'keys.txt', 'theirs\n');
  git(other, 'add', '-A');
  git(other, 'commit', '--quiet', '-m', 'third');
  git(other, 'push', '--quiet', 'origin', 'HEAD:main');
  await g.open('octo/app', null, base, { notes });
  assert.match(notes.pop(), /copy from last time/);
  assert.equal(await text(folder, 'keys.txt'), 'mine\n');
  await fs.rm(remote, { recursive: true, force: true });
  await g.open('octo/app', null, base, { notes });
  assert.match(notes[0], /copy from last time/);
});

test('without Git, gh or Node.js on the computer, the app gets its own copies and commands use them', { skip: !process.env.REAL_TUNNEL }, async (t) => {
  noKey(t);
  setEnv(t, { PATH: await bareComputer(), GCM_INTERACTIVE: '0' });
  const dataDir = await tmp();
  const folder = await tmp();
  const g = new GitHub({ dataDir, fetch, node: new Node({ dataDir, fetch }), chosen: () => null, choose: async () => {} });
  const run = async (command) => runCommand(command, { ...await g.prepare(command, folder), folder });
  // On Linux, the part that signs in only comes once someone wants to.
  if (!windows) { assert.equal((await g.git({ download: false })).folder, null); await g.git(); }
  const out = (await run('git init -q; git -c "alias.hi=!echo hooks work" hi; git credential-manager --version; gh --version; node --version; npm --version')).output;
  console.log(out);
  assert.match(out, /hooks work[\s\S]*\d+\.\d+\.\d+[\s\S]*gh version 2\.108\.0[\s\S]*v24\.24\.0[\s\S]*Exit code 0/);
  // A made-up sign-in goes through the real credential manager and Windows, and comes back out.
  const { file, env } = await g.git();
  const manager = (args, input) => { const p = promisify(execFile)(file, ['credential-manager', ...args], { windowsHide: true, env: { ...process.env, ...env } }); p.child.stdin.end(input ?? ''); return p; };
  await manager(['store'], 'protocol=https\nhost=github.com\nusername=harness-test\npassword=gho_madeup123\n\n');
  t.after(() => manager(['github', 'logout', 'harness-test']).catch(() => {}));
  await g.refresh();
  assert.ok(g.state().accounts.includes('harness-test'));
  await g.use('harness-test');
  assert.equal((await run('gh auth token')).output, '[key]\n[Exit code 0]');
  await g.signOut('harness-test');
  assert.ok(!g.state().accounts.includes('harness-test'));
});

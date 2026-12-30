import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { GitHub } from '../src/core/github.js';
import { Harness } from '../src/core/harness.js';
import { Node } from '../src/core/node.js';
import { runCommand } from '../src/core/tools.js';

const windows = process.platform === 'win32';
const tmp = () => fs.mkdtemp(path.join(os.tmpdir(), 'harness-'));
const lock = { available: () => true, encrypt: (s) => Buffer.from(s).toString('base64'), decrypt: (s) => Buffer.from(s, 'base64').toString() };
const until = async (fn) => { for (let i = 0; i < 400; i++) { if (fn()) return; await new Promise((r) => setTimeout(r, 20)); } assert.fail('waited too long'); };

function setEnv(t, values) {
  for (const [k, v] of Object.entries(values)) { const before = process.env[k]; process.env[k] = v; t.after(() => { if (before === undefined) delete process.env[k]; else process.env[k] = before; }); }
}

/** The computer running the tests may have its own GitHub key set. */
function noKey(t) { for (const k of ['GH_TOKEN', 'GITHUB_TOKEN']) { const before = process.env[k]; delete process.env[k]; if (before !== undefined) t.after(() => { process.env[k] = before; }); } }

/** Puts a stand-in for Git, and one for gh that prints its key, first on the path. */
async function setup(t, accounts = [], signIn = '0') {
  noKey(t);
  const bin = await tmp();
  const home = await tmp();
  await fs.copyFile(fileURLToPath(new URL('fake-git.mjs', import.meta.url)), path.join(bin, 'git.mjs'));
  await fs.writeFile(path.join(bin, 'git'), `#!/bin/sh\nexec "${process.execPath}" "${path.join(bin, 'git.mjs')}" "$@"\n`, { mode: 0o755 });
  await fs.writeFile(path.join(bin, 'gh'), '#!/bin/sh\necho "key $GH_TOKEN"\n', { mode: 0o755 });
  await fs.writeFile(path.join(home, 'accounts.json'), JSON.stringify(accounts));
  setEnv(t, { PATH: `${bin}${path.delimiter}${process.env.PATH}`, FAKE_GIT: home, FAKE_SIGNIN: signIn });
  let picked = null;
  const asked = [];
  const fetch = async (url, { headers }) => { asked.push([url, headers.authorization]); return Response.json(url.includes('/repos') ? [{ full_name: 'octo/app', private: true }] : { id: 7, login: 'octo', name: 'Octo Cat' }); };
  const g = new GitHub({ dataDir: await tmp(), fetch, node: null, chosen: () => picked, choose: async (l) => { picked = l; } });
  t.after(() => g.cancel());
  return { g, asked, log: async () => (await fs.readFile(path.join(home, 'log'), 'utf8')).trim().split('\n').map((l) => JSON.parse(l)) };
}

test('someone who already uses Git with GitHub is signed in from the start', { skip: windows }, async (t) => {
  const { g, asked } = await setup(t, ['octo', 'other']);
  await g.refresh();
  assert.deepEqual([g.state().status, g.state().login], ['in', 'octo']);
  await g.use('other');
  await g.refresh();
  assert.equal(g.state().login, 'other');
  assert.deepEqual(await g.repos(), [{ name: 'octo/app', private: true }]);
  assert.equal(asked[0][1], 'Bearer gho_secret_other');
  await g.signOut('other');
  assert.equal(g.state().login, 'octo');
  assert.doesNotMatch(JSON.stringify(g.state()), /gho_/);
});

test('signing in waits for the browser, uses the new account, and can be cancelled', { skip: windows }, async (t) => {
  const { g } = await setup(t, ['octo'], '200');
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
  await new Promise((r) => setTimeout(r, 100));
  stop.abort();
  await assert.rejects(again, /Cancelled/);
  assert.deepEqual([g.state().status, g.state().error], ['in', null]);
});

test('commands get the account and a name for commits, only gh gets the key, and nobody sees it', { skip: windows }, async (t) => {
  const { g, log } = await setup(t, ['octo']);
  const folder = await tmp();
  const run = async (command) => runCommand(command, { ...await g.prepare(command, folder), folder });
  assert.match((await run('git push')).output, /git ran push/);
  const push = (await log()).at(-1);
  // Settings that were already there stay.
  assert.partialDeepStrictEqual(push.config, { 'credential.https://github.com.helper': 'manager', 'credential.https://github.com.username': 'octo', 'user.name': 'Octo Cat', 'user.email': '7+octo@users.noreply.github.com' });
  assert.equal(push.token, undefined);
  assert.equal((await run('gh auth token')).output, 'key [key]\n[Exit code 0]');
  assert.equal((await run('echo "$GH_TOKEN" .github')).output, '.github\n[Exit code 0]');
  assert.equal(await g.clone('https://github.com/octo/app.git', folder), path.join(folder, 'app'));
  for (const bad of ['app', 'a/..', '--upload-pack=x/y z', 'https://evil.example/a/b']) await assert.rejects(g.clone(bad, folder), /owner\/name/);
});

test('a model can ask to sign in, which always asks first', { skip: windows }, async (t) => {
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

test('without Git, gh or Node.js on the computer, the app gets its own copies and commands use them', { skip: !(process.env.REAL_TUNNEL && windows) }, async (t) => {
  noKey(t);
  setEnv(t, { PATH: `${process.env.SystemRoot}\\System32;${process.env.SystemRoot};${process.env.SystemRoot}\\System32\\WindowsPowerShell\\v1.0`, GCM_INTERACTIVE: '0' });
  const dataDir = await tmp();
  const folder = await tmp();
  const g = new GitHub({ dataDir, fetch, node: new Node({ dataDir, fetch }), chosen: () => null, choose: async () => {} });
  const run = async (command) => runCommand(command, { ...await g.prepare(command, folder), folder });
  const out = (await run('git init -q; git -c "alias.hi=!echo hooks work" hi; git credential-manager --version; gh --version; node --version; npm --version')).output;
  console.log(out);
  assert.match(out, /hooks work[\s\S]*\d+\.\d+\.\d+[\s\S]*gh version 2\.108\.0[\s\S]*v24\.24\.0[\s\S]*Exit code 0/);
  // A made-up sign-in goes through the real credential manager and Windows, and comes back out.
  const { file } = await g.git();
  const manager = (args, input) => { const p = promisify(execFile)(file, ['credential-manager', ...args], { windowsHide: true }); p.child.stdin.end(input ?? ''); return p; };
  await manager(['store'], 'protocol=https\nhost=github.com\nusername=harness-test\npassword=gho_madeup123\n\n');
  t.after(() => manager(['github', 'logout', 'harness-test']).catch(() => {}));
  await g.refresh();
  assert.ok(g.state().accounts.includes('harness-test'));
  await g.use('harness-test');
  assert.equal((await run('gh auth token')).output, '[key]\n[Exit code 0]');
  await g.signOut('harness-test');
  assert.ok(!g.state().accounts.includes('harness-test'));
});

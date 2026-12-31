import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Harness } from '../src/core/harness.js';
import { createPublicKey, verify } from 'node:crypto';
import { Remote, phoneCalls } from '../src/core/remote.js';
import { fakePhone } from './open-push.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const lock = { available: () => true, encrypt: (s) => Buffer.from(s).toString('base64'), decrypt: (s) => Buffer.from(s, 'base64').toString() };
const HOST = 'harness.example.com';

async function setup(t, fail) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'phone-'));
  const log = path.join(dataDir, 'log');
  const harness = new Harness({ dataDir, lock });
  await harness.start();
  const options = { dataDir, lock, uiDir: path.join(here, '..', 'src', 'ui'), calls: phoneCalls(harness), chats: () => harness.state().chats, program: { file: process.execPath, args: [path.join(here, 'fake-tunnel.mjs')], env: { FAKE_LOG: log, FAKE_FAIL: fail ?? '' } } };
  const remote = new Remote(options);
  await remote.start();
  t.after(() => remote.stop());
  const asked = async () => (await fs.readFile(log, 'utf8')).trim().split('\n').map((l) => JSON.parse(l));
  return { harness, remote, dataDir, asked, options };
}
const until = async (fn, seconds = 5) => { for (let i = 0; i < seconds * 20; i++) { if (await fn()) return; await new Promise((r) => setTimeout(r, 50)); } assert.fail('waited too long'); };

/** Links, connects, and returns a way to visit as Cloudflare would. */
async function online(t) {
  const all = await setup(t);
  await all.remote.link('harness');
  await until(() => all.remote.state().status === 'on');
  const port = async () => /:(\d+)$/.exec((await all.asked()).findLast((a) => a.args.includes('run')).args[2])[1];
  const visit = async (url, { body, headers = {}, method = body === undefined ? 'GET' : 'POST' } = {}) => {
    const p = await port();
    return new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port: p, path: url, method, headers: { host: HOST, ...(method === 'POST' && { origin: `https://${HOST}`, 'content-type': 'application/json' }), ...headers } }, async (res) => {
        if (res.headers['content-type']?.includes('event-stream')) return resolve({ res });
        let text = '';
        for await (const c of res) text += c;
        resolve({ status: res.statusCode, headers: res.headers, text, json: () => JSON.parse(text) });
      });
      req.on('error', reject);
      req.end(body === undefined ? undefined : JSON.stringify(body));
    });
  };
  const join = async () => (await visit('/api/pair', { body: { secret: all.remote.pair().split('#')[1] } })).headers['set-cookie'][0].split(';')[0];
  const as = (cookie) => (name, ...args) => visit('/api/call', { body: { name, args }, headers: { cookie } });
  return { ...all, visit, join, as };
}

test('linking makes a tunnel and an address, and keeps the secrets locked', async (t) => {
  const { remote, asked, dataDir } = await online(t);
  assert.equal(remote.state().url, `https://${HOST}`);
  const did = await asked();
  assert.deepEqual(did.map((d) => d.args[0]), ['login', 'create', 'route', '--no-autoupdate']);
  assert.match(did[3].credentials, /tunnel-secret/);
  const saved = await fs.readFile(path.join(dataDir, 'phone', 'phone.json'), 'utf8');
  assert.doesNotMatch(saved, /tunnel-secret|CERT/);
  assert.deepEqual((await fs.readdir(path.join(dataDir, 'phone'))), ['phone.json']);
  assert.doesNotMatch(JSON.stringify(remote.state()), new RegExp(lock.encrypt('CERT')));
});

test('a stranger gets the page and nothing else', async (t) => {
  const { visit, remote } = await online(t);
  assert.equal((await visit('/')).status, 200);
  assert.equal((await visit('/api/events')).status, 401);
  assert.equal((await visit('/api/call', { body: { name: 'state' } })).status, 401);
  assert.equal((await visit('/api/call', { body: { name: 'state' }, headers: { cookie: '__Host-harness=guess' } })).status, 401);
  for (const p of ['/../main.js', '/%2e%2e/main.js', '/remote.js/../../core/remote.js', '/constructor']) assert.equal((await visit(p)).status, 404, p);
  assert.equal((await visit('/', { headers: { host: '127.0.0.1' } })).status, 421);
  remote.pair();
  assert.equal((await visit('/api/pair', { body: { secret: 'guess' } })).status, 403);
  assert.equal(remote.state().devices.length, 0);
});

test('phones get an icon that fills their home screen', async (t) => {
  const { visit } = await online(t);
  const page = (await visit('/')).text;
  assert.match(page, /rel="apple-touch-icon" sizes="180x180" href="touch-icon\.png"/);
  const manifest = JSON.parse((await visit('/manifest.json')).text);
  for (const [src, sizes] of [['/touch-icon.png', '180x180'], ...manifest.icons.map((i) => [i.src, i.sizes])]) {
    const res = await visit(src);
    assert.deepEqual([res.status, res.headers['content-type']], [200, 'image/png'], src);
    const file = await fs.readFile(path.join(here, '..', 'src', 'ui', src));
    assert.equal(`${file.readUInt32BE(16)}x${file.readUInt32BE(20)}`, sizes, src);
    // An iPhone paints see-through parts black, so its icon has none: colour type 2 is without transparency.
    if (src !== '/logo.png') assert.equal(file[25], 2, src);
  }
});

test('a code adds one phone, once, and other websites can\'t use that phone', async (t) => {
  const { visit, remote, as } = await online(t);
  const secret = remote.pair().split('#')[1];
  const joined = await visit('/api/pair', { body: { secret }, headers: { 'user-agent': 'Mozilla/5.0 (iPhone; CPU)' } });
  const set = joined.headers['set-cookie'][0];
  for (const w of [/^__Host-/, /Secure/, /HttpOnly/, /SameSite=Strict/]) assert.match(set, w);
  assert.equal((await visit('/api/pair', { body: { secret } })).status, 403);
  assert.equal(remote.state().devices[0].name, 'iPhone');
  const cookie = set.split(';')[0];
  assert.equal((await as(cookie)('state')).json().value.remote, true);
  const body = { name: 'state' };
  assert.equal((await visit('/api/call', { body, headers: { cookie, origin: 'https://evil.example' } })).status, 403);
  assert.equal((await visit('/api/call', { body, headers: { cookie, 'content-type': 'text/plain' } })).status, 403);
});

test('a phone can chat but can\'t reach keys, new folders or full access', async (t) => {
  const { harness, dataDir, join, as } = await online(t);
  await harness.setKey('nanogpt', 'nk-secret');
  await harness.set({ rules: 'Private rule.' });
  const call = as(await join());
  assert.doesNotMatch((await call('state')).text, /nk-secret|bmstc2VjcmV0|baseURL|pluginFolder/);
  for (const name of ['setKey', 'setUrl', 'addProvider', 'openPlugins', 'pickFolder', 'phonePair', 'phoneOn', 'constructor', '__proto__']) assert.match((await call(name, 'nanogpt', 'x')).json().error, /only be done at the computer/, name);
  assert.match((await call('createChat', { folder: dataDir })).json().error, /on the computer first/);
  assert.match((await call('set', { mode: 'full' })).json().error, /Full access/);
  const { value: id } = (await call('createChat', {})).json();
  assert.match((await call('send', id, 'hi', { model: { provider: 'x', id: 'y' }, mode: 'full' })).json().error, /Full access/);
  assert.match((await call('setMode', id, 'full')).json().error, /Full access/);
  await harness.createChat({ folder: dataDir });
  assert.ok((await call('createChat', { folder: dataDir })).json().value);
  harness.needsKeys = () => true;
  assert.match((await call('approve', 'x', true)).json().error, /on your computer/);
  await call('set', { mode: 'readonly' });
  assert.equal(harness.state().settings.mode, 'readonly');
});

test('a phone can change the safe settings, and the computer hears about changed rules', async (t) => {
  const { harness, join, as } = await online(t);
  await harness.mcp.add(JSON.stringify({ mcpServers: { Demo: { command: process.execPath, args: ['private-path.mjs'], env: { TOKEN: 'server-secret' } } } }));
  const call = as(await join());
  const state = async () => (await call('state')).json().value;
  assert.doesNotMatch((await call('state')).text, /private-path|server-secret|bmV/);
  assert.equal((await state()).mcp[0].name, 'Demo');
  assert.equal((await call('mcpOn', harness.state().mcp[0].id, false)).json().error, undefined);
  assert.equal((await state()).mcp[0].on, false);
  await harness.set({ rules: 'From the computer.' });
  assert.equal(harness.state().settings.rulesPhone, null);
  await call('set', { rules: 'From the phone.', maxSteps: 100, showSteps: true, enterSends: true, autoUpdate: false, ollamaContext: 65536, rulesSeen: true });
  const { rules, maxSteps, showSteps, autoUpdate, ollamaContext, rulesPhone } = harness.state().settings;
  assert.deepEqual([rules, maxSteps, showSteps, autoUpdate, ollamaContext, rulesPhone.seen], ['From the phone.', 100, true, false, 65536, false]);
  assert.equal((await state()).settings.rules, 'From the phone.');
  assert.equal((await state()).settings.enterSends, true);
  await harness.set({ rulesSeen: true });
  assert.equal(harness.state().settings.rulesPhone.seen, true);
  for (const name of ['mcpAdd', 'mcpRemove', 'mcpTool', 'mcpSignIn', 'reloadPlugins', 'githubSignIn', 'githubSignOut', 'phoneNotify', 'phoneRemove', 'repoFolder']) assert.match((await call(name, 'x')).json().error, /only be done at the computer/, name);
});

test('a phone gets notifications only it can read, and the switch turns them off', async (t) => {
  const { harness, remote, join, as, dataDir } = await online(t);
  const phone = fakePhone('https://fcm.googleapis.com/fcm/send/private-address');
  const sent = [];
  let answer = 201;
  remote.fetch = async (url, o) => { sent.push({ url, ...o }); return new Response(null, { status: answer }); };
  const chat = await harness.createChat();
  const call = as(await join());
  const other = as(await join());
  const { key, on } = (await call('notifications')).json().value;
  assert.equal(on, false);
  const done = { type: 'done', chat, ended: 'done', more: false };
  remote.send(done);
  assert.match((await call('notifySet', true)).json().error, /from the phone first/);
  for (const endpoint of ['http://fcm.googleapis.com/x', 'https://127.0.0.1/x', 'https://fcm.googleapis.com.evil.example/x', 'https://fcm.googleapis.com:8443/x']) assert.match((await call('notifyAddress', { ...phone.subscription, endpoint })).json().error, /don't work/, endpoint);
  await call('notifyAddress', phone.subscription);
  assert.equal((await call('notifySet', true)).json().error, undefined);
  assert.equal(sent.length, 0);
  remote.send(done);
  remote.send({ type: 'ask', chat });
  // Quiet: a stopped job, a job with the next message waiting, and everything else.
  for (const e of [{ ...done, ended: 'stopped' }, { ...done, more: true }, { type: 'text', chat, text: 'x' }, { ...done, chat: 'gone' }]) remote.send(e);
  await until(() => sent.length === 2);
  assert.deepEqual(sent.map((s) => phone.open(s.body)), [{ title: 'New chat', body: 'The job is done.', chat }, { title: 'New chat', body: 'It needs your OK to go on.', chat }]);
  // The proof of who sent it holds up.
  const [, token, open] = /^vapid t=(.+), k=(.+)$/.exec(sent[0].headers.authorization);
  assert.equal(open, key);
  const [head, claims, proof] = token.split('.');
  const point = Buffer.from(key, 'base64url');
  const publicKey = createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: point.subarray(1, 33).toString('base64url'), y: point.subarray(33).toString('base64url') } });
  assert.ok(verify('sha256', Buffer.from(`${head}.${claims}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(proof, 'base64url')));
  assert.equal(JSON.parse(Buffer.from(claims, 'base64url')).aud, 'https://fcm.googleapis.com');
  // Kept locked, and off for this phone only when asked, from either side.
  assert.doesNotMatch(await fs.readFile(path.join(dataDir, 'phone', 'phone.json'), 'utf8'), /private-address|"d":/);
  assert.doesNotMatch(JSON.stringify(remote.state()), /private-address/);
  assert.equal((await other('notifications')).json().value.on, false);
  await call('notifySet', false);
  remote.send(done);
  const { id } = remote.state().devices[0];
  await remote.setNotify(id, true);
  assert.equal((await call('notifyTest')).json().error, undefined);
  assert.equal(sent.length, 3);
  // The phone took back its permission.
  answer = 410;
  assert.match((await call('notifyTest')).json().error, /no longer takes/);
  assert.deepEqual([remote.state().devices[0].notify, remote.state().devices[0].ready], [false, false]);
});

test('a phone can move its link to its home screen, but can\'t let another phone in', async (t) => {
  const { remote, visit, join, as } = await online(t);
  const old = as(await join());
  const { value: code } = (await old('homeCode')).json();
  const { id } = remote.state().devices[0];
  const moved = await visit('/api/pair', { body: { secret: code } });
  assert.equal(moved.status, 200);
  assert.deepEqual(remote.state().devices.map((d) => d.id), [id]);
  assert.equal((await old('state')).status, 401);
  const home = as(moved.headers['set-cookie'][0].split(';')[0]);
  assert.equal((await home('state')).status, 200);
  assert.equal((await visit('/api/pair', { body: { secret: code } })).status, 403);
  // A code of a removed phone is worthless.
  const { value: late } = (await home('homeCode')).json();
  await remote.removeDevice(id);
  assert.equal((await visit('/api/pair', { body: { secret: late } })).status, 403);
  assert.equal(remote.state().devices.length, 0);
});

test('events reach a linked phone, and removing it cuts it off', async (t) => {
  const { remote, visit, join, as } = await online(t);
  const cookie = await join();
  const { res } = await visit('/api/events', { headers: { cookie } });
  let got = '';
  res.setEncoding('utf8').on('data', (d) => { got += d; });
  const over = new Promise((r) => { res.once('end', r); });
  remote.send({ type: 'text', text: 'hello' });
  await until(() => got.includes('"hello"'));
  await remote.removeDevice(remote.state().devices[0].id);
  await over;
  assert.equal((await as(cookie)('state')).status, 401);
});

test('phones stay linked after a restart, and unlinking deletes the tunnel', async (t) => {
  const { remote, join, asked, options } = await online(t);
  await join();
  remote.stop();
  const again = new Remote(options);
  t.after(() => again.stop());
  await again.start();
  await until(() => again.state().status === 'on');
  assert.equal(again.state().devices.length, 1);
  await again.setOn(false);
  assert.equal(again.state().status, 'off');
  assert.match(await again.unlink(), /DNS/);
  assert.deepEqual((await asked()).at(-1).args.slice(0, 2), ['delete', '-f']);
  assert.equal(again.state().linked, false);
});

test('a taken address is explained and nothing is left behind; a sign-in can be cancelled', async (t) => {
  const { remote, asked, dataDir } = await setup(t, 'route');
  await assert.rejects(remote.link('bad name!'), /letters, numbers/);
  await remote.link('harness');
  assert.match(remote.state().error, /already used on your domain/);
  assert.equal((await asked()).at(-1).args[0], 'delete');
  assert.deepEqual((await fs.readdir(path.join(dataDir, 'phone'))).filter((f) => f.startsWith('link-')), []);
  const other = await setup(t, 'login');
  const linking = other.remote.link('harness');
  await until(() => other.remote.state().loginUrl);
  assert.equal(other.remote.state().loginUrl, 'https://dash.cloudflare.com/argotunnel?x=1');
  other.remote.cancel();
  await linking;
  assert.deepEqual([other.remote.state().status, other.remote.state().error], ['off', null]);
});

test('Cloudflare\'s real program downloads, matches its fingerprint and offers a sign-in page', { skip: !process.env.REAL_TUNNEL }, async (t) => {
  const { options } = await setup(t);
  const remote = new Remote({ ...options, program: null });
  await remote.start();
  const linking = remote.link('harness');
  await until(() => remote.state().loginUrl || remote.state().error, 60);
  assert.match(remote.state().loginUrl ?? remote.state().error, /^https:\/\/dash\.cloudflare\.com\//);
  remote.cancel();
  await linking;
  assert.equal(remote.state().status, 'off');
});

test('the address left by unlinking is used again, but only when it is ours and dead', async (t) => {
  const { remote, options, asked } = await online(t);
  assert.match(await remote.unlink(), /link again with the same address/);
  const visited = [];
  let answer = 530;
  const again = async (env) => {
    const r = new Remote({ ...options, program: { ...options.program, env: { ...options.program.env, FAKE_FAIL: 'route', ...env } }, fetch: async (u) => { visited.push(u); return new Response('', { status: answer }); } });
    t.after(() => r.stop());
    await r.start();
    return r;
  };
  let r = await again({ FAKE_ZONE: 'zone-2' });
  await r.link('harness');
  assert.match(r.state().error, /already used/);
  await r.link('other');
  assert.match(r.state().error, /already used/);
  assert.equal(visited.length, 0);
  answer = 200;
  r = await again({});
  await r.link('harness');
  assert.match(r.state().error, /already used/);
  answer = 530;
  await r.link('harness');
  assert.equal(r.state().url, 'https://harness.example.com');
  assert.deepEqual(visited, ['https://harness.example.com/', 'https://harness.example.com/']);
  assert.equal((await asked()).filter((a) => a.args.includes('--overwrite-dns')).length, 1);
});

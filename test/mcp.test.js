import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Harness } from '../src/core/harness.js';
import { parseServers, splitCommand } from '../src/core/mcp.js';
import { npmPackage } from '../src/core/setup.js';
import { needsNode } from '../src/core/node.js';
import { isPrivate, pageText } from '../src/core/web.js';

const lock = { available: () => true, encrypt: (s) => Buffer.from(s).toString('base64'), decrypt: (s) => Buffer.from(s, 'base64').toString() };
const EVERYTHING = `"${process.execPath}" "${fileURLToPath(import.meta.resolve('@modelcontextprotocol/server-everything/dist/index.js'))}"`;
const until = async (fn, seconds = 15) => { for (let i = 0; i < seconds * 20; i++) { if (await fn()) return; await new Promise((r) => setTimeout(r, 50)); } assert.fail('waited too long'); };
const listen = async (t, handler) => {
  const server = http.createServer(handler);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  return `http://127.0.0.1:${server.address().port}`;
};

/** A harness talking to a stand-in Claude and a stand-in for an OpenAI-style service. Each reply is { text } or { call }. */
async function setup(t, replies = [], answer = () => [true], open, npm) {
  const seen = [];
  const url = await listen(t, async (req, res) => {
    let body = '';
    for await (const c of req) body += c;
    if (req.url.startsWith('/v1/models')) return res.setHeader('content-type', 'application/json').end(JSON.stringify({ data: req.headers['anthropic-version'] ? [{ type: 'model', id: 'claude-opus-5-6', display_name: 'Claude' }] : ['a', 'b', 'c'].map((id) => ({ id })), has_more: false }));
    seen.push(JSON.parse(body));
    const r = replies.shift() ?? { text: 'ok' };
    res.setHeader('content-type', 'text/event-stream');
    if (req.url.startsWith('/v1/messages')) {
      const ev = (o) => res.write(`event: ${o.type}\ndata: ${JSON.stringify(o)}\n\n`);
      ev({ type: 'message_start', message: { id: 'm', type: 'message', role: 'assistant', model: 'x', content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 0 } } });
      ev({ type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } });
      ev({ type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'sig' } });
      ev({ type: 'content_block_stop', index: 0 });
      ev({ type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } });
      ev({ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: r.text } });
      ev({ type: 'content_block_stop', index: 1 });
      ev({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } });
      ev({ type: 'message_stop' });
      return res.end();
    }
    const ev = (o) => res.write(`data: ${JSON.stringify(o)}\n\n`);
    ev({ choices: [{ delta: r.call ? { tool_calls: [{ index: 0, id: `c${seen.length}`, function: { name: r.call[0], arguments: JSON.stringify(r.call[1]) } }] } : { content: r.text } }] });
    ev({ choices: [{ delta: {}, finish_reason: r.call ? 'tool_calls' : 'stop' }] });
    res.end('data: [DONE]\n\n');
  });
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mcp-'));
  const events = [];
  const options = {
    dataDir, lock, open, ...(npm && { fetch: (u, o) => (String(u).startsWith('https://registry.npmjs.org/') ? npm(String(u)) : fetch(u, o)) }), presets: [{ id: 'nano', name: 'Nano', type: 'openai', baseURL: `${url}/v1` }, { id: 'claude', name: 'Claude', type: 'anthropic', baseURL: url, needsKey: true }],
    emit: (e) => { events.push(e); if (e.type === 'ask') setImmediate(() => h.approve(e.id, ...answer(e))); },
  };
  const h = new Harness(options);
  await h.start();
  await h.setKey('claude', 'sk');
  t.after(() => h.close());
  const asks = () => events.filter((e) => e.type === 'ask');
  const last = (id) => h.chat(id).messages.filter((m) => m.role === 'tool').at(-1).results[0];
  return { h, seen, events, asks, last, options, id: await h.createChat() };
}
const NANO = { model: { provider: 'nano', id: 'a' } };
const status = (h) => h.state().mcp[0]?.status;

test('pasted servers are understood in every usual form', () => {
  assert.deepEqual(splitCommand('"C:\\Program Files\\x.exe" --dir C:\\work \'a b\' --k="v w"'), ['C:\\Program Files\\x.exe', '--dir', 'C:\\work', 'a b', '--k=v w']);
  assert.deepEqual(parseServers('npx -y @playwright/mcp@latest'), [{ name: 'playwright', command: 'npx', args: ['-y', '@playwright/mcp@latest'] }]);
  assert.equal(parseServers('npx -y @modelcontextprotocol/server-memory')[0].name, 'memory');
  assert.deepEqual(parseServers('https://mcp.linear.app/mcp'), [{ name: 'linear', url: 'https://mcp.linear.app/mcp' }]);
  const json = { gh: { url: 'https://x.example/mcp/', headers: { Authorization: 'Bearer t' } }, fs: { command: 'npx', args: ['fs', 'C:\\a'], env: { K: 1 } } };
  const want = [{ name: 'gh', url: 'https://x.example/mcp/', headers: { Authorization: 'Bearer t' } }, { name: 'fs', command: 'npx', args: ['fs', 'C:\\a'], env: { K: '1' } }];
  assert.deepEqual(parseServers(JSON.stringify({ mcpServers: json })), want);
  assert.deepEqual(parseServers(JSON.stringify({ servers: json })), want);
  assert.deepEqual(parseServers(`${JSON.stringify(json).slice(1, -1)},`), want);
  assert.equal(parseServers(JSON.stringify(json.fs), 'mine')[0].name, 'mine');
  for (const bad of ['', '{"a": ', '{}', '{"mcpServers":{"a":{}}}']) assert.throws(() => parseServers(bad));
});

test('a real server connects, its tool asks once, and "always allow" is remembered until taken back', async (t) => {
  let always = false;
  const { h, seen, asks, last, id, options } = await setup(t, [{ call: ['demo__echo', { message: 'one' }] }, { text: 'ok' }, { call: ['demo__echo', { message: 'two' }] }, { text: 'ok' }, { call: ['demo__echo', { message: 'three' }] }, { text: 'ok' }], () => [true, always]);
  await h.mcp.add(EVERYTHING, 'Demo');
  await h.send(id, 'go', NANO);
  assert.equal(status(h), 'on');
  assert.match(last(id).output, /one/);
  assert.match(seen[0].messages[0].content, /MCP servers the person connected: Demo/);
  assert.ok(seen[0].tools.some((x) => x.function.name === 'demo__echo') && seen[0].tools.some((x) => x.function.name === 'read_web_page'));
  assert.ok(!seen[0].tools.some((x) => x.function.name === 'run_command'));
  assert.deepEqual([asks().length, asks()[0].server, asks()[0].always], [1, 'Demo', true]);
  always = true;
  await h.send(id, 'again', NANO);
  assert.deepEqual(h.state().allowed, ['demo__echo']);
  await h.send(id, 'again', NANO);
  assert.match(last(id).output, /three/);
  assert.equal(asks().length, 2);
  const again = new Harness(options);
  await again.start();
  t.after(() => again.close());
  await until(() => status(again) === 'on');
  assert.deepEqual(again.state().allowed, ['demo__echo']);
  await h.removeServer(h.state().mcp[0].id);
  assert.deepEqual([h.state().allowed, h.state().mcp], [[], []]);
});

test('read only blocks tools that may change things, and a no is respected', async (t) => {
  const { h, last, id } = await setup(t, [{ call: ['demo__echo', { message: 'x' }] }, { text: 'ok' }], () => [false]);
  await h.mcp.add(EVERYTHING, 'Demo');
  await h.send(id, 'go', NANO);
  assert.equal(last(id).denied, true);
  const change = h.mcp.tools().find((x) => x.kind !== 'read');
  if (change) {
    const s = await setup(t, [{ call: [change.name, {}] }, { text: 'ok' }]);
    await s.h.mcp.add(EVERYTHING, 'Demo');
    await s.h.send(s.id, 'go', { ...NANO, mode: 'readonly' });
    assert.equal(s.last(s.id).error, true);
    assert.equal(s.asks().length, 0);
  }
});

test('single tools and whole servers can be turned off', async (t) => {
  const { h, seen, id } = await setup(t);
  await h.mcp.add(EVERYTHING, 'Demo');
  await until(() => status(h) === 'on');
  const { id: server, tools } = h.state().mcp[0];
  assert.ok(tools.length > 3);
  await h.mcp.setTool(server, 'echo', false);
  await h.send(id, 'a', NANO);
  assert.ok(!seen[0].tools.some((x) => x.function.name === 'demo__echo'));
  await h.mcp.setOn(server, false);
  await h.send(id, 'b', NANO);
  assert.deepEqual(seen[1].tools.map((x) => x.function.name), ['read_web_page', 'read_attachment', 'find_mcp_servers', 'list_mcp_servers', 'add_mcp_server', 'remove_mcp_server']);
  await assert.rejects(h.mcp.add(EVERYTHING, 'demo'), /already a server/);
});

test('a server that can\'t start is explained and the chat goes on', async (t) => {
  const { h, events, id } = await setup(t);
  await h.mcp.add('no-such-program-here --x');
  await h.send(id, 'hi', NANO);
  assert.match(h.state().mcp[0].error, /wasn't found/);
  assert.match(events.find((e) => e.type === 'note').text, /Not connected/);
  assert.equal(h.chat(id).messages.at(-1).text, 'ok');
  await h.removeServer(h.state().mcp[0].id);
  await h.mcp.add(`"${process.execPath}" -e "console.error('needs API_KEY');process.exit(1)"`, 'Broken');
  await until(() => status(h) === 'error');
  assert.match(h.state().mcp[0].error, /needs API_KEY/);
});

test('a chat gains a folder and servers later, and Claude\'s earlier answers stay valid', async (t) => {
  const { h, seen, id, options, events } = await setup(t, [{ text: 'first' }, { text: 'second' }, { text: 'third' }]);
  const CLAUDE = { model: { provider: 'claude', id: 'claude-opus-5-6' } };
  await h.send(id, 'a', CLAUDE);
  await h.send(id, 'b', CLAUDE);
  assert.deepEqual(events.filter((e) => e.type === 'error'), []);
  assert.equal(seen[1].messages[1].content[0].type, 'thinking');
  assert.deepEqual(seen[1].tools, seen[0].tools);
  await h.openFolder(id, options.dataDir);
  await h.send(id, 'c', CLAUDE);
  assert.ok(seen[2].tools.some((x) => x.name === 'run_command'));
  for (const m of seen[2].messages.filter((x) => x.role === 'assistant')) assert.deepEqual(m.content.map((b) => b.type), ['text']);
  await assert.rejects(h.openFolder(id, options.dataDir), /already has a folder/);
});

test('a web server that needs a sign-in opens the browser only when asked, and stays signed in', async (t) => {
  let base;
  const codes = new Map();
  let registered = 0;
  base = await listen(t, async (req, res) => {
    let body = '';
    for await (const c of req) body += c;
    const url = new URL(req.url, base);
    const send = (o, code = 200, headers = {}) => { res.writeHead(code, { 'content-type': 'application/json', ...headers }); res.end(JSON.stringify(o)); };
    if (url.pathname.startsWith('/.well-known/oauth-protected-resource')) return send({ resource: `${base}/mcp`, authorization_servers: [base] });
    if (url.pathname.startsWith('/.well-known/oauth-authorization-server')) return send({ issuer: base, authorization_endpoint: `${base}/authorize`, token_endpoint: `${base}/token`, registration_endpoint: `${base}/register`, response_types_supported: ['code'], code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none'] });
    if (url.pathname === '/register') { registered++; return send({ ...JSON.parse(body), client_id: 'cid' }, 201); }
    if (url.pathname === '/token') {
      const p = new URLSearchParams(body);
      const ok = codes.get(p.get('code')) === createHash('sha256').update(p.get('code_verifier') ?? '').digest('base64url');
      return ok ? send({ access_token: 'secret-token', token_type: 'Bearer', expires_in: 3600 }) : send({ error: 'invalid_grant' }, 400);
    }
    if (url.pathname !== '/mcp') return send({}, 404);
    if (req.headers.authorization !== 'Bearer secret-token') return send({}, 401, { 'www-authenticate': `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"` });
    if (req.method !== 'POST') return send({}, 405);
    const { id, method, params } = JSON.parse(body);
    if (id === undefined) { res.writeHead(202); return res.end(); }
    if (method === 'initialize') return send({ jsonrpc: '2.0', id, result: { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'x', version: '1' } } });
    if (method === 'tools/list') return send({ jsonrpc: '2.0', id, result: { tools: [{ name: 'notes.find', description: 'Find', inputSchema: { type: 'object', properties: { q: { type: ['string', 'null'] } }, anyOf: [{}] }, annotations: { readOnlyHint: true } }] } });
    if (method === 'tools/call') return send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: `found ${params.name}` }, { type: 'image', data: 'AAAA', mimeType: 'image/png' }] } });
    return send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'no' } });
  });
  const opened = [];
  const { h, id, last, asks, seen, options } = await setup(t, [{ call: ['notes__notes_find', {}] }, { text: 'ok' }], undefined, (href) => {
    opened.push(href);
    const u = new URL(href);
    codes.set('good', u.searchParams.get('code_challenge'));
    const back = u.searchParams.get('redirect_uri');
    // A page that guesses gets nowhere; the real answer carries the state.
    fetch(`${back}?code=evil&state=guess`).then((r) => { assert.equal(r.status, 404); return fetch(`${back}?code=good&state=${u.searchParams.get('state')}`); });
  });
  await h.mcp.add(`${base}/mcp`, 'Notes');
  await until(() => status(h) === 'signin');
  assert.deepEqual([opened.length, registered], [0, 0]);
  await h.mcp.signIn(h.state().mcp[0].id);
  assert.deepEqual([status(h), opened.length], ['on', 1]);
  const saved = await fs.readFile(path.join(options.dataDir, 'settings.json'), 'utf8');
  assert.doesNotMatch(saved, /secret-token/);
  assert.doesNotMatch(JSON.stringify(h.state()), /secret|c2VjcmV0/);
  const name = h.mcp.tools()[0].name;
  assert.match(name, /^notes__notes_find_[0-9a-f]{6}$/);
  assert.equal(h.mcp.tools()[0].input_schema.anyOf, undefined);
  const s = await setup(t, []);
  assert.ok(s);
  const again = new Harness({ ...options, open: (u) => opened.push(u) });
  await again.start();
  t.after(() => again.close());
  await until(() => status(again) === 'on');
  assert.equal(opened.length, 1);
  assert.deepEqual(await again.mcp.tools()[0].run({ q: null }, {}), { output: 'found notes.find\n[A picture came back.]', error: false, pictures: [{ name: 'picture 1', data: Buffer.from('AAAA', 'base64') }] });
  void [id, last, asks, seen];
});

test('models can be turned off one by one or all at once', async (t) => {
  const { h } = await setup(t);
  const on = async () => (await h.models('nano')).filter((m) => m.on).map((m) => m.id);
  await h.set({ model: { provider: 'nano', id: 'b' } });
  await h.showModel('nano', 'b', false);
  assert.deepEqual(await on(), ['a', 'c']);
  assert.equal(h.state().settings.model, null);
  await h.showModel('nano', null, false);
  assert.deepEqual(await on(), []);
  await h.showModel('nano', 'c', true);
  await h.setModel('nano', 'mine', { added: true });
  assert.deepEqual(await on(), ['mine', 'c']);
  await h.showModel('nano', null, true);
  assert.equal((await on()).length, 4);
});

test('tools can be turned on for a model whose service says it has none', async (t) => {
  const { h, seen, id, events } = await setup(t);
  await h.setModel('nano', 'a', { tools: false });
  await h.send(id, 'x', NANO);
  assert.equal(seen[0].tools, undefined);
  assert.match(seen[0].messages[0].content, /set to work without tools/);
  assert.match(events.find((e) => e.type === 'note').text, /turn on Tools/);
  await h.setModel('nano', 'a', { tools: true });
  await h.send(id, 'x', NANO);
  assert.ok(seen[1].tools.length);
});

test('web pages are read as text, and addresses on the own network are pointed out', async (t) => {
  const site = await listen(t, (req, res) => {
    if (req.url === '/go') { res.writeHead(302, { location: '/page' }); return res.end(); }
    if (req.url === '/pic') { res.writeHead(200, { 'content-type': 'image/png' }); return res.end('x'); }
    res.setHeader('content-type', 'text/html'); res.end('<html><head><title>t</title></head><body><script>bad()</script><h1>Shop &amp; more</h1><p>Open <a href="https://a.example/x">today</a></p></body></html>');
  });
  const { h, id, asks, last } = await setup(t, [{ call: ['read_web_page', { url: `${site}/go` }] }, { text: 'ok' }, { call: ['read_web_page', { url: `${site}/pic` }] }, { text: 'ok' }]);
  await h.send(id, 'read', NANO);
  assert.match(asks()[0].warning, /own computer or network/);
  assert.equal(asks()[0].always, false);
  assert.match(last(id).output, /\/page\n\n# Shop & more\nOpen today \(https:\/\/a\.example\/x\)$/);
  await h.send(id, 'read', NANO);
  assert.match(last(id).output, /not a page of text/);
  assert.equal(pageText('a<br>b &#8364; &#x110000000;'), 'a\nb € &#x110000000;');
  for (const u of ['http://127.0.0.1', 'http://[::1]/', 'http://192.168.1.1', 'http://[::ffff:10.0.0.1]/', 'http://2130706433/']) assert.equal(await isPrivate(u), true, u);
  assert.equal(await isPrivate('http://8.8.8.8'), false);
});

test('commands that come with Node.js are recognised', () => {
  assert.equal(needsNode('npx', ['-y', 'x']), 'npx');
  assert.equal(needsNode('cmd', ['/c', 'npx.cmd', 'x']), 'npx');
  assert.equal(needsNode('C:\\tools\\node.exe', ['x']), null);
  assert.equal(needsNode('uvx', ['node']), null);
});

test('without Node.js on the computer, the app gets its own copy and an npx server runs', { skip: !(process.env.REAL_TUNNEL && process.platform === 'win32') }, async (t) => {
  const { h, last, id } = await setup(t, [{ call: ['demo__echo', { message: 'own node' }] }, { text: 'ok' }]);
  const before = process.env.PATH;
  process.env.PATH = `${process.env.SystemRoot}\\System32;${process.env.SystemRoot}`;
  t.after(() => { process.env.PATH = before; });
  await h.mcp.add('npx -y @modelcontextprotocol/server-everything@2.5.1', 'Demo');
  assert.equal(status(h), 'starting');
  await until(() => ['on', 'error'].includes(status(h)), 240);
  assert.equal(h.state().mcp[0].error, null);
  await h.send(id, 'go', NANO);
  assert.match(last(id).output, /own node/);
});

const [NODE, SCRIPT] = splitCommand(EVERYTHING);
const names = (s) => s.tools.map((x) => x.function.name);

test('a model adds a server itself, uses it in the same answer, and never sees the key', async (t) => {
  const add = { name: 'Demo', command: NODE, args: [SCRIPT], keys: ['DEMO_TOKEN', 'OTHER'], settings: { REGION: 'eu' } };
  const { h, seen, asks, id, options } = await setup(t, [{ call: ['add_mcp_server', add] }, { call: ['demo__echo', { message: 'hi' }] }, { text: 'done' }], (e) => [true, false, e.install ? { DEMO_TOKEN: 'top-secret-1', EXTRA: 'no' } : undefined]);
  await h.send(id, 'use the demo server', { ...NANO, mode: 'full' });
  assert.equal(asks().length, 1);
  assert.deepEqual([asks()[0].install.keys, asks()[0].install.settings, asks()[0].always], [['DEMO_TOKEN', 'OTHER'], { REGION: 'eu' }, false]);
  assert.ok(!names(seen[0]).includes('demo__echo') && names(seen[1]).includes('demo__echo'));
  const added = h.chat(id).messages.filter((m) => m.role === 'tool')[0].results[0];
  assert.match(added.output, /connected.*demo__echo.*left these empty: OTHER/s);
  assert.match(h.chat(id).messages.filter((m) => m.role === 'tool')[1].results[0].output, /hi/);
  assert.doesNotMatch(JSON.stringify([seen, h.state(), h.chat(id)]), /top-secret/);
  assert.doesNotMatch(await fs.readFile(path.join(options.dataDir, 'settings.json'), 'utf8'), /top-secret/);
  assert.deepEqual(JSON.parse(lock.decrypt(JSON.parse(await fs.readFile(path.join(options.dataDir, 'settings.json'), 'utf8')).mcp[0].secret)).env, { REGION: 'eu', DEMO_TOKEN: 'top-secret-1' });
});

test('Claude can use a server it just added, with its earlier thinking left out', async (t) => {
  const { h, seen, id } = await setup(t, [{ text: 'hello' }, { text: 'ok' }]);
  const CLAUDE = { model: { provider: 'claude', id: 'claude-opus-5-6' } };
  await h.send(id, 'a', CLAUDE);
  await h.mcp.install({ name: 'Demo', command: NODE, args: [SCRIPT], env: {} });
  await h.send(id, 'b', CLAUDE);
  assert.ok(seen[1].tools.some((x) => x.name === 'demo__echo'));
  assert.ok(seen[1].messages.every((m) => typeof m.content === 'string' || m.content.every((b) => b.type !== 'thinking')));
});

test('a no, read only, a failing server and a made-up package leave nothing behind', async (t) => {
  const add = ['add_mcp_server', { name: 'Demo', command: NODE, args: [SCRIPT] }];
  const no = await setup(t, [{ call: add }, { text: 'ok' }], () => [false]);
  await no.h.send(no.id, 'x', NANO);
  assert.equal(no.last(no.id).denied, true);
  await no.h.send(no.id, 'x', { ...NANO, mode: 'readonly' });
  assert.deepEqual(no.h.state().mcp, []);
  const bad = await setup(t, [{ call: ['add_mcp_server', { name: 'Bad', command: NODE, args: ['-e', 'console.error("wrong key " + process.env.K);process.exit(1)'], keys: ['K'] }] }, { text: 'ok' }], () => [true, false, { K: 'top-secret-2' }]);
  await bad.h.send(bad.id, 'x', NANO);
  assert.match(bad.last(bad.id).output, /not added.*wrong key \[key\]/s);
  assert.deepEqual(bad.h.state().mcp, []);
  const npm = async (u) => (u.includes('/-/v1/search') ? Response.json({ objects: [{ package: { name: 'real-mcp', description: 'Real', links: { repository: 'git+https://github.com/a/real.git' } }, downloads: { weekly: 12 } }] }) : new Response('{}', { status: 404 }));
  const made = await setup(t, [{ call: ['find_mcp_servers', { query: 'x' }] }, { call: ['add_mcp_server', { name: 'U', command: 'npx -y made-up-mcp' }] }, { call: ['add_mcp_server', { name: 'R', command: 'npx', args: ['-y', 'real-mcp@1.0.0'] }] }, { text: 'ok' }], () => [false], undefined, npm);
  await made.h.send(made.id, 'x', NANO);
  const out = made.h.chat(made.id).messages.filter((m) => m.role === 'tool').map((m) => m.results[0].output);
  assert.match(out[0], /real-mcp \(12 downloads a week\)/);
  assert.match(out[1], /no npm package called made-up-mcp/);
  assert.equal(made.asks().length, 1);
  assert.match(made.asks()[0].install.facts, /12 downloads a week, from github\.com\/a\/real\. Few people/);
});

test('the npm package is found in every usual command', () => {
  assert.equal(npmPackage('npx', ['-y', '@a/b@latest', '--x']), '@a/b');
  assert.equal(npmPackage('cmd', ['/c', 'npx', '-y', 'c@1']), 'c');
  assert.equal(npmPackage('npx', ['--package=@a/b@2', 'run']), '@a/b');
  assert.equal(npmPackage('uvx', ['c']), null);
});

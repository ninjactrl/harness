import { createHash, randomUUID } from 'node:crypto';
import http from 'node:http';
import { Client, SSEClientTransport, StreamableHTTPClientTransport, UnauthorizedError } from '@modelcontextprotocol/client';
import { StdioClientTransport, getDefaultEnvironment } from '@modelcontextprotocol/client/stdio';
import path from 'node:path';
import { needsNode } from './node.js';
import { which } from './programs.js';
import { clip, stopTree } from './tools.js';

const NAME = 'NinjaCtrl Harness';
// The first start of an npx or uvx server downloads it.
const START = 180_000;
const CALL = 300_000;
const SIGN_IN = 300_000;

const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 24);
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Splits a command the way a terminal would, leaving the backslashes of Windows paths alone. */
export function splitCommand(line) {
  return [...line.matchAll(/(?:"[^"]*"|'[^']*'|[^\s"'])+/g)].map(([w]) => w.replace(/"([^"]*)"|'([^']*)'/g, (_, a, b) => a ?? b));
}

function guessName(words) {
  const dull = /^(npx|uvx|node|python3?|py|docker|run|cmd|https?|www|api|mcp|servers?|modelcontextprotocol|com|net|org|io|dev|ai|app|latest)$/;
  const parts = words.filter((w) => !/^[-/]/.test(w)).flatMap((w) => w.replace(/(.)@[^/@]*$/, '$1').replace(/\.(exe|cmd|m?js|py)$/i, '').toLowerCase().split(/[^a-z0-9]+/)).filter((w) => w && !dull.test(w));
  return parts[0] ?? 'server';
}

/** Reads what a person pasted: a command, a web address, or the JSON most servers show on their page. */
export function parseServers(text, name = '') {
  const t = text.trim();
  if (!t) throw new Error('Paste a command, a web address or a JSON config first.');
  if (/^https?:\/\/\S+$/i.test(t)) return [{ name: name.trim() || guessName([new URL(t).hostname]), url: t }];
  if (!/^[{"]\s*["}\w]/.test(t) || (t[0] === '"' && !/^"[^"]*"\s*:/.test(t))) {
    const [command, ...args] = splitCommand(t);
    return [{ name: name.trim() || guessName([command.split(/[\\/]/).at(-1), ...args]), command, args }];
  }
  let json;
  try { json = JSON.parse(t); } catch { try { json = JSON.parse(`{${t.replace(/,\s*$/, '')}}`); } catch { throw new Error('That JSON can\'t be read. Copy the whole block, from the first { to the last }.'); } }
  const single = typeof json.command === 'string' || typeof json.url === 'string';
  const all = single ? { [name.trim() || guessName([json.command ?? '', ...(json.args ?? []), json.url ?? ''])]: json } : json.mcpServers ?? json.servers ?? json.mcp?.servers ?? json;
  const found = isObject(all) ? Object.entries(all) : [];
  if (!found.length) throw new Error('There is no server in that JSON.');
  return found.map(([key, s]) => {
    const strings = (v, what) => {
      if (v === undefined) return undefined;
      if (!isObject(v)) throw new Error(`"${what}" of ${key} should be a list of names and values.`);
      return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, String(x)]));
    };
    const url = s?.url ?? s?.serverUrl ?? s?.httpUrl;
    if (typeof url === 'string') return { name: key, url, headers: strings(s.headers, 'headers') };
    if (typeof s?.command !== 'string') throw new Error(`${key} has no command or web address.`);
    return { name: key, command: s.command, args: (s.args ?? []).map(String), env: strings(s.env, 'env') };
  });
}

/** Tool names must suit every service: 64 plain characters at most. */
function toolName(prefix, name) {
  const full = `${prefix}__${name.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
  if (full.length <= 64 && full.endsWith(name)) return full;
  return `${full.slice(0, 57)}_${createHash('sha256').update(name).digest('hex').slice(0, 6)}`;
}

/** On Linux, a server that opens a window, such as a web browser, has to know where the screen is. */
const SCREEN = () => (process.platform === 'linux' ? Object.fromEntries(['DISPLAY', 'WAYLAND_DISPLAY', 'XAUTHORITY', 'XDG_RUNTIME_DIR', 'XDG_CURRENT_DESKTOP', 'DBUS_SESSION_BUS_ADDRESS', 'LANG'].filter((k) => process.env[k]).map((k) => [k, process.env[k]])) : {});
/** Claude refuses these at the top of a schema. The server still checks what it is sent. */
function plainSchema({ $schema, anyOf, oneOf, allOf, ...rest } = {}) { return { ...rest, type: 'object', properties: rest.properties ?? {} }; }

function resultText({ content = [], structuredContent }) {
  const parts = content.map((c) => {
    if (c.type === 'text') return c.text;
    if (c.type === 'resource') return c.resource.text ?? `[File ${c.resource.uri}]`;
    if (c.type === 'resource_link') return `[Link: ${c.name ?? ''} ${c.uri}]`;
    return c.type === 'image' ? '[A picture came back.]' : '[A sound came back. This app can\'t pass it on.]';
  });
  if (!parts.length && structuredContent) parts.push(JSON.stringify(structuredContent));
  return clip(parts.join('\n'));
}

export class Mcp {
  #live = new Map();
  #signIns = new Map();

  /** servers() gives the saved list, which save() writes to disk. open(url) shows a sign-in page. */
  constructor({ servers, save, lock, checkUrl, node, open = () => {}, changed = () => {} }) {
    Object.assign(this, { servers, save, lock, checkUrl, node, open, changed });
  }

  start() { for (const s of this.servers()) if (s.on) this.#connect(s); }

  stop() {
    for (const id of this.#signIns.keys()) this.#endSignIn(id);
    for (const s of this.servers()) this.#drop(s.id);
  }

  state() {
    return this.servers().map((s) => {
      const r = this.#live.get(s.id);
      return {
        id: s.id, name: s.name, on: s.on, web: Boolean(s.url), what: s.url ?? [s.command, ...s.args].join(' '),
        status: r?.status ?? 'off', error: r?.error ?? null,
        tools: (r?.tools ?? []).map((t) => ({ name: t.remote, description: t.description.split('\n')[0].slice(0, 200), on: !s.off?.includes(t.remote) })),
      };
    });
  }

  /** The tools of every connected server, ready for a chat. */
  tools() {
    return this.servers().filter((s) => s.on).flatMap((s) => (this.#live.get(s.id)?.tools ?? []).filter((t) => !s.off?.includes(t.remote)));
  }

  /** Reconnects what dropped and waits a little for what is starting. Returns the servers that are missing. */
  async ready(signal, wait = 20_000) {
    const on = this.servers().filter((s) => s.on);
    const jobs = on.map((s) => { const r = this.#live.get(s.id); return r?.job ?? (r && ['on', 'signin'].includes(r.status) ? null : this.#connect(s)); }).filter(Boolean);
    if (jobs.length) {
      let done;
      const enough = new Promise((resolve) => { done = resolve; });
      const timer = setTimeout(done, wait);
      signal?.addEventListener('abort', done, { once: true });
      await Promise.race([Promise.all(jobs), enough]);
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
    }
    return on.filter((s) => this.#live.get(s.id)?.status !== 'on').map((s) => ({ name: s.name, status: this.#live.get(s.id)?.status ?? 'off' }));
  }

  // ---- changes

  add(text, name) { return this.#register(parseServers(text, name)); }

  /** Whether this server could be added, before anyone is asked about it. */
  check(found) { this.#label(found, this.servers()); if (found.url) this.checkUrl(found.url); }

  /** Adds one server and waits until it works. One that doesn't is taken out again. */
  async install(found, signal) {
    const [s] = await this.#register([found]);
    const abort = () => this.#drop(s.id);
    signal?.addEventListener('abort', abort, { once: true });
    try {
      if (signal?.aborted) abort();
      await this.#live.get(s.id)?.job;
      if (this.#live.get(s.id)?.status === 'signin') {
        const end = () => this.#endSignIn(s.id);
        signal?.addEventListener('abort', end, { once: true });
        await this.signIn(s.id).catch(() => {});
        signal?.removeEventListener('abort', end);
      }
      const r = this.#live.get(s.id);
      const result = { name: s.name, status: r?.status ?? 'off', error: r?.error ?? 'It was stopped.', tools: (r?.tools ?? []).map((t) => t.name) };
      if (!['on', 'signin'].includes(result.status) && this.servers().includes(s)) await this.remove(s.id);
      return result;
    } finally { signal?.removeEventListener('abort', abort); }
  }

  #label(f, taken) {
    const label = String(f.name).trim().slice(0, 40);
    const prefix = slug(label);
    if (!prefix) throw new Error('Give it a name with letters or numbers.');
    if (taken.some((s) => s.prefix === prefix)) throw new Error(`There is already a server called ${label}. Remove it first, or use another name.`);
    return { label, prefix };
  }

  async #register(found) {
    const list = this.servers();
    const ready = [];
    for (const f of found) {
      const { label, prefix } = this.#label(f, [...list, ...ready]);
      const secret = { env: f.env, headers: f.headers };
      const s = { id: randomUUID(), name: label, prefix, on: true, ...(f.url ? { url: this.checkUrl(f.url) } : { command: f.command, args: f.args }) };
      if (Object.keys(f.env ?? {}).length || Object.keys(f.headers ?? {}).length) s.secret = this.#lockUp(secret);
      ready.push(s);
    }
    list.push(...ready);
    await this.save();
    for (const s of ready) this.#connect(s);
    this.changed();
    return ready;
  }

  async remove(id) {
    this.#endSignIn(id);
    this.#drop(id);
    const list = this.servers();
    const [gone] = list.splice(this.#index(id), 1);
    await this.save();
    this.changed();
    return `${gone.prefix}__`;
  }

  async setOn(id, on) {
    const s = this.servers()[this.#index(id)];
    s.on = Boolean(on);
    this.#endSignIn(id);
    this.#drop(id);
    if (s.on) this.#connect(s);
    await this.save();
    this.changed();
  }

  async setTool(id, tool, on) {
    const s = this.servers()[this.#index(id)];
    s.off = (s.off ?? []).filter((t) => t !== tool);
    if (!on) s.off.push(String(tool));
    await this.save();
    this.changed();
  }

  retry(id) {
    const s = this.servers()[this.#index(id)];
    this.#drop(id);
    this.#connect(s);
  }

  #index(id) {
    const i = this.servers().findIndex((s) => s.id === id);
    if (i < 0) throw new Error('That server is no longer set up.');
    return i;
  }

  // ---- secrets

  #lockUp(data) {
    if (!this.lock.available()) throw new Error('This computer cannot store keys safely, so nothing was saved.');
    return this.lock.encrypt(JSON.stringify(data));
  }

  #secret(s) {
    if (!s.secret) return {};
    try { return JSON.parse(this.lock.decrypt(s.secret)); } catch { throw new Error('Its saved keys can\'t be read on this computer. Remove the server and add it again.'); }
  }

  async #keep(s, changes) {
    s.secret = this.#lockUp({ ...this.#secret(s), ...changes });
    await this.save();
  }

  // ---- connections

  #drop(id) {
    const r = this.#live.get(id);
    this.#live.delete(id);
    if (r) this.#close(r);
  }

  #close(r) {
    // npx starts the real server as a program of its own, which would outlive it on Windows.
    if (process.platform === 'win32' && r.transport?.pid) stopTree({ pid: r.transport.pid });
    r.client?.close().catch(() => {});
  }

  #connect(s, provider) {
    const old = this.#live.get(s.id);
    if (old) this.#close(old);
    const r = { status: 'starting', error: null, tools: old?.tools ?? [], log: '', hide: [] };
    this.#live.set(s.id, r);
    this.changed();
    r.job = this.#open(s, r, provider).then(() => { r.status = 'on'; r.error = null; }, (err) => {
      if (r.client) this.#close(r);
      r.tools = [];
      r.status = err instanceof UnauthorizedError ? 'signin' : 'error';
      r.error = r.status === 'signin' ? null : this.#explain(s, r, err);
      if (provider) r.failed = err;
    }).finally(() => { r.job = null; if (this.#live.get(s.id) === r) this.changed(); else this.#close(r); });
    return r.job;
  }

  async #open(s, r, provider) {
    const secret = this.#secret(s);
    r.hide = Object.values({ ...secret.env, ...secret.headers }).filter((v) => v.length > 5);
    if (!s.url) {
      const env = { ...getDefaultEnvironment(), ...SCREEN(), ...secret.env };
      const js = needsNode(s.command, s.args);
      if (js && ['win32', 'linux'].includes(process.platform) && !await which(js, env)) {
        r.status = 'node';
        this.changed();
        env.PATH = [await this.node.folder(), env.PATH].filter(Boolean).join(path.delimiter);
        if (this.#live.get(s.id) !== r) throw new Error('Cancelled.');
        r.status = 'starting';
        this.changed();
      } else if (!await which(s.command, env)) throw Object.assign(new Error('not found'), { code: 'ENOENT' });
      const transport = new StdioClientTransport({ command: s.command, args: s.args, env, stderr: 'pipe' });
      transport.stderr?.on('data', (d) => { r.log = (r.log + d).slice(-4000); });
      return this.#attach(s, r, transport);
    }
    const options = { requestInit: { headers: secret.headers ?? {} }, authProvider: provider ?? (secret.headers && Object.keys(secret.headers).some((h) => /^authorization$/i.test(h)) ? undefined : this.#provider(s)) };
    const url = new URL(s.url);
    try { await this.#attach(s, r, new StreamableHTTPClientTransport(url, options)); } catch (err) {
      if (err instanceof UnauthorizedError || !this.#live.has(s.id)) throw err;
      r.client?.close().catch(() => {});
      // Servers from before 2025 speak an older dialect.
      try { await this.#attach(s, r, new SSEClientTransport(url, options)); } catch (older) { throw older instanceof UnauthorizedError ? older : err; }
    }
  }

  async #attach(s, r, transport) {
    const client = new Client({ name: NAME, version: '1.0.0' }, { listChanged: { tools: { onChanged: (err, list) => { if (!err && list) { r.tools = this.#wrap(s, r, list); this.changed(); } } } } });
    r.client = client;
    r.transport = transport;
    await client.connect(transport, { timeout: START });
    client.onclose = () => {
      if (this.#live.get(s.id) !== r || r.status !== 'on' || r.client !== client) return;
      r.status = 'error';
      r.error = `It stopped. It will be started again with your next message.${this.#tail(r)}`;
      this.changed();
    };
    r.tools = client.getServerCapabilities()?.tools ? this.#wrap(s, r, (await client.listTools(undefined, { timeout: START })).tools) : [];
  }

  #wrap(s, r, list) {
    return list.map((t) => ({
      name: toolName(s.prefix, t.name), remote: t.name, server: s.name, description: t.description ?? t.title ?? '', input_schema: plainSchema(t.inputSchema),
      // The hint comes from the server, so it decides what read only allows and never skips the question.
      kind: t.annotations?.readOnlyHint ? 'read' : 'command', asks: true,
      run: async (input, { signal }) => {
        const result = await r.client.callTool({ name: t.name, arguments: input }, { signal, timeout: CALL });
        const pictures = (result.content ?? []).filter((c) => c.type === 'image').slice(0, 5).map((c, i) => ({ name: `picture ${i + 1}`, data: Buffer.from(c.data, 'base64') }));
        return { output: resultText(result), error: Boolean(result.isError), ...(pictures.length && { pictures }) };
      },
    }));
  }

  /** What the program printed, without the keys it was given. */
  #tail(r) {
    const said = r.hide.reduce((log, key) => log.replaceAll(key, '[key]'), r.log).replace(/\x1b\[[0-9;]*m/g, '').trim().split('\n').filter((l) => l.trim()).slice(-3).join(' ').slice(0, 300);
    return said ? ` It said: ${said}` : '';
  }

  #explain(s, r, err) {
    const cause = err.cause?.code ?? err.code;
    if (!s.url && cause === 'ENOENT') {
      if (/^(npx|npm|node)(\.\w+)?$/i.test(s.command)) return 'This server needs Node.js. Install it from https://nodejs.org, then restart this app.';
      if (/^uvx?(\.\w+)?$/i.test(s.command)) return 'This server needs uv. Install it from https://docs.astral.sh/uv, then restart this app.';
      return `${s.command} wasn't found on this computer.`;
    }
    if (/Node\.js/.test(err.message)) return err.message;
    if (!s.url) return `It didn't start. ${err.message}${this.#tail(r)}`;
    if (err.message === 'fetch failed') return 'Its address can\'t be reached.';
    return `It didn't connect. ${err.message.slice(0, 300)}`;
  }

  // ---- signing in, for servers that ask for it

  /** Without a sign-in under way, this only offers the saved one and never opens the browser. */
  #provider(s, flow) {
    const oauth = () => this.#secret(s).oauth ?? {};
    const keep = (changes) => this.#keep(s, { oauth: { ...oauth(), ...changes } });
    const redirect = `http://127.0.0.1:${flow?.port ?? oauth().port ?? 1}/callback`;
    return {
      redirectUrl: redirect,
      clientMetadata: { client_name: NAME, redirect_uris: [redirect], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' },
      state: () => flow?.state ?? randomUUID(),
      clientInformation: () => {
        const { client } = oauth();
        // Don't register with the service until the person asks to sign in.
        if (!client && !flow) throw new UnauthorizedError('Sign in first.');
        return client;
      },
      saveClientInformation: (client) => keep({ client, port: flow?.port }),
      tokens: () => oauth().tokens,
      saveTokens: (tokens) => keep({ tokens }),
      redirectToAuthorization: (url) => {
        if (!flow) return;
        if (url.protocol !== 'https:' && !/^(localhost|127\.0\.0\.1)$/.test(url.hostname)) throw new Error('Its sign-in page isn\'t secure, so it was not opened.');
        this.open(url.href);
      },
      saveCodeVerifier: (v) => { if (flow) flow.verifier = v; },
      codeVerifier: () => flow?.verifier ?? '',
      saveDiscoveryState: (d) => { if (flow) flow.discovery = d; },
      discoveryState: () => flow?.discovery,
      invalidateCredentials: (scope) => {
        if (scope === 'verifier' || scope === 'discovery') return undefined;
        return keep({ ...(scope !== 'client' && { tokens: undefined }), ...(scope !== 'tokens' && { client: undefined }) });
      },
    };
  }

  #endSignIn(id) { this.#signIns.get(id)?.end(new Error('Cancelled.')); }

  /** Opens the service's sign-in page and connects once the person comes back from it. */
  async signIn(id) {
    const s = this.servers()[this.#index(id)];
    if (!s.url) throw new Error('This server doesn\'t use a sign-in.');
    if (!this.lock.available()) throw new Error('This computer cannot store the sign-in safely.');
    this.#endSignIn(id);
    const flow = { state: randomUUID() };
    let back;
    const answer = new Promise((resolve, reject) => { back = resolve; flow.end = reject; });
    answer.catch(() => {});
    const server = http.createServer((req, res) => {
      const url = new URL(req.url, 'http://127.0.0.1');
      const ours = url.pathname === '/callback' && url.searchParams.get('state') === flow.state;
      res.writeHead(ours ? 200 : 404, { 'content-type': 'text/plain; charset=utf-8', connection: 'close' });
      res.end(ours ? 'You can close this page and go back to NinjaCtrl Harness.' : 'Not found');
      if (ours) back(url.searchParams);
    });
    const listen = (port) => new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', () => { server.off('error', reject); resolve(); }); });
    const timer = setTimeout(() => flow.end(new Error('The sign-in took too long. Try again.')), SIGN_IN);
    this.#signIns.set(id, flow);
    try {
      // The service remembers the address it sends people back to, so keep to the same port when it is free.
      const saved = this.#secret(s).oauth ?? {};
      await listen(saved.port ?? 0).catch(() => listen(0));
      flow.port = server.address().port;
      if (saved.port !== flow.port) await this.#keep(s, { oauth: {} });
      const provider = this.#provider(s, flow);
      await this.#connect(s, provider);
      const r = this.#live.get(id);
      if (r?.status === 'on') return;
      if (r?.status !== 'signin') throw r?.failed ?? new Error('Cancelled.');
      const params = await answer;
      if (params.get('error') || !params.get('code')) throw new Error('The sign-in was not completed.');
      await r.transport.finishAuth(params);
      await this.#connect(s);
      if (this.#live.get(id)?.status === 'signin') throw new Error('The sign-in didn\'t work. Try again.');
    } finally {
      clearTimeout(timer);
      server.closeAllConnections();
      server.close();
      if (this.#signIns.get(id) === flow) this.#signIns.delete(id);
    }
  }
}

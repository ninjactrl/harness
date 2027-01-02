// Phone access: a small web server on this computer, and a Cloudflare tunnel that gives it an address.
import { spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { promises as fs } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { KEYRING } from './programs.js';
import { checkSubscription, newKeys, noticeOf, push } from './push.js';

/** Cloudflare's own tunnel program, fetched the first time it is needed and checked against this fingerprint. */
const TUNNEL = {
  win32: { name: 'cloudflared-windows-amd64.exe', sha256: '6957105acaf646bd45a85f651057bde93738a7124dc41d6324f8abfe530a7264' },
  linux: process.arch === 'arm64' ? { name: 'cloudflared-linux-arm64', sha256: '4dcab96c353485a9b7f3919c2762f2875560553469460c821a696b6f16e2d947' }
    : { name: 'cloudflared-linux-amd64', sha256: '758796d8fdea3c095a6899865e50a7a80b99d12d63a6e0e881ac14dcb1da51c2' },
}[process.platform];
const TUNNEL_FROM = 'https://github.com/cloudflare/cloudflared/releases/download/2026.12.2/';
const PAGES = { '/': ['index.html', 'text/html'], '/app.js': ['app.js', 'text/javascript'], '/remote.js': ['remote.js', 'text/javascript'], '/markdown.js': ['markdown.js', 'text/javascript'], '/notify.js': ['notify.js', 'text/javascript'], '/sw.js': ['sw.js', 'text/javascript'], '/manifest.json': ['manifest.json', 'application/manifest+json'], '/style.css': ['style.css', 'text/css'], '/logo.png': ['logo.png', 'image/png'], '/touch-icon.png': ['touch-icon.png', 'image/png'], '/phone-icon.png': ['phone-icon.png', 'image/png'], '/wordmark.png': ['wordmark.png', 'image/png'] };
const COOKIE = '__Host-harness';
const PAIR_MINUTES = 10;
const MAX_BODY = 60e6;
const EMPTY = { on: false, awake: true, autostart: true, host: null, tunnel: null, cert: null, credentials: null, devices: [], left: null, push: null };

/** Which domain a Cloudflare sign-in is for. */
function zoneOf(cert) {
  try { return JSON.parse(Buffer.from(/TOKEN-----([\s\S]+?)-----END/.exec(cert)[1], 'base64').toString()).zoneID || null; } catch { return null; }
}

const hash = (s) => createHash('sha256').update(s).digest('hex');
const same = (a, b) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

class Refused extends Error { constructor(status, message) { super(message); this.status = status; } }

/** What a linked phone may do. Keys, addresses, plugins, new servers, GitHub sign-ins and the list of phones stay on the computer. */
export function phoneCalls(harness, updates = () => null) {
  // A phone can use full access when it is already on, but only the person at the computer can turn it on.
  const safe = (mode) => { if (mode === 'full' && harness.state().settings.mode !== 'full') throw new Error('Full access can only be turned on at the computer.'); return mode; };
  const folders = () => [...new Set(harness.state().chats.map((c) => c.folder).filter(Boolean))];
  return {
    state: () => {
      const s = harness.state();
      const { rulesPhone, ...settings } = s.settings;
      // A server's address or command can hold something private, so a phone only gets its name and state.
      const mcp = s.mcp.map(({ id, name, on, status, tools }) => ({ id, name, on, status, tools: tools.filter((t) => t.on).length }));
      return { remote: true, system: s.system, folders: folders(), settings, chats: s.chats, plugins: [], mcp, allowed: s.allowed, balances: s.settings.balancePhone ? s.balances : {}, github: s.github, providers: s.providers.map(({ id, name, type, needsKey, hasKey }) => ({ id, name, type, needsKey, hasKey })) };
    },
    set: ({ model, effort, mode, rules, maxSteps, showSteps, enterSends, autoUpdate, ollamaContext, lowBalance }) => harness.set({ model, effort, mode: safe(mode), rules, maxSteps, showSteps, enterSends, autoUpdate, ollamaContext, lowBalance }, true),
    checkBalance: (id, asked) => (harness.state().settings.balancePhone ? harness.checkBalance(id, asked) : {}),
    showModel: (provider, id, on) => harness.showModel(provider, id, on),
    askAgain: (tool) => harness.askAgain(tool),
    mcpOn: (id, on) => harness.mcp.setOn(id, on),
    update: () => updates()?.state() ?? { possible: false },
    updateCheck: () => { updates().check(); },
    updateInstall: () => {
      if (updates().state().password) throw new Error('This update asks for the computer\'s password. Press "Restart to update" at your computer.');
      return updates().install();
    },
    models: (id) => harness.models(id),
    setModel: (provider, id, changes) => harness.setModel(provider, id, changes),
    chat: (id) => harness.chat(id),
    image: (chat, id) => harness.image(chat, id),
    addFile: (name, data) => harness.files.add(name, data),
    dropFile: (id) => harness.files.drop(id),
    createChat: ({ folder = null } = {}) => {
      if (folder && !folders().includes(folder)) throw new Error('Open that folder on the computer first.');
      return harness.createChat({ folder });
    },
    createFolder: (name) => harness.createFolder(name),
    githubRepos: () => harness.github.repos(),
    openRepo: (repo, account) => harness.openRepo(repo, account),
    deleteChat: (id) => harness.deleteChat(id),
    renameChat: (id, title) => harness.renameChat(id, title),
    send: (id, text, { model, mode, effort, images, files }) => { harness.send(id, String(text), { model, mode: safe(mode), effort, images, files }); },
    queue: (id, text, { model, effort, images, files }) => harness.queue(id, String(text), { model, effort, images, files }),
    sendNow: (id, item) => { harness.sendNow(id, item); },
    unqueue: (id, item) => harness.unqueue(id, item),
    stop: (id) => harness.stop(id),
    setReleases: (id, on) => harness.setReleases(id, on),
    setMode: (id, mode) => harness.setMode(id, safe(mode)),
    approve: (id, yes) => {
      if (yes && harness.needsKeys(id)) throw new Error('This needs a key. Answer it on your computer.');
      return harness.approve(id, yes);
    },
    undo: (chat, id) => harness.undo(chat, id),
    undoJob: (chat, id, options) => harness.undoJob(chat, id, options),
  };
}

export class Remote {
  #s = structuredClone(EMPTY);
  #status = 'off';
  #error = null;
  #loginUrl = null;
  #pair = null;
  #move = null;
  #server = null;
  #child = null;
  #job = null;
  #retry = null;
  #streams = new Set();
  #saving = Promise.resolve();

  /** program replaces the downloaded tunnel program, as { file, args, env }. Tests use it. */
  constructor({ dataDir, lock, uiDir, calls, fetch = globalThis.fetch, changed = () => {}, chats = () => [], program = null }) {
    Object.assign(this, { dir: path.join(dataDir, 'phone'), lock, uiDir, calls, fetch, changed, chats, program });
  }

  async start() {
    await fs.mkdir(this.dir, { recursive: true });
    try { this.#s = { ...structuredClone(EMPTY), ...JSON.parse(await fs.readFile(path.join(this.dir, 'phone.json'), 'utf8')) }; } catch { /* not set up yet */ }
    if (this.#s.on) await this.#connect().catch((err) => this.#to('error', err.message));
  }

  get options() { return { on: this.#s.on, awake: this.#s.awake, autostart: this.#s.autostart }; }

  state() {
    const { host, devices, ...rest } = this.#s;
    return { status: this.#status, error: this.#error, loginUrl: this.#loginUrl, linked: Boolean(host), url: host && `https://${host}`, on: rest.on, awake: rest.awake, autostart: rest.autostart, devices: devices.map(({ id, name, added, seen, push: ready, notify }) => ({ id, name, added, seen, ready: Boolean(ready), notify: Boolean(notify) })) };
  }

  #to(status, error = null) { this.#status = status; this.#error = error; this.changed(); }

  #save() {
    const file = path.join(this.dir, 'phone.json');
    const text = JSON.stringify(this.#s);
    this.#saving = this.#saving.catch(() => {}).then(async () => { await fs.writeFile(`${file}.tmp`, text); await fs.rename(`${file}.tmp`, file); });
    return this.#saving;
  }

  // ---- Cloudflare

  get #programFile() { return path.join(this.dir, process.platform === 'win32' ? 'ninjactrl-tunnel.exe' : 'ninjactrl-tunnel'); }

  /** A copy left over from a crash would answer some visits and lead nowhere. */
  #stopLeftover() {
    if (this.program || !TUNNEL) return null;
    const [file, args] = process.platform === 'win32' ? ['taskkill', ['/F', '/IM', 'ninjactrl-tunnel.exe']] : ['pkill', ['-U', String(process.getuid()), '-f', `^${this.#programFile.replace(/[^\w/ -]/g, '\\$&')} `]];
    return new Promise((r) => { spawn(file, args, { windowsHide: true, stdio: 'ignore' }).once('close', r).once('error', r); });
  }

  async #program() {
    if (this.program) return this.program;
    if (!TUNNEL) throw new Error('Phone access only works on Windows and Linux for now.');
    const file = this.#programFile;
    const have = await fs.readFile(file).catch(() => null);
    if (have && hash(have) === TUNNEL.sha256) return { file, args: [] };
    let data;
    try {
      const res = await this.fetch(TUNNEL_FROM + TUNNEL.name, { signal: AbortSignal.timeout(300000) });
      if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
      data = Buffer.from(await res.arrayBuffer());
    } catch (err) { throw new Error(`Couldn't download Cloudflare's tunnel program: ${err.message}`); }
    if (hash(data) !== TUNNEL.sha256) throw new Error('The tunnel program that arrived is not the one Cloudflare published, so it was not used.');
    // Swapped in, because a program that still runs can't be written over.
    await fs.writeFile(`${file}.new`, data, { mode: 0o755 });
    await fs.rename(`${file}.new`, file);
    return { file, args: [] };
  }

  /** Starts the tunnel program in its own home folder, so it never reads or changes a Cloudflare setup you already have. */
  async #spawn(args, { home, env = {}, onLine = () => {} }) {
    const p = await this.#program();
    const child = spawn(p.file, [...p.args, 'tunnel', ...args], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...p.env, HOME: home, NO_AUTOUPDATE: 'true', ...env } });
    let output = '';
    for (const s of [child.stdout, child.stderr]) {
      let rest = '';
      s.setEncoding('utf8').on('data', (d) => { output = (output + d).slice(-8000); const parts = (rest + d).split('\n'); rest = parts.pop(); parts.forEach(onLine); });
    }
    const ended = new Promise((resolve) => { child.once('error', (err) => resolve({ code: -1, output: err.message })); child.once('close', (code) => resolve({ code, output })); });
    return { child, ended };
  }

  async #tool(args, options) {
    const { child, ended } = await this.#spawn(args, options);
    this.#job = child;
    const { code, output } = await ended;
    this.#job = null;
    if (code !== 0) throw new Error(/(?:ERR|error:?)\s+(.+)/i.exec(output)?.[1]?.trim() || output.trim().split('\n').at(-1) || 'Cloudflare\'s program stopped without saying why.');
    return output;
  }

  /** Sign in at Cloudflare, make the tunnel, give it an address, and switch it on. */
  async link(address) {
    const name = String(address ?? '').trim().toLowerCase();
    if (!/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/.test(name)) throw new Error('Use letters, numbers and dashes for the address, like harness.');
    if (!this.lock.available()) throw new Error(`This computer cannot store the Cloudflare sign-in safely, so nothing was linked.${KEYRING}`);
    if (this.#status === 'linking') throw new Error('Already linking. Finish in your browser, or cancel.');
    if (this.#s.host) throw new Error('Cloudflare is already linked.');
    this.#loginUrl = null;
    this.cancelled = false;
    this.#to('linking');
    const home = await fs.mkdtemp(path.join(this.dir, 'link-'));
    const env = { TUNNEL_ORIGIN_CERT: path.join(home, '.cloudflared', 'cert.pem') };
    let id;
    const go = () => { if (this.cancelled) throw new Error('Cancelled.'); };
    try {
      await this.#program();
      go();
      await this.#tool(['login'], { home, onLine: (l) => { const url = /https:\/\/\S+/.exec(l)?.[0]; if (url && !this.#loginUrl) { this.#loginUrl = url; this.changed(); } } });
      const cert = await fs.readFile(env.TUNNEL_ORIGIN_CERT, 'utf8').catch(() => { throw new Error('Cloudflare didn\'t finish the sign-in. Try again.'); });
      this.#loginUrl = null;
      go();
      this.changed();
      const file = path.join(home, 'tunnel.json');
      await this.#tool(['create', '--credentials-file', file, `ninjactrl-harness-${randomBytes(3).toString('hex')}`], { home, env });
      const credentials = await fs.readFile(file, 'utf8');
      id = JSON.parse(credentials).TunnelID;
      let said;
      try { said = await this.#tool(['route', 'dns', id, name], { home, env }); } catch (err) {
        if (!/already exists/i.test(err.message)) throw err;
        if (!await this.#isLeftover(name, zoneOf(cert))) throw new Error(`${name} is already used on your domain. Pick another address, or delete that record under DNS in your Cloudflare account.`);
        said = await this.#tool(['route', 'dns', '--overwrite-dns', id, name], { home, env });
      }
      const host = /(?:CNAME|INF)\s+([a-z0-9.-]+\.[a-z0-9-]+)\s+(?:which will route|is already configured|updated to route)/i.exec(said)?.[1]?.toLowerCase();
      if (!host) throw new Error('Cloudflare didn\'t say which address it made.');
      go();
      Object.assign(this.#s, { on: true, host, name, left: null, tunnel: id, cert: this.lock.encrypt(cert), credentials: this.lock.encrypt(credentials), devices: [] });
      await this.#save();
      await this.#connect();
    } catch (err) {
      // Nothing half-made is left behind in the person's Cloudflare account.
      if (id && !this.#s.host) await this.#tool(['delete', '-f', id], { home, env }).catch(() => {});
      this.#loginUrl = null;
      this.#to(this.cancelled ? 'off' : 'error', this.cancelled ? null : err.message);
    } finally { await fs.rm(home, { recursive: true, force: true }); }
  }

  /** Whether an address is one this app made before unlinking, and still leads nowhere. */
  async #isLeftover(name, zone) {
    const { left } = this.#s;
    if (!left || !zone || left.name !== name || left.zone !== zone) return false;
    // Cloudflare answers 530 for an address whose tunnel is gone. Anything else means the address found a new use.
    const res = await this.fetch(`https://${left.host}/`, { signal: AbortSignal.timeout(15000) }).catch(() => null);
    return res?.status === 530;
  }

  cancel() { this.cancelled = true; this.#job?.kill(); }

  async #connect() {
    clearTimeout(this.#retry);
    this.#to('connecting');
    let credentials;
    try { credentials = this.lock.decrypt(this.#s.credentials); } catch { throw new Error('The saved Cloudflare sign-in can\'t be read on this computer. Unlink Cloudflare and link it again.'); }
    const port = await this.#listen();
    await this.#stopLeftover();
    const began = Date.now();
    const { child, ended } = await this.#spawn(['--no-autoupdate', '--url', `http://127.0.0.1:${port}`, 'run', this.#s.tunnel], {
      home: this.dir, env: { TUNNEL_CRED_CONTENTS: credentials },
      onLine: (l) => { if (/Registered tunnel connection/.test(l) && this.#status !== 'on' && this.#child === child) this.#to('on'); },
    });
    this.#child = child;
    ended.then(({ output }) => {
      if (this.#child !== child) return;
      this.#child = null;
      this.#to('error', `The connection to Cloudflare stopped, and will be tried again. ${/ERR\s+(.+)/.exec(output)?.[1] ?? ''}`.trim());
      this.#retry = setTimeout(() => this.#connect().catch((err) => this.#to('error', err.message)), Date.now() - began > 60000 ? 2000 : 20000);
    });
  }

  #disconnect() {
    clearTimeout(this.#retry);
    const child = this.#child;
    this.#child = null;
    child?.kill();
    for (const s of this.#streams) s.res.end();
    this.#server?.closeAllConnections();
    this.#server?.close();
    this.#server = null;
    this.#pair = null;
    this.#move = null;
  }

  async setOn(on) {
    if (!this.#s.host) throw new Error('Link Cloudflare first.');
    this.#s.on = Boolean(on);
    await this.#save();
    this.#disconnect();
    if (on) await this.#connect(); else this.#to('off');
  }

  async setOptions({ awake, autostart }) {
    if (typeof awake === 'boolean') this.#s.awake = awake;
    if (typeof autostart === 'boolean') this.#s.autostart = autostart;
    await this.#save();
    this.changed();
  }

  /** Removes the tunnel from the Cloudflare account and forgets everything here. */
  async unlink() {
    const { tunnel, host, cert } = this.#s;
    if (!host) return null;
    this.#disconnect();
    let left = `Unlinked. You can link again with the same address. If you won't, delete the ${host} record under DNS in your Cloudflare account.`;
    let zone = null;
    const home = await fs.mkdtemp(path.join(this.dir, 'link-'));
    try {
      const file = path.join(home, 'cert.pem');
      const signIn = this.lock.decrypt(cert);
      zone = zoneOf(signIn);
      await fs.writeFile(file, signIn, { mode: 0o600 });
      await this.#tool(['delete', '-f', tunnel], { home, env: { TUNNEL_ORIGIN_CERT: file } });
    } catch (err) { left = `Unlinked here, but Cloudflare didn't delete the tunnel (${err.message}). Delete it in your Cloudflare account, along with the ${host} DNS record.`; } finally { await fs.rm(home, { recursive: true, force: true }); }
    // Versions before 0.5 didn't save the name. With three parts, it can only be the first.
    const name = this.#s.name ?? (host.split('.').length === 3 ? host.split('.')[0] : null);
    this.#s = { ...structuredClone(EMPTY), left: zone && name ? { host, name, zone } : null };
    await this.#save();
    this.#to('off');
    return left;
  }

  stop() { this.cancel(); this.#disconnect(); }

  // ---- phones

  /** A link that adds one phone. The secret sits after the #, so it is never sent to Cloudflare or written to a log. */
  pair() {
    if (this.#status !== 'on') throw new Error('Wait until the address is connected.');
    const secret = randomBytes(32).toString('base64url');
    this.#pair = { hash: hash(secret), until: Date.now() + PAIR_MINUTES * 60000 };
    return `https://${this.#s.host}/#${secret}`;
  }

  async removeDevice(id) {
    this.#s.devices = this.#s.devices.filter((d) => d.id !== id);
    for (const s of this.#streams) if (s.device === id) s.res.end();
    await this.#save();
    this.changed();
  }

  send(event) {
    if (event.local) return;
    for (const s of this.#streams) s.res.write(`data: ${JSON.stringify(event)}\n\n`);
    const notice = this.#s.on && this.#s.devices.some((d) => d.notify) && noticeOf(event, this.chats);
    if (notice) for (const d of this.#s.devices) if (d.notify) this.#notify(d, notice).catch(() => {});
  }

  // ---- notifications

  /** This computer's keys for notifications, made the first time a phone asks. */
  async #pushKeys() {
    if (this.#s.push) try { return { open: this.#s.push.open, jwk: JSON.parse(this.lock.decrypt(this.#s.push.jwk)) }; } catch { /* made anew below */ }
    const keys = newKeys();
    this.#s.push = { open: keys.open, jwk: this.lock.encrypt(JSON.stringify(keys.jwk)) };
    for (const d of this.#s.devices) { d.push = null; d.notify = false; }
    await this.#save();
    return keys;
  }

  async #notify(device, notice) {
    const keys = await this.#pushKeys();
    if (!device.push) throw new Error('Turn notifications on again on this phone.');
    const to = JSON.parse(this.lock.decrypt(device.push));
    let status = 0;
    for (const wait of [0, 3000]) {
      if (wait) await new Promise((r) => { setTimeout(r, wait).unref(); });
      status = await push(this.fetch, keys, to, notice).catch(() => 0);
      if (status && status < 500 && status !== 429) break;
    }
    if (status === 404 || status === 410) {
      device.push = null;
      device.notify = false;
      await this.#save();
      this.changed();
      throw new Error('This phone no longer takes notifications from the app. Turn them on again.');
    }
    if (status < 200 || status > 299) throw new Error('The notification couldn\'t be sent. Try again in a minute.');
  }

  async setNotify(id, on) {
    const d = this.#s.devices.find((x) => x.id === id);
    if (!d) throw new Error('That phone is no longer linked.');
    if (on && !d.push) throw new Error('Turn notifications on from the phone first.');
    d.notify = on === true;
    await this.#save();
    this.changed();
  }

  /** Calls about the phone that makes them. */
  #own(device) {
    return {
      notifications: async () => ({ key: (await this.#pushKeys()).open, on: Boolean(device.notify) }),
      notifyAddress: async (subscription) => { device.push = this.lock.encrypt(JSON.stringify(checkSubscription(subscription))); await this.#save(); this.changed(); },
      notifySet: (on) => this.setNotify(device.id, on),
      notifyTest: () => this.#notify(device, { title: 'NinjaCtrl Harness', body: 'Notifications work on this phone.', loud: true }),
      // Moves this phone's link to the app on its home screen. It adds no phone, so a lost one can't let others in.
      homeCode: () => {
        const secret = randomBytes(32).toString('base64url');
        this.#move = { hash: hash(secret), until: Date.now() + PAIR_MINUTES * 60000, device: device.id };
        return secret;
      },
    };
  }

  // ---- the web server. It only listens on this computer; the tunnel is the one way in.

  async #listen() {
    if (this.#server) return this.#server.address().port;
    const server = http.createServer((req, res) => {
      this.#answer(req, res).catch((err) => {
        if (res.headersSent) return res.end();
        res.writeHead(err.status ?? 500, { 'content-type': 'application/json' }).end(JSON.stringify({ error: err.status ? err.message : 'Something went wrong on the computer.' }));
      });
    });
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    this.#server = server;
    return server.address().port;
  }

  #device(req) {
    const token = (req.headers.cookie ?? '').split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
    if (!token) return null;
    const h = hash(token);
    return this.#s.devices.find((d) => same(d.hash, h)) ?? null;
  }

  async #answer(req, res) {
    const { host } = this.#s;
    if (req.headers.host !== host) throw new Refused(421, 'Wrong address.');
    res.setHeader('cache-control', 'no-store');
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('referrer-policy', 'no-referrer');
    res.setHeader('x-robots-tag', 'noindex');
    res.setHeader('content-security-policy', 'frame-ancestors \'none\'');
    const url = req.url.split('?')[0];
    if (req.method === 'GET' && Object.hasOwn(PAGES, url)) {
      const [file, type] = PAGES[url];
      const data = await fs.readFile(path.join(this.uiDir, file));
      return res.writeHead(200, { 'content-type': type.startsWith('text') ? `${type}; charset=utf-8` : type }).end(data);
    }
    if (req.method === 'POST') {
      // Another website open on the phone must not be able to act through it.
      if (req.headers.origin !== `https://${host}` || !req.headers['content-type']?.startsWith('application/json')) throw new Refused(403, 'Not allowed.');
      if (url === '/api/pair') return this.#join(req, res);
    }
    const device = this.#device(req);
    if (!device) throw new Refused(url.startsWith('/api/') ? 401 : 404, 'This phone isn\'t linked.');
    if (Date.now() - device.seen > 300000) { device.seen = Date.now(); this.#save(); }
    if (req.method === 'GET' && url === '/api/events') return this.#stream(res, device);
    if (req.method === 'POST' && url === '/api/call') {
      const { name, args = [] } = await this.#body(req, MAX_BODY);
      let reply;
      try {
        const own = this.#own(device);
        const from = Object.hasOwn(own, name) ? own : this.calls;
        if (!Object.hasOwn(from, name) || !Array.isArray(args)) throw new Error('That can only be done at the computer.');
        reply = { value: await from[name](...args) };
      } catch (err) { reply = { error: err.message }; }
      return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(reply));
    }
    throw new Refused(404, 'Not found.');
  }

  async #body(req, limit) {
    const parts = [];
    let size = 0;
    for await (const c of req) { size += c.length; if (size > limit) throw new Refused(413, 'That is too large to send.'); parts.push(c); }
    try { const j = JSON.parse(Buffer.concat(parts)); if (j && typeof j === 'object') return j; } catch { /* below */ }
    throw new Refused(400, 'That request was not understood.');
  }

  async #join(req, res) {
    const { secret } = await this.#body(req, 2000);
    const p = [this.#pair, this.#move].find((x) => x && Date.now() <= x.until && same(x.hash, hash(String(secret))));
    const moved = p?.device && this.#s.devices.find((d) => d.id === p.device);
    if (!p || (p.device && !moved)) throw new Refused(403, 'This link was already used or is too old. Make a new one on the computer.');
    if (moved) this.#move = null; else this.#pair = null;
    const token = randomBytes(32).toString('base64url');
    const ua = req.headers['user-agent'] ?? '';
    const name = /iPhone|iPad|Android|Windows|Macintosh|Linux/.exec(ua)?.[0].replace('Macintosh', 'Mac') ?? 'Phone';
    if (moved) {
      Object.assign(moved, { hash: hash(token), seen: Date.now(), push: null, notify: false });
      for (const s of this.#streams) if (s.device === moved.id) s.res.end();
    } else this.#s.devices.push({ id: randomUUID(), name, hash: hash(token), added: Date.now(), seen: Date.now() });
    await this.#save();
    this.changed();
    res.writeHead(200, { 'content-type': 'application/json', 'set-cookie': `${COOKIE}=${token}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=31536000` }).end('{}');
  }

  #stream(res, device) {
    res.writeHead(200, { 'content-type': 'text/event-stream' }).write(': hello\n\n');
    const s = { res, device: device.id };
    this.#streams.add(s);
    const beat = setInterval(() => res.write(': still here\n\n'), 25000);
    res.on('close', () => { clearInterval(beat); this.#streams.delete(s); });
  }
}

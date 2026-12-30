// Save points: how a project's files were before a job, so the whole job can be undone, commands included.
// Git does the storing, in a folder of the app's own. The project's own Git history is never read or changed.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { stopTree } from './tools.js';

export const SAVE_DAYS = 30;
const MAX_FILE = 50e6;
const MAX_ALL = 2e9;
const MAX_FILES = 100_000;
const MINUTES = 1;
/** Left out even when a project doesn't say so itself: they are big and can be made again. */
const SKIP = ['node_modules/', '.venv/', 'venv/', '__pycache__/', '.next/'];
const NONE = /^0+$/;

const names = (out) => out.split('\0').filter(Boolean);
const list = (paths) => paths.map((p) => `${p}\0`).join('');
const under = (paths, p) => paths.some((x) => (x.endsWith('/') ? p.startsWith(x) : p === x));
const same = (a, b) => a.sha === b.sha && a.mode === b.mode;

/** Does fn for every item, some at a time. */
async function each(items, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: 32 }, async () => { while (i < items.length) await fn(items[i++]); }));
}

class TooBig extends Error {}

export class Saves {
  #queues = new Map();
  #tooBig = new Set();

  /** git(options) gives { file }, the Git to use, or null. */
  constructor({ dir, git }) { Object.assign(this, { dir, git }); }

  #repo(root) { return path.join(this.dir, createHash('sha256').update(process.platform === 'win32' ? root.toLowerCase() : root).digest('hex').slice(0, 16)); }
  #file(id) {
    if (!/^[0-9a-f-]{36}$/.test(id)) throw new Error('Unknown save point.');
    return path.join(this.dir, `${id}.json`);
  }
  async #read(id) {
    return JSON.parse(await fs.readFile(this.#file(id), 'utf8').catch(() => { throw new Error(`This save point is gone. They are kept for ${SAVE_DAYS} days.`); }));
  }
  #write(id, save) { return fs.writeFile(this.#file(id), JSON.stringify(save)); }

  /** One thing at a time per project, or two jobs would trip over each other. */
  #alone(root, fn) {
    const job = (this.#queues.get(root) ?? Promise.resolve()).catch(() => {}).then(fn);
    this.#queues.set(root, job);
    return job;
  }

  async #run(root, args, { input = '', signal, tolerate = false, minutes = MINUTES } = {}) {
    const git = await this.git();
    if (!git) throw new Error('Git is not installed.');
    // Nothing from the person's own Git setup may change what is stored.
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)));
    Object.assign(env, { GIT_DIR: this.#repo(root), GIT_WORK_TREE: root, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(this.dir, 'empty'), GIT_TERMINAL_PROMPT: '0' });
    const settings = ['core.autocrlf=false', 'core.longpaths=true', 'core.fsmonitor=false', 'core.fsync=none', 'gc.auto=0'].flatMap((s) => ['-c', s]);
    return new Promise((resolve, reject) => {
      const child = spawn(git.file, [...settings, ...args], { cwd: root, env, windowsHide: true, detached: process.platform !== 'win32', stdio: ['pipe', 'pipe', 'pipe'] });
      const out = [];
      let problem = '';
      let late = false;
      const stop = () => stopTree(child);
      const timer = setTimeout(() => { late = true; stop(); }, minutes * 60_000);
      signal?.addEventListener('abort', stop, { once: true });
      if (signal?.aborted) stop();
      const end = () => { clearTimeout(timer); signal?.removeEventListener('abort', stop); };
      child.stdout.on('data', (d) => out.push(d));
      child.stderr.setEncoding('utf8').on('data', (d) => { problem = (problem + d).slice(-2000); });
      child.once('error', (err) => { end(); reject(err); });
      child.once('close', (code) => {
        end();
        if (signal?.aborted) reject(new Error('Stopped.'));
        else if (late) reject(new TooBig('this folder is too big to save in time.'));
        else if (code !== 0 && !tolerate) reject(new Error(problem.trim().split('\n').at(-1) || 'Git stopped without saying why.'));
        else resolve(Buffer.concat(out).toString('utf8'));
      });
      child.stdin.on('error', () => {});
      child.stdin.end(input);
    });
  }

  async #prepare(root) {
    const repo = this.#repo(root);
    await fs.mkdir(repo, { recursive: true });
    await fs.writeFile(path.join(this.dir, 'empty'), '');
    // Left over when the app was closed halfway. Only this app works here, one step at a time.
    await fs.rm(path.join(repo, 'index.lock'), { force: true });
    if (await fs.stat(path.join(repo, 'ready')).catch(() => null)) return;
    await this.#run(root, ['init', '--quiet', '--template=']);
    await fs.mkdir(path.join(repo, 'info'), { recursive: true });
    await fs.writeFile(path.join(repo, 'info', 'exclude'), `${SKIP.join('\n')}\n`);
    // Files are kept byte for byte, whatever the project's .gitattributes says.
    await fs.writeFile(path.join(repo, 'info', 'attributes'), '* -text -eol -ident -filter -working-tree-encoding\n');
    await fs.writeFile(path.join(repo, 'ready'), '');
  }

  /** Stores the files as they are now. blocked holds what can't be stored: very large files and other repositories inside this one. */
  async #snapshot(root, signal) {
    await this.#prepare(root);
    const found = [...new Set(names(await this.#run(root, ['ls-files', '-z', '-o', '-m', '-d', '--exclude-standard'], { signal })))];
    if (found.length > MAX_FILES) throw new TooBig('this folder holds too many files.');
    const blocked = found.filter((p) => p.endsWith('/'));
    const big = [];
    const take = [];
    let total = 0;
    await each(found, async (p) => {
      if (p.endsWith('/')) return;
      const s = await fs.lstat(path.join(root, p)).catch(() => null);
      if (s?.isFile() && s.size > MAX_FILE) { big.push(p); return; }
      total += s?.isFile() ? s.size : 0;
      take.push(p);
    });
    if (total > MAX_ALL) throw new TooBig('this folder holds more than 2 GB.');
    blocked.push(...big);
    if (big.length) await this.#run(root, ['update-index', '--force-remove', '-z', '--stdin'], { signal, input: list(big) });
    const store = (paths) => this.#run(root, ['update-index', '--add', '--remove', '--replace', '-z', '--stdin'], { signal, input: list(paths), minutes: 5 });
    if (take.length) {
      try { await store(take); } catch (err) {
        if (signal?.aborted || err instanceof TooBig) throw err;
        // A program can keep a file to itself. The others are still worth saving.
        const locked = new Set();
        await each(take, async (p) => { try { if ((await fs.lstat(path.join(root, p))).isFile()) await (await fs.open(path.join(root, p))).close(); } catch (e) { if (e.code !== 'ENOENT') locked.add(p); } });
        if (!locked.size) throw err;
        blocked.push(...locked);
        await this.#run(root, ['update-index', '--force-remove', '-z', '--stdin'], { signal, input: list([...locked]) });
        await store(take.filter((p) => !locked.has(p)));
      }
    }
    return { tree: (await this.#run(root, ['write-tree'], { signal })).trim(), blocked };
  }

  /** What differs between two stored states, as path to { from, to }. */
  async #between(root, a, b) {
    const parts = (await this.#run(root, ['diff-tree', '-r', '-z', '--raw', '--no-renames', '--no-abbrev', a, b])).split('\0');
    const out = new Map();
    for (let i = 0; i + 1 < parts.length; i += 2) {
      const [fromMode, toMode, from, to] = parts[i].slice(1).split(' ');
      out.set(parts[i + 1], { from: { mode: fromMode, sha: from }, to: { mode: toMode, sha: to } });
    }
    return out;
  }

  /** Git keeps what a name points at. */
  #keep(root, id, name, tree) { return this.#run(root, ['update-ref', `refs/saves/${id}/${name}`, tree]); }

  /** Makes a save point. */
  async make(id, folder, signal) {
    const root = await fs.realpath(folder);
    if (this.#tooBig.has(root)) throw new Error('this folder is too big.');
    return this.#alone(root, async () => {
      try {
        const { tree, blocked } = await this.#snapshot(root, signal);
        // Undoing must never delete a file that was there before but wasn't stored.
        const ignored = names(await this.#run(root, ['ls-files', '-z', '-o', '-i', '--exclude-standard', '--directory'], { signal }));
        await this.#keep(root, id, 'before', tree);
        await this.#write(id, { root, at: Date.now(), before: tree, after: null, latest: null, outside: [...blocked, ...ignored] });
      } catch (err) {
        if (err instanceof TooBig) this.#tooBig.add(root);
        throw err;
      }
    });
  }

  /** Stores how the job left the files. Returns how many it changed. */
  async close(id) {
    const s = await this.#read(id);
    return this.#alone(s.root, async () => {
      const { tree } = await this.#snapshot(s.root);
      const count = (await this.#between(s.root, s.before, tree)).size;
      await this.#keep(s.root, id, 'after', tree);
      await this.#write(id, { ...s, after: tree, latest: tree });
      return count;
    });
  }

  /**
   * Puts the files a job changed back to how they were before it, or with back = true to how they were before the undo.
   * Files changed since are only replaced with force: without it, nothing happens and their names come back as newer.
   */
  async undo(id, { back = false, force = false } = {}) {
    const first = await this.#read(id);
    return this.#alone(first.root, async () => {
      const s = await this.#read(id);
      const { root, before } = s;
      const here = await this.#snapshot(root);
      s.after ??= here.tree;
      s.latest ??= here.tree;
      const changed = await this.#between(root, before, s.after);
      const [latest, current] = [await this.#between(root, before, s.latest), await this.#between(root, before, here.tree)];
      const newer = [];
      const left = [];
      const todo = [];
      for (const [p, { from: old }] of changed) {
        const at = current.get(p)?.to ?? old;
        const other = latest.get(p)?.to ?? old;
        const [to, expected] = back ? [other, old] : [old, other];
        if (same(at, to)) continue;
        if (under(here.blocked, p) || (NONE.test(old.sha) && under(s.outside, p))) { left.push(p); continue; }
        const unseen = NONE.test(at.sha) && await fs.lstat(path.join(root, p)).then((x) => !x.isDirectory(), () => false);
        if (unseen || !same(at, expected)) newer.push(p);
        todo.push({ p, to, exists: !NONE.test(at.sha) });
      }
      if (newer.length && !force) return { newer };
      if (!todo.length) return { files: 0, left };

      const gone = todo.filter((t) => NONE.test(t.to.sha));
      const put = todo.filter((t) => !NONE.test(t.to.sha));
      for (const { p, exists } of gone) {
        if (!exists) continue;
        await fs.rm(path.join(root, p), { force: true, maxRetries: 3 }).catch(() => {});
        // Folders the job made go too, once they are empty.
        for (let dir = path.dirname(p); dir !== '.'; dir = path.dirname(dir)) if (!await fs.rmdir(path.join(root, dir)).then(() => true, () => false)) break;
      }
      if (gone.length) await this.#run(root, ['update-index', '--force-remove', '-z', '--stdin'], { input: list(gone.map((t) => t.p)) });
      if (put.length) {
        await this.#run(root, ['update-index', '--replace', '-z', '--index-info'], { input: put.map(({ p, to }) => `${to.mode} ${to.sha}\t${p}\0`).join('') });
        await this.#run(root, ['checkout-index', '-f', '-z', '--stdin'], { input: list(put.map((t) => t.p)), tolerate: true, minutes: 5 });
      }

      // Looks at the files again instead of trusting that it worked.
      const now = await this.#between(root, before, (await this.#snapshot(root)).tree);
      const stuck = todo.filter(({ p, to }) => !same(now.get(p)?.to ?? changed.get(p).from, to)).map((t) => t.p);
      if (!back) {
        s.partial ??= here.tree;
        await this.#keep(root, id, 'latest', s.partial);
        await this.#keep(root, id, 'after', s.after);
        if (!stuck.length) { s.latest = s.partial; delete s.partial; }
      }
      await this.#write(id, s);
      if (stuck.length) throw new Error(`${stuck[0]}${stuck.length > 1 ? ` and ${stuck.length - 1} more` : ''} couldn't be put back. Close the programs that use it, then try again.`);
      return { files: todo.length, left };
    });
  }

  /** Throws away every save point for which keep(id) is false, with what only it held. */
  async clean(keep) {
    const files = (await fs.readdir(this.dir).catch(() => [])).filter((f) => /^[0-9a-f-]{36}\.json$/.test(f));
    const used = new Set();
    const old = new Map();
    for (const f of files) {
      const id = f.slice(0, -5);
      const s = await this.#read(id).catch(() => null);
      if (s && keep(id)) { used.add(s.root); continue; }
      if (s) old.set(s.root, [...old.get(s.root) ?? [], id]);
      else await fs.rm(path.join(this.dir, f), { force: true });
    }
    for (const [root, ids] of old) {
      await this.#alone(root, async () => {
        // The project may be on a drive that is away. Its save points then stay until it is back.
        if (used.has(root) && !await fs.stat(root).catch(() => null)) return;
        for (const id of ids) await fs.rm(this.#file(id), { force: true });
        if (!used.has(root)) return fs.rm(this.#repo(root), { recursive: true, force: true, maxRetries: 3 });
        const refs = (await this.#run(root, ['for-each-ref', '--format=%(refname)', 'refs/saves'])).split('\n').filter((r) => ids.includes(r.split('/')[2]));
        await this.#run(root, ['update-ref', '--stdin'], { input: refs.map((r) => `delete ${r}\n`).join('') });
        await this.#run(root, ['gc', '--quiet', '--prune=now'], { minutes: 10 });
      });
    }
  }
}

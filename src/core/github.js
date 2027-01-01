// Git and GitHub for the commands a model runs. Signing in goes through Git Credential Manager, which comes with Git for Windows:
// someone who already uses Git with GitHub on this computer is signed in, and anyone else approves once in their browser.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { Program, which } from './programs.js';
import { stopTree } from './tools.js';

const GIT = {
  x64: { url: 'https://github.com/git-for-windows/git/releases/download/v2.56.1.windows.2/MinGit-2.56.1.2-64-bit.zip', sha256: 'e9a9cad9be796c049d2bf709aadb728d85615011675b8e0c67548bda66f30d28' },
  arm64: { url: 'https://github.com/git-for-windows/git/releases/download/v2.56.1.windows.2/MinGit-2.56.1.2-arm64.zip', sha256: '84ae1d8b39131a6ad363004a3681cc9fa7490ce8eb82bc4f956fa047a2701caf' },
};
const GH = {
  x64: { url: 'https://github.com/cli/cli/releases/download/v2.108.0/gh_2.108.0_windows_amd64.zip', sha256: 'fbf16c540c4c167fd0b55da15e52cd62ee47a36bdb54e3092583699eff301ef7' },
  arm64: { url: 'https://github.com/cli/cli/releases/download/v2.108.0/gh_2.108.0_windows_arm64.zip', sha256: 'b5c83ab9c836e89ebbe779902495565903b9eddf98688c7bf4af8898693c087e' },
};
const GH_LINUX = {
  x64: { url: 'https://github.com/cli/cli/releases/download/v2.108.0/gh_2.108.0_linux_amd64.tar.gz', sha256: '09e70fd99387e52be0194131aafbac111d3404970ccc0a936f77654bba5f691e', inner: 'gh_2.108.0_linux_amd64' },
  arm64: { url: 'https://github.com/cli/cli/releases/download/v2.108.0/gh_2.108.0_linux_arm64.tar.gz', sha256: '46bb1b078dc84ce817b6a14dc1eeb3e1d7c7e6c16f61a84b73ed8a2f4466df02', inner: 'gh_2.108.0_linux_arm64' },
};
/** Linux has Git from its own makers, but rarely the part that signs in. */
const MANAGER = {
  x64: { url: 'https://github.com/git-ecosystem/git-credential-manager/releases/download/v3.0.2/gcm-linux-x64-3.0.2.tar.gz', sha256: 'b8e59e22a830006ca4d93e34513effbb2d9fc0c45d9ccf40395eaab7c4c1b97e' },
  arm64: { url: 'https://github.com/git-ecosystem/git-credential-manager/releases/download/v3.0.2/gcm-linux-arm64-3.0.2.tar.gz', sha256: '650360154f92bfdd4e836043453410385fb53c06630280aabcb8ece6143a1706' },
};
const LINUX = process.platform === 'linux';
const NO_GIT = `Git is not installed.${LINUX ? ' Install it with your system\'s software app, then try again.' : ''}`;
const SIGN_IN_MINUTES = 10;
const USER = 'credential.https://github.com.username';
const same = (a, b) => a.toLowerCase() === b.toLowerCase();
const uses = (command, ...names) => new RegExp(`(^|[^\\w./\\\\-])(${names.join('|')})(\\.exe|\\.cmd)?(?=$|[\\s;|&)"'])`, 'im').test(command);

/** Git settings for one command only, so the person's own Git setup is never changed. */
function gitConfig(pairs) {
  const start = Number(process.env.GIT_CONFIG_COUNT) || 0;
  const env = { GIT_CONFIG_COUNT: String(start + pairs.length) };
  pairs.forEach(([k, v], i) => { env[`GIT_CONFIG_KEY_${start + i}`] = k; env[`GIT_CONFIG_VALUE_${start + i}`] = v; });
  return env;
}

export class GitHub {
  #s = { status: 'out', accounts: [], login: null, error: null };
  #child = null;
  #git = null;
  #people = new Map();
  #cancelled = false;

  /** chosen() and choose(login) remember which account to use. */
  constructor({ dataDir, fetch, node, chosen, choose, changed = () => {} }) {
    Object.assign(this, { fetch, node, chosen, choose, changed });
    this.ownGit = new Program({ name: 'Git', dir: path.join(dataDir, 'git'), file: path.join('cmd', 'git.exe'), arch: (a) => GIT[a], fetch });
    this.ownGh = new Program({ name: 'GitHub\'s gh', dir: path.join(dataDir, 'gh'), file: path.join('bin', LINUX ? 'gh' : 'gh.exe'), arch: (a) => (LINUX ? GH_LINUX : GH)[a], fetch });
    this.ownManager = new Program({ name: 'Git Credential Manager', dir: path.join(dataDir, 'gcm'), file: 'git-credential-manager', arch: (a) => MANAGER[a], fetch });
  }

  state() { return { ...this.#s, accounts: [...this.#s.accounts] }; }
  #to(changes) { Object.assign(this.#s, changes); this.changed(); }

  /** Runs a program without a window. program is a file, or what git() gives. Returns { code, out }. */
  #run(program, args, { input = '', env = {}, cwd, minutes = 1 } = {}) {
    const { file, env: own } = typeof program === 'string' ? { file: program } : program;
    return new Promise((resolve) => {
      const child = spawn(file, args, { cwd, windowsHide: true, detached: process.platform !== 'win32', stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...own, ...env } });
      let out = '';
      let problem = '';
      const timer = setTimeout(() => stopTree(child), minutes * 60_000);
      child.stdout.setEncoding('utf8').on('data', (d) => { out += d; });
      child.stderr.setEncoding('utf8').on('data', (d) => { problem = (problem + d).slice(-4000); });
      const end = (code) => { clearTimeout(timer); if (this.#child === child) this.#child = null; resolve({ code, out: out.trim(), problem: problem.trim() }); };
      child.once('error', (err) => { problem = err.message; end(-1); });
      child.once('close', end);
      child.stdin.on('error', () => {});
      child.stdin.end(input);
      if (args.includes('login')) this.#child = child;
    });
  }

  /** Git for work that needs no sign-in. */
  async plainGit() {
    if (process.platform === 'win32') return this.git();
    const file = await which('git', process.env);
    return file && { file };
  }

  /** On Linux: this computer's Git with the app's own copy of the part that signs in, once someone wanted to. */
  async #withManager(file, download) {
    if (!download && !await this.ownManager.has()) return { file, folder: null };
    const folder = await this.ownManager.folder();
    const chosen = process.env.GCM_CREDENTIAL_STORE || (await this.#run(file, ['config', '--get', 'credential.credentialStore'])).out;
    return this.#git = { file, folder, env: { PATH: [folder, process.env.PATH].join(path.delimiter), ...(!chosen && { GCM_CREDENTIAL_STORE: 'secretservice' }) } };
  }

  /** The Git to use: this computer's, unless it has none or one that can't sign in. */
  async git({ download = true } = {}) {
    if (this.#git) return this.#git;
    const file = await which('git', process.env);
    if (file && (await this.#run(file, ['credential-manager', '--version'])).code === 0) return this.#git = { file, folder: null };
    if (LINUX && file) return this.#withManager(file, download);
    if (process.platform !== 'win32') return file && { file, folder: null };
    if (!download && !await this.ownGit.has()) return null;
    const folder = await this.ownGit.folder();
    return this.#git = { file: path.join(folder, 'git.exe'), folder };
  }

  /** Sees who is signed in on this computer. */
  async refresh({ download = false } = {}) {
    const git = await this.git({ download }).catch(() => null);
    if (!git) return this.#to({ status: 'out', accounts: [], login: null });
    // It prints the list where errors usually go, so both places are read.
    const { code, out, problem } = await this.#run(git, ['credential-manager', 'github', 'list']);
    const accounts = code === 0 ? `${out}\n${problem}`.split(/\r?\n/).map((l) => l.trim()).filter((l) => /^[\w-]{1,100}$/.test(l)) : [];
    const login = accounts.includes(this.chosen()) ? this.chosen() : accounts[0] ?? null;
    if (['getting', 'signin'].includes(this.#s.status) && !download) return;
    this.#to({ status: login ? 'in' : 'out', accounts, login });
  }

  async use(login) {
    if (!this.#s.accounts.includes(login)) throw new Error('That account is not signed in.');
    await this.choose(login);
    this.#to({ login });
  }

  /** Opens the browser and waits until the person has approved. */
  async signIn(signal) {
    if (['getting', 'signin'].includes(this.#s.status)) throw new Error('Already signing in. Finish in your browser, or cancel.');
    const before = this.#s.accounts;
    const cancel = () => this.cancel();
    this.#cancelled = false;
    signal?.addEventListener('abort', cancel, { once: true });
    try {
      this.#to({ status: 'getting', error: null });
      const git = await this.git();
      if (!git) throw new Error(NO_GIT);
      if (this.#cancelled) throw new Error('Cancelled.');
      this.#to({ status: 'signin' });
      const { code, problem } = await this.#run(git, ['credential-manager', 'github', 'login', '--browser'], { minutes: SIGN_IN_MINUTES });
      if (this.#cancelled) throw new Error('Cancelled.');
      if (code !== 0) throw new Error(problem.split('\n')[0].replace(/^fatal:\s*/i, '') || 'GitHub\'s sign-in wasn\'t finished. Try again.');
      await this.refresh({ download: true });
      const added = this.#s.accounts.find((a) => !before.includes(a));
      if (added) await this.use(added);
      if (!this.#s.login) throw new Error('GitHub\'s sign-in wasn\'t finished. Try again.');
      return this.#s.login;
    } catch (err) {
      this.#to({ status: before.length ? 'in' : 'out', error: err.message === 'Cancelled.' ? null : err.message });
      throw err;
    } finally { signal?.removeEventListener('abort', cancel); }
  }

  cancel() { this.#cancelled = true; if (this.#child) stopTree(this.#child); }

  async signOut(login) {
    const git = await this.git({ download: false });
    if (!git || !this.#s.accounts.includes(login)) return;
    const { code, problem } = await this.#run(git, ['credential-manager', 'github', 'logout', login]);
    if (code !== 0) throw new Error(problem.split('\n')[0] || 'Signing out didn\'t work.');
    this.#people.delete(login);
    await this.refresh();
  }

  /** The key for GitHub, read from Windows when it is needed and never kept on disk by this app. */
  async #token(login) {
    const git = await this.git({ download: false });
    if (!git || !login) return null;
    const { out } = await this.#run(git, ['credential-manager', 'get'], { input: `protocol=https\nhost=github.com\nusername=${login}\n\n`, env: { GCM_INTERACTIVE: '0' } });
    return /^password=(.+)$/m.exec(out)?.[1].trim() ?? null;
  }

  async #api(where, token) {
    const res = await this.fetch(`https://api.github.com${where}`, { headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(20_000) });
    if (res.status === 401) throw new Error('GitHub no longer accepts this sign-in. Sign out and in again under Settings, GitHub.');
    if (!res.ok) throw new Error(`GitHub answered ${res.status}.`);
    return res.json();
  }

  /** Name and private address for commits, for someone who never set them in Git. */
  async #person(login) {
    if (!this.#people.has(login)) {
      const me = await this.#api('/user', await this.#token(login));
      this.#people.set(login, { name: me.name || me.login, email: `${me.id}+${me.login}@users.noreply.github.com` });
    }
    return this.#people.get(login);
  }

  async #reposOf(login) {
    const token = await this.#token(login);
    if (!token) throw new Error(`GitHub's sign-in for ${login} can't be read. Sign out and in again under Settings, GitHub.`);
    const all = [];
    for (let page = 1; page <= 10; page++) {
      const some = await this.#api(`/user/repos?per_page=100&sort=pushed&page=${page}`, token);
      all.push(...some.map((r) => ({ name: r.full_name, private: r.private, pushed: r.pushed_at ?? '', account: login })));
      if (some.length < 100) break;
    }
    return all;
  }

  /** Every repository of every signed-in account, newest work first. One that several can reach goes to its owner, or to the chosen account. */
  async repos() {
    const { accounts, login } = this.#s;
    if (!login) throw new Error('Sign in to GitHub first.');
    const answers = await Promise.allSettled(accounts.map((a) => this.#reposOf(a)));
    const good = answers.filter((r) => r.status === 'fulfilled').flatMap((r) => r.value);
    if (!good.length && answers.some((r) => r.reason)) throw answers.find((r) => r.reason).reason;
    const found = new Map();
    const rank = (r) => (same(r.name.split('/')[0], r.account) ? 2 : r.account === login ? 1 : 0);
    for (const r of good) if (!found.has(r.name) || rank(r) > rank(found.get(r.name))) found.set(r.name, r);
    return [...found.values()].sort((a, b) => b.pushed.localeCompare(a.pushed)).map(({ pushed, ...r }) => r);
  }

  /** The folder of a repository inside base, downloaded the first time. It remembers its account, so several can be worked on side by side. */
  async open(repo, account, base, { notes = [], busy = () => false } = {}) {
    const name = /^(?:https:\/\/github\.com\/)?([\w-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(String(repo).trim());
    if (!name || /^\.+$/.test(name[2])) throw new Error('Type a repository like owner/name.');
    const [, owner, short] = name;
    const folder = path.join(base, owner, short);
    if (await fs.stat(path.join(folder, '.git')).catch(() => null)) {
      const note = busy(folder) ? 'A chat is still working in this folder, so its files were not updated from GitHub.' : await this.#latest(folder, account);
      if (note) notes.push(note);
      return folder;
    }
    const files = await fs.readdir(folder).catch(() => []);
    if (files.length) throw new Error(`${folder} already has other files in it. Move them, or pick another place under Settings, GitHub.`);
    const git = await this.git();
    if (!git) throw new Error(NO_GIT);
    const { accounts, login } = this.#s;
    const as = accounts.includes(account) ? account : accounts.find((a) => same(a, owner)) ?? login;
    // Downloaded beside its final place and moved in, so half a repository is never opened.
    const part = `${short}.part-${randomUUID().slice(0, 8)}`;
    const parent = path.dirname(folder);
    await fs.mkdir(parent, { recursive: true });
    const { code, problem } = await this.#run(git, ['clone', ...(as ? ['-c', `${USER}=${as}`] : []), '--', `https://github.com/${owner}/${short}.git`, part], { cwd: parent, env: this.#login(as), minutes: 20 });
    if (code !== 0) {
      await fs.rm(path.join(parent, part), { recursive: true, force: true });
      throw new Error(`The repository wasn't downloaded: ${problem.split('\n').filter((l) => /^(fatal|error|remote)/i.test(l)).at(-1) ?? 'Git stopped.'}`);
    }
    await fs.rmdir(folder).catch(() => {});
    await fs.rename(path.join(parent, part), folder);
    return folder;
  }

  /**
   * Brings a folder that was downloaded before up to the newest files of the main branch on GitHub.
   * Work that never reached GitHub is moved aside, never thrown away. Returns what the person should know, or null.
   */
  async #latest(folder, account) {
    const git = await this.git().catch(() => null);
    const old = (why) => `The files could not be updated from GitHub, so this is the copy from last time. ${why}`;
    if (!git) return old(NO_GIT);
    const as = this.#s.accounts.includes(account) ? account : await this.#accountOf(git, folder);
    const run = (args, minutes = 2) => this.#run(git, args, { cwd: folder, env: this.#login(as), minutes });
    const why = (r) => r.problem.split('\n').filter((l) => /^(fatal|error)/i.test(l)).at(-1) ?? 'Git stopped.';
    const fetched = await run(['fetch', '--prune', 'origin'], 10);
    if (fetched.code !== 0) return old(why(fetched));
    await run(['remote', 'set-head', 'origin', '--auto']);
    const target = (await run(['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'])).out;
    // A repository with nothing in it yet has nothing to update to.
    if (!target.startsWith('origin/')) return null;
    const branch = target.slice('origin/'.length);
    for (const half of ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'rebase-merge', 'rebase-apply']) {
      if (await fs.stat(path.join(folder, '.git', half)).catch(() => null)) return old('A merge or rebase in it was never finished. Ask a model to finish or cancel it.');
    }
    const kept = [];
    const stamp = new Date().toISOString().replace(/\D/g, '').slice(0, 17);
    const detached = (await run(['symbolic-ref', '-q', 'HEAD'])).code !== 0;
    // Commits that are nowhere on GitHub, on the branch that is about to move or on no branch at all.
    for (const [ref, end] of [[`refs/heads/${branch}`, ''], ...(detached ? [['HEAD', '-loose']] : [])]) {
      if (!(Number((await run(['rev-list', '--count', ref, '--not', '--remotes'])).out) > 0)) continue;
      const name = `harness-backup/${stamp}${end}`;
      const saved = await run(['branch', name, ref]);
      if (saved.code !== 0) return old(why(saved));
      kept.push(`commits that weren't on GitHub are in the branch ${name}`);
    }
    if ((await run(['status', '--porcelain'])).out) {
      const stashed = await run(['-c', 'user.name=NinjaCtrl Harness', '-c', 'user.email=harness@localhost', 'stash', 'push', '--include-untracked', '-m', 'Set aside by NinjaCtrl Harness before updating']);
      if (stashed.code !== 0) return old(why(stashed));
      kept.push('changes that weren\'t committed are in git stash');
    }
    const moved = await run(['checkout', '--no-overwrite-ignore', '-B', branch, target]);
    if (moved.code !== 0) return old(why(moved));
    return kept.length ? `Updated to the latest files on GitHub. Nothing was thrown away: ${kept.join(', and ')}.` : null;
  }

  /** Which account a folder belongs to: the one it was downloaded with, its owner on GitHub, or the chosen one. */
  async #accountOf(git, cwd) {
    const { accounts, login } = this.#s;
    if (accounts.length < 2) return login;
    const saved = await this.#run(git, ['config', '--local', '--get', USER], { cwd });
    if (accounts.includes(saved.out)) return saved.out;
    const { out } = await this.#run(git, ['remote', 'get-url', 'origin'], { cwd });
    const owner = /github\.com[/:]([\w-]+)\//i.exec(out)?.[1];
    return accounts.find((a) => owner && same(a, owner)) ?? login;
  }

  #login(login, more = []) {
    return gitConfig([...(login ? [['credential.https://github.com.helper', ''], ['credential.https://github.com.helper', 'manager'], [USER, login]] : []), ...more]);
  }

  /** What one command needs: { env, folders, hide, notes }. Programs that are missing are fetched first. */
  async prepare(command, cwd) {
    const env = {};
    const folders = [];
    const hide = [];
    const notes = [];
    const get = async (name, program) => {
      if (!['win32', 'linux'].includes(process.platform) || await which(name, process.env)) return;
      try { folders.push(await program.folder()); } catch (err) { notes.push(err.message); }
    };
    if (uses(command, 'node', 'npm', 'npx')) await get('node', this.node);
    const gh = uses(command, 'gh');
    if (!gh && !uses(command, 'git')) return { env, folders, hide, notes };
    let git = null;
    try { git = await this.git({ download: !LINUX }); } catch (err) { notes.push(err.message); }
    if (git?.folder) folders.push(git.folder);
    if (git?.env?.GCM_CREDENTIAL_STORE) env.GCM_CREDENTIAL_STORE = git.env.GCM_CREDENTIAL_STORE;
    if (gh) await get('gh', this.ownGh);
    env.GIT_TERMINAL_PROMPT = '0';
    if (!git) return { env, folders, hide, notes };
    if (!this.#s.login) await this.refresh();
    const more = git.folder && !LINUX ? [['url.https://github.com/.insteadOf', 'git@github.com:']] : [];
    const login = this.#s.login && await this.#accountOf(git, cwd);
    if (login) {
      const has = await this.#run(git, ['config', '--get', 'user.email'], { cwd });
      if (!has.out) await this.#person(login).then((p) => more.push(['user.name', p.name], ['user.email', p.email]), () => {});
      // Only gh gets the key. Git asks Windows for it by itself.
      const token = gh && !process.env.GH_TOKEN && await this.#token(login);
      if (token) { env.GH_TOKEN = token; env.GH_PROMPT_DISABLED = '1'; hide.push(token); }
    }
    Object.assign(env, this.#login(login, more));
    return { env, folders, hide, notes };
  }

  tools() {
    return [{
      name: 'github_sign_in', kind: 'command', must: true,
      description: 'Sign the person in to GitHub so that git and gh work with their repositories. Use it when a git or gh command says it is not signed in or has no access. It opens their browser on this computer and waits for them to approve.',
      input_schema: { type: 'object', properties: {}, additionalProperties: false },
      run: async (_, { signal }) => `Signed in to GitHub as ${await this.signIn(signal)}. git and gh use this account now.`,
    }];
  }
}

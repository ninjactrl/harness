// Git and GitHub for the commands a model runs. Signing in goes through Git Credential Manager, which comes with Git for Windows:
// someone who already uses Git with GitHub on this computer is signed in, and anyone else approves once in their browser.
import { spawn } from 'node:child_process';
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
const SIGN_IN_MINUTES = 10;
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
    this.ownGh = new Program({ name: 'GitHub\'s gh', dir: path.join(dataDir, 'gh'), file: path.join('bin', 'gh.exe'), arch: (a) => GH[a], fetch });
  }

  state() { return { ...this.#s, accounts: [...this.#s.accounts] }; }
  #to(changes) { Object.assign(this.#s, changes); this.changed(); }

  /** Runs a program without a window. Returns { code, out }. */
  #run(file, args, { input = '', env = {}, cwd, minutes = 1 } = {}) {
    return new Promise((resolve) => {
      const child = spawn(file, args, { cwd, windowsHide: true, detached: process.platform !== 'win32', stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...env } });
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
      if (minutes >= SIGN_IN_MINUTES) this.#child = child;
    });
  }

  /** The Git to use: this computer's, unless it has none or one that can't sign in. */
  async git({ download = true } = {}) {
    if (this.#git) return this.#git;
    const file = await which('git', process.env);
    if (file && (await this.#run(file, ['credential-manager', '--version'])).code === 0) return this.#git = { file, folder: null };
    if (process.platform !== 'win32') return file && { file, folder: null };
    if (!download && !await this.ownGit.has()) return null;
    const folder = path.join(await this.ownGit.get(), 'cmd');
    return this.#git = { file: path.join(folder, 'git.exe'), folder };
  }

  /** Sees who is signed in on this computer. */
  async refresh({ download = false } = {}) {
    const git = await this.git({ download }).catch(() => null);
    if (!git) return this.#to({ status: 'out', accounts: [], login: null });
    const { code, out } = await this.#run(git.file, ['credential-manager', 'github', 'list']);
    const accounts = code === 0 ? out.split(/\r?\n/).map((l) => l.trim()).filter((l) => /^[\w-]{1,100}$/.test(l)) : [];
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
      if (!git) throw new Error('Git is not installed.');
      if (this.#cancelled) throw new Error('Cancelled.');
      this.#to({ status: 'signin' });
      const { code, problem } = await this.#run(git.file, ['credential-manager', 'github', 'login', '--browser'], { minutes: SIGN_IN_MINUTES });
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
    const { code, problem } = await this.#run(git.file, ['credential-manager', 'github', 'logout', login]);
    if (code !== 0) throw new Error(problem.split('\n')[0] || 'Signing out didn\'t work.');
    this.#people.delete(login);
    await this.refresh();
  }

  /** The key for GitHub, read from Windows when it is needed and never kept on disk by this app. */
  async #token() {
    const git = await this.git({ download: false });
    const { login } = this.#s;
    if (!git || !login) return null;
    const { out } = await this.#run(git.file, ['credential-manager', 'get'], { input: `protocol=https\nhost=github.com\nusername=${login}\n\n`, env: { GCM_INTERACTIVE: '0' } });
    return /^password=(.+)$/m.exec(out)?.[1].trim() ?? null;
  }

  async #api(where, token) {
    const res = await this.fetch(`https://api.github.com${where}`, { headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(20_000) });
    if (res.status === 401) throw new Error('GitHub no longer accepts this sign-in. Sign out and in again under Settings, GitHub.');
    if (!res.ok) throw new Error(`GitHub answered ${res.status}.`);
    return res.json();
  }

  /** Name and private address for commits, for someone who never set them in Git. */
  async #person() {
    const { login } = this.#s;
    if (!this.#people.has(login)) {
      const me = await this.#api('/user', await this.#token());
      this.#people.set(login, { name: me.name || me.login, email: `${me.id}+${me.login}@users.noreply.github.com` });
    }
    return this.#people.get(login);
  }

  async repos() {
    const token = await this.#token();
    if (!token) throw new Error('Sign in to GitHub first.');
    return (await this.#api('/user/repos?per_page=100&sort=pushed', token)).map((r) => ({ name: r.full_name, private: r.private }));
  }

  /** Downloads a repository into a new folder inside parent, and returns that folder. */
  async clone(repo, parent) {
    const name = /^(?:https:\/\/github\.com\/)?([\w.-]+\/([\w.-]+?))(?:\.git)?\/?$/.exec(String(repo).trim());
    if (!name || /^\.+$/.test(name[2])) throw new Error('Type a repository like owner/name.');
    const git = await this.git();
    if (!git) throw new Error('Git is not installed.');
    const { code, problem } = await this.#run(git.file, ['clone', '--', `https://github.com/${name[1]}.git`, name[2]], { cwd: parent, env: this.#login(), minutes: 9 });
    if (code !== 0) throw new Error(`The repository wasn't downloaded: ${problem.split('\n').filter((l) => /^(fatal|error|remote)/i.test(l)).at(-1) ?? 'Git stopped.'}`);
    return path.join(parent, name[2]);
  }

  #login(more = []) {
    const { login } = this.#s;
    return gitConfig([...(login ? [['credential.https://github.com.helper', ''], ['credential.https://github.com.helper', 'manager'], ['credential.https://github.com.username', login]] : []), ...more]);
  }

  /** What one command needs: { env, folders, hide, notes }. Programs that are missing are fetched first. */
  async prepare(command, cwd) {
    const env = {};
    const folders = [];
    const hide = [];
    const notes = [];
    const get = async (name, program, ...inner) => {
      if (process.platform !== 'win32' || await which(name, process.env)) return;
      try { folders.push(path.join(await program.get(), ...inner)); } catch (err) { notes.push(err.message); }
    };
    if (uses(command, 'node', 'npm', 'npx')) await get('node', this.node);
    const gh = uses(command, 'gh');
    if (!gh && !uses(command, 'git')) return { env, folders, hide, notes };
    let git = null;
    try { git = await this.git(); } catch (err) { notes.push(err.message); }
    if (git?.folder) folders.push(git.folder);
    if (gh) await get('gh', this.ownGh, 'bin');
    env.GIT_TERMINAL_PROMPT = '0';
    if (!git) return { env, folders, hide, notes };
    if (!this.#s.login) await this.refresh();
    const more = git.folder ? [['url.https://github.com/.insteadOf', 'git@github.com:']] : [];
    if (this.#s.login) {
      const has = await this.#run(git.file, ['config', '--get', 'user.email'], { cwd });
      if (!has.out) await this.#person().then((p) => more.push(['user.name', p.name], ['user.email', p.email]), () => {});
      // Only gh gets the key. Git asks Windows for it by itself.
      const token = gh && !process.env.GH_TOKEN && await this.#token();
      if (token) { env.GH_TOKEN = token; env.GH_PROMPT_DISABLED = '1'; hide.push(token); }
    }
    Object.assign(env, this.#login(more));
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

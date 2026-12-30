// Gets programs this computer doesn't have. The app keeps its own copies, which touch nothing else.
import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

/** What to do on Linux when keys can't be stored. Windows always can. */
export const KEYRING = process.platform === 'linux' ? ' Install or unlock a keyring, such as GNOME Keyring or KWallet, then restart the app.' : '';

/** Where a command would be found, or null. */
export async function which(command, env) {
  const windows = process.platform === 'win32';
  const ends = windows ? ['', ...(process.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';')] : [''];
  const folders = /[\\/]/.test(command) ? [''] : (env.PATH ?? '').split(path.delimiter).filter(Boolean);
  for (const dir of folders) {
    for (const end of ends) {
      const file = path.join(dir, command + end);
      if (await fs.stat(file).then((s) => s.isFile(), () => false)) return file;
    }
  }
  return null;
}

export class Program {
  #job = null;
  /** arch(name) gives { url, sha256, inner } for x64 or arm64. inner is the folder inside the zip, if it has one. */
  constructor({ name, dir, file, arch, fetch }) { Object.assign(this, { name, dir, file, arch, fetch }); }

  /** The folder of the app's own copy, downloaded the first time. */
  get() { return this.#job ??= this.#get().finally(() => { this.#job = null; }); }

  get #from() { return this.arch(process.arch === 'arm64' ? 'arm64' : 'x64'); }
  get #home() { return path.join(this.dir, path.basename(this.#from.url).replace(/\.(zip|tar\.gz)$/, '')); }
  /** Where its programs are, to put on the path. */
  async folder() { return path.dirname(path.join(await this.get(), this.file)); }
  has() { return fs.stat(path.join(this.#home, this.file)).then(() => true, () => false); }

  async #get() {
    const { url, sha256, inner = '' } = this.#from;
    const home = this.#home;
    if (await this.has()) return home;
    let data;
    try {
      const res = await this.fetch(url, { signal: AbortSignal.timeout(600_000) });
      if (!res.ok) throw new Error(`${new URL(url).host} answered ${res.status}`);
      data = Buffer.from(await res.arrayBuffer());
    } catch (err) { throw new Error(`This needs ${this.name}, and downloading it failed: ${err.message}`); }
    if (createHash('sha256').update(data).digest('hex') !== sha256) throw new Error(`The ${this.name} that arrived is not the one its makers published, so it was not used.`);
    // Unpacked beside its final place and moved in, so a half-finished copy is never used.
    const tmp = path.join(this.dir, `new-${randomUUID().slice(0, 8)}`);
    await fs.mkdir(path.join(tmp, 'out'), { recursive: true });
    try {
      await fs.writeFile(path.join(tmp, 'program'), data);
      // Windows has its own tar, which reads zip files. The full path keeps any other tar out of it.
      await promisify(execFile)(process.platform === 'win32' ? path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar', ['-xf', path.join('..', 'program')], { cwd: path.join(tmp, 'out'), windowsHide: true });
      await fs.rename(path.join(tmp, 'out', inner), home);
    } finally { await fs.rm(tmp, { recursive: true, force: true }); }
    return home;
  }
}

// Many MCP servers need Node.js. When this computer has none, the app gets its own copy, which touches nothing else.
import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

const VERSION = 'v24.24.0';
/** From https://nodejs.org/dist/v24.24.0/SHASUMS256.txt */
const SHA256 = {
  x64: '97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc',
  arm64: 'e182bd1026a6811c5ef22d8380dcc0bbb78006f752ee911f830f9b418e0da22f',
};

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

/** Whether a server's command is one of the programs that come with Node.js, also when it is started through cmd /c. */
export function needsNode(command, args) {
  const name = (w) => w?.split(/[\\/]/).at(-1).toLowerCase().replace(/\.(exe|cmd|bat)$/, '');
  const real = name(command) === 'cmd' && /^\/c$/i.test(args[0] ?? '') ? args[1] : command;
  return ['node', 'npm', 'npx'].includes(name(real)) && !/[\\/]/.test(real) ? name(real) : null;
}

export class Node {
  #job = null;
  constructor({ dataDir, fetch }) { Object.assign(this, { dir: path.join(dataDir, 'node'), fetch }); }

  /** The folder of the app's own Node.js, downloaded the first time. */
  get() { return this.#job ??= this.#get().finally(() => { this.#job = null; }); }

  async #get() {
    const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
    const name = `node-${VERSION}-win-${arch}`;
    const home = path.join(this.dir, name);
    if (await fs.stat(path.join(home, 'node.exe')).catch(() => null)) return home;
    let data;
    try {
      const res = await this.fetch(`https://nodejs.org/dist/${VERSION}/${name}.zip`, { signal: AbortSignal.timeout(600_000) });
      if (!res.ok) throw new Error(`nodejs.org answered ${res.status}`);
      data = Buffer.from(await res.arrayBuffer());
    } catch (err) { throw new Error(`This server needs Node.js, and downloading it failed: ${err.message}`); }
    if (createHash('sha256').update(data).digest('hex') !== SHA256[arch]) throw new Error('The Node.js that arrived is not the one its makers published, so it was not used.');
    // Unpacked beside its final place and moved in, so a half-finished copy is never used.
    const tmp = path.join(this.dir, `new-${randomUUID().slice(0, 8)}`);
    await fs.mkdir(tmp, { recursive: true });
    try {
      await fs.writeFile(path.join(tmp, 'node.zip'), data);
      // Windows has its own tar, which reads zip files. The full path keeps any other tar out of it.
      await promisify(execFile)(path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe'), ['-xf', 'node.zip'], { cwd: tmp, windowsHide: true });
      await fs.rename(path.join(tmp, name), home);
    } finally { await fs.rm(tmp, { recursive: true, force: true }); }
    return home;
  }
}

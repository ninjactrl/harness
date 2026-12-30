// A path as on a computer without Node.js, gh or a Git of its own on Windows. On Linux, Git itself is there.
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export async function bareComputer() {
  const root = process.env.SystemRoot;
  if (process.platform === 'win32') return [`${root}\\System32`, root, `${root}\\System32\\WindowsPowerShell\\v1.0`].join(';');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bare-'));
  for (const name of await fs.readdir('/usr/bin')) if (!/^(gh|node|nodejs|npm|npx|corepack|git-credential-manager.*)$/.test(name)) await fs.symlink(path.join('/usr/bin', name), path.join(dir, name));
  return dir;
}

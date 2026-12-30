// What only Linux needs.
import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** An AppImage points programs at its own libraries. Commands and servers must get the computer's own instead. */
export function cleanEnv(env) {
  const dir = env.APPDIR;
  if (!dir) return;
  for (const k of ['PATH', 'LD_LIBRARY_PATH', 'XDG_DATA_DIRS', 'GSETTINGS_SCHEMA_DIR']) {
    if (env[k] === undefined) continue;
    const rest = env[k].split(':').filter((p) => p && p !== dir && !p.startsWith(`${dir}/`));
    if (rest.length) env[k] = rest.join(':'); else delete env[k];
  }
  for (const k of ['APPDIR', 'ARGV0', 'OWD']) delete env[k];
}

/** Programs added in a shell's settings, such as Node.js through nvm, are missing when an app starts from the menu. */
export function shellPath(env, seconds = 4) {
  const now = env.PATH ?? '';
  return new Promise((resolve) => {
    const child = execFile(env.SHELL || '/bin/sh', ['-ilc', 'printf "\\n[path]%s[/path]\\n" "$PATH"'], { env, timeout: seconds * 1000, killSignal: 'SIGKILL', detached: true }, (_, out) => {
      const found = /\[path\](.+?)\[\/path\]/.exec(out ?? '')?.[1];
      resolve(found ? [...new Set([...found.split(':'), ...now.split(':')].filter((p) => p.startsWith('/')))].join(':') : now);
    });
    child.stdin?.end();
  });
}

/** Desktops where Electron finds the keyring by itself. On any other, it has to be told to look for the usual one. */
export const knowsKeyring = (env) => /gnome|unity|cinnamon|deepin|pantheon|xfce|ukui|kde/i.test(`${env.XDG_CURRENT_DESKTOP ?? ''} ${env.DESKTOP_SESSION ?? ''}`);

/** Starts the app with the desktop, or stops doing so. */
export async function setAutostart(on, program, env = process.env) {
  const file = path.join(env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'autostart', 'ninjactrl-harness.desktop');
  if (!on) return fs.rm(file, { force: true });
  const quoted = `"${program.replace(/["`$\\]/g, '\\$&').replace(/%/g, '%%')}"`.replace(/\\/g, '\\\\');
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, `[Desktop Entry]\nType=Application\nName=NinjaCtrl Harness\nExec=${quoted} --hidden\nTerminal=false\n`);
}

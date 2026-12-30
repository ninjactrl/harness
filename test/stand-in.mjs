// Puts a program in a folder that runs a Node.js script, so it can stand in for Git or gh.
import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

// On Windows it has to be a real .exe, because the app starts Git without a shell. It passes everything on to the script named in the .txt beside it.
const SOURCE = `using System;
using System.Diagnostics;
using System.IO;
static class StandIn {
  static int Main() {
    string[] run = File.ReadAllLines(Process.GetCurrentProcess().MainModule.FileName + ".txt");
    string all = Environment.CommandLine;
    int end = all[0] == '"' ? all.IndexOf('"', 1) + 1 : all.IndexOf(' ');
    string rest = end > 0 ? all.Substring(end) : "";
    ProcessStartInfo info = new ProcessStartInfo(run[0], "\\"" + run[1] + "\\" " + rest);
    info.UseShellExecute = false;
    Process child = Process.Start(info);
    child.WaitForExit();
    return child.ExitCode;
  }
}
`;

let built;
async function build() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'stand-in-'));
  const exe = path.join(dir, 'stand-in.exe');
  await fs.writeFile(path.join(dir, 'stand-in.cs'), SOURCE);
  // This compiler is part of Windows.
  const compiler = path.join(process.env.SystemRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
  await promisify(execFile)(compiler, ['/nologo', `/out:${exe}`, path.join(dir, 'stand-in.cs')], { windowsHide: true });
  return exe;
}

export async function standIn(dir, name, script) {
  const file = path.join(dir, `${name}.mjs`);
  await fs.writeFile(file, script);
  if (process.platform !== 'win32') return fs.writeFile(path.join(dir, name), `#!/bin/sh\nexec "${process.execPath}" "${file}" "$@"\n`, { mode: 0o755 });
  await fs.copyFile(await (built ??= build()), path.join(dir, `${name}.exe`));
  await fs.writeFile(path.join(dir, `${name}.exe.txt`), `${process.execPath}\n${file}\n`);
}

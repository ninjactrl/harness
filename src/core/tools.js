import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';

const SKIP = new Set(['.git', 'node_modules', '.venv', 'venv', '__pycache__', 'dist', 'build', '.next', 'target', 'bin', 'obj']);
export const SECRET = /(^|[\\/])(\.env(\..*)?|\.npmrc|\.netrc|id_[a-z0-9]+|.*\.(pem|key|pfx|p12|kdbx))$/i;
export const MAX_OUTPUT = 30000;

const str = (description) => ({ type: 'string', description });
const schema = (properties, required) => ({ type: 'object', properties, required, additionalProperties: false });

const inside = (root, p) => {
  const rel = path.relative(root, p);
  return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
};

/** Resolves a path and refuses anything outside the project folder, links included. */
export async function locate(folder, p) {
  const root = await fs.realpath(folder);
  const full = path.resolve(root, p);
  if (!inside(root, full)) throw new Error(`${p} is outside the project folder.`);
  let probe = full;
  for (;;) {
    try {
      const real = await fs.realpath(probe);
      if (!inside(root, real)) throw new Error(`${p} leads outside the project folder.`);
      return path.join(real, path.relative(probe, full));
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
      // A link to something that doesn't exist yet could still point outside.
      if (await fs.lstat(probe).then(() => true, () => false)) throw new Error(`${p} is a broken link.`);
      probe = path.dirname(probe);
    }
  }
}

async function readText(file) {
  const data = await fs.readFile(file);
  if (data.subarray(0, 8000).includes(0)) throw new Error('This is not a text file. To look at a PNG or JPEG picture, use view_picture.');
  return data.toString('utf8');
}

async function* walk(dir) {
  for (const e of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) { if (!SKIP.has(e.name)) yield* walk(full); }
    else if (e.isFile()) yield full;
  }
}

export const clip = (s) => (s.length <= MAX_OUTPUT ? s : `${s.slice(0, MAX_OUTPUT / 3)}\n\n[... ${s.length - MAX_OUTPUT} characters left out ...]\n\n${s.slice(-MAX_OUTPUT * 2 / 3)}`);

export function stopTree(child) {
  if (process.platform === 'win32') spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true });
  else { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* already gone */ } }
}

/** env adds variables, folders go first on the path, and hide lists keys to keep out of the output. */
export function runCommand(command, { folder, signal, seconds = 120, env = {}, folders = [], hide = [], notes = [] }) {
  return new Promise((resolve, reject) => {
    const windows = process.platform === 'win32';
    const all = { ...process.env, ...env };
    if (folders.length) {
      // Windows calls it Path, and a second spelling would hide the first.
      for (const k of Object.keys(all)) if (/^path$/i.test(k)) delete all[k];
      all.PATH = [...folders, process.env.PATH].join(path.delimiter);
    }
    const child = windows
      // The command travels in a variable, so nothing needs quoting. -EncodedCommand would turn error messages into XML.
      ? spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', '$c=$env:HARNESS_COMMAND; $env:HARNESS_COMMAND=$null; . ([scriptblock]::Create($c))'], {
        cwd: folder, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...all, HARNESS_COMMAND: `$ProgressPreference='SilentlyContinue'; [Console]::OutputEncoding=[Text.Encoding]::UTF8; $global:LASTEXITCODE=0\n${command}\nif (-not $?) { if ($LASTEXITCODE) { exit $LASTEXITCODE } else { exit 1 } }; exit $LASTEXITCODE` },
      })
      : spawn('/bin/sh', ['-c', command], { cwd: folder, detached: true, stdio: ['ignore', 'pipe', 'pipe'], env: all });
    let out = '';
    let why = '';
    const add = (d) => { out += d; if (out.length > MAX_OUTPUT * 20) out = out.slice(0, MAX_OUTPUT) + out.slice(-MAX_OUTPUT * 10); };
    child.stdout.setEncoding('utf8').on('data', add);
    child.stderr.setEncoding('utf8').on('data', add);
    const stop = (reason) => { why = reason; stopTree(child); };
    const timer = setTimeout(() => stop(`Stopped after ${seconds} seconds.`), seconds * 1000);
    const onAbort = () => stop('Stopped by the user.');
    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) onAbort();
    child.on('error', (err) => { clearTimeout(timer); reject(err); });
    child.on('close', (code) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      for (const key of hide) out = out.replaceAll(key, '[key]');
      resolve({ output: `${[...notes, clip(out.trim())].join('\n')}\n[${why || `Exit code ${code}`}]`.trim(), error: Boolean(why) || code !== 0 });
    });
  });
}

/** kind: read runs freely, edit changes files, command runs programs. */
export const TOOLS = [
  {
    name: 'list_files', kind: 'read',
    description: 'List the files and folders in one folder of the project. Folder names end with a slash.',
    input_schema: schema({ path: str('Folder, relative to the project folder. Use "." for the top.') }, ['path']),
    async run({ path: p }, { folder }) {
      const entries = await fs.readdir(await locate(folder, p), { withFileTypes: true });
      return entries.map((e) => (e.isDirectory() ? `${e.name}/` : e.name)).sort().slice(0, 1000).join('\n') || '(empty folder)';
    },
  },
  {
    name: 'read_file', kind: 'read',
    description: 'Read a text file from the project. Long files come in parts; use start_line to read on.',
    input_schema: schema({ path: str('File, relative to the project folder.'), start_line: { type: 'integer', description: 'First line to read, counted from 1. Leave out to start at the top.' } }, ['path']),
    needsApproval: ({ path: p }) => SECRET.test(p) && 'This file may hold passwords or keys. Its contents would be sent to the model.',
    async run({ path: p, start_line: start = 1 }, { folder }) {
      const all = (await readText(await locate(folder, p))).split(/\r?\n/);
      let used = 0;
      let i = Math.max(1, start) - 1;
      const from = i;
      for (; i < all.length && used < MAX_OUTPUT; i++) used += all[i].length + 1;
      const text = all.slice(from, i).join('\n').slice(0, MAX_OUTPUT);
      return i < all.length ? `${text}\n[Lines ${from + 1}-${i} of ${all.length}. Read on with start_line ${i + 1}.]` : text || '(empty file)';
    },
  },
  {
    name: 'view_picture', kind: 'read',
    description: 'Look at a PNG or JPEG picture in the project, such as a logo, a design or a screenshot of your own work. Large ones are shrunk to 1568 pixels.',
    input_schema: schema({ path: str('Picture, relative to the project folder.') }, ['path']),
    async run({ path: p }, { folder }) {
      const file = await locate(folder, p);
      const { size } = await fs.stat(file);
      if (size > 40e6) throw new Error('This picture is larger than 40 MB.');
      return { output: `${p} (${Math.ceil(size / 1024)} KB)`, pictures: [{ name: path.basename(p), data: await fs.readFile(file) }] };
    },
  },
  {
    name: 'search_files', kind: 'read',
    description: 'Find text in the project\'s files. Matches plain text, ignoring upper and lower case. Returns file, line number and line.',
    input_schema: schema({ text: str('Text to look for.'), path: str('Folder to search. Leave out for the whole project.') }, ['text']),
    async run({ text, path: p = '.' }, { folder, signal }) {
      const root = await fs.realpath(folder);
      const want = text.toLowerCase();
      const hits = [];
      for await (const file of walk(await locate(folder, p))) {
        if (signal?.aborted) break;
        if (SECRET.test(file) || (await fs.stat(file)).size > 2_000_000) continue;
        const body = await readText(file).catch(() => '');
        if (!body.toLowerCase().includes(want)) continue;
        for (const [i, line] of body.split(/\r?\n/).entries()) {
          if (line.toLowerCase().includes(want)) hits.push(`${path.relative(root, file)}:${i + 1}: ${line.trim().slice(0, 300)}`);
          if (hits.length >= 200) return `${hits.join('\n')}\n[Stopped at 200 matches. Search for something narrower.]`;
        }
      }
      return hits.join('\n') || 'No matches.';
    },
  },
  {
    name: 'write_file', kind: 'edit',
    description: 'Create a file, or replace all of an existing one. To change part of a file, use edit_file.',
    input_schema: schema({ path: str('File, relative to the project folder.'), content: str('Everything the file should contain.') }, ['path', 'content']),
    async plan({ path: p, content }, { folder }) {
      const file = await locate(folder, p);
      const before = await readText(file).catch((err) => { if (err.code === 'ENOENT') return null; throw err; });
      return { file, before, after: content };
    },
  },
  {
    name: 'edit_file', kind: 'edit',
    description: 'Change part of a file by replacing old_text with new_text. old_text must match the file exactly and appear only once, so include enough of the lines around it.',
    input_schema: schema({ path: str('File, relative to the project folder.'), old_text: str('Exact text to replace.'), new_text: str('Text to put in its place.') }, ['path', 'old_text', 'new_text']),
    async plan({ path: p, old_text: a, new_text: b }, { folder }) {
      const file = await locate(folder, p);
      const before = await readText(file);
      if (!a) throw new Error('old_text is empty.');
      let [from, to] = [a, b];
      // Models write plain line endings even when the file uses Windows ones.
      if (before.includes('\r\n')) [from, to] = [a, b].map((s) => s.replace(/\r?\n/g, '\r\n'));
      const n = before.split(from).length - 1;
      if (n !== 1) throw new Error(n ? `old_text appears ${n} times. Include more of the lines around it.` : 'old_text was not found. Read the file again and copy it exactly.');
      const at = before.indexOf(from);
      return { file, before, after: before.slice(0, at) + to + before.slice(at + from.length) };
    },
  },
  {
    name: 'run_command', kind: 'command',
    description: `Run a ${process.platform === 'win32' ? 'Windows PowerShell' : 'shell'} command in the project folder and return what it prints. It cannot answer questions, so pass flags that avoid prompts.`,
    input_schema: schema({ command: str('The command.'), about: str('What it does, in two to six plain words the person sees while it runs, such as "Installing the packages" or "Checking the app".'), seconds: { type: 'integer', description: 'Time limit, up to 900. The default is 120.' } }, ['command']),
    run: async ({ command, seconds = 120 }, { folder, signal, prepare }) => runCommand(command, { ...await prepare?.(command), folder, signal, seconds: Math.min(Math.max(seconds, 1), 900) }),
  },
];

/** Checks a model's input before anything runs. Returns what is wrong, or null. */
export function problem(tool, input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return 'The input must be an object.';
  if ('INVALID_JSON' in input) return 'The input was not valid JSON. Send it again.';
  const { properties = {}, required = [] } = tool.input_schema;
  for (const k of required) if (input[k] === undefined) return `"${k}" is missing.`;
  for (const [k, v] of Object.entries(input)) {
    const type = properties[k]?.type;
    // Other people's tools may take several types here. Their server checks those.
    if (!type || Array.isArray(type)) { if (type) continue; if (tool.input_schema.additionalProperties === false) return `"${k}" is not an option of ${tool.name}.`; continue; }
    const ok = type === 'integer' ? Number.isInteger(v) : type === 'array' ? Array.isArray(v) : type === 'number' ? typeof v === 'number' : type === 'object' ? v !== null && typeof v === 'object' : typeof v === type;
    if (!ok) return `"${k}" must be of type ${type}.`;
  }
  return null;
}

/** The changed part of a file, with the lines that stay the same left out. */
export function diff(before, after) {
  const a = (before ?? '').split(/\r?\n/);
  const b = after.split(/\r?\n/);
  let s = 0;
  while (s < a.length && s < b.length && a[s] === b[s]) s++;
  let e = 0;
  while (e < a.length - s && e < b.length - s && a[a.length - 1 - e] === b[b.length - 1 - e]) e++;
  const removed = before === null ? [] : a.slice(s, a.length - e);
  return { line: s + 1, removed: removed.slice(0, 400), added: b.slice(s, b.length - e).slice(0, 400), more: Math.max(0, removed.length - 400) + Math.max(0, b.length - e - s - 400), isNew: before === null };
}

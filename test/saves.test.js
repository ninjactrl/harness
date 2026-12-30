import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, promises as fs } from 'node:fs';
import { Saves } from '../src/core/saves.js';
import { Harness } from '../src/core/harness.js';

const tmp = (n = 'saves-') => fs.mkdtemp(path.join(os.tmpdir(), n));
const lock = { available: () => true, encrypt: (s) => s, decrypt: (s) => s };

async function project() {
  const root = await fs.realpath(await tmp('project-'));
  const dir = await tmp();
  const saves = new Saves({ dir, git: async () => ({ file: 'git' }) });
  const at = (p) => path.join(root, p);
  const write = async (p, text) => { await fs.mkdir(path.dirname(at(p)), { recursive: true }); await fs.writeFile(at(p), text); };
  const read = (p) => fs.readFile(at(p), 'utf8').catch(() => null);
  /** Does a job: a save point, some changes, and the end. */
  const job = async (fn) => { const id = randomUUID(); await saves.make(id, root); await fn(); return { id, files: await saves.close(id) }; };
  return { root, dir, saves, at, write, read, job };
}

test('a whole job is undone byte for byte and can be brought back', async () => {
  const { root, saves, at, write, read, job } = await project();
  await write('a.txt', 'one\r\ntwo\n');
  await write('.gitattributes', '* text=auto eol=lf\n');
  await write('old/deep/b.bin', Buffer.from([0, 255, 13, 10, 7]));
  await write('naïve name.txt', 'keep');
  await write('same.txt', 'same');
  const { id, files } = await job(async () => {
    await write('a.txt', 'changed');
    await fs.rm(at('old'), { recursive: true });
    await fs.rename(at('naïve name.txt'), at('moved.txt'));
    await write('new/folder/c.txt', 'made');
  });
  assert.equal(files, 5);
  assert.deepEqual(await saves.undo(id), { files: 5, left: [] });
  assert.equal(await read('a.txt'), 'one\r\ntwo\n');
  assert.deepEqual(await fs.readFile(at('old/deep/b.bin')), Buffer.from([0, 255, 13, 10, 7]));
  assert.equal(await read('naïve name.txt'), 'keep');
  assert.deepEqual([existsSync(at('new')), existsSync(at('moved.txt'))], [false, false]);
  assert.deepEqual(await saves.undo(id, { back: true }), { files: 5, left: [] });
  assert.deepEqual([await read('a.txt'), await read('new/folder/c.txt'), await read('moved.txt'), existsSync(at('old'))], ['changed', 'made', 'keep', false]);
  await saves.undo(id);
  assert.equal(await read('a.txt'), 'one\r\ntwo\n');
  assert.equal(existsSync(path.join(root, '.git')), false);
});

test('newer changes are only replaced when asked, and other files stay as they are', async () => {
  const { saves, write, read, job } = await project();
  await write('a.txt', '1');
  await write('b.txt', '1');
  const { id } = await job(async () => { await write('a.txt', '2'); });
  await write('a.txt', 'mine');
  await write('b.txt', 'mine too');
  assert.deepEqual(await saves.undo(id), { newer: ['a.txt'] });
  assert.equal(await read('a.txt'), 'mine');
  await saves.undo(id, { force: true });
  assert.deepEqual([await read('a.txt'), await read('b.txt')], ['1', 'mine too']);
  // Bringing it back returns to just before the undo, so the newer work isn't lost.
  await saves.undo(id, { back: true });
  assert.equal(await read('a.txt'), 'mine');
});

test('the project\'s own Git, ignored files and what can\'t be stored are left alone', async () => {
  const { root, saves, at, write, read, job } = await project();
  const git = (...a) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', ...a], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  git('init', '-q');
  await write('.gitignore', 'secret.txt\n');
  await write('secret.txt', 'mine');
  await write('node_modules/x/index.js', '1');
  await write('a.txt', '1');
  git('add', '-A');
  git('commit', '-q', '-m', 'first');
  const { id } = await job(async () => {
    // The ignored file was there before. Undoing must not delete it now that Git would see it.
    await write('.gitignore', '');
    await write('node_modules/x/index.js', '2');
    await write('a.txt', '2');
    git('add', 'a.txt', '.gitignore');
    git('commit', '-q', '-m', 'second');
  });
  const head = git('rev-parse', 'HEAD');
  const { left } = await saves.undo(id);
  assert.deepEqual(left, ['secret.txt']);
  assert.deepEqual([await read('a.txt'), await read('.gitignore'), await read('secret.txt'), await read('node_modules/x/index.js')], ['1', 'secret.txt\n', 'mine', '2']);
  assert.equal(git('rev-parse', 'HEAD'), head);
  assert.equal(git('for-each-ref').split('\n').filter(Boolean).length, 1);
  assert.ok(existsSync(at('.git')));
});

test('a job cut off by closing the app can still be undone, and old save points are cleaned up', async () => {
  const { dir, root, saves, write, read, job } = await project();
  await write('a.txt', '1');
  const cut = randomUUID();
  await saves.make(cut, root);
  await write('a.txt', '2');
  const again = new Saves({ dir, git: async () => ({ file: 'git' }) });
  assert.equal((await again.undo(cut)).files, 1);
  assert.equal(await read('a.txt'), '1');
  const { id } = await job(() => write('a.txt', '3'));
  await saves.clean((x) => x === id);
  await assert.rejects(saves.undo(cut, { back: true }), /gone/);
  await saves.undo(id);
  assert.equal(await read('a.txt'), '1');
  await saves.clean(() => false);
  assert.deepEqual((await fs.readdir(dir)).filter((f) => f !== 'empty'), []);
  await assert.rejects(saves.undo('../../x'), /Unknown/);
});

test('in a chat, one tap undoes what edits and commands did, and the model hears about it', async (t) => {
  const command = process.platform === 'win32' ? 'Remove-Item b.txt; Set-Content made.txt hi' : 'rm b.txt; echo hi > made.txt';
  const replies = [
    [['edit_file', { path: 'a.txt', old_text: 'one', new_text: 'two' }]], [['run_command', { command }]], 'Done.',
    [['read_file', { path: 'a.txt' }]], 'Only looked.', 'ok', 'ok',
  ];
  const seen = [];
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const c of req) body += c;
    if (req.url === '/api/tags') return res.end(JSON.stringify({ models: [{ name: 'local' }] }));
    if (req.url === '/api/show') return res.end(JSON.stringify({ capabilities: ['completion', 'tools'], model_info: {} }));
    seen.push(JSON.parse(body));
    const r = replies.shift();
    res.end(`${JSON.stringify({ message: typeof r === 'string' ? { content: r } : { content: '', tool_calls: r.map(([name, args]) => ({ function: { name, arguments: args } })) } })}\n${JSON.stringify({ done: true })}\n`);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const events = [];
  const options = { dataDir: await tmp('harness-'), lock, presets: [{ id: 'ollama', name: 'Ollama', type: 'ollama', baseURL: `http://127.0.0.1:${server.address().port}` }], emit: (e) => events.push(e) };
  const h = new Harness(options);
  t.after(() => { h.close(); server.closeAllConnections(); server.close(); });
  await h.start();
  const folder = await tmp('project-');
  const at = (p) => path.join(folder, p);
  await fs.writeFile(at('a.txt'), 'one');
  await fs.writeFile(at('b.txt'), 'b');
  const id = await h.createChat({ folder });
  const pick = { model: { provider: 'ollama', id: 'local' }, mode: 'full' };
  const work = h.send(id, 'change things', pick);
  await assert.rejects(h.undoJob(id, 'x'), /gone/);
  await work;
  assert.deepEqual(events.filter((e) => ['note', 'error'].includes(e.type)), []);
  const { save } = events.find((e) => e.type === 'saved');
  assert.equal(save.files, 3);
  // The line under the job comes before the end of it.
  assert.ok(events.findIndex((e) => e.type === 'saved') < events.findIndex((e) => e.type === 'done'));
  await h.send(id, 'just look', pick);
  assert.equal(h.chat(id).messages.filter((m) => m.save).length, 1);

  const again = new Harness(options);
  t.after(() => again.close());
  await again.start();
  assert.equal((await again.undoJob(id, save.id)).files, 3);
  assert.deepEqual([await fs.readFile(at('a.txt'), 'utf8'), await fs.readFile(at('b.txt'), 'utf8'), existsSync(at('made.txt'))], ['one', 'b', false]);
  await assert.rejects(again.undoJob(id, save.id), /already undone/);
  await again.send(id, 'go on', pick);
  assert.match(seen.at(-1).messages.at(-1).content, /undid the file changes of the job "change things"[\s\S]*go on$/);
  assert.equal(again.chat(id).messages.findLast((m) => m.role === 'user').text, 'go on');
  await again.send(id, 'and on', pick);
  assert.equal(seen.at(-1).messages.at(-1).content, 'and on');
});

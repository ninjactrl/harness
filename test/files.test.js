import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { Harness } from '../src/core/harness.js';
import { unzip } from '../src/core/zip.js';
import { zip } from './zip.mjs';

const tmp = () => fs.mkdtemp(path.join(os.tmpdir(), 'harness-'));
const lock = { available: () => true, encrypt: (s) => Buffer.from(s).toString('base64'), decrypt: (s) => Buffer.from(s, 'base64').toString() };
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const model = { provider: 'nano', id: 'cloud' };

async function setup(t, replies, { images = true, folder = true } = {}) {
  const seen = [];
  const events = [];
  const fetch = async (url, o) => {
    if (String(url).includes('/models')) return Response.json({ data: [{ id: 'cloud', capabilities: { vision: images } }] });
    seen.push(JSON.parse(o.body).messages);
    const r = replies.shift() ?? { text: 'ok' };
    const delta = r.call ? { tool_calls: [{ index: 0, id: 'c', function: { name: r.call[0], arguments: JSON.stringify(r.call[1]) } }] } : { content: r.text };
    return new Response(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: r.call ? 'tool_calls' : 'stop' }] })}\n\ndata: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } });
  };
  const options = { dataDir: await tmp(), lock, fetch, presets: [{ id: 'nano', name: 'Nano', type: 'openai', baseURL: 'https://nano.test/v1' }], emit: (e) => { events.push(e); if (e.type === 'ask') setImmediate(() => h.approve(e.id, true)); } };
  const h = new Harness(options);
  await h.start();
  t.after(() => h.close());
  const project = await tmp();
  const id = await h.createChat({ folder: folder ? project : null });
  const add = async (name, data) => (await h.files.add(name, Buffer.from(data).toString('base64'))).id;
  const text = (i = 0) => { const c = seen[i].findLast((m) => m.role === 'user').content; return typeof c === 'string' ? c : c.filter((p) => p.type === 'text').map((p) => p.text).join(''); };
  return { h, id, seen, events, project, options, add, text, kept: () => fs.readdir(path.join(options.dataDir, 'files')) };
}
const errors = (events) => events.filter((e) => e.type === 'error').map((e) => e.text);

test('a zip reaches the model as a list, its text and its pictures, without a folder too', async (t) => {
  const { h, id, seen, events, add, text } = await setup(t, [], { folder: false });
  const kit = await add('kit.zip', zip({ 'PROMPT.md': '# Build this', 'shots/one.png': PNG, 'shots/two.png': PNG, 'tool.exe': 'MZ\0\0', '.env': 'KEY=abc', '__MACOSX/x': 'junk' }));
  await h.send(id, 'Follow the prompt', { model, files: [kit] });
  assert.deepEqual(errors(events), []);
  assert.match(text(), /kit\.zip \(zip, .*5 files\)[\s\S]*# Build this[\s\S]*Follow the prompt$/);
  assert.match(text(), /tool\.exe \(4 bytes\): not text/);
  assert.doesNotMatch(text(), /KEY=abc|junk/);
  assert.equal(seen[0].at(-1).content.filter((p) => p.type === 'image_url').length, 2);
  assert.deepEqual(h.chat(id).messages[0].files.map(({ name, count, pictures }) => [name, count, pictures]), [['kit.zip', 5, 2]]);
  // It is still there for the next question.
  await h.send(id, 'And now?', { model });
  assert.match(JSON.stringify(seen[1]), /# Build this/);
});

test('a text-only model still gets the text, and hears about the pictures', async (t) => {
  const { h, id, seen, events, add, text } = await setup(t, [], { images: false });
  await h.send(id, '', { model, files: [await add('kit.zip', zip({ 'a.txt': 'hello', 'b.png': PNG }))] });
  assert.deepEqual(errors(events), []);
  assert.match(text(), /b\.png .*can't see[\s\S]*hello/);
  assert.equal(typeof seen[0].at(-1).content, 'string');
  assert.equal(h.chat(id).title, 'kit.zip');
});

test('PDF, Word, Excel and PowerPoint files are read as text', async (t) => {
  const { h, id, add, text } = await setup(t, []);
  const objects = ['<</Type/Catalog/Pages 2 0 R>>', '<</Type/Pages/Kids[3 0 R]/Count 1>>', '<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]/Contents 4 0 R/Resources<</Font<</F 5 0 R>>>>>>', '<</Length 41>>stream\nBT /F 12 Tf 10 100 Td (Hello from PDF) Tj ET\nendstream', '<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>'];
  const pdf = `%PDF-1.4\n${objects.map((o, i) => `${i + 1} 0 obj${o}endobj\n`).join('')}trailer<</Root 1 0 R/Size 6>>\n%%EOF`;
  const files = [
    await add('a.pdf', pdf),
    await add('b.docx', zip({ 'word/document.xml': '<w:p><w:t>Fish &amp; chips</w:t></w:p><w:p><w:t>Second</w:t></w:p>' })),
    await add('c.xlsx', zip({ 'xl/sharedStrings.xml': '<si><t>Price</t></si>', 'xl/worksheets/sheet1.xml': '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1"/><c r="C1"><v>42</v></c></row>' })),
    await add('d.pptx', zip({ 'ppt/slides/slide10.xml': '<a:p><a:t>Last</a:t></a:p>', 'ppt/slides/slide2.xml': '<a:p><a:t>First</a:t></a:p>' })),
    await add('e.pdf', '%PDF-1.4 broken'),
  ];
  await h.send(id, 'x', { model, files });
  assert.match(text(), /Hello from PDF/);
  assert.match(text(), /Fish & chips\nSecond/);
  assert.match(text(), /A1=Price\tC1=42/);
  assert.match(text(), /Slide 1\nFirst\n\nSlide 2\nLast/);
  assert.match(text(), /e\.pdf .*couldn't be opened/);
});

test('long files are read in parts, and any file can be put in the project', async (t) => {
  const long = Array.from({ length: 20000 }, (_, i) => `line ${i + 1}`).join('\n');
  const { h, id, events, add, text, project } = await setup(t, [
    { call: ['read_attachment', { file: 'log.txt', start_line: 19999 }] }, { call: ['save_attachment', { file: 'kit.zip/logo', to: 'assets' }] }, { call: ['save_attachment', { file: 'kit.zip/logo', to: 'assets' }] },
    { call: ['save_attachment', { file: 'log.txt', to: '../out.txt' }] }, { call: ['save_attachment', { file: 'pic.png', to: 'pic.png' }] }, { text: 'done' }]);
  const files = [await add('kit.zip', zip({ 'logo/a:b.bin': Buffer.from([0, 1, 2]), 'logo/deep/c.txt': 'c', 'other.txt': 'o' })), await add('log.txt', long)];
  await h.send(id, 'go', { model, files, images: [{ name: 'pic.png', data: PNG.toString('base64') }] });
  assert.match(text(), /log\.txt goes on\. Only the first part/);
  assert.match(text(), /\[Attached: pic\.png\]/);
  assert.ok(text().length < 50000);
  const out = h.chat(id).messages.flatMap((m) => m.results ?? []).map((r) => r.output);
  assert.equal(out[0], 'line 19999\nline 20000');
  assert.match(out[1], /Saved 2 files/);
  assert.match(out[2], /already exists/);
  assert.match(out[3], /outside the project/);
  assert.deepEqual([...await fs.readFile(path.join(project, 'assets', 'a_b.bin'))], [0, 1, 2]);
  assert.equal(await fs.readFile(path.join(project, 'assets', 'deep', 'c.txt'), 'utf8'), 'c');
  assert.ok((await fs.readFile(path.join(project, 'pic.png'))).equals(PNG));
  assert.equal(events.filter((e) => e.type === 'ask').length, 4);
});

test('attached files go when they are taken back, never sent, or their chat is deleted', async (t) => {
  const { h, id, options, add, kept } = await setup(t, []);
  const [a, b, c] = [await add('a.txt', 'a'), await add('../../b.txt', 'b'), await add('c.txt', 'c')];
  await h.files.drop(a);
  await h.send(id, 'x', { model, files: [b] });
  assert.equal(h.chat(id).messages[0].files[0].name, 'b.txt');
  // One that was sent can't be dropped or sent again.
  await h.files.drop(b);
  assert.throws(() => h.send(id, 'x', { model, files: [b] }), /no longer attached/);
  assert.deepEqual((await kept()).sort(), [b, c].sort());
  const again = new Harness(options);
  await again.start();
  t.after(() => again.close());
  assert.deepEqual(await kept(), [b]);
  await again.deleteChat(id);
  assert.deepEqual(await kept(), []);
});

test('damaged, locked and oversized zips are refused', () => {
  assert.equal(unzip(zip({ '../../x/./y.txt': 'hi' }))[0].name, 'x/y.txt');
  assert.throws(() => unzip(Buffer.from('PK nothing here, really nothing')), /damaged/);
  assert.throws(() => unzip(zip({ a: 'a' }).subarray(4)), /damaged/);
  assert.throws(() => unzip(zip({ a: 'a' }, { flags: 1 })), /password/);
  assert.throws(() => unzip(zip({ a: 'a' }, { size: 3e8 })), /too large/);
  // One that lies about its size stops at the size it gave.
  assert.throws(() => unzip(zip({ a: 'a'.repeat(1e6) }, { size: 10 }))[0].data(), /damaged/);
});

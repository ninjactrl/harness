// Opens the real app against a stand-in for Ollama and works through a job, start to finish.
// Usage: node test/window.mjs [path to the built app]. It needs Playwright.
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { promises as fs } from 'node:fs';

const require = createRequire(import.meta.url);
const { _electron } = require('playwright');
const built = process.argv[2];
const shots = process.env.SHOTS;
const data = await fs.mkdtemp(path.join(os.tmpdir(), 'harness-data-'));
const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'website-'));
await fs.writeFile(path.join(folder, 'index.html'), '<h1>Welcom to the shop</h1>\n<p>Open 9 to 5</p>\n');

const replies = [
  { text: 'I\'ll look at the page first.', calls: [['read_file', { path: 'index.html' }]] },
  { calls: [['edit_file', { path: 'index.html', old_text: '<h1>Welcom to the shop</h1>', new_text: '<h1>Welcome to the shop</h1>' }]] },
  { calls: [['run_command', { command: 'echo checked' }]] },
  { text: '## Fixed\n\nThe heading said **Welcom**. It now says:\n\n```html\n<h1>Welcome to the shop</h1>\n```\n\n- One file changed\n- <img src=x onerror=alert(1)> stays text' },
  { text: 'It is a green square.' },
];
const asked = [];
const server = http.createServer(async (req, res) => {
  let body = '';
  for await (const c of req) body += c;
  if (req.url === '/api/chat') asked.push(JSON.parse(body));
  if (req.url === '/api/tags') return res.end(JSON.stringify({ models: [{ name: 'qwen3-coder:30b' }] }));
  if (req.url === '/api/show') return res.end(JSON.stringify({ capabilities: ['completion', 'tools'], model_info: { 'q.context_length': 262144 } }));
  const r = replies.shift();
  for (const w of (r.text ?? '').match(/.{1,12}/gs) ?? []) res.write(`${JSON.stringify({ message: { content: w } })}\n`);
  if (r.calls) res.write(`${JSON.stringify({ message: { content: '', tool_calls: r.calls.map(([name, args]) => ({ function: { name, arguments: args } })) } })}\n`);
  res.end(`${JSON.stringify({ done: true, done_reason: 'stop', prompt_eval_count: 900, eval_count: 120 })}\n`);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));

const options = { env: { ...process.env, HARNESS_DATA: data }, ...(built ? { executablePath: built, args: [] } : { executablePath: require('electron'), args: ['.', ...(process.platform === 'linux' ? ['--no-sandbox'] : [])] }) };
let app = await _electron.launch(options);
const errors = [];
let page = await app.firstWindow();
const watch = () => { page.on('pageerror', (e) => errors.push(e.message)); page.on('console', (m) => m.type() === 'error' && errors.push(m.text())); };
watch();
const shot = (name) => shots && page.screenshot({ path: path.join(shots, `${name}.png`) });
try {
  await page.getByRole('heading', { name: 'Connect a model' }).waitFor();
  await shot('1-welcome');
  await page.getByRole('button', { name: 'Open Settings' }).click();
  await page.getByLabel('Ollama address').fill(`http://127.0.0.1:${server.address().port}`);
  await page.getByRole('button', { name: 'Save address' }).first().click();
  await page.waitForTimeout(400);
  await shot('2-settings');
  if (process.platform === 'win32') {
    await page.getByLabel('OpenRouter key').fill('sk-window-test');
    await page.getByLabel('OpenRouter key').press('Enter');
    await page.waitForFunction(() => [...document.querySelectorAll('button')].some((b) => b.textContent === 'Remove key'), null, { timeout: 60000 }).catch(() => {});
    const saved = await fs.readFile(path.join(data, 'settings.json'), 'utf8');
    assert.ok(JSON.parse(saved).keys.openrouter, 'the key was saved');
    assert.doesNotMatch(saved, /sk-window-test/);
  }
  await page.locator('#settings [data-close]').click();

  await app.evaluate(({ dialog }, f) => { dialog.showOpenDialog = async () => ({ filePaths: [f] }); }, folder);
  await page.getByRole('button', { name: 'New chat in a folder' }).first().click();
  await page.getByRole('button', { name: 'Pick a model' }).click();
  await page.getByRole('button', { name: /^qwen3-coder/ }).waitFor();
  await shot('3-models');
  await page.getByRole('button', { name: /^qwen3-coder/ }).click();
  await page.getByLabel('Message').fill('Fix the spelling mistake on my page');
  await page.keyboard.press('Enter');
  await page.getByText('Make this change?').waitFor();
  await shot('4-question');
  assert.match(await fs.readFile(path.join(folder, 'index.html'), 'utf8'), /Welcom to/);
  await page.getByRole('button', { name: 'Allow', exact: true }).click();
  await page.getByText('Run this command?').waitFor();
  await page.getByRole('button', { name: 'Allow', exact: true }).click();
  await page.getByRole('heading', { name: 'Fixed' }).waitFor();
  await page.locator('#send').waitFor();
  assert.match(await fs.readFile(path.join(folder, 'index.html'), 'utf8'), /Welcome to/);
  assert.equal(await page.locator('#log img').count(), 0);
  assert.equal(await page.getByRole('button', { name: 'Undo' }).count(), 1);
  await shot('5-done');

  await app.close();
  app = await _electron.launch(options);
  page = await app.firstWindow();
  watch();
  await page.getByRole('heading', { name: 'Fixed' }).waitFor();
  await page.getByRole('button', { name: 'Undo' }).click();
  await page.getByText('Undone').waitFor();
  assert.match(await fs.readFile(path.join(folder, 'index.html'), 'utf8'), /Welcom to/);
  await page.emulateMedia({ colorScheme: 'dark' });
  await shot('6-dark');
  await page.emulateMedia({ colorScheme: 'light' });
  const png = Buffer.from(await page.evaluate(() => { const c = document.createElement('canvas'); c.width = 3000; c.height = 1500; const g = c.getContext('2d'); g.fillStyle = '#36b30c'; g.fillRect(0, 0, 3000, 1500); return c.toDataURL('image/png').split(',')[1]; }), 'base64');
  await page.locator('#files').setInputFiles({ name: 'square.png', mimeType: 'image/png', buffer: png });
  await page.getByText('is set to text only').waitFor();
  await page.getByLabel('Context window').fill('64K');
  await page.getByLabel('Image', { exact: true }).check();
  await shot('7-model-settings');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByLabel('Message').fill('What is in this picture?');
  await shot('8-attached');
  await page.keyboard.press('Enter');
  await page.getByText('It is a green square.').waitFor();
  await page.waitForFunction(() => document.querySelector('.pics img')?.naturalWidth === 1568);
  await shot('9-image');
  assert.equal(asked.at(-1).options.num_ctx, 64000);
  assert.equal(Buffer.from(asked.at(-1).messages.at(-1).images[0], 'base64').readUInt32BE(16), 1568);
  assert.deepEqual(errors, []);
  console.log('The window works from start to finish.');
} catch (err) { await shot('failed'); console.error(errors); throw err; } finally { await app.close(); server.closeAllConnections(); server.close(); }

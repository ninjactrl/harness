// Opens the real app against a stand-in for Ollama and works through a job, start to finish.
// Usage: node test/window.mjs [path to the built app]. It needs Playwright.
import { zip } from './zip.mjs';
import { fakePhone } from './open-push.mjs';
import { standIn } from './stand-in.mjs';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { promises as fs } from 'node:fs';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { _electron, chromium, devices } = require('playwright');
const built = process.argv[2];
/** Whether keys can be stored for real: always on Windows, and on Linux with a keyring. */
const keeps = process.platform === 'win32' || Boolean(process.env.KEYRING);
const shots = process.env.SHOTS;
const data = await fs.mkdtemp(path.join(os.tmpdir(), 'harness-data-'));
const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'website-'));
await fs.writeFile(path.join(folder, 'index.html'), '<h1>Welcom to the shop</h1>\n<p>Open 9 to 5</p>\n');

const replies = [
  { text: 'I\'ll look at the page first.', calls: [['read_file', { path: 'index.html' }]] },
  { calls: [['edit_file', { path: 'index.html', old_text: '<h1>Welcom to the shop</h1>', new_text: '<h1>Welcome to the shop</h1>' }]] },
  { calls: [['run_command', { command: 'echo checked' }]] },
  { text: '## Fixed\n\nThe heading said **Welcom**. It now says:\n\n```html\n<h1>Welcome to the shop</h1>\n```\n\n- One file changed\n- <img src=x onerror=alert(1)> stays text' },
  { calls: [['view_picture', { path: 'shot.png' }]] },
  { text: 'It is a green square.' },
  { calls: [['demo__echo', { message: 'hello' }]] },
  { text: 'The server answered.' },
  { calls: [['add_mcp_server', { name: 'Helper', command: process.execPath, args: [path.resolve('node_modules/@modelcontextprotocol/server-everything/dist/index.js')], keys: ['HELPER_TOKEN'] }]] },
  { calls: [['helper__echo', { message: 'added by the model' }]] },
  { text: 'Set up and used.' },
  { text: 'Working on the long job.', hold: true },
  { text: 'Made it blue.' },
  { text: 'Wrote the summary.' },
  { calls: [['run_command', { command: 'echo from-phone', about: 'Saying hello' }]] },
  { text: 'Ran it from your phone.' },
  { text: 'Working on it.', hold: true },
  { text: 'Changed course.' },
];
const asked = [];
const server = http.createServer(async (req, res) => {
  let body = '';
  for await (const c of req) body += c;
  if (req.url === '/api/chat') asked.push(JSON.parse(body));
  if (req.url === '/api/tags') return res.end(JSON.stringify({ models: [{ name: 'qwen3-coder:30b' }, { name: 'llama-old' }] }));
  if (req.url === '/api/show') return res.end(JSON.stringify({ capabilities: ['completion', 'tools'], model_info: { 'q.context_length': 262144 } }));
  const r = replies.shift();
  res.setHeader('content-type', 'application/x-ndjson');
  for (const w of (r.text ?? '').match(/.{1,12}/gs) ?? []) res.write(`${JSON.stringify({ message: { content: w } })}\n`);
  if (r.calls) res.write(`${JSON.stringify({ message: { content: '', tool_calls: r.calls.map(([name, args]) => ({ function: { name, arguments: args } })) } })}\n`);
  if (r.hold) return;
  res.end(`${JSON.stringify({ done: true, done_reason: 'stop', prompt_eval_count: 900, eval_count: 120 })}\n`);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));

// A stand-in for GitHub's list of repositories.
const pushed = [];
const pushPhone = fakePhone('https://fcm.googleapis.com/fcm/send/test-phone');
const hub = http.createServer(async (req, res) => {
  // And it plays OpenRouter, for the balance.
  if (req.url === '/api/v1/credits') return res.end(JSON.stringify({ data: { total_credits: 20, total_usage: 7.6 } }));
  // And its models, whose answers say what they cost.
  if (req.url === '/api/v1/models') return res.end(JSON.stringify({ data: [{ id: 'some/model' }] }));
  if (req.url === '/api/v1/chat/completions') { res.setHeader('content-type', 'text/event-stream'); return res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Hello there.' }, finish_reason: 'stop' }], usage: { prompt_tokens: 900, completion_tokens: 40, cost: 0.0123 } })}\n\ndata: [DONE]\n\n`); }
  // The same stand-in takes the notifications for the phone.
  if (req.url === '/fcm/send/test-phone') { const parts = []; for await (const c of req) parts.push(c); pushed.push(pushPhone.open(Buffer.concat(parts))); res.statusCode = 201; return res.end(); } res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(req.headers.authorization.endsWith('octo') ? [{ full_name: 'octo/website', private: false, pushed_at: '2026-01-02' }, { full_name: 'octo/a-repository-with-quite-a-long-name', private: true, pushed_at: '2026-01-01' }] : [{ full_name: 'second/shop', private: true, pushed_at: '2026-01-03' }])); });
await new Promise((r) => hub.listen(0, '127.0.0.1', r));
hub.unref();
// A stand-in for Git, so signing in can be tried without a real account.
const bin = await fs.mkdtemp(path.join(os.tmpdir(), 'git-'));
await standIn(bin, 'git', await fs.readFile('test/fake-git.mjs', 'utf8'));
const options = { env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}`, FAKE_GIT: bin, FAKE_SIGNIN: '1500', HARNESS_GITHUB: `http://127.0.0.1:${hub.address().port}`, HARNESS_DATA: data, HARNESS_UPDATER: new URL('fake-updater.mjs', import.meta.url).href, HARNESS_TUNNEL: path.join(path.dirname(fileURLToPath(import.meta.url)), 'fake-tunnel.mjs'), FAKE_LOG: path.join(data, 'tunnel.log') }, ...(built ? { executablePath: built, args: [] } : { executablePath: require('electron'), args: ['.', ...(process.platform === 'linux' ? ['--no-sandbox'] : [])] }) };
let app = await _electron.launch(options);
const errors = [];
let page = await app.firstWindow();
const watch = () => { page.on('pageerror', (e) => errors.push(e.message)); page.on('console', (m) => m.type() === 'error' && errors.push(m.text())); };
watch();

/** Links a stand-in for Cloudflare, adds an emulated phone, and answers a question from it. */
async function phone() {
  if (!keeps) await app.evaluate(({ safeStorage }) => safeStorage.setUsePlainTextEncryption(true));
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Phone', exact: true }).click();
  await page.getByRole('button', { name: 'Link Cloudflare' }).waitFor();
  await shot('10-link');
  await page.getByRole('button', { name: 'Link Cloudflare' }).click();
  await page.getByRole('button', { name: 'Add a phone' }).click();
  await page.getByAltText('Code to scan').waitFor();
  await page.waitForFunction(() => document.querySelector('.pair img').naturalWidth > 0);
  await shot('11-code');
  await app.evaluate(({ clipboard }) => clipboard.clear());
  await page.getByRole('button', { name: 'Copy link' }).click();
  await page.getByText('Copied').waitFor();
  const link = new URL(await app.evaluate(({ clipboard }) => clipboard.readText()));
  assert.equal(link.host, 'harness.example.com');

  // Does the tunnel's part: passes visits on under the public address.
  const runs = (await fs.readFile(path.join(data, 'tunnel.log'), 'utf8')).trim().split('\n').map((l) => JSON.parse(l));
  const { port } = new URL(runs.findLast((r) => r.args.includes('run')).args[2]);
  const edge = http.createServer((req, res) => {
    const headers = { ...req.headers, host: link.host, ...(req.headers.origin && { origin: link.origin }) };
    req.pipe(http.request({ host: '127.0.0.1', port, path: req.url, method: req.method, headers }, (r) => { res.writeHead(r.statusCode, r.headers); r.pipe(res); }).on('error', () => res.destroy()));
  });
  await new Promise((r) => edge.listen(0, '127.0.0.1', r));
  // The full browser: the slimmed-down one never allows notifications.
  const browser = await chromium.launch({ channel: 'chromium' });
  try {
    const at = `http://localhost:${edge.address().port}/`;
    const context = await browser.newContext({ ...devices['iPhone 14'] });
    // This browser has no notification service behind it, so its part is played here.
    await context.addInitScript((subscription) => {
      let allowed = 'default';
      let sub = null;
      Object.defineProperty(Notification, 'permission', { get: () => allowed });
      Notification.requestPermission = async () => { allowed = 'granted'; return allowed; };
      PushManager.prototype.getSubscription = async () => sub;
      PushManager.prototype.subscribe = async () => { sub = { toJSON: () => subscription }; return sub; };
    }, pushPhone.subscription);
    const p = await context.newPage();
    p.on('pageerror', (e) => errors.push(`phone: ${e.message}`));
    await p.goto(at);
    await p.getByRole('heading', { name: 'Link this phone' }).waitFor();
    if (shots) await p.screenshot({ path: path.join(shots, '12-stranger.png') });
    await p.goto('about:blank');
    await p.goto(at + link.hash);
    await p.getByText('Set up and used.').waitFor();
    await p.getByRole('button', { name: 'Chats' }).click();
    await p.locator('#chats .chat').nth(1).click();
    await p.getByText('It is a green square.').waitFor();
    assert.equal(new URL(p.url()).hash, '');
    await page.getByText(/^iPhone, added/).waitFor();
    assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await p.getByRole('button', { name: 'Undo job' }).first().scrollIntoViewIfNeeded();
    if (shots) await p.screenshot({ path: path.join(shots, '13-phone-chat.png') });
    await p.getByRole('button', { name: 'Chats' }).click();
    await p.waitForTimeout(300);
    assert.equal(await p.getByRole('button', { name: 'Settings', exact: true }).count(), 1);
    if (shots) await p.screenshot({ path: path.join(shots, '14-phone-menu.png') });
    await phoneSettings(p);
    await p.getByRole('button', { name: 'Chats' }).click();
    await p.getByRole('button', { name: 'New chat in a folder' }).click();
    await p.getByLabel('New folder name').waitFor();
    assert.equal(await p.getByRole('button', { name: 'Choose a folder on this computer' }).isVisible(), false);
    if (shots) await p.screenshot({ path: path.join(shots, '71-phone-folders.png') });
    // The phone makes a folder, and it appears on the computer.
    await p.getByLabel('New folder name').fill('From my phone');
    await p.getByRole('button', { name: 'Make folder' }).click();
    await p.getByText('Ready to work in From my phone').waitFor();
    const where = await p.locator('#where').textContent();
    assert.ok((await fs.stat(where)).isDirectory());
    if (shots) await p.screenshot({ path: path.join(shots, '72-phone-made-folder.png') });
    await p.getByRole('button', { name: 'Chats' }).click();
    await p.getByRole('button', { name: 'New chat in a folder' }).click();
    await p.locator('#folder-list .pick').filter({ hasText: 'website-' }).click();
    await p.getByText('Ready to work in website-').waitFor();
    await p.getByLabel('Message').fill('Run a check');
    await p.getByRole('button', { name: 'Send' }).click();
    await p.getByText('Run this command?').waitFor();
    if (shots) await p.screenshot({ path: path.join(shots, '15-phone-approve.png') });
    await p.getByRole('button', { name: 'Allow', exact: true }).click();
    await p.getByText('Ran it from your phone.').waitFor();
    await p.getByRole('button', { name: 'Chats' }).click();
    await p.getByRole('button', { name: 'New chat in a repository' }).click();
    await p.getByText('second/shop').waitFor();
    if (shots) await p.screenshot({ path: path.join(shots, '31-phone-repos.png') });
    await p.getByLabel('Search repositories').fill('web');
    assert.equal(await p.locator('#repo-list .pick').count(), 1);
    await p.locator('#repo-list .pick').click();
    await p.getByText('Ready to work in website').waitFor();
    if (shots) await p.screenshot({ path: path.join(shots, '32-phone-repo.png') });
    // The switch for releases starts on for a repository. Off is saved, a no leaves it off, and a yes is saved.
    const releases = p.getByRole('switch', { name: 'Test and release on GitHub' });
    await p.getByText('Test and release on GitHub is on for octo/website').waitFor();
    assert.equal(await releases.isChecked(), true);
    if (shots) await p.screenshot({ path: path.join(shots, '63-phone-releases-default.png') });
    await releases.click();
    await p.getByText('Off for octo/website').waitFor();
    assert.deepEqual(JSON.parse(await fs.readFile(path.join(data, 'settings.json'), 'utf8')).releases, []);
    p.once('dialog', (d) => d.dismiss());
    await releases.click();
    assert.equal(await releases.isChecked(), false);
    p.once('dialog', (d) => d.accept());
    await releases.click();
    await p.getByText('On for every chat in octo/website').waitFor();
    assert.equal(await releases.isChecked(), true);
    assert.deepEqual(JSON.parse(await fs.readFile(path.join(data, 'settings.json'), 'utf8')).releases, ['octo/website']);
    if (shots) await p.screenshot({ path: path.join(shots, '38-phone-releases.png') });
    // The app is updated from the phone.
    await p.getByRole('button', { name: 'Chats' }).click();
    const look = p.locator('#look');
    const ready = p.getByRole('button', { name: 'Restart to update' });
    await look.or(ready).first().waitFor();
    for (let i = 0; i < 40 && !await ready.isVisible(); i++) { if (await look.isEnabled({ timeout: 300 }).catch(() => false)) await look.click({ timeout: 1000 }).catch(() => {}); await p.waitForTimeout(300); }
    if (shots) await p.screenshot({ path: path.join(shots, '34-phone-update.png') });
    p.once('dialog', (d) => d.accept());
    await ready.click();
    await p.getByText('Updating your computer').waitFor();
    for (let i = 0; !(await fs.readFile(path.join(data, 'tunnel.log'), 'utf8')).includes('installed'); i++) { assert.ok(i < 50); await p.waitForTimeout(100); }
    await p.locator('#log').click({ position: { x: 380, y: 300 }, force: true });
    await p.locator('#files').setInputFiles([{ name: 'a design kit with quite a long name.zip', mimeType: '', buffer: zip({ 'a.txt': 'a', 'b.txt': 'b' }) }, { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('x') }]);
    await p.locator('#pics').getByText('2 files').waitFor();
    await p.waitForFunction(() => !document.getElementById('toast').textContent);
    if (shots) await p.screenshot({ path: path.join(shots, '35-phone-files.png') });
    assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.getElementById('pics').offsetHeight <= 60));
    for (let n = 2; n; n--) await p.locator('#pics button').first().click();
    await tidy(p, '17-phone-idle', 125);
    await p.getByLabel('Message').fill('Do a long job');
    await p.getByRole('button', { name: 'Send', exact: true }).click();
    await p.getByText('Working on it.').waitFor();
    assert.equal(await p.getByRole('button', { name: 'Queue', exact: true }).isVisible(), false);
    await p.locator('.now').waitFor();
    await tidy(p, '18-phone-working', 125);
    await p.getByLabel('Message').fill('Actually, use a much darker blue for the header, and keep the footer the way it was before');
    await tidy(p, '19-phone-typing', 210);
    await p.getByRole('button', { name: 'Queue', exact: true }).click();
    await p.locator('.queued').waitFor();
    await tidy(p, '19-phone-queue', 200);
    await p.getByRole('button', { name: 'Send now' }).click();
    await p.getByText('Changed course.').waitFor();
    await p.getByRole('button', { name: 'Send', exact: true }).waitFor();
    // Two finished jobs were announced. The one cut short by "Send now" was not.
    for (let i = 0; pushed.filter((n) => n.body === 'The job is done.').length < 2; i++) { assert.ok(i < 50, JSON.stringify(pushed)); await p.waitForTimeout(100); }
    assert.deepEqual(pushed.map((n) => n.body), ['Notifications work on this phone.', 'It needs your OK to go on.', 'The job is done.', 'The job is done.']);
    await shot('16-phones');
    // An iPhone's browser has no notifications, but the app on its home screen does. A code moves the link there.
    const safari = await context.newPage();
    await safari.addInitScript(() => { delete window.PushManager; });
    await safari.goto(at);
    await safari.getByRole('button', { name: 'Chats' }).click();
    await safari.getByRole('button', { name: 'Settings', exact: true }).click();
    await safari.locator('#tabs').getByRole('button', { name: 'Notifications' }).click();
    await safari.getByRole('button', { name: 'Get a code' }).click();
    const code = await safari.getByLabel('Code for the app on your home screen').inputValue();
    if (shots) await safari.screenshot({ path: path.join(shots, '53-iphone-steps.png') });
    const home = await (await browser.newContext({ ...devices['iPhone 14'] })).newPage();
    await home.goto(at);
    await home.getByLabel('Code').fill('wrong');
    await home.getByRole('button', { name: 'Link', exact: true }).click();
    await home.getByText('already used or is too old').waitFor();
    assert.equal(await home.locator('.error').evaluate((x) => getComputedStyle(x).color), 'rgb(163, 58, 0)', 'the error can be read');
    if (shots) await home.screenshot({ path: path.join(shots, '54-wrong-code.png') });
    await home.getByLabel('Code').fill(code);
    await home.getByRole('button', { name: 'Link', exact: true }).click();
    await home.getByRole('button', { name: 'Chats' }).waitFor();
    await home.close();
    await safari.close();
    await page.getByRole('button', { name: 'Remove', exact: true }).click();
    await page.getByText(/^iPhone, added/).waitFor({ state: 'detached' });
    await p.reload();
    await p.getByRole('heading', { name: 'Link this phone' }).waitFor();
    // The window can close while the app stays available.
    await page.locator('#settings [data-close]').click();
    await shot('50-rules-note');
    await page.getByRole('button', { name: 'Rules changed from a phone' }).click();
    await page.getByText(/^Changed from a phone on/).waitFor();
    assert.match(await page.getByLabel('Rules for all chats').inputValue(), /Written on the phone/);
    await page.locator('#rules-note').waitFor({ state: 'hidden' });
    await shot('51-rules-from-phone');
    await page.locator('#settings [data-close]').click();
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
    assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isVisible()), false);
  } finally { await browser.close(); edge.closeAllConnections(); edge.close(); }
}
/** Changes settings on the phone, turns on notifications, and checks that every page fits. */
async function phoneSettings(p) {
  await p.getByRole('button', { name: 'Settings', exact: true }).click();
  const tab = (name) => p.locator('#tabs').getByRole('button', { name, exact: true }).click();
  const size = p.viewportSize();
  await p.getByText('Keys and addresses can only be changed at your computer.').waitFor();
  assert.equal(await p.locator('#settings-body input:not([type=number])').count(), 0);
  if (keeps) await p.locator('.device').filter({ hasText: 'OpenRouter' }).getByText('$12.40 left').waitFor();
  await tab('Rules');
  await p.getByLabel('Rules for all chats').fill('Written on the phone.');
  await p.getByRole('button', { name: 'Save rules' }).click();
  await p.getByText('Saved. They count from your next message.').waitFor();
  await p.setViewportSize({ width: 320, height: size.height });
  assert.ok(await p.evaluate(() => document.querySelector('#rules+.row button').getBoundingClientRect().bottom <= document.getElementById('settings-body').getBoundingClientRect().bottom), 'Save rules is in view');
  await p.setViewportSize(size);
  await tab('Tools');
  await p.getByRole('button', { name: 'Turn off: Demo' }).click();
  await p.getByRole('button', { name: 'Turn on: Demo' }).waitFor();
  // The computer turned this on. The phone turns it off again, and the computer hears it.
  assert.equal(await p.getByLabel('Press Enter to send').isChecked(), true);
  await p.getByLabel('Press Enter to send').uncheck();
  await page.waitForFunction(async () => !(await window.harness.call('state')).value.settings.enterSends);
  await tab('Notifications');
  await p.getByLabel('Send notifications to this phone').check();
  await p.getByRole('button', { name: 'Send a test' }).click();
  await p.getByText('Sent. It should arrive').waitFor();
  assert.equal(pushed.at(-1).body, 'Notifications work on this phone.');
  await page.getByLabel('Send notifications to this iPhone').waitFor();
  if (shots) await p.screenshot({ path: path.join(shots, '43-phone-notifications-toast.png') });
  await p.waitForFunction(() => !document.getElementById('toast').textContent);
  for (const [i, name] of ['Services', 'Models', 'Rules', 'Tools', 'Notifications', 'About'].entries()) {
    await tab(name);
    await p.waitForTimeout(400);
    if (name === 'About') await p.getByText('Copyright © 2026 NinjaCtrl. Licensed under GPLv3.', { exact: true }).waitFor();
    for (const width of [320, 390]) {
      await p.setViewportSize({ width, height: size.height });
      if (shots) await p.screenshot({ path: path.join(shots, `${44 + i}-phone-${name.toLowerCase()}-${width}.png`) });
      assert.deepEqual(await p.evaluate(() => ['settings', 'tabs', 'settings-body'].filter((id) => { const x = document.getElementById(id); return x.scrollWidth > x.clientWidth; })), [], `${name} fits at ${width}`);
    }
  }
  // A real browser shows what arrives, through the page's own service worker.
  const { origin } = new URL(p.url());
  await p.context().grantPermissions(['notifications'], { origin });
  const cdp = await p.context().newCDPSession(p);
  const registered = new Promise((r) => { cdp.on('ServiceWorker.workerRegistrationUpdated', ({ registrations }) => { if (registrations[0]) r(registrations[0].registrationId); }); });
  await cdp.send('ServiceWorker.enable');
  await cdp.send('ServiceWorker.deliverPushMessage', { origin, registrationId: await registered, data: JSON.stringify({ title: 'My chat', body: 'The job is done.', chat: 'abc' }) });
  const shown = () => p.evaluate(async () => (await (await navigator.serviceWorker.ready).getNotifications()).map((n) => [n.title, n.body, n.tag, n.data.chat]));
  for (let i = 0; !(await shown()).length; i++) { assert.ok(i < 50, 'the notification is shown'); await p.waitForTimeout(100); }
  assert.deepEqual(await shown(), [['My chat', 'The job is done.', 'abc', 'abc']]);
  await cdp.detach();
  await tab('Notifications');
  await p.emulateMedia({ colorScheme: 'dark' });
  if (shots) await p.screenshot({ path: path.join(shots, '52-phone-notifications-dark.png') });
  await p.emulateMedia({ colorScheme: 'light' });
  await p.setViewportSize(size);
  await p.locator('#settings [data-close]').click();
}
/** Checks that nothing at the bottom overlaps, sticks out or takes too much room, on a normal and a small phone, with a long model name and with Claude's extra choice. */
async function tidy(p, name, most) {
  const size = p.viewportSize();
  for (const [width, claude] of [[320, true], [320, false], [390, true], [390, false]]) {
    await p.setViewportSize({ width, height: size.height });
    const wrong = await p.evaluate(({ claude, most }) => {
      document.getElementById('model').textContent = 'deepseek-v4.1-flash-1017:thinking';
      document.getElementById('effort-box').hidden = !claude;
      const boxes = [...document.querySelectorAll('#composer button, #composer select, #composer textarea')].filter((x) => x.checkVisibility()).map((x) => [x.id || x.textContent, x.getBoundingClientRect()]);
      const out = [];
      for (const [i, [a, r]] of boxes.entries()) {
        if (r.left < 0 || r.right > innerWidth || r.bottom > innerHeight || r.height < 30 || r.width < 30) out.push(`${a} doesn't fit`);
        for (const [b, q] of boxes.slice(i + 1)) if (r.left < q.right && q.left < r.right && r.top < q.bottom && q.top < r.bottom) out.push(`${a} overlaps ${b}`);
      }
      const { height } = document.getElementById('composer').getBoundingClientRect();
      if (height > most) out.push(`it is ${height} high`);
      return out;
    }, { claude, most: width < 390 ? most + 30 : most });
    if (shots) await p.screenshot({ path: path.join(shots, `${name}-${width}${claude ? '-claude' : ''}.png`) });
    assert.deepEqual(wrong, [], `${name} at ${width}`);
  }
  await p.setViewportSize(size);
}
/** Turns models off and on, connects a real MCP server, and uses it in a chat that then gets a folder. */
async function toolsAndModels() {
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Models', exact: true }).click();
  await page.locator('.group summary').filter({ hasText: 'Ollama' }).click();
  await page.getByLabel('llama-old').uncheck();
  await page.getByText('1 of 2 on').waitFor();
  await shot('20-models');
  // Rules that aren't saved yet survive a look at another page. Saved ones reach the model.
  await page.getByRole('button', { name: 'Rules', exact: true }).click();
  await shot('39-rules-empty');
  await page.getByLabel('Rules for all chats').fill('Always answer in short sentences.\nNever use the word "simply".');
  await page.getByRole('button', { name: 'Models', exact: true }).click();
  await page.getByRole('button', { name: 'Rules', exact: true }).click();
  await page.getByText('Not saved yet').waitFor();
  assert.match(await page.getByLabel('Rules for all chats').inputValue(), /short sentences/);
  await page.getByRole('button', { name: 'Save rules' }).click();
  await page.getByText('Saved. They count from your next message.').waitFor();
  await shot('40-rules');
  await page.emulateMedia({ colorScheme: 'dark' });
  await shot('41-rules-dark');
  await page.emulateMedia({ colorScheme: 'light' });
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 780 });
    await page.waitForTimeout(300);
    await shot(`42-rules-${width}`);
    assert.ok(await page.evaluate(() => ['settings', 'tabs', 'settings-body'].every((id) => { const x = document.getElementById(id); return x.scrollWidth <= x.clientWidth; })), `Settings fits at ${width}`);
  }
  await page.setViewportSize({ width: 1180, height: 780 });
  await page.getByRole('button', { name: 'About', exact: true }).click();
  await page.getByText(/^Version \d/).waitFor();
  await page.getByText('Copyright © 2026 NinjaCtrl. Licensed under GPLv3.', { exact: true }).waitFor();
  await shot('25-about');
  await page.emulateMedia({ colorScheme: 'dark' });
  await shot('25-about-dark');
  await page.emulateMedia({ colorScheme: 'light' });
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 780 });
    await page.waitForTimeout(300);
    await shot(`25-about-${width}`);
    assert.ok(await page.evaluate(() => ['settings', 'settings-body'].every((id) => { const x = document.getElementById(id); return x.scrollWidth <= x.clientWidth; })), `About fits at ${width}`);
  }
  await page.setViewportSize({ width: 1180, height: 780 });
  await page.getByRole('button', { name: 'GitHub', exact: true }).click();
  await page.getByRole('heading', { name: 'GitHub', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Sign in with GitHub' }).click();
  await page.getByText('Approve the sign-in in your browser').waitFor();
  await shot('28-github-wait');
  await page.getByText('Signed in as octo').waitFor();
  await page.getByRole('button', { name: 'Add another account' }).click();
  await page.getByText('Models use the account you pick here').waitFor();
  await shot('29-github');
  await page.getByRole('button', { name: 'Tools', exact: true }).click();
  await page.getByLabel('Command, web address or JSON config').fill(JSON.stringify({ mcpServers: { Demo: { command: process.execPath, args: [path.resolve('node_modules/@modelcontextprotocol/server-everything/dist/index.js')] } } }));
  await page.getByRole('button', { name: 'Add server' }).click();
  await page.locator('.dot.on').waitFor({ timeout: 60000 });
  await page.locator('#servers summary').click();
  await shot('21-tools');
  const enter = page.getByLabel('Press Enter to send');
  assert.equal(await enter.isChecked(), false);
  await enter.scrollIntoViewIfNeeded();
  await shot('60-enter');
  await page.emulateMedia({ colorScheme: 'dark' });
  await shot('61-enter-dark');
  await page.emulateMedia({ colorScheme: 'light' });
  await page.setViewportSize({ width: 320, height: 780 });
  await page.waitForTimeout(300);
  await enter.scrollIntoViewIfNeeded();
  await shot('62-enter-320');
  assert.ok(await page.evaluate(() => ['settings', 'settings-body'].every((id) => { const x = document.getElementById(id); return x.scrollWidth <= x.clientWidth; })), 'Sending fits at 320');
  await page.setViewportSize({ width: 1180, height: 780 });
  await enter.check();
  await page.locator('#settings [data-close]').click();
  await page.getByRole('button', { name: 'New chat without files' }).click();
  await page.locator('#model').click();
  await page.getByRole('button', { name: /^qwen3-coder/ }).waitFor();
  assert.equal(await page.getByRole('button', { name: /^llama-old/ }).count(), 0);
  await page.locator('#models [data-close]').click();
  await page.getByLabel('Message').fill('Try the demo server');
  await page.keyboard.press('Enter');
  await page.getByText('Let Demo do this?').waitFor();
  await shot('22-ask');
  await page.getByRole('button', { name: 'Always allow' }).click();
  await page.getByText('The server answered.').waitFor();
  assert.match(JSON.stringify(asked.at(-1).messages[0]), /Always answer in short sentences/);
  await page.getByRole('button', { name: 'Send', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Open a folder' }).click();
  await page.waitForFunction((f) => document.getElementById('where').textContent === f, folder);
  assert.equal(await page.getByRole('button', { name: 'Open a folder' }).isVisible(), false);
  assert.ok(asked.at(-1).tools.some((t) => t.function.name === 'demo__echo'));
  await page.getByLabel('Message').fill('Use the helper server');
  await page.keyboard.press('Enter');
  await page.getByText('Add Helper to this app?').waitFor();
  if (!keeps) await app.evaluate(({ safeStorage }) => safeStorage.setUsePlainTextEncryption(true));
  await page.getByLabel('HELPER_TOKEN').fill('typed-secret');
  await shot('23-install');
  await page.getByRole('button', { name: 'Allow', exact: true }).click();
  await page.getByText('Let Helper do this?').waitFor({ timeout: 60000 });
  await page.getByRole('button', { name: 'Allow', exact: true }).click();
  await page.getByText('Set up and used.').waitFor();
  await page.getByRole('button', { name: 'Send', exact: true }).waitFor();
  await shot('24-installed');
  await page.getByLabel('Message').fill('Do a long job');
  await page.keyboard.press('Enter');
  await page.getByText('Working on the long job.').waitFor();
  for (const m of ['Then write a summary', 'Make it blue instead']) {
    await page.getByLabel('Message').fill(m);
    await page.getByRole('button', { name: 'Queue', exact: true }).click();
    await page.locator('.queued').filter({ hasText: m }).waitFor();
  }
  await shot('26-queue');
  // The window is smaller on some screens, so the box should fill what there is, up to its full width.
  const box = await page.evaluate(() => { const c = document.getElementById('composer'); return { room: Math.min(820, c.clientWidth - 52), input: document.getElementById('input').offsetWidth, height: c.offsetHeight }; });
  assert.ok(Math.abs(box.input - box.room) <= 1 && box.height < 380, JSON.stringify(box));
  await page.setViewportSize({ width: 390, height: 780 });
  await page.waitForTimeout(400);
  await page.getByRole('button', { name: 'Remove "Then write' }).waitFor();
  await shot('27-queue-narrow');
  await page.setViewportSize({ width: 1180, height: 780 });
  await page.locator('.queued').filter({ hasText: 'blue' }).getByRole('button', { name: 'Send now' }).click();
  await page.getByText('Wrote the summary.').waitFor();
  await page.getByRole('button', { name: 'Send', exact: true }).waitFor();
  assert.equal(await page.locator('.queued').count(), 0);
  assert.ok(await page.evaluate(() => document.getElementById('log').textContent.search('Made it blue') < document.getElementById('log').textContent.search('Then write a summary')));
  assert.doesNotMatch(JSON.stringify(asked), /typed-secret/);
  await page.locator('#chats .chat').nth(1).click();
  await page.getByText('It is a green square.').waitFor();
}
const shot = (name) => shots && page.screenshot({ path: path.join(shots, `${name}.png`) });
try {
  await page.getByRole('heading', { name: 'Connect a model' }).waitFor();
  await shot('1-welcome');
  await page.getByRole('button', { name: 'Open Settings' }).click();
  await page.getByLabel('Ollama address').fill(`http://127.0.0.1:${server.address().port}`);
  await page.getByRole('button', { name: 'Save address' }).first().click();
  await page.waitForTimeout(400);
  await shot('2-settings');
  if (keeps) {
    await page.getByLabel('OpenRouter key').fill('sk-window-test');
    await page.getByLabel('OpenRouter key').press('Enter');
    await page.waitForFunction(() => [...document.querySelectorAll('button')].some((b) => b.textContent === 'Remove key'), null, { timeout: 60000 }).catch(() => {});
    const saved = await fs.readFile(path.join(data, 'settings.json'), 'utf8');
    assert.ok(JSON.parse(saved).keys.openrouter, 'the key was saved');
    assert.doesNotMatch(saved, /sk-window-test/);
  }
  // The installed app never uses the stand-in for OpenRouter, so this is for the development copy.
  if (keeps && !built) {
    // The balance shows beside the service, and drops below an amount the person sets.
    const balance = page.locator('#settings-body section').filter({ has: page.getByRole('heading', { name: 'OpenRouter', exact: true }) }).locator('.balance');
    await balance.getByText('$12.40 left').waitFor();
    await page.getByLabel('NanoGPT key').fill('half typed');
    await page.getByLabel('Warn me below this amount').fill('20');
    await page.getByLabel('Warn me below this amount').press('Tab');
    await page.locator('.balance.low').getByText('$12.40 left').waitFor();
    assert.equal(await page.getByLabel('NanoGPT key').inputValue(), 'half typed');
    await balance.scrollIntoViewIfNeeded();
    await shot('55-balance');
    await page.getByLabel('Warn me below this amount').scrollIntoViewIfNeeded();
    await shot('56-low-balance');
  }
  await page.locator('#settings [data-close]').click();

  await app.evaluate(({ dialog }, f) => { dialog.showOpenDialog = async () => ({ filePaths: [f] }); }, folder);
  // A new folder can be made right there. It goes where repositories are kept, here a folder for the test.
  const made = await fs.mkdtemp(path.join(os.tmpdir(), 'made-'));
  await page.evaluate((f) => window.harness.call('repoFolder', f), made);
  await page.getByRole('button', { name: 'New chat in a folder' }).first().click();
  await page.getByLabel('New folder name').waitFor();
  await shot('68-folders');
  await page.emulateMedia({ colorScheme: 'dark' });
  await shot('69-folders-dark');
  await page.emulateMedia({ colorScheme: 'light' });
  await page.setViewportSize({ width: 320, height: 780 });
  await page.waitForTimeout(400);
  await shot('70-folders-320');
  assert.ok(await page.evaluate(() => ['folders', 'folder-body'].every((id) => { const x = document.getElementById(id); return x.scrollWidth <= x.clientWidth; })), 'Folders fit at 320');
  await page.setViewportSize({ width: 1180, height: 780 });
  await page.getByLabel('New folder name').fill('Brand new');
  await page.getByRole('button', { name: 'Make folder' }).click();
  await page.getByText('Ready to work in Brand new').waitFor();
  assert.ok((await fs.stat(path.join(made, 'Brand new'))).isDirectory());
  page.once('dialog', (d) => d.accept());
  await page.getByRole('button', { name: 'Delete New chat' }).click();
  await page.getByRole('button', { name: 'Delete New chat' }).waitFor({ state: 'detached' });
  await page.getByRole('button', { name: 'New chat in a folder' }).first().click();
  await page.getByRole('button', { name: 'Choose a folder on this computer' }).click();
  await page.getByRole('button', { name: 'Pick a model' }).click();
  await page.getByRole('button', { name: /^qwen3-coder/ }).waitFor();
  await shot('3-models');
  await page.getByRole('button', { name: /^qwen3-coder/ }).click();
  // Text typed while the list is still open goes nowhere.
  await page.locator('#models').waitFor({ state: 'hidden' });
  const message = page.getByLabel('Message');
  await message.fill('Two lines');
  await message.press('Enter');
  await message.press('Shift+Enter');
  await page.waitForTimeout(300);
  assert.equal(await message.inputValue(), 'Two lines\n\n');
  assert.equal(asked.length, 0, 'Enter sent nothing');
  await message.fill('Fix the spelling mistake on my page');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await page.getByText('Make this change?').waitFor();
  await shot('4-question');
  assert.match(await fs.readFile(path.join(folder, 'index.html'), 'utf8'), /Welcom to/);
  await page.getByRole('button', { name: 'Allow', exact: true }).click();
  await page.getByText('Run this command?').waitFor();
  await page.getByRole('button', { name: 'Allow', exact: true }).click();
  await page.getByRole('heading', { name: 'Fixed' }).waitFor();
  await page.getByRole('button', { name: 'Send', exact: true }).waitFor();
  assert.match(await fs.readFile(path.join(folder, 'index.html'), 'utf8'), /Welcome to/);
  assert.equal(await page.locator('#log img').count(), 0);
  // The steps are folded into one line each, and open when asked.
  assert.equal(await page.getByRole('button', { name: 'Undo', exact: true }).count(), 0);
  assert.equal(await page.locator('#log .call:visible, .now').count(), 0);
  await shot('36-folded');
  await page.getByText('Changed 1 file, ran 1 command, looked at files').click();
  assert.equal(await page.getByRole('button', { name: 'Undo', exact: true }).count(), 1);
  await shot('5-done');
  // The whole job goes back in one click, and forward again.
  await page.getByText('This job changed 1 file').waitFor();
  await page.getByRole('button', { name: 'Undo job' }).click();
  await page.getByText('This job was undone').waitFor();
  assert.match(await fs.readFile(path.join(folder, 'index.html'), 'utf8'), /Welcom to/);
  await shot('57-job-undone');
  await page.getByRole('button', { name: 'Bring it back' }).click();
  await page.getByText('This job changed 1 file').waitFor();
  assert.match(await fs.readFile(path.join(folder, 'index.html'), 'utf8'), /Welcome to/);
  // Newer work is only replaced after a question.
  await fs.writeFile(path.join(folder, 'index.html'), 'my own work');
  let question = '';
  page.once('dialog', (d) => { question = d.message(); d.dismiss(); });
  await page.getByRole('button', { name: 'Undo job' }).click();
  await page.waitForFunction(() => !document.querySelector('.job button').disabled);
  assert.match(question, /index\.html/);
  assert.equal(await fs.readFile(path.join(folder, 'index.html'), 'utf8'), 'my own work');
  await fs.writeFile(path.join(folder, 'index.html'), '<h1>Welcome to the shop</h1>\n<p>Open 9 to 5</p>\n');

  // A chat can be renamed, and keeps the name after a restart.
  await page.getByRole('button', { name: 'Rename Fix the spelling mistake on my page' }).click();
  await shot('64-rename');
  await page.getByLabel('Chat name').fill('Shop heading');
  await page.getByRole('button', { name: 'Save name' }).click();
  await page.waitForFunction(() => document.getElementById('title').textContent === 'Shop heading');

  await app.close();
  app = await _electron.launch(options);
  page = await app.firstWindow();
  watch();
  await page.getByRole('heading', { name: 'Fixed' }).waitFor();
  assert.equal(await page.locator('#title').textContent(), 'Shop heading');
  await page.getByText('Changed 1 file, ran 1 command').click();
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await page.getByText('Undone', { exact: true }).waitFor();
  assert.match(await fs.readFile(path.join(folder, 'index.html'), 'utf8'), /Welcom to/);
  await page.emulateMedia({ colorScheme: 'dark' });
  await shot('6-dark');
  await page.emulateMedia({ colorScheme: 'light' });
  const png = Buffer.from(await page.evaluate(() => { const c = document.createElement('canvas'); c.width = 3000; c.height = 1500; const g = c.getContext('2d'); g.fillStyle = '#36b30c'; g.fillRect(0, 0, 3000, 1500); return c.toDataURL('image/png').split(',')[1]; }), 'base64');
  await page.locator('#files').setInputFiles({ name: 'square.png', mimeType: 'image/png', buffer: png });
  await fs.writeFile(path.join(folder, 'shot.png'), png);
  await page.getByText('is set to text only').waitFor();
  await page.getByLabel('Context window').fill('64K');
  await page.getByLabel('Image', { exact: true }).check();
  await shot('7-model-settings');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.locator('#models').waitFor({ state: 'hidden' });
  await page.getByLabel('Message').fill('What is in this picture?');
  await shot('8-attached');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await page.getByText('It is a green square.').waitFor();
  await page.waitForFunction(() => document.querySelector('.pics img')?.naturalWidth === 1568);
  await shot('9-image');
  const kit = zip({ 'PROMPT.md': 'Make it navy and green.', 'screenshots/main.png': png, 'logo/logo.png': png });
  await page.locator('#files').setInputFiles([{ name: 'design-kit.zip', mimeType: 'application/zip', buffer: kit }, { name: 'a report with quite a long name for a file.txt', mimeType: 'text/plain', buffer: Buffer.from('Sales went up.') }]);
  await page.getByText('3 files').waitFor();
  await page.locator('#pics').getByText('1 KB').waitFor();
  await shot('33-files');
  assert.equal(asked.at(-1).options.num_ctx, 64000);
  const sent = asked.at(-1).messages.filter((m) => m.images);
  assert.equal(sent.length, 2, 'the attached picture and the one it opened itself');
  for (const m of sent) assert.equal(Buffer.from(m.images[0], 'base64').readUInt32BE(16), 1568);
  await page.getByText('Looked at files', { exact: true }).click();
  await page.getByText('Show picture', { exact: true }).click();
  await page.waitForFunction(() => document.querySelector('.steps .pics img')?.naturalWidth === 1568);
  await shot('37-looked');
  await app.evaluate(({ dialog }, f) => { dialog.showOpenDialog = async () => ({ filePaths: [f] }); }, folder);
  await toolsAndModels();
  await page.evaluate((f) => window.harness.call('repoFolder', f), await fs.mkdtemp(path.join(os.tmpdir(), 'repositories-')));
  if (keeps && !built) {
    // The service in use shows its balance in the line at the top.
    const use = async (model) => { await page.evaluate((m) => window.harness.call('set', { model: m }), model); await page.locator('#chats .current .chat').click(); };
    await use({ provider: 'openrouter', id: 'some/model' });
    await page.locator('#usage').getByText('$12.40 left').waitFor();
    await shot('58-balance-in-chat');
    await page.getByRole('button', { name: 'New chat without files' }).click();
    await page.getByLabel('Message').fill('Say hello');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await page.getByText('This request cost $0.012. This chat so far: $0.012.').waitFor();
    await page.locator('#usage').getByText('$0.012 this chat').waitFor();
    await shot('65-cost');
    await page.emulateMedia({ colorScheme: 'dark' });
    await shot('66-cost-dark');
    await page.emulateMedia({ colorScheme: 'light' });
    await page.setViewportSize({ width: 320, height: 780 });
    await page.waitForTimeout(400);
    await shot('67-cost-320');
    await page.setViewportSize({ width: 1180, height: 780 });
    page.once('dialog', (d) => d.accept());
    await page.getByRole('button', { name: 'Delete Say hello' }).click();
    await page.getByRole('button', { name: 'Delete Say hello' }).waitFor({ state: 'detached' });
    await page.emulateMedia({ colorScheme: 'dark' });
    await shot('59-balance-dark');
    await page.emulateMedia({ colorScheme: 'light' });
    await use({ provider: 'ollama', id: 'qwen3-coder:30b' });
    await page.locator('#usage .balance').waitFor({ state: 'detached' });
  }
  if (!built) await phone();
  assert.deepEqual(errors, []);
  console.log('The window works from start to finish.');
} catch (err) { await shot('failed'); console.error(errors); throw err; } finally { await app.close(); server.closeAllConnections(); server.close(); }

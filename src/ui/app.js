import './remote.js';
import { el, markdown } from './markdown.js';
import { drawNotifications, keepNotifications } from './notify.js';

const $ = (id) => document.getElementById(id);
const log = $('log');
let state;
let chatId = null;
let chat = null;
let live = null;
const cards = new Map();
/** The model name above the latest answer. */
let shownWho = '';
const drafts = new Map();
let pics = [];

async function call(name, ...args) {
  const r = await window.harness.call(name, ...args);
  if (r.error) throw new Error(r.error);
  return r.value;
}

let toastTimer;
function toast(text) {
  $('toast').textContent = text;
  // Shown again each time, so it also lies on top of an open page of Settings.
  $('toast').hidePopover();
  $('toast').showPopover();
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('toast').textContent = ''; }, 7000);
}
/** Runs something the person asked for and shows what went wrong, if anything. */
const attempt = (fn) => async (...a) => { try { return await fn(...a); } catch (err) { toast(err.message); } };

const lockName = () => (state.system === 'linux' ? 'your computer\'s keyring' : 'your Windows account');
const folderName = (p) => p?.split(/[\\/]/).filter(Boolean).at(-1) ?? '';
const short = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}K` : String(n));

// ---- chat list

async function refresh() {
  state = await call('state');
  $('chats').replaceChildren(...state.chats.map((c) => el('li', { className: c.id === chatId ? 'current' : '' },
    el('button', { className: 'chat', title: c.folder ?? 'No folder', onclick: attempt(() => openChat(c.id)) },
      el('span', { textContent: c.title }),
      el('small', { textContent: [c.folder ? folderName(c.folder) : 'No files', c.running && 'working'].filter(Boolean).join(', ') })),
    el('button', { className: 'remove', title: 'Rename chat', ariaLabel: `Rename ${c.title}`, textContent: '✎', onclick: () => renameChat(c) }),
    el('button', { className: 'remove', title: 'Delete chat', ariaLabel: `Delete ${c.title}`, textContent: '×', onclick: attempt(() => removeChat(c)) }))));
  $('new-repo').hidden = !state.github;
  $('rules-note').hidden = !state.settings.rulesPhone || state.settings.rulesPhone.seen;
  $('mode').value = state.settings.mode;
  $('effort').value = state.settings.effort;
  showModel();
}

/** Phones and narrow windows have one slim row of controls, so its names are short there. */
const narrow = matchMedia('(max-width:700px)');
function fitComposer() {
  for (const o of $('mode').options) { o.dataset.long ??= o.textContent; o.textContent = narrow.matches ? o.dataset.short : o.dataset.long; }
  $('input').rows = narrow.matches ? 1 : 2;
  $('input').placeholder = narrow.matches ? 'Ask or describe a job' : 'Ask a question or describe a job';
  if (state) showModel();
  fitInput();
}
narrow.addEventListener('change', fitComposer);
/** Lets the message box grow with its text on a phone, and offers Queue once there is something to queue. */
function fitInput() {
  $('composer').classList.toggle('blank', !$('input').value.trim() && !pics.length);
  $('input').style.height = '';
  if (narrow.matches) $('input').style.height = `${$('input').scrollHeight + 2}px`;
}
$('input').addEventListener('input', fitInput);

function showModel() {
  const m = state.settings.model;
  const full = m ? `${state.providers.find((p) => p.id === m.provider)?.name ?? 'Unknown'}: ${m.id}` : 'Pick a model';
  $('model').textContent = m && narrow.matches ? m.id.split('/').at(-1) : full;
  $('model').title = full;
  $('effort-box').hidden = m?.provider !== 'claude';
}

let renaming = null;
function renameChat(c) {
  renaming = c.id;
  $('new-name').value = c.title;
  $('rename').showModal();
  $('new-name').select();
}
$('rename').querySelector('form').onsubmit = attempt(async (e) => {
  e.preventDefault();
  await call('renameChat', renaming, $('new-name').value);
  $('rename').close();
});

async function removeChat(c) {
  if (!confirm(`Delete "${c.title}"? Its messages can't be brought back. Your files stay as they are.`)) return;
  await call('deleteChat', c.id);
  if (c.id === chatId) { chatId = null; chat = null; }
  await refresh();
  if (!chatId) await (state.chats[0] ? openChat(state.chats[0].id) : welcome());
}

async function newChat(folder) {
  await openChat(await call('createChat', { folder }));
  $('input').focus();
}

async function openChat(id) {
  if (chatId) drafts.set(chatId, { text: $('input').value, pics });
  document.body.classList.remove('menu');
  chatId = id;
  chat = await call('chat', id);
  $('input').value = drafts.get(id)?.text ?? '';
  pics = drafts.get(id)?.pics ?? [];
  drawPics();
  live = null;
  steps = null;
  now = null;
  shownWho = '';
  pending.clear();
  cards.clear();
  log.replaceChildren();
  $('title').textContent = chat.title;
  $('where').textContent = chat.folder ?? 'No folder open';
  $('add-folder').hidden = Boolean(chat.folder) || Boolean(state.remote);
  $('composer').hidden = false;
  drawReleases();
  showUsage();
  if (!chat.messages.length) log.append(el('div', { className: 'empty' }, el('p', { textContent: chat.folder ? `Ready to work in ${folderName(chat.folder)}. Changes and commands wait for your OK unless you choose otherwise below.` : 'Ask anything. To let the model work on files and run commands, open a folder. You can do that now or later in this chat.' })));
  if (chat.notice) log.prepend(el('p', { className: 'note', textContent: chat.notice }));
  let save = null;
  // What each request cost, and the chat up to then.
  let sum = { request: undefined, requestPartial: false, chat: 0, chatPartial: Boolean(chat.usage.partial) };
  const endRequest = () => {
    if (save) jobLine(save);
    costLine(sum);
    sum = { ...sum, request: undefined, requestPartial: false };
  };
  for (const m of chat.messages) {
    if (m.role === 'user') { endRequest(); save = m.save; }
    if (m.cost !== undefined) { sum.request = (sum.request ?? 0) + m.cost; sum.chat += m.cost; }
    if (m.unpriced) sum.requestPartial = true;
    addMessage(m);
  }
  if (!chat.running) endRequest();
  for (const e of chat.waiting) showAsk(e);
  setRunning(chat.running);
  log.scrollTop = log.scrollHeight;
  await refresh();
  showUsage();
  checkBalance();
}

/** Dollars, with enough places that a cheap request isn't shown as free. */
const money = (n) => (n === 0 ? '$0.00' : n < 0.0001 ? 'under $0.0001' : `$${n.toFixed(n < 0.01 ? 4 : n < 1 ? 3 : 2)}`);
const spent = (n, partial) => `${partial ? 'at least ' : ''}${money(n)}`;
function costLine(c) {
  if (c?.request === undefined) return;
  put(el('p', { className: 'cost', textContent: `This request cost ${spent(c.request, c.requestPartial)}. This chat so far: ${spent(c.chat, c.chatPartial)}.` }));
}

/** The switch above a chat in a GitHub repository. */
function drawReleases() {
  $('releases').hidden = !chat.releases?.repo;
  $('releases').firstElementChild.checked = Boolean(chat.releases?.on);
  $('releases').title = chat.releases?.repo ? `For every chat in ${chat.releases.repo}` : '';
}
$('releases').firstElementChild.onchange = attempt(async () => {
  const { repo } = chat.releases;
  const on = $('releases').firstElementChild.checked;
  try {
    if (on && !confirm(`Test and release every change to ${repo} on GitHub?\n\nModels then push finished changes by themselves. GitHub tests and builds them on Windows, and publishes a new release when everything passes. If the repository is public, anyone can download it.\n\nCommands still wait for your OK unless you chose full access.`)) return;
    await call('setReleases', chatId, on);
    toast(on ? `On for every chat in ${repo}, from your next message.` : `Off for ${repo}, from your next message.`);
  } finally { drawReleases(); }
});

function welcome() {
  $('releases').hidden = true;
  document.body.classList.remove('menu');
  $('title').textContent = 'Welcome';
  $('where').textContent = '';
  $('usage').textContent = '';
  $('composer').hidden = true;
  $('add-folder').hidden = true;
  const connected = state.remote || state.providers.some((p) => p.hasKey);
  log.replaceChildren(el('div', { className: 'empty' },
    el('h2', { textContent: connected ? 'Start a chat' : 'Connect a model' }),
    el('p', { textContent: connected ? 'Open a folder to work on its files, or start a chat without files.' : 'Add a key for Claude, NanoGPT or another service in Settings. If Ollama is running on this computer, it works right away with no key.' }),
    el('button', { className: 'primary', textContent: connected ? 'New chat in a folder' : 'Open Settings', onclick: connected ? $('new-folder').onclick : () => $('open-settings').click() })));
}

/** What is left with the service in use shares the quiet line at the top right. */
function showUsage() {
  const u = chat.usage;
  const id = state.settings.model?.provider;
  const b = state.balances[id];
  $('usage').replaceChildren(...[
    u.input + u.output > 0 && el('span', { textContent: `${short(u.input)} tokens in, ${short(u.output)} out` }),
    u.cost !== undefined && el('span', { textContent: `${spent(u.cost, u.partial)} this chat` }),
    b?.text && el('span', { className: b.low ? 'balance low' : 'balance', title: `${state.providers.find((p) => p.id === id)?.name}, checked at ${clock(b.at)}`, textContent: b.text }),
  ].filter(Boolean));
}

// ---- what is left with each service

const clock = (t) => new Date(t).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
const day = (t) => new Date(t).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
/** Asks in the background. The answer arrives as an event. */
const checkBalance = () => { const id = state.settings.model?.provider; if (id) call('checkBalance', id).catch(() => {}); };
const balanceOf = (id) => { const n = el('span', { className: 'balance' }); n.dataset.balance = id; return n; };
const detailsOf = (id) => { const n = el('p', { className: 'balance-details' }); n.dataset.details = id; return n; };
/** Fills every place that shows a balance and leaves the rest of the page alone, so nothing half typed is lost. */
function drawBalances() {
  for (const n of document.querySelectorAll('[data-balance]')) {
    const b = state.balances[n.dataset.balance];
    n.textContent = b?.text ?? '';
    n.classList.toggle('low', Boolean(b?.low));
  }
  for (const n of document.querySelectorAll('[data-details]')) {
    const b = state.balances[n.dataset.details];
    n.textContent = !b ? '' : [...b.details.map((d) => (d.resets ? `${d.text}, resets ${day(d.resets)}.` : d.text.replace(/\.?$/, '.'))), b.error ? `The balance couldn't be read. ${b.error}` : `Checked at ${clock(b.at)}.`].join(' ');
  }
  if (chat) showUsage();
}

function setRunning(on) {
  $('stop').hidden = !on;
  $('composer').classList.toggle('running', on);
  $('send').textContent = on ? 'Queue' : 'Send';
  $('send').title = on ? 'Goes in when the current answer is done' : '';
  drawQueue();
  if (on && !now) { const follow = atBottom(); now = el('p', { className: 'now' }); drawNow(); log.append(now); if (follow) log.scrollTop = log.scrollHeight; }
  if (!on) { now?.remove(); now = null; live = null; }
}

/** Messages that wait for the current answer. */
function drawQueue() {
  const waiting = chat?.queue ?? [];
  const follow = atBottom();
  $('queue').hidden = !waiting.length;
  $('queue').replaceChildren(...waiting.length ? [el('p', { textContent: $('stop').hidden ? 'Not sent yet' : 'Waiting for the current answer' }),
    ...waiting.map((q) => el('div', { className: 'queued' },
      el('span', { textContent: [q.text, q.images.length && `(${q.images.length} ${q.images.length === 1 ? 'image' : 'images'})`, q.files?.length && `(${q.files.length} ${q.files.length === 1 ? 'file' : 'files'})`].filter(Boolean).join(' ') }),
      el('button', { type: 'button', className: 'quiet', textContent: 'Send now', title: $('stop').hidden ? '' : 'Cuts the current step short', onclick: attempt(() => call('sendNow', chatId, q.id)) }),
      el('button', { type: 'button', className: 'quiet', title: 'Remove', ariaLabel: `Remove "${q.text.slice(0, 40)}"`, textContent: '×', onclick: attempt(() => call('unqueue', chatId, q.id)) })))] : []);
  if (follow) log.scrollTop = log.scrollHeight;
}

// ---- conversation

const atBottom = () => log.scrollHeight - log.scrollTop - log.clientHeight < 90;
function put(node) { const follow = atBottom(); log.querySelector('.empty')?.remove(); log.insertBefore(node, now); if (follow) log.scrollTop = log.scrollHeight; return node; }

/** The line at the end of a running chat: what happens right now. */
let now = null;
/** Calls of the last answer that have no result yet. */
const pending = new Map();
const fileName = (p) => String(p ?? '').split(/[\\/]/).pop();
const DOING = {
  list_files: () => 'Looking through the files', read_file: (i) => `Reading ${fileName(i.path)}`, search_files: () => 'Searching the files', view_picture: (i) => `Looking at ${fileName(i.path)}`,
  write_file: (i) => `Writing ${fileName(i.path)}`, edit_file: (i) => `Editing ${fileName(i.path)}`, run_command: (i) => i.about?.trim() || 'Running a command',
  read_attachment: (i) => `Reading ${fileName(i.file)}`, save_attachment: (i) => `Saving ${fileName(i.to)}`, read_web_page: () => 'Reading a web page',
  find_mcp_servers: () => 'Looking for MCP servers', list_mcp_servers: () => 'Checking your MCP servers', github_sign_in: () => 'Signing in to GitHub', release_recipe: () => 'Looking up how to release',
  add_mcp_server: (i) => `Adding ${i.name}`, remove_mcp_server: (i) => `Removing ${i.name}`,
};
function drawNow(text) {
  if (!now) return;
  const [next] = pending.values();
  now.textContent = text ?? (log.querySelector('.ask') ? 'Waiting for your OK' : next ? String(DOING[next.name]?.(next.input ?? {}) ?? `Using ${toolLabel(next.name)}`).slice(0, 90) : live?.text ? 'Writing' : 'Thinking');
}

/** Steps between two pieces of text share one line that opens. */
let steps = null;
function step(node) {
  if (!steps) {
    const line = el('summary', { textContent: 'Steps' });
    steps = { line, calls: [], node: el('details', { className: 'steps', open: state.settings.showSteps }, line) };
    put(steps.node);
  }
  const follow = atBottom();
  steps.node.append(node);
  countSteps(steps);
  if (follow) log.scrollTop = log.scrollHeight;
  return steps;
}
function countSteps(s) {
  const files = new Set();
  let ran = 0, read = 0, pages = 0, other = 0, failed = 0, refused = 0;
  for (const { name, input, result } of s.calls) {
    if (!result) continue;
    if (result.denied) refused++;
    else if (result.error) failed++;
    else if (['write_file', 'edit_file', 'save_attachment'].includes(name)) files.add(input.path ?? input.to);
    else if (name === 'run_command') ran++;
    else if (['read_file', 'view_picture', 'read_attachment', 'list_files', 'search_files'].includes(name)) read++;
    else if (name === 'read_web_page') pages++;
    else other++;
  }
  const some = (n, before, one, many = `${one}s`) => n && `${before} ${n} ${n === 1 ? one : many}`;
  const text = [some(files.size, 'changed', 'file'), some(ran, 'ran', 'command'), read && 'looked at files', some(pages, 'read', 'web page'), some(other, 'used', 'other tool'), failed && `${failed} failed`, refused && `${refused} not allowed`].filter(Boolean).join(', ');
  s.line.textContent = text ? text[0].toUpperCase() + text.slice(1) : s.calls.length ? 'Working on it' : 'Reasoning';
}

/** A picture from this chat, loaded once it is needed. */
function picture(i) {
  const img = el('img', { alt: i.name });
  call('image', chatId, i.id).then((src) => { const follow = atBottom(); img.onload = () => { if (follow) log.scrollTop = log.scrollHeight; }; img.src = src; }, () => img.replaceWith(el('em', { textContent: `${i.name} is missing` })));
  return img;
}

function reasoning(text) {
  return el('details', { className: 'reasoning' }, el('summary', { textContent: 'Reasoning' }), el('div', { textContent: text }));
}

function addMessage(m) {
  if (m.role === 'user') {
    steps = null;
    shownWho = '';
    const box = put(el('div', { className: 'msg you' }, m.images && el('div', { className: 'pics' }, ...m.images.map(picture)), m.files && el('div', { className: 'pics' }, ...m.files.map(fileCard)), m.text && el('span', { textContent: m.text })));
    box.setAttribute('aria-label', 'You');
  }
  else if (m.role === 'assistant') {
    const who = [m.model, m.servedBy && `answered by ${m.servedBy}`, m.stopped && 'stopped early'].filter(Boolean).join(', ');
    if (who !== shownWho) { steps = null; put(el('p', { className: 'who', textContent: who })); shownWho = who; }
    if (m.thinking) step(reasoning(m.thinking));
    if (m.text) { steps = null; put(el('div', { className: 'msg' }, markdown(m.text))); }
    pending.clear();
    for (const c of m.calls ?? []) addCall(c);
    drawNow();
  } else for (const r of m.results) showResult(r);
}

const LABEL = {
  list_files: (i) => ['Looked in', i.path], read_file: (i) => ['Read', i.path], search_files: (i) => ['Searched for', i.text],
  write_file: (i) => ['Write', i.path], edit_file: (i) => ['Edit', i.path], run_command: (i) => ['Run', i.command],
  view_picture: (i) => ['Looked at', i.path],
  release_recipe: () => ['Looked up how to release', ''],
  read_attachment: (i) => ['Read attachment', i.file], save_attachment: (i) => ['Save attachment', `${i.file} to ${i.to}`],
  read_web_page: (i) => ['Read page', i.url],
  find_mcp_servers: (i) => ['Looked for MCP servers', i.query], list_mcp_servers: () => ['Checked your MCP servers', ''],
  github_sign_in: () => ['Sign in to GitHub', ''],
  add_mcp_server: (i) => ['Add MCP server', i.name], remove_mcp_server: (i) => ['Remove MCP server', i.name],
};
/** Tools of MCP servers are called server__tool. */
const toolLabel = (name) => name.replace('__', ': ').replaceAll('_', ' ');
function addCall(c) {
  const [verb, what] = LABEL[c.name]?.(c.input) ?? [toolLabel(c.name), JSON.stringify(c.input)];
  const card = el('div', { className: 'call' }, el('div', { className: 'call-head' }, el('span', { textContent: verb }), el('code', { textContent: String(what ?? '').slice(0, 400) }), el('em', { textContent: '' })));
  cards.set(c.id, card);
  pending.set(c.id, c);
  const entry = { name: c.name, input: c.input ?? {} };
  card.group = step(card);
  card.group.calls.push(entry);
  card.entry = entry;
  countSteps(card.group);
  return card;
}

/** A question can't stay folded away: its card stands on its own until it is answered. */
function lift(card) {
  if (card.place) return;
  card.place = document.createComment('');
  card.replaceWith(card.place);
  put(card);
}
function unlift(card) {
  card?.querySelector('.ask')?.remove();
  if (!card?.place) return;
  card.place.replaceWith(card);
  card.place = null;
}

/** Under a finished job that changed files: puts them all back, and can take that back too. */
function jobLine(save) {
  const text = el('span', {});
  const button = el('button', { type: 'button', className: 'quiet undo' });
  const line = el('div', { className: 'job' }, text, button);
  line.dataset.save = save.id;
  line.draw = (undone) => {
    save.undone = undone;
    text.textContent = undone ? 'This job was undone' : save.files ? `This job changed ${save.files} ${save.files === 1 ? 'file' : 'files'}` : 'This job was cut short';
    button.textContent = undone ? 'Bring it back' : 'Undo job';
  };
  button.onclick = attempt(async () => {
    const into = chatId;
    const back = Boolean(save.undone);
    if (!back && save.shared && !confirm('Another chat worked in this folder at the same time. Undoing this job can also undo its changes. Undo anyway?')) return;
    button.disabled = true;
    try {
      let r = await call('undoJob', into, save.id, { back });
      if (r.newer) {
        const some = r.newer.slice(0, 5).join('\n') + (r.newer.length > 5 ? `\nand ${r.newer.length - 5} more` : '');
        if (!confirm(`Changed again since then:\n\n${some}\n\nReplace anyway? ${back ? 'The newer changes are lost.' : 'You can still press "Bring it back" afterwards.'}`)) return;
        r = await call('undoJob', into, save.id, { back, force: true });
      }
      const left = r.left?.length ? ` Not touched, because the app has no copy: ${r.left.slice(0, 3).join(', ')}${r.left.length > 3 ? ` and ${r.left.length - 3} more` : ''}.` : '';
      toast(`${r.files ? `${back ? 'Brought back' : 'Put back'} ${r.files} ${r.files === 1 ? 'file' : 'files'}.` : 'The files were already that way.'}${left}`);
    } finally { button.disabled = false; }
  });
  line.draw(Boolean(save.undone));
  steps = null;
  shownWho = '';
  put(line);
}

function changes(d) {
  const line = (sign, t) => el('div', { className: sign === '+' ? 'add' : 'del', textContent: `${sign} ${t}` });
  return el('div', { className: 'diff' }, el('p', { textContent: d.isNew ? 'New file' : `From line ${d.line}` }),
    el('pre', {}, ...d.removed.map((t) => line('-', t)), ...d.added.map((t) => line('+', t))), d.more ? el('p', { textContent: `${d.more} more lines not shown` }) : null);
}

function showResult(r) {
  const card = cards.get(r.id);
  if (!card) return;
  const follow = atBottom();
  unlift(card);
  pending.delete(r.id);
  card.entry.result = r;
  countSteps(card.group);
  drawNow();
  card.querySelectorAll('.out, .diff, .undo').forEach((n) => n.remove());
  card.classList.toggle('bad', Boolean(r.error));
  const status = card.querySelector('em');
  status.textContent = r.denied ? 'Not allowed' : r.error ? 'Failed' : r.undone ? 'Undone' : 'Done';
  if (r.change) {
    card.append(el('details', { className: 'out' }, el('summary', { textContent: 'Show change' }), changes(r.change)));
    if (r.undo && !r.undone) {
      const b = el('button', { className: 'quiet undo', textContent: 'Undo' });
      b.onclick = attempt(async () => { await call('undo', chatId, r.undo); b.remove(); status.textContent = 'Undone'; });
      card.querySelector('.call-head').append(b);
    }
  } else if (r.images) {
    // Fetched when it is opened, which spares a phone.
    const box = el('details', { className: 'out' }, el('summary', { textContent: r.images.length === 1 ? 'Show picture' : 'Show pictures' }));
    box.addEventListener('toggle', () => box.append(el('div', { className: 'pics' }, ...r.images.map(picture))), { once: true });
    card.append(box);
    if (!card.entry.name.startsWith('view_')) card.append(el('details', { className: 'out' }, el('summary', { textContent: 'Show result' }), el('pre', { textContent: r.output })));
  } else if (r.output) card.append(el('details', { className: 'out' }, el('summary', { textContent: 'Show result' }), el('pre', { textContent: r.output })));
  if (follow) log.scrollTop = log.scrollHeight;
}

/** Asks before a model adds an MCP server: what runs, how well known it is, and boxes for its keys. */
function showInstall(e) {
  const { name, what, web, settings, keys, facts } = e.install;
  const card = cards.get(e.call.id) ?? addCall(e.call);
  card.querySelector('.ask')?.remove();
  const boxes = keys.map((k) => el('input', { type: 'password', autocomplete: 'off', spellcheck: false, name: k, ariaLabel: k }));
  const away = state.remote && keys.length > 0;
  const form = el('form', { className: 'ask', onsubmit: attempt(async (ev) => {
    ev.preventDefault();
    await call('approve', e.id, true, false, Object.fromEntries(boxes.map((b) => [b.name, b.value])));
    drawNow(web ? 'Connecting. If a sign-in page opens in your browser, finish it there.' : 'Installing. This can take a few minutes.');
  }) },
    el('p', { textContent: `Add ${name} to this app? It can be used in all your chats, and removed under Settings, Tools.` }),
    el('pre', { textContent: [what, ...Object.entries(settings).map(([k, v]) => `${k}=${v}`)].join('\n') }),
    facts && el('p', { className: 'status', textContent: facts }),
    el('p', { className: 'warn', textContent: web ? `What the model sends it goes to ${new URL(what).host}.` : 'It runs as a program with full access to this computer. Only allow it if you trust it.' }),
    ...(away ? [el('p', { textContent: 'It needs a key, so answer this on your computer.' })] : boxes.map((b) => el('label', { className: 'key' }, b.name, b))),
    keys.length > 0 && !away && el('p', { className: 'status', textContent: `Keys are locked with ${lockName()}. The model never sees them.` }),
    el('div', { className: 'row' }, !away && el('button', { className: 'primary', textContent: 'Allow' }), el('button', { type: 'button', className: 'quiet', textContent: 'Don\'t allow', onclick: attempt(() => call('approve', e.id, false)) })));
  card.append(form);
  lift(card);
  drawNow();
  card.scrollIntoView({ block: 'nearest' });
}

function showAsk(e) {
  if (e.install) return showInstall(e);
  const card = cards.get(e.call.id) ?? addCall(e.call);
  card.querySelector('.ask')?.remove();
  const answer = (yes, always) => attempt(() => call('approve', e.id, yes, always));
  const command = e.call.name === 'run_command';
  const input = command ? e.call.input.command : e.call.name in LABEL ? null : JSON.stringify(e.call.input, null, 2);
  card.append(el('div', { className: 'ask' },
    e.warning && el('p', { className: 'warn', textContent: e.warning }),
    e.change && changes(e.change),
    input && el('pre', { textContent: input }),
    el('p', { textContent: e.change ? 'Make this change?' : command ? 'Run this command? Commands can reach beyond the project folder.' : e.server ? `Let ${e.server} do this?` : e.call.name === 'save_attachment' ? 'Put this in your project folder?' : e.call.name === 'read_web_page' ? 'Open this web page?' : e.call.name === 'github_sign_in' ? 'Sign in to GitHub? The browser opens on your computer, and models can then use your repositories in chats with a folder.' : e.call.name === 'remove_mcp_server' ? 'Remove this server and its saved keys from the app?' : e.kind === 'command' ? 'Run this plugin tool?' : 'Allow this?' }),
    el('div', { className: 'row' }, el('button', { className: 'primary', textContent: 'Allow', onclick: answer(true) }), e.always && !state.remote && el('button', { className: 'quiet', textContent: 'Always allow', title: 'Stop asking for this tool, in every chat', onclick: answer(true, true) }), el('button', { className: 'quiet', textContent: 'Don\'t allow', onclick: answer(false) }))));
  lift(card);
  drawNow();
  card.scrollIntoView({ block: 'nearest' });
}

function liveNode() {
  if (!live) {
    const body = el('div', { className: 'body' });
    live = { text: '', thinking: '', body, queued: false };
    live.node = put(el('div', { className: 'msg' }, body));
  }
  return live;
}
function paint() {
  const l = live;
  if (!l || l.queued) return;
  l.queued = true;
  requestAnimationFrame(() => {
    l.queued = false;
    const follow = atBottom();
    const open = l.body.querySelector('details')?.open;
    l.body.replaceChildren(...[state.settings.showSteps && l.thinking && reasoning(l.thinking), l.text && markdown(l.text)].filter(Boolean));
    if (open && l.body.querySelector('details')) l.body.querySelector('details').open = true;
    drawNow();
    if (follow) log.scrollTop = log.scrollHeight;
  });
}

window.harness.onEvent((e) => {
  if (e.type === 'phone') { if (e.error) toast(e.error); if ($('settings').open) drawPhone(); return; }
  if (e.type === 'renamed') { if (e.chat === chatId && chat) { chat.title = e.title; $('title').textContent = e.title; } attempt(refresh)(); return; }
  if (e.type === 'releases') { if (chat && chat.releases?.repo?.toLowerCase() === e.repo.toLowerCase()) { chat.releases = { repo: chat.releases.repo, on: e.on }; drawReleases(); } return; }
  if (e.type === 'balance') { attempt(async () => { await refresh(); drawBalances(); })(); return; }
  if (e.type === 'lowBalance') { toast(`${e.name} is running low: ${e.text}.`); return; }
  if (e.type === 'settings') { attempt(async () => { if (!state.remote && $('settings').open && tab === 'rules' && typedRules === null) await openSettings('rules'); else await refresh(); })(); return; }
  if (e.type === 'update') { attempt(drawUpdates)(); return; }
  if (e.type === 'github') { attempt(refresh)(); if ($('settings').open && !state.remote) attempt(drawGitHub)(); return; }
  if (e.type === 'mcp') { if (e.error) toast(e.error); if ($('settings').open) attempt(drawServers)(); return; }
  // The phone was asleep or out of reach, so show what happened meanwhile.
  if (e.type === 'back') { attempt(async () => {
    // After an update, the page itself is new too.
    if (state.remote && (await call('update')).current !== running) return location.reload();
    await (chatId ? openChat(chatId) : refresh());
  })(); return; }
  if (e.type === 'done' || (e.type === 'message' && !state.chats.some((c) => c.id === e.chat))) refresh();
  if (e.chat !== chatId) return;
  if (e.type === 'saved') jobLine(e.save);
  else if (e.type === 'undone') log.querySelector(`[data-save="${e.id}"]`)?.draw(e.undone);
  else if (e.type === 'queue') { chat.queue = e.queue; drawQueue(); }
  else if (e.type === 'usage') { chat.usage = e.usage; showUsage(); }
  else if (e.type === 'thinking') { if ($('stop').hidden) setRunning(true); pending.clear(); drawNow(); }
  else if (e.type === 'text') { liveNode().text += e.text; paint(); }
  else if (e.type === 'reasoning') { liveNode().thinking += e.text; paint(); }
  else if (e.type === 'message') {
    if (e.message.role === 'assistant') { live?.node.remove(); live = null; }
    addMessage(e.message);
  } else if (e.type === 'ask') showAsk(e);
  else if (e.type === 'answered') { const c = cards.get(e.call); unlift(c); if (e.yes && c) c.querySelector('em').textContent = 'Running'; drawNow(); }
  else if (e.type === 'result') showResult(e.result);
  else if (e.type === 'note' || e.type === 'error') { if (e.type === 'error') { live?.node.remove(); live = null; } steps = null; put(el('p', { className: e.type, textContent: e.text })); }
  else if (e.type === 'done') { live?.node.remove(); setRunning(false); costLine(e.cost); call('chat', chatId).then((c) => { chat = c; $('title').textContent = c.title; showUsage(); }); }
});

// ---- composer

$('composer').onsubmit = attempt(async (e) => {
  e.preventDefault();
  const text = $('input').value;
  if (!text.trim() && !pics.length) return;
  if (!state.settings.model) return openModels();
  if (pics.some((p) => !p.url && !p.id)) return toast('A file is still being added. Try again in a moment.');
  if (pics.some((p) => p.url) && !await canSee()) return;
  const waits = !$('stop').hidden;
  await call(waits ? 'queue' : 'send', chatId, text, { model: state.settings.model, mode: $('mode').value, effort: $('effort').value, images: pics.filter((p) => p.url).map(({ name, url }) => ({ name, data: url.split(',')[1] })), files: pics.filter((p) => p.id).map((p) => p.id) });
  $('input').value = '';
  pics = [];
  drawPics();
  if (waits) return;
  log.scrollTop = log.scrollHeight;
  setRunning(true);
  await refresh();
  $('title').textContent = state.chats.find((c) => c.id === chatId)?.title ?? '';
});
$('input').onkeydown = (e) => { if (e.key === 'Enter' && state.settings.enterSends && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('composer').requestSubmit(); } };
$('stop').onclick = attempt(() => call('stop', chatId));
$('mode').onchange = attempt(async () => {
  const mode = $('mode').value;
  if (mode === 'full' && !confirm('Full access lets the model change files and run any command on this computer without asking you. Turn it on?')) { $('mode').value = state.settings.mode; return; }
  await call('set', { mode });
  state.settings.mode = mode;
  if (chatId) await call('setMode', chatId, mode);
});
$('effort').onchange = attempt(() => call('set', { effort: $('effort').value }));
$('menu').onclick = () => $('menu').setAttribute('aria-expanded', String(document.body.classList.toggle('menu')));
$('log').addEventListener('click', () => { document.body.classList.remove('menu'); $('menu').setAttribute('aria-expanded', 'false'); });
/** A new folder, or one used before. Only the computer can browse its own disk. */
async function pickFolder() {
  await refresh();
  const known = [...new Set(state.chats.map((c) => c.folder).filter(Boolean))];
  $('folder-name').value = '';
  $('browse').hidden = Boolean(state.remote);
  $('folder-list').replaceChildren(...known.map((f) => el('button', { className: 'pick', onclick: attempt(async () => { $('folders').close(); await newChat(f); }) }, el('span', { textContent: folderName(f) }), el('small', { textContent: f }))));
  $('folders').showModal();
}
$('make-folder').onsubmit = attempt(async (e) => {
  e.preventDefault();
  const id = await call('createFolder', $('folder-name').value);
  $('folders').close();
  await openChat(id);
  $('input').focus();
});
$('browse').onclick = attempt(async () => { const f = await call('pickFolder'); if (f) { $('folders').close(); await newChat(f); } });
$('new-folder').onclick = attempt(pickFolder);
$('new-plain').onclick = attempt(() => newChat(null));

// ---- images

const weigh = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1000))} KB`);
const fileCard = (f) => el('span', { className: 'file', title: f.name }, el('span', { textContent: f.name }), el('small', { textContent: !f.id ? 'Adding' : f.count === undefined ? weigh(f.size) : `${f.count} ${f.count === 1 ? 'file' : 'files'}` }));
function drawPics() {
  fitInput();
  $('pics').hidden = !pics.length;
  $('pics').replaceChildren(...pics.map((p) => el('li', {}, p.url ? el('img', { src: p.url, alt: p.name }) : fileCard(p), el('button', { type: 'button', title: 'Remove', ariaLabel: `Remove ${p.name}`, textContent: '×', onclick: () => { p.gone = true; pics = pics.filter((x) => x !== p); drawPics(); if (p.id) call('dropFile', p.id).catch(() => {}); } }))));
}

/** Shrinks a picture to a size every service takes. */
async function shrink(file) {
  const bitmap = await createImageBitmap(file).catch(() => { throw new Error(`${file.name} can't be opened as a picture.`); });
  const scale = Math.min(1, 1568 / Math.max(bitmap.width, bitmap.height));
  const canvas = el('canvas', { width: Math.max(1, Math.round(bitmap.width * scale)), height: Math.max(1, Math.round(bitmap.height * scale)) });
  const g = canvas.getContext('2d');
  g.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  let url = canvas.toDataURL('image/png');
  if (url.length > 1.5e6) {
    // JPEG has no see-through parts, so they become white and not black.
    g.globalCompositeOperation = 'destination-over';
    g.fillStyle = '#fff';
    g.fillRect(0, 0, canvas.width, canvas.height);
    url = canvas.toDataURL('image/jpeg', 0.88);
  }
  return { name: file.name || 'image', url };
}

const base64 = (file) => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(r.result.slice(r.result.indexOf(',') + 1));
  // A dropped folder ends up here too.
  r.onerror = () => reject(new Error(`${file.name} can't be read. To work on a whole folder, start a chat in it, or zip it first.`));
  r.readAsDataURL(file);
});

/** Pictures are shrunk here and shown to the model. Everything else goes to the app, which opens zips and documents. */
async function attach(files) {
  const list = [...files];
  const count = (yes) => pics.filter((p) => Boolean(p.url) === yes).length;
  if (count(false) + list.length > 20) return toast('Attach up to 20 files at a time. To send more, zip them first.');
  const into = chatId;
  const here = () => (into === chatId ? pics : drafts.get(into)?.pics ?? []);
  const keep = (next) => { if (into === chatId) { pics = next; drawPics(); } else if (drafts.has(into)) drafts.get(into).pics = next; };
  let see = false;
  let hidden = 0;
  await Promise.all(list.map(async (file) => {
    const picture = file.type.startsWith('image/') && file.type !== 'image/svg+xml' && await shrink(file).catch(() => null);
    if (picture && here().filter((p) => p.url).length < 10) { see = true; return keep([...here(), picture]); }
    const card = { name: file.name || 'file', size: file.size };
    keep([...here(), card]);
    try {
      if (file.size > 40e6) throw new Error(`${file.name} is too large. The most is 40 MB.`);
      const added = await call('addFile', card.name, await base64(file));
      if (card.gone) return await call('dropFile', added.id);
      Object.assign(card, added);
      hidden += added.pictures;
      keep(here());
    } catch (err) { keep(here().filter((p) => p !== card)); toast(err.message); }
  }));
  if (into !== chatId || !state.settings.model) return;
  if (see) return canSee();
  const { provider, id } = state.settings.model;
  if (hidden && !(await call('models', provider)).find((x) => x.id === id)?.images) toast(`${id} is set to text only, so it can't see the ${hidden === 1 ? 'picture' : `${hidden} pictures`} in there. If it can see images, press the gear beside it in the model list and turn on Image.`);
}

/** Checks that the picked model takes images, and opens its settings when it doesn't. */
async function canSee() {
  const { provider, id } = state.settings.model;
  const m = (await call('models', provider)).find((x) => x.id === id);
  if (!m || m.images) return true;
  await openModels({ provider, model: m, why: `${m.name} is set to text only. If it can see images, turn on Image and save. If not, pick another model.` });
  return false;
}

$('attach').onclick = () => $('files').click();
$('files').onchange = attempt(async () => { const files = [...$('files').files]; $('files').value = ''; await attach(files); });
$('input').onpaste = attempt(async (e) => { if (e.clipboardData.files.length) { e.preventDefault(); await attach(e.clipboardData.files); } });
document.addEventListener('dragover', (e) => e.preventDefault());
document.addEventListener('drop', attempt(async (e) => { e.preventDefault(); if (!$('composer').hidden && !document.querySelector('dialog[open]') && e.dataTransfer.files.length) await attach(e.dataTransfer.files); }));

// ---- models

const usable = (p) => p.hasKey || !p.needsKey;
let lists = new Map();
let editing = null;

/** Reads 8192, 128K or 1M. Empty means "whatever the service says". */
function count(text) {
  const t = text.trim();
  if (!t) return null;
  const [, n, unit] = /^(\d+(?:\.\d+)?)\s*([km]?)$/i.exec(t.replace(/,/g, '')) ?? [];
  const value = Math.round(n * { '': 1, k: 1000, m: 1e6 }[(unit ?? '').toLowerCase()]);
  if (!(value > 0)) throw new Error('Use a whole number, like 8192, 128K or 1M.');
  return value;
}

/** One model's settings: context window, longest answer, and whether it takes images as well as text. */
function modelForm(p, m, why) {
  const number = (k) => el('input', { inputMode: 'numeric', value: m.own[k] ?? '', placeholder: m.found[k] ? `${m.found[k]}` : 'Uses the service\'s default' });
  const context = number('context');
  const longest = number('maxOutput');
  const image = el('input', { type: 'checkbox', checked: m.images });
  const tools = el('input', { type: 'checkbox', checked: m.tools });
  const done = async () => { editing = null; lists.set(p.id, await call('models', p.id)); drawModels(); };
  const form = el('form', { className: 'model-form' },
    why && el('p', { className: 'warn', textContent: why }),
    el('label', {}, 'Context window', context),
    el('label', {}, 'Max output tokens', longest),
    el('fieldset', {}, el('legend', { textContent: 'Input types' }),
      el('label', {}, el('input', { type: 'checkbox', checked: true, disabled: true }), 'Text'),
      el('label', {}, image, 'Image')),
    el('label', { className: 'choice' }, tools, 'Tools: files, commands and MCP servers'),
    el('div', { className: 'row' }, el('button', { className: 'primary', textContent: 'Save' }),
      el('button', { type: 'button', className: 'quiet', textContent: 'Cancel', onclick: () => { editing = null; drawModels(); } }),
      el('button', { type: 'button', className: 'quiet', textContent: m.added ? 'Remove model' : 'Reset', onclick: attempt(async () => { await call('setModel', p.id, m.id, null); await done(); }) })));
  form.onsubmit = attempt(async (e) => {
    e.preventDefault();
    await call('setModel', p.id, m.id, { context: count(context.value), maxOutput: count(longest.value), ...((image.checked !== m.images) && { images: image.checked }), ...((tools.checked !== m.tools) && { tools: tools.checked }) });
    if (why) $('models').close();
    await done();
  });
  return form;
}

async function openModels(edit) {
  $('find').value = edit?.model ? edit.model.id : '';
  lists = new Map();
  editing = edit?.model ? { provider: edit.provider, id: edit.model.id, node: modelForm(state.providers.find((p) => p.id === edit.provider), edit.model, edit.why) } : null;
  $('models').showModal();
  drawModels();
  await Promise.all(state.providers.filter((p) => usable(p) || p.id === 'claude').map(async (p) => {
    try { lists.set(p.id, await call('models', p.id)); } catch (err) { lists.set(p.id, err); }
    drawModels();
  }));
}
function drawModels() {
  const want = $('find').value.toLowerCase();
  $('model-list').replaceChildren(...state.providers.filter((p) => usable(p) || Array.isArray(lists.get(p.id))).map((p) => {
    const list = lists.get(p.id);
    const box = el('section', {}, el('div', { className: 'service-head' }, el('h3', { textContent: p.name }), balanceOf(p.id)));
    if (!list) box.append(el('p', { textContent: 'Looking for models' }));
    else if (list instanceof Error) box.append(el('p', { textContent: list.message }));
    else {
      const on = list.filter((m) => m.on || (editing?.provider === p.id && editing.id === m.id));
      if (list.length && !on.length) return null;
      const found = on.filter((m) => `${m.name} ${m.id}`.toLowerCase().includes(want));
      if (!found.length) box.append(el('p', { textContent: want ? 'No match' : p.id === 'ollama' ? 'No models yet. Get one with "ollama pull" first.' : 'No models found' }));
      for (const m of found.slice(0, 300)) {
        const about = [m.context && `${short(m.context)} context`, m.images && 'sees images', !m.tools && 'no tools'].filter(Boolean).join(', ');
        const open = editing?.provider === p.id && editing.id === m.id;
        const pick = el('button', { className: 'pick', onclick: attempt(async () => { await call('set', { model: { provider: p.id, id: m.id } }); $('models').close(); await refresh(); if (chat) showUsage(); checkBalance(); $('input').focus(); }) },
          el('span', { textContent: m.name }), el('small', { textContent: about }));
        box.append(el('div', { className: 'model' }, pick, p.type !== 'anthropic' && el('button', { className: 'gear', title: 'Model settings', ariaLabel: `Settings for ${m.name}`, ariaExpanded: String(open), textContent: '⚙', onclick: () => { editing = open ? null : { provider: p.id, id: m.id, node: modelForm(p, m) }; drawModels(); } })));
        if (open) box.append(editing.node);
      }
    }
    if (list && p.type !== 'anthropic' && !want) {
      const id = el('input', { placeholder: 'Model ID', ariaLabel: `Add a ${p.name} model by ID`, spellcheck: false });
      box.append(el('details', { className: 'add-model' }, el('summary', { textContent: 'Add a model that isn\'t listed' }),
        el('form', { className: 'row', onsubmit: attempt(async (e) => { e.preventDefault(); await call('setModel', p.id, id.value, { added: true }); lists.set(p.id, await call('models', p.id)); drawModels(); }) }, id, el('button', { className: 'quiet', textContent: 'Add' }))));
    }
    return box;
  }).filter(Boolean));
  drawBalances();
  if (!$('model-list').childElementCount) $('model-list').append(el('p', { textContent: 'Every model is turned off.' }));
}
$('find').oninput = drawModels;
$('model').onclick = attempt(() => openModels());
$('choose').onclick = attempt(async () => { $('models').close(); await openSettings('models'); });

// ---- settings

const when = (t) => new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
let pairing = null;

/** Everything about using the app from a phone, redrawn as the link to Cloudflare makes progress. */
async function drawPhone() {
  const box = document.getElementById('phone');
  if (!box) return;
  const typed = box.querySelector('#phone-address')?.value;
  const p = await call('phone');
  if (p.status !== 'on' || p.devices.length > pairing?.count) pairing = null;
  const button = (textContent, onclick, className = 'quiet') => el('button', { type: 'button', className, textContent, onclick: attempt(onclick) });
  const say = (textContent, className = 'status') => el('p', { className, textContent });
  const parts = [el('h3', { textContent: 'Use it from your phone' })];
  if (p.status === 'linking') {
    parts.push(say(p.loginUrl ? 'Your browser should have opened. Sign in to Cloudflare, pick your domain and choose Authorize. The rest happens by itself.' : 'Setting things up with Cloudflare'));
    if (p.loginUrl) parts.push(el('p', {}, el('a', { href: p.loginUrl, textContent: 'Open the Cloudflare page again' })));
    parts.push(button('Cancel', () => call('phoneCancel')));
  } else if (!p.linked) {
    const address = el('input', { id: 'phone-address', value: typed ?? 'harness', ariaLabel: 'Address on your domain', spellcheck: false });
    parts.push(say('Link your Cloudflare account and get your own web address for this app. You need a domain on Cloudflare; the free plan is enough.'));
    if (p.error) parts.push(say(p.error, 'warn'));
    parts.push(el('form', { className: 'row', onsubmit: attempt(async (e) => { e.preventDefault(); await call('phoneLink', address.value); }) }, address, el('span', { textContent: '.your-domain' }), el('button', { className: 'primary', textContent: 'Link Cloudflare' })));
  } else {
    parts.push(el('p', {}, el('a', { href: p.url, textContent: p.url.slice(8) })),
      say({ on: 'Connected', connecting: 'Connecting', off: 'Turned off', error: p.error }[p.status], p.status === 'error' ? 'warn' : 'status'));
    if (pairing) {
      parts.push(el('div', { className: 'pair' }, el('img', { src: pairing.qr, alt: 'Code to scan with your phone' }),
        el('div', {}, el('p', { textContent: 'Scan this with your phone\'s camera. It works once, for 10 minutes. Anyone who opens it can use this app, so don\'t share it.' }),
          el('div', { className: 'row' }, button('Copy link', async () => { await navigator.clipboard.writeText(pairing.link); toast('Copied'); }), button('Hide', () => { pairing = null; return drawPhone(); })))));
    }
    const buttons = el('div', { className: 'row' });
    if (p.status === 'on' && !pairing) buttons.append(button('Add a phone', async () => { pairing = { ...await call('phonePair'), count: p.devices.length }; await drawPhone(); }, 'primary'));
    buttons.append(button(p.on ? 'Turn off' : 'Turn on', () => call('phoneOn', !p.on)), button('Unlink Cloudflare', async () => {
      if (!confirm('Unlink Cloudflare? The address stops working and every phone is removed.')) return;
      const left = await call('phoneUnlink');
      if (left) toast(left);
    }));
    parts.push(buttons);
    if (p.devices.length) parts.push(el('p', { textContent: 'To hear it when a job is done or needs your OK, open Settings, Notifications on the phone and turn them on there.' }));
    for (const d of p.devices) parts.push(el('div', { className: 'row device' }, el('span', { textContent: `${d.name}, added ${when(d.added)}, last used ${when(d.seen)}` }), button('Remove', () => call('phoneRemove', d.id))),
      d.ready && el('label', { className: 'choice' }, el('input', { type: 'checkbox', checked: d.notify, onchange: attempt((e) => call('phoneNotify', d.id, e.target.checked)) }), `Send notifications to this ${d.name}`));
    const choice = (key, text) => el('label', { className: 'choice' }, el('input', { type: 'checkbox', checked: p[key], onchange: attempt((e) => call('phoneOptions', { [key]: e.target.checked })) }), text);
    parts.push(choice('autostart', state.system === 'win32' ? 'Start with Windows, so it is always there' : 'Start when you sign in, so it is always there'), choice('awake', 'Keep this computer awake while phone access is on'),
      say(`Closing the window leaves the app running${state.system === 'win32' ? ' by the clock' : '. Open it again to get the window back'}. Your phone can't reach a computer that is asleep, off or signed out, and closing a laptop's lid usually puts it to sleep.`));
  }
  box.replaceChildren(...parts.filter(Boolean));
}

// ---- choosing which models are listed

const switches = new Map();
/** Every service's models with a switch each, so long lists can be cut down to the ones in use. */
async function drawChoices() {
  const box = document.getElementById('choices');
  if (!box) return;
  const find = el('input', { type: 'search', placeholder: 'Search all models', ariaLabel: 'Search all models' });
  const groups = el('div', {});
  box.replaceChildren(el('p', { textContent: 'Models you turn off no longer show in the model list. To switch the model you are using, press its name below the message box.' }), find, groups);
  const draw = () => {
    const want = find.value.toLowerCase();
    const open = new Set([...groups.querySelectorAll('details[open]')].map((d) => d.dataset.id));
    groups.replaceChildren(...state.providers.filter((p) => usable(p) || Array.isArray(switches.get(p.id))).map((p) => {
      const list = switches.get(p.id);
      if (!Array.isArray(list)) return el('section', {}, el('h3', { textContent: p.name }), el('p', { textContent: list ? list.message : 'Looking for models' }));
      const flip = async (id, on) => { await call('showModel', p.id, id, on); switches.set(p.id, await call('models', p.id)); await refresh(); };
      const count = el('small', {});
      const tally = () => { count.textContent = `${switches.get(p.id).filter((m) => m.on).length} of ${list.length} on`; };
      tally();
      const found = list.filter((m) => `${m.name} ${m.id}`.toLowerCase().includes(want));
      const details = el('details', { className: 'group', open: open.has(p.id) || Boolean(want && found.length) }, el('summary', {}, el('b', { textContent: p.name }), count),
        el('div', { className: 'row' }, ...[['Turn all on', true], ['Turn all off', false]].map(([textContent, on]) => el('button', { type: 'button', className: 'quiet', textContent, ariaLabel: `${textContent}: ${p.name}`, onclick: attempt(async () => { await flip(null, on); draw(); }) }))),
        ...found.map((m) => {
          const sw = el('input', { type: 'checkbox', checked: m.on });
          sw.onchange = attempt(async () => { try { await flip(m.id, sw.checked); } finally { sw.checked = switches.get(p.id).find((x) => x.id === m.id)?.on ?? sw.checked; tally(); } });
          return el('label', { className: 'choice' }, sw, el('span', { textContent: m.name }));
        }));
      details.dataset.id = p.id;
      return details;
    }));
    if (!groups.childElementCount) groups.append(el('p', { textContent: 'Connect a service first.' }));
  };
  find.oninput = draw;
  draw();
  await Promise.all(state.providers.filter((p) => usable(p) || p.id === 'claude').map(async (p) => {
    try { switches.set(p.id, await call('models', p.id)); } catch (err) { switches.set(p.id, err); }
    draw();
  }));
}

// ---- tools and MCP servers

const STATUS = { on: 'Connected', starting: 'Starting. The first time can take a few minutes.', node: 'Getting Node.js, about 35 MB. This happens once.', signin: 'Needs you to sign in', off: 'Turned off' };
async function drawServers() {
  const box = document.getElementById('servers');
  if (!box) return;
  state = await call('state');
  const open = new Set([...box.querySelectorAll('details[open]')].map((d) => d.dataset.id));
  const button = (textContent, name, onclick) => el('button', { type: 'button', className: 'quiet', textContent, ariaLabel: `${textContent}: ${name}`, onclick: attempt(onclick) });
  if (state.remote) {
    const says = { on: (s) => `Connected, ${s.tools} ${s.tools === 1 ? 'tool' : 'tools'} on`, error: () => 'Not working. See Settings, Tools on your computer.', signin: () => 'Needs you to sign in at your computer' };
    box.replaceChildren(...state.mcp.map((s) => el('div', { className: 'server' }, el('div', { className: 'server-head' }, el('b', { textContent: s.name }), el('span', { className: `dot ${s.status}`, textContent: says[s.status]?.(s) ?? STATUS[s.status] })),
      el('div', { className: 'row' }, button(s.on ? 'Turn off' : 'Turn on', s.name, async () => { await call('mcpOn', s.id, !s.on); await drawServers(); })))));
    return;
  }
  box.replaceChildren(...state.mcp.map((s) => {
    const row = el('div', { className: 'row' });
    if (s.status === 'signin') row.append(el('button', { type: 'button', className: 'primary', textContent: 'Sign in', onclick: attempt(async () => { await call('mcpSignIn', s.id); toast('Your browser should have opened. Sign in there, then come back.'); }) }));
    if (s.status === 'error') row.append(button('Try again', s.name, () => call('mcpRetry', s.id)));
    row.append(button(s.on ? 'Turn off' : 'Turn on', s.name, () => call('mcpOn', s.id, !s.on)), button('Remove', s.name, async () => { if (confirm(`Remove ${s.name}? Its saved keys and sign-in are deleted too.`)) await call('mcpRemove', s.id); }));
    const tools = el('details', { className: 'group', open: open.has(s.id) }, el('summary', {}, el('b', { textContent: 'Tools' }), el('small', { textContent: `${s.tools.filter((t) => t.on).length} of ${s.tools.length} on` })),
      ...s.tools.map((t) => el('label', { className: 'choice' }, el('input', { type: 'checkbox', checked: t.on, onchange: attempt((e) => call('mcpTool', s.id, t.name, e.target.checked)) }), el('span', {}, el('b', { textContent: t.name }), el('small', { textContent: t.description })))));
    tools.dataset.id = s.id;
    return el('div', { className: 'server' }, el('div', { className: 'server-head' }, el('b', { textContent: s.name }), el('span', { className: `dot ${s.status}`, textContent: s.status === 'error' ? 'Not working' : STATUS[s.status] })),
      el('code', { textContent: s.what }), s.error && el('p', { className: 'warn', textContent: s.error }), s.tools.length ? tools : null, row);
  }));
}
function toolsPage(redo) {
  const text = el('textarea', { rows: 3, ariaLabel: 'Command, web address or JSON config', placeholder: 'npx -y @playwright/mcp@latest', spellcheck: false });
  const name = el('input', { placeholder: 'Name (optional)', ariaLabel: 'Server name' });
  const limit = el('select', { ariaLabel: 'Pause long jobs' }, ...[0, 100, 250, 500].map((n) => el('option', { value: n, textContent: n ? `Pause after ${n} steps` : 'No step limit', selected: n === state.settings.maxSteps })));
  limit.onchange = attempt(() => call('set', { maxSteps: Number(limit.value) }));
  const shown = el('input', { type: 'checkbox', checked: state.settings.showSteps, onchange: attempt(async () => {
    await call('set', { showSteps: shown.checked });
    state.settings.showSteps = shown.checked;
    document.querySelectorAll('.steps').forEach((d) => { d.open = shown.checked; });
  }) });
  const enter = el('input', { type: 'checkbox', checked: state.settings.enterSends, onchange: attempt(async () => {
    await call('set', { enterSends: enter.checked });
    state.settings.enterSends = enter.checked;
  }) });
  const fill = (label, command) => el('button', { type: 'button', className: 'quiet', textContent: label, onclick: () => { text.value = command; text.focus(); } });
  const general = [
    el('section', {}, el('h3', { textContent: 'Sending messages' }), el('p', { textContent: 'When this is off, Enter starts a new line and only the Send button sends. When it is on, Shift+Enter starts a new line.' }), el('label', { className: 'choice' }, enter, 'Press Enter to send')),
    el('section', {}, el('h3', { textContent: 'Steps' }), el('p', { textContent: 'Chats show what the model says and fold its steps into one line, which you can open.' }), el('label', { className: 'choice' }, shown, 'Always show every step')),
    el('section', {}, el('h3', { textContent: 'Long jobs' }), el('p', { textContent: 'A job runs until it is done, and pauses if the model keeps repeating the same step. A limit also keeps down what a paid model can cost.' }), limit),
    state.allowed.length > 0 && el('section', {}, el('h3', { textContent: 'Always allowed' }), el('p', { textContent: 'These run without asking.' }),
      ...state.allowed.map((t) => el('div', { className: 'row device' }, el('span', { textContent: toolLabel(t) }), el('button', { type: 'button', className: 'quiet', textContent: 'Ask again', onclick: redo(() => call('askAgain', t)) })))),
  ];
  if (state.remote) return [el('section', {}, el('h3', { textContent: 'MCP servers' }), el('p', { textContent: `${state.mcp.length ? 'These give every model more tools.' : 'There are none yet. They give every model more tools.'} To add one, ask for it in a chat, or do it at your computer.` }), el('div', { id: 'servers' })), ...general];
  return [
    el('section', {}, el('h3', { textContent: 'MCP servers' }),
      el('p', { textContent: 'MCP servers give every model more tools, like a web browser, a database or your apps. They work in all your chats, old ones too. You can also just ask in a chat, like "add the Notion MCP server", and the model sets it up.' }),
      el('div', { id: 'servers' }),
      el('form', { className: 'add-server', onsubmit: redo(async (e) => { e.preventDefault(); await call('mcpAdd', text.value, name.value); }) },
        el('p', { textContent: 'Paste a command, a web address, or the JSON config from the server\'s page:' }), text,
        el('div', { className: 'row' }, name, el('button', { className: 'primary', textContent: 'Add server' })),
        el('div', { className: 'row' }, el('small', { textContent: 'Try one:' }), fill('Web browser', 'npx -y @playwright/mcp@latest'), fill('Coding docs', 'npx -y @upstash/context7-mcp')),
        el('p', { className: 'warn', textContent: 'A server that starts with a command runs as a program with full access to this computer. Only add ones you trust. If it needs Node.js and you don\'t have it, the app gets its own copy.' }))),
    el('section', {}, el('h3', { textContent: 'Built in' }), el('p', { textContent: 'In a chat with a folder: list, read, search, write and edit files, and run commands. In every chat: read web pages and set up MCP servers. The app asks first, depending on the permission you pick below the message box.' })),
    ...general,
    el('section', {}, el('h3', { textContent: 'Plugins' }), el('p', { textContent: 'Plugins are small JavaScript files that add tools. They run with full access to this computer, so only add ones you trust.' }),
      ...state.plugins.map((p) => el('p', { className: p.error ? 'warn' : 'status', textContent: p.error ? `${p.file}: ${p.error}` : `${p.name}: ${p.tools.join(', ')}` })),
      el('div', { className: 'row' }, el('button', { className: 'quiet', textContent: 'Open plugin folder', onclick: attempt(() => call('openPlugins')) }), el('button', { className: 'quiet', textContent: 'Reload plugins', onclick: redo(() => call('reloadPlugins')) }))),
  ];
}

// ---- GitHub

let repos = [];
let opening = false;
async function openRepo(name, account) {
  if (opening) return;
  opening = true;
  $('repo-status').textContent = `Opening ${name}. The first time, it has to be downloaded.`;
  $('repo-list').hidden = true;
  try {
    let r;
    do r = await call('openRepo', name, account); while (r.waiting);
    $('repos').close();
    await openChat(r.chat);
    // It starts on here, and it publishes, so the person hears it.
    if (chat.releases?.on) toast(`Test and release on GitHub is on for ${chat.releases.repo}. Turn it off at the top if you don't want that.`);
  } catch (err) { $('repo-status').textContent = err.message; } finally { opening = false; $('repo-list').hidden = false; }
}
function drawRepos() {
  const words = $('find-repo').value.trim();
  const found = repos.filter((r) => r.name.toLowerCase().includes(words.toLowerCase()));
  const pick = (name, small, account) => el('button', { className: 'pick', onclick: () => openRepo(name, account) }, el('span', { textContent: name }), el('small', { textContent: small }));
  const typed = /^(https:\/\/github\.com\/)?[\w-]+\/[\w.-]+\/?$/.test(words) && !repos.some((r) => r.name.toLowerCase() === words.toLowerCase());
  $('repo-list').replaceChildren(...found.slice(0, 100).map((r) => pick(r.name, r.private ? 'Private' : 'Public', r.account)), ...typed ? [pick(words, 'Open this one', null)] : []);
}
$('find-repo').oninput = drawRepos;
$('new-repo').onclick = async () => {
  if (!opening) { $('repo-status').textContent = repos.length ? '' : 'Getting your repositories'; $('find-repo').value = ''; drawRepos(); }
  $('repos').showModal();
  if (opening) return;
  try { repos = await call('githubRepos'); if (!opening) { $('repo-status').textContent = repos.length ? '' : 'No repositories yet. Type owner/name to open someone else\'s.'; drawRepos(); } } catch (err) { $('repo-status').textContent = err.message; }
};

async function drawGitHub() {
  const g = await call('github');
  const box = document.getElementById('github');
  if (!box) return;
  const parts = [el('h3', { textContent: 'GitHub' }), el('p', { textContent: 'Lets models push code, open pull requests, make releases and run GitHub Actions, in chats with a folder. If Git isn\'t on this computer, the app gets its own copy.' })];
  if (g.error) parts.push(el('p', { className: 'warn', textContent: g.error }));
  if (g.status === 'getting' || g.status === 'signin') {
    parts.push(el('p', { role: 'status', textContent: g.status === 'getting' ? 'Getting Git ready. The first time can take a minute.' : 'Approve the sign-in in your browser, then come back here.' }),
      el('div', { className: 'row' }, el('button', { className: 'quiet', textContent: 'Cancel', onclick: attempt(() => call('githubCancel')) })));
    return box.replaceChildren(...parts);
  }
  const many = g.accounts.length > 1;
  for (const a of g.accounts) {
    parts.push(el('div', { className: 'row device' },
      many ? el('label', { className: 'choice' }, el('input', { type: 'radio', name: 'github-account', checked: a === g.login, onchange: attempt(async () => { repos = []; await call('githubUse', a); }) }), a) : el('span', { textContent: `Signed in as ${a}` }),
      el('button', { type: 'button', className: 'quiet', textContent: 'Sign out', ariaLabel: `Sign out ${a}`, onclick: attempt(async () => { if (confirm(`Sign ${a} out? Git on this computer uses the same sign-in, so other programs are signed out too.`)) { repos = []; await call('githubSignOut', a); } }) })));
  }
  if (many) parts.push(el('p', { className: 'status', textContent: 'Models use the account you pick here.' }));
  parts.push(el('div', { className: 'row' }, el('button', { className: g.login ? 'quiet' : 'primary', textContent: g.login ? 'Add another account' : 'Sign in with GitHub', onclick: attempt(() => { repos = []; return call('githubSignIn'); }) })));
  if (g.login) {
    parts.push(el('section', { className: 'repo' }, el('h3', { textContent: 'Repositories' }),
      el('p', { textContent: 'Press "New chat in a repository" on the left, or in the menu on your phone, and pick any of yours. You can work on several at once. Each one remembers its account.' }),
      el('div', { className: 'row device' }, el('span', { textContent: `They are kept in ${g.folder}` }), el('button', { type: 'button', className: 'quiet', textContent: 'Change', onclick: attempt(async () => { const f = await call('pickFolder'); if (f) { await call('repoFolder', f); await drawGitHub(); } }) }))));
  }
  box.replaceChildren(...parts);
}

// ---- updates

let running = null;
const restart = attempt(async () => {
  await refresh();
  if (state.chats.some((c) => c.running) && !confirm('A chat is still working. Restarting stops it. Restart now?')) return;
  await call('updateInstall');
  if (state.remote) toast('Updating your computer. It answers again in a minute or two.');
});
async function drawUpdates() {
  const u = await call('update');
  running ??= u.current;
  $('restart').hidden = u.status !== 'ready' || Boolean(state.remote && u.password);
  // On the computer this is under Settings, About.
  $('look').hidden = !state.remote || !u.possible || u.status === 'ready';
  $('look').disabled = ['checking', 'downloading'].includes(u.status);
  $('look').textContent = { checking: 'Checking', downloading: `Downloading ${u.version}: ${u.percent}%`, latest: `${u.current} is the newest version` }[u.status] ?? 'Check for updates';
  if (state.remote && u.status === 'error') toast(u.error);
  const box = document.getElementById('updates');
  if (!box) return;
  const say = {
    checking: 'Looking for a new version', latest: 'You have the newest version.', error: u.error,
    downloading: `Downloading ${u.version}: ${u.percent}%. You can keep working.`, ready: `Version ${u.version} is ready. ${u.password ? 'Restarting asks for your computer\'s password' : 'It goes in when you restart, or when you next close the app'}. Your settings, keys and chats stay.`,
  }[u.status];
  const wait = ['checking', 'downloading'].includes(u.status);
  box.replaceChildren(...[el('h3', { textContent: 'NinjaCtrl Harness' }), el('p', { className: 'status', textContent: `Version ${u.current}` }),
    el('p', { textContent: 'Copyright © 2026 NinjaCtrl. Licensed under GPLv3.' }),
    say && el('p', { className: u.status === 'error' ? 'warn' : '', role: 'status', textContent: say }),
    el('div', { className: 'row' }, u.status === 'ready' ? el('button', { className: 'primary', textContent: 'Restart to update', onclick: restart }) : el('button', { className: 'quiet', textContent: 'Check for updates', disabled: wait, onclick: attempt(() => call('updateCheck')) })),
    u.version && u.notes && el('div', {}, el('h3', { textContent: `What's new in ${u.version}` }), el('p', { className: 'notes', textContent: u.notes })),
    el('label', { className: 'choice' }, el('input', { type: 'checkbox', checked: state.settings.autoUpdate, onchange: attempt((e) => call('set', { autoUpdate: e.target.checked })) }), 'Look for new versions by itself, once a day'),
    el('p', {}, el('a', { href: 'https://github.com/ninjactrl/harness/releases', textContent: 'All versions' }))].filter(Boolean));
}
$('restart').onclick = restart;
$('look').onclick = attempt(() => call('updateCheck'));

const TABS = { services: 'Services', models: 'Models', rules: 'Rules', tools: 'Tools', github: 'GitHub', phone: 'Phone', about: 'About' };
/** What a phone gets. The rest can only be done at the computer. */
const PHONE_TABS = { services: 'Services', models: 'Models', rules: 'Rules', tools: 'Tools', notify: 'Notifications', about: 'About' };
/** Rules that were typed but not saved yet, so changing pages or closing Settings doesn't lose them. */
let typedRules = null;
function rulesPage() {
  const status = el('span', { className: 'status', role: 'status', textContent: typedRules === null ? '' : 'Not saved yet' });
  const text = el('textarea', { id: 'rules', rows: 10, ariaLabel: 'Rules for all chats', placeholder: 'Always answer in Dutch.\nKeep answers short.\nAsk me before you add a new package.', value: typedRules ?? state.settings.rules });
  text.oninput = () => { typedRules = text.value === state.settings.rules ? null : text.value; status.textContent = typedRules === null ? '' : 'Not saved yet'; };
  const save = attempt(async (e) => {
    e.preventDefault();
    const sent = text.value;
    await call('set', { rules: sent });
    await refresh();
    if (text.value !== sent) return;
    typedRules = null;
    text.value = state.settings.rules;
    status.textContent = state.settings.rules ? 'Saved. They count from your next message.' : 'Saved. There are no rules now.';
  });
  return el('section', {}, el('h3', { textContent: 'Rules for all chats' }),
    el('p', { textContent: 'Write down how you want models to work. Every model gets these rules in every chat, old ones too. What you ask in a chat comes first.' }),
    state.settings.rulesPhone && el('p', { className: 'warn', textContent: `Changed from a phone on ${new Date(state.settings.rulesPhone.at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}. If that wasn't you, change the rules back, and remove the phone under Phone.` }),
    el('form', { onsubmit: save }, text, el('div', { className: 'row' }, el('button', { className: 'primary', textContent: 'Save rules' }), status)),
    el('p', { textContent: 'The rules go along with your messages to the service you pick, so don\'t put passwords or keys in them. How well a model keeps to them depends on the model.' }));
}

let tab = 'services';
async function openSettings(to = 'services') { tab = to; await drawSettings(); $('settings-body').scrollTop = 0; if (!$('settings').open) $('settings').showModal(); }
async function drawSettings() {
  await refresh();
  const redo = (fn) => attempt(async (...a) => { await fn(...a); await drawSettings(); });
  $('tabs').replaceChildren(...Object.entries(state.remote ? PHONE_TABS : TABS).map(([id, textContent]) => el('button', { textContent, ariaPressed: String(id === tab), onclick: attempt(() => openSettings(id)) })));
  if (tab === 'models') { $('settings-body').replaceChildren(el('section', { id: 'choices' })); return drawChoices(); }
  if (tab === 'rules') {
    $('settings-body').replaceChildren(rulesPage());
    if (!$('rules-note').hidden) { await call('set', { rulesSeen: true }); await refresh(); }
    return;
  }
  if (tab === 'notify') { const box = el('section', {}); $('settings-body').replaceChildren(box); return drawNotifications(box, call, attempt, toast); }
  if (tab === 'tools') { $('settings-body').replaceChildren(...toolsPage(redo).filter(Boolean)); return drawServers(); }
  if (tab === 'about') { $('settings-body').replaceChildren(el('section', { id: 'updates' })); return drawUpdates(); }
  if (tab === 'github') { $('settings-body').replaceChildren(el('section', { id: 'github' })); return drawGitHub(); }
  if (tab === 'phone') { $('settings-body').replaceChildren(el('section', { id: 'phone' })); return drawPhone(); }
  const memory = el('select', { ariaLabel: 'Ollama chat memory' }, ...[8192, 16384, 32768, 65536, 131072].map((n) => el('option', { value: n, textContent: `${n / 1024}K tokens`, selected: n === state.settings.ollamaContext })));
  memory.onchange = attempt(() => call('set', { ollamaContext: Number(memory.value) }));
  const remember = el('section', {}, el('h3', { textContent: 'Ollama chat memory' }), el('p', { textContent: 'For models on your own computer. More lets a model remember longer chats, but needs more graphics memory. Lower it if Ollama is slow or runs out.' }), memory);
  const amount = el('input', { type: 'number', min: 0, max: 100000, step: 'any', inputMode: 'decimal', value: state.settings.lowBalance, ariaLabel: 'Warn me below this amount' });
  amount.onchange = attempt(async () => {
    try { await call('set', { lowBalance: Number(amount.value) }); } finally { await refresh(); amount.value = state.settings.lowBalance; drawBalances(); }
    toast(state.settings.lowBalance ? `You get a warning below $${state.settings.lowBalance}.` : 'Low balance warnings are off.');
  });
  const again = el('button', { type: 'button', className: 'quiet', textContent: 'Check balances now', onclick: attempt(async () => { again.disabled = true; try { await call('checkBalance', null, true); await refresh(); drawBalances(); } finally { again.disabled = false; } }) });
  const warn = el('section', {}, el('h3', { textContent: 'Low balance' }),
    el('p', { textContent: 'Get a warning when what is left with a service drops below this amount, also on phones with notifications on. Plans that count in percent warn below 10%. Use 0 for no warnings.' }),
    el('div', { className: 'row' }, el('label', { className: 'amount' }, 'Warn me below $', amount), again),
    !state.remote && el('label', { className: 'choice' }, el('input', { type: 'checkbox', checked: state.settings.balancePhone, onchange: attempt((e) => call('set', { balancePhone: e.target.checked })) }), 'Show balances and warnings on linked phones'));
  const fill = () => { drawBalances(); call('checkBalance', null).catch(() => {}); };
  if (state.remote) {
    $('settings-body').replaceChildren(el('section', {}, el('h3', { textContent: 'Services' }), el('p', { textContent: 'Keys and addresses can only be changed at your computer.' }),
      ...state.providers.map((p) => el('div', { className: 'row device' }, el('span', { textContent: p.name }), balanceOf(p.id), el('small', { textContent: p.hasKey ? 'Key saved' : p.needsKey ? 'No key yet' : 'No key needed' })))), ...(state.settings.balancePhone ? [warn] : []), remember);
    return fill();
  }
  const services = state.providers.map((p) => {
    const status = el('p', { className: 'status', textContent: p.hasKey ? 'Key saved' : p.needsKey ? 'No key yet' : 'No key needed' });
    const key = el('input', { type: 'password', autocomplete: 'off', spellcheck: false, placeholder: p.hasKey ? 'Type a new key to replace it' : p.needsKey ? 'Paste your key' : 'Key, if it needs one', ariaLabel: `${p.name} key` });
    const check = async () => { status.textContent = 'Checking'; try { const n = (await call('models', p.id, true)).length; status.textContent = `Found ${n} ${n === 1 ? 'model' : 'models'}`; } catch (err) { status.textContent = err.message; } };
    const form = el('form', { className: 'row' }, key, el('button', { className: 'primary', textContent: 'Save key' }), el('button', { type: 'button', className: 'quiet', textContent: 'Test', onclick: check }));
    form.onsubmit = attempt(async (e) => { e.preventDefault(); if (!key.value.trim()) return; await call('setKey', p.id, key.value); key.value = ''; await refresh(); await check(); });
    if (p.hasKey) form.append(el('button', { type: 'button', className: 'quiet', textContent: 'Remove key', onclick: redo(() => call('setKey', p.id, null)) }));
    if (p.custom) form.append(el('button', { type: 'button', className: 'quiet', textContent: 'Remove service', onclick: redo(() => call('removeProvider', p.id)) }));
    const box = el('section', {}, el('div', { className: 'service-head' }, el('h3', { textContent: p.name }), balanceOf(p.id)), status, detailsOf(p.id), form);
    if (p.hasKey && p.billing) box.append(el('p', {}, `${p.name} doesn't tell apps what is left. `, el('a', { href: p.billing, textContent: 'See your balance there' })));
    if (p.editable) {
      const url = el('input', { value: p.baseURL, ariaLabel: `${p.name} address`, spellcheck: false });
      box.append(el('form', { className: 'row', onsubmit: redo((e) => { e.preventDefault(); return call('setUrl', p.id, url.value); }) }, url, el('button', { className: 'quiet', textContent: 'Save address' })));
    }
    if (p.keyPage) box.append(el('a', { href: p.keyPage, textContent: `Get a ${p.name} key` }));
    return box;
  });
  const name = el('input', { placeholder: 'Name', ariaLabel: 'Service name' });
  const url = el('input', { placeholder: 'https://example.com/v1', ariaLabel: 'Service address', spellcheck: false });
  $('settings-body').replaceChildren(
    el('p', { textContent: `Keys are locked with ${lockName()} and stay on this computer. Messages, and any files a model reads, go to the service you pick. With Ollama or LM Studio on this computer, they stay here.` }),
    ...services, warn,
    el('section', {}, el('h3', { textContent: 'Add another service' }), el('p', { textContent: 'Works with any service that offers an OpenAI-compatible address.' }),
      el('form', { className: 'row', onsubmit: redo((e) => { e.preventDefault(); return call('addProvider', { name: name.value, baseURL: url.value }); }) }, name, url, el('button', { className: 'primary', textContent: 'Add' }))),
    remember);
  fill();
}
$('open-settings').onclick = attempt(async () => { document.body.classList.remove('menu'); await openSettings(); });
$('rules-note').onclick = attempt(() => openSettings('rules'));
$('add-folder').onclick = attempt(async () => { const f = await call('pickFolder'); if (f) { await call('openFolder', chatId, f); await openChat(chatId); } });
$('settings').addEventListener('close', () => { pairing = null; $('settings-body').replaceChildren(); });

for (const d of document.querySelectorAll('dialog')) d.querySelector('[data-close]').onclick = () => d.close();
document.addEventListener('click', (e) => { const a = e.target.closest('a[href]'); if (a) { e.preventDefault(); call('openLink', a.href); } });

fitComposer();
await refresh();
document.body.classList.toggle('remote', Boolean(state.remote));
attempt(drawUpdates)();
// A notification opens the chat it is about.
const wanted = new URLSearchParams(location.search).get('chat');
if (state.remote) {
  if (wanted) history.replaceState(null, '', '/');
  navigator.serviceWorker?.addEventListener('message', attempt(async (e) => { if (!e.data?.open) return; document.querySelectorAll('dialog[open]').forEach((d) => d.close()); await openChat(e.data.open); }));
  keepNotifications(call).catch(() => {});
}
const first = state.chats.find((c) => c.id === wanted) ?? state.chats[0];
if (first) await openChat(first.id); else welcome();

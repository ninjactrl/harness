import { el, markdown } from './markdown.js';

const $ = (id) => document.getElementById(id);
const log = $('log');
let state;
let chatId = null;
let chat = null;
let live = null;
const cards = new Map();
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
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('toast').textContent = ''; }, 7000);
}
/** Runs something the person asked for and shows what went wrong, if anything. */
const attempt = (fn) => async (...a) => { try { return await fn(...a); } catch (err) { toast(err.message); } };

const folderName = (p) => p?.split(/[\\/]/).filter(Boolean).at(-1) ?? '';
const short = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}K` : String(n));

// ---- chat list

async function refresh() {
  state = await call('state');
  $('chats').replaceChildren(...state.chats.map((c) => el('li', { className: c.id === chatId ? 'current' : '' },
    el('button', { className: 'chat', title: c.folder ?? 'No folder', onclick: attempt(() => openChat(c.id)) },
      el('span', { textContent: c.title }),
      el('small', { textContent: [c.folder ? folderName(c.folder) : 'No files', c.running && 'working'].filter(Boolean).join(', ') })),
    el('button', { className: 'remove', title: 'Delete chat', ariaLabel: `Delete ${c.title}`, textContent: '×', onclick: attempt(() => removeChat(c)) }))));
  $('mode').value = state.settings.mode;
  $('effort').value = state.settings.effort;
  showModel();
}

function showModel() {
  const m = state.settings.model;
  $('model').textContent = m ? `${state.providers.find((p) => p.id === m.provider)?.name ?? 'Unknown'}: ${m.id}` : 'Pick a model';
  $('effort-box').hidden = m?.provider !== 'claude';
}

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
  chatId = id;
  chat = await call('chat', id);
  $('input').value = drafts.get(id)?.text ?? '';
  pics = drafts.get(id)?.pics ?? [];
  drawPics();
  live = null;
  cards.clear();
  log.replaceChildren();
  $('title').textContent = chat.title;
  $('where').textContent = chat.folder ?? 'This chat can\'t see your files';
  $('composer').hidden = false;
  showUsage();
  if (!chat.messages.length) log.append(el('div', { className: 'empty' }, el('p', { textContent: chat.folder ? `Ready to work in ${folderName(chat.folder)}. Changes and commands wait for your OK unless you choose otherwise below.` : 'Ask anything. To work on files, start a chat in a folder instead.' })));
  for (const m of chat.messages) addMessage(m);
  for (const e of chat.waiting) showAsk(e);
  setRunning(chat.running);
  log.scrollTop = log.scrollHeight;
  await refresh();
}

function welcome() {
  $('title').textContent = 'Welcome';
  $('where').textContent = '';
  $('usage').textContent = '';
  $('composer').hidden = true;
  const connected = state.providers.some((p) => p.hasKey);
  log.replaceChildren(el('div', { className: 'empty' },
    el('h2', { textContent: connected ? 'Start a chat' : 'Connect a model' }),
    el('p', { textContent: connected ? 'Open a folder to work on its files, or start a chat without files.' : 'Add a key for Claude, NanoGPT or another service in Settings. If Ollama is running on this computer, it works right away with no key.' }),
    el('button', { className: 'primary', textContent: connected ? 'New chat in a folder' : 'Open Settings', onclick: connected ? $('new-folder').onclick : openSettings })));
}

const showUsage = () => { const u = chat.usage; $('usage').textContent = u.input + u.output ? `${short(u.input)} tokens in, ${short(u.output)} out` : ''; };

function setRunning(on) {
  $('stop').hidden = !on;
  $('send').hidden = on;
  if (!on) { live?.node.classList.remove('working'); live = null; }
}

// ---- conversation

const atBottom = () => log.scrollHeight - log.scrollTop - log.clientHeight < 90;
function put(node) { const follow = atBottom(); log.querySelector('.empty')?.remove(); log.append(node); if (follow) log.scrollTop = log.scrollHeight; return node; }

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
    const box = put(el('div', { className: 'msg you' }, m.images && el('div', { className: 'pics' }, ...m.images.map(picture)), m.text && el('span', { textContent: m.text })));
    box.setAttribute('aria-label', 'You');
  }
  else if (m.role === 'assistant') {
    if (m.text || m.thinking) {
      put(el('div', { className: 'msg' },
        el('p', { className: 'who', textContent: [m.model, m.servedBy && `answered by ${m.servedBy}`, m.stopped && 'stopped early'].filter(Boolean).join(', ') }),
        m.thinking && reasoning(m.thinking), m.text && markdown(m.text)));
    }
    for (const c of m.calls ?? []) addCall(c);
  } else for (const r of m.results) showResult(r);
}

const LABEL = {
  list_files: (i) => ['Looked in', i.path], read_file: (i) => ['Read', i.path], search_files: (i) => ['Searched for', i.text],
  write_file: (i) => ['Write', i.path], edit_file: (i) => ['Edit', i.path], run_command: (i) => ['Run', i.command],
};
function addCall(c) {
  const [verb, what] = LABEL[c.name]?.(c.input) ?? [c.name, JSON.stringify(c.input)];
  const card = el('div', { className: 'call' }, el('div', { className: 'call-head' }, el('span', { textContent: verb }), el('code', { textContent: String(what ?? '').slice(0, 400) }), el('em', { textContent: '' })));
  cards.set(c.id, put(card));
  return card;
}

function changes(d) {
  const line = (sign, t) => el('div', { className: sign === '+' ? 'add' : 'del', textContent: `${sign} ${t}` });
  return el('div', { className: 'diff' }, el('p', { textContent: d.isNew ? 'New file' : `From line ${d.line}` }),
    el('pre', {}, ...d.removed.map((t) => line('-', t)), ...d.added.map((t) => line('+', t))), d.more ? el('p', { textContent: `${d.more} more lines not shown` }) : null);
}

function showResult(r) {
  const card = cards.get(r.id);
  if (!card) return;
  card.querySelector('.ask')?.remove();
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
  } else if (r.output) card.append(el('details', { className: 'out' }, el('summary', { textContent: 'Show result' }), el('pre', { textContent: r.output })));
}

function showAsk(e) {
  const card = cards.get(e.call.id) ?? addCall(e.call);
  card.querySelector('.ask')?.remove();
  const answer = (yes) => attempt(() => call('approve', e.id, yes));
  const known = LABEL[e.call.name];
  card.append(el('div', { className: 'ask' },
    e.warning && el('p', { className: 'warn', textContent: e.warning }),
    e.change && changes(e.change),
    e.kind === 'command' && el('pre', { textContent: known ? e.call.input.command : JSON.stringify(e.call.input, null, 2) }),
    el('p', { textContent: e.change ? 'Make this change?' : e.kind === 'command' ? (known ? 'Run this command? Commands can reach beyond the project folder.' : 'Run this plugin tool?') : 'Allow this?' }),
    el('div', { className: 'row' }, el('button', { className: 'primary', textContent: 'Allow', onclick: answer(true) }), el('button', { className: 'quiet', textContent: 'Don\'t allow', onclick: answer(false) }))));
  card.scrollIntoView({ block: 'nearest' });
}

function liveNode() {
  if (!live) {
    const body = el('div', { className: 'body' });
    live = { text: '', thinking: '', body, status: el('p', { className: 'who', textContent: 'Working' }), queued: false };
    live.node = put(el('div', { className: 'msg working' }, live.status, body));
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
    l.body.replaceChildren(...[l.thinking && reasoning(l.thinking), l.text && markdown(l.text)].filter(Boolean));
    if (open && l.body.querySelector('details')) l.body.querySelector('details').open = true;
    if (follow) log.scrollTop = log.scrollHeight;
  });
}

window.harness.onEvent((e) => {
  if (e.type === 'done') refresh();
  if (e.chat !== chatId) return;
  if (e.type === 'thinking') liveNode();
  else if (e.type === 'text') { liveNode().text += e.text; paint(); }
  else if (e.type === 'reasoning') { liveNode().thinking += e.text; paint(); }
  else if (e.type === 'message') {
    if (e.message.role === 'assistant') { live?.node.remove(); live = null; }
    addMessage(e.message);
  } else if (e.type === 'ask') showAsk(e);
  else if (e.type === 'answered') { const c = cards.get(e.call); c?.querySelector('.ask')?.remove(); if (e.yes && c) c.querySelector('em').textContent = 'Running'; }
  else if (e.type === 'result') showResult(e.result);
  else if (e.type === 'note' || e.type === 'error') { if (e.type === 'error') { live?.node.remove(); live = null; } put(el('p', { className: e.type, textContent: e.text })); }
  else if (e.type === 'done') { live?.node.remove(); setRunning(false); call('chat', chatId).then((c) => { chat = c; $('title').textContent = c.title; showUsage(); }); }
});

// ---- composer

$('composer').onsubmit = attempt(async (e) => {
  e.preventDefault();
  const text = $('input').value;
  if ((!text.trim() && !pics.length) || !$('stop').hidden) return;
  if (!state.settings.model) return openModels();
  if (pics.length && !await canSee()) return;
  await call('send', chatId, text, { model: state.settings.model, mode: $('mode').value, effort: $('effort').value, images: pics.map(({ name, url }) => ({ name, data: url.split(',')[1] })) });
  $('input').value = '';
  pics = [];
  drawPics();
  log.scrollTop = log.scrollHeight;
  setRunning(true);
  await refresh();
  $('title').textContent = state.chats.find((c) => c.id === chatId)?.title ?? '';
});
$('input').onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('composer').requestSubmit(); } };
$('stop').onclick = attempt(() => call('stop', chatId));
$('mode').onchange = attempt(async () => {
  const mode = $('mode').value;
  if (mode === 'full' && !confirm('Full access lets the model change files and run any command on this computer without asking you. Turn it on?')) { $('mode').value = state.settings.mode; return; }
  await call('set', { mode });
  state.settings.mode = mode;
  if (chatId) await call('setMode', chatId, mode);
});
$('effort').onchange = attempt(() => call('set', { effort: $('effort').value }));
$('new-folder').onclick = attempt(async () => { const f = await call('pickFolder'); if (f) await newChat(f); });
$('new-plain').onclick = attempt(() => newChat(null));

// ---- images

function drawPics() {
  $('pics').hidden = !pics.length;
  $('pics').replaceChildren(...pics.map((p) => el('li', {}, el('img', { src: p.url, alt: p.name }), el('button', { type: 'button', title: 'Remove', ariaLabel: `Remove ${p.name}`, textContent: '×', onclick: () => { pics = pics.filter((x) => x !== p); drawPics(); } }))));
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

async function attach(files) {
  const images = [...files].filter((f) => f.type.startsWith('image/'));
  if (!images.length) return toast('Only pictures can be attached. For other files, start a chat in their folder.');
  if (pics.length + images.length > 10) return toast('Attach up to 10 images at a time.');
  const into = chatId;
  const ready = await Promise.all(images.map(shrink));
  if (into !== chatId) return;
  pics = [...pics, ...ready];
  drawPics();
  if (state.settings.model) await canSee();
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
  const done = async () => { editing = null; lists.set(p.id, await call('models', p.id)); drawModels(); };
  const form = el('form', { className: 'model-form' },
    why && el('p', { className: 'warn', textContent: why }),
    el('label', {}, 'Context window', context),
    el('label', {}, 'Max output tokens', longest),
    el('fieldset', {}, el('legend', { textContent: 'Input types' }),
      el('label', {}, el('input', { type: 'checkbox', checked: true, disabled: true }), 'Text'),
      el('label', {}, image, 'Image')),
    el('div', { className: 'row' }, el('button', { className: 'primary', textContent: 'Save' }),
      el('button', { type: 'button', className: 'quiet', textContent: 'Cancel', onclick: () => { editing = null; drawModels(); } }),
      el('button', { type: 'button', className: 'quiet', textContent: m.added ? 'Remove model' : 'Reset', onclick: attempt(async () => { await call('setModel', p.id, m.id, null); await done(); }) })));
  form.onsubmit = attempt(async (e) => {
    e.preventDefault();
    await call('setModel', p.id, m.id, { context: count(context.value), maxOutput: count(longest.value), ...((image.checked !== m.images) && { images: image.checked }) });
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
    const box = el('section', {}, el('h3', { textContent: p.name }));
    if (!list) box.append(el('p', { textContent: 'Looking for models' }));
    else if (list instanceof Error) box.append(el('p', { textContent: list.message }));
    else {
      const found = list.filter((m) => `${m.name} ${m.id}`.toLowerCase().includes(want));
      if (!found.length) box.append(el('p', { textContent: want ? 'No match' : p.type === 'ollama' ? 'No models yet. Get one with "ollama pull" first.' : 'No models found' }));
      for (const m of found.slice(0, 300)) {
        const about = [m.context && `${short(m.context)} context`, m.images && 'sees images', !m.tools && 'can\'t use files'].filter(Boolean).join(', ');
        const open = editing?.provider === p.id && editing.id === m.id;
        const pick = el('button', { className: 'pick', onclick: attempt(async () => { await call('set', { model: { provider: p.id, id: m.id } }); $('models').close(); await refresh(); $('input').focus(); }) },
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
  }));
}
$('find').oninput = drawModels;
$('model').onclick = attempt(() => openModels());

// ---- settings

async function openSettings() { await drawSettings(); if (!$('settings').open) $('settings').showModal(); }
async function drawSettings() {
  await refresh();
  const redo = (fn) => attempt(async (...a) => { await fn(...a); await drawSettings(); });
  const services = state.providers.map((p) => {
    const status = el('p', { className: 'status', textContent: p.hasKey ? 'Key saved' : p.needsKey ? 'No key yet' : 'No key needed' });
    const key = el('input', { type: 'password', autocomplete: 'off', spellcheck: false, placeholder: p.hasKey ? 'Type a new key to replace it' : p.needsKey ? 'Paste your key' : 'Key, if it needs one', ariaLabel: `${p.name} key` });
    const check = async () => { status.textContent = 'Checking'; try { const n = (await call('models', p.id, true)).length; status.textContent = `Found ${n} ${n === 1 ? 'model' : 'models'}`; } catch (err) { status.textContent = err.message; } };
    const form = el('form', { className: 'row' }, key, el('button', { className: 'primary', textContent: 'Save key' }), el('button', { type: 'button', className: 'quiet', textContent: 'Test', onclick: check }));
    form.onsubmit = attempt(async (e) => { e.preventDefault(); if (!key.value.trim()) return; await call('setKey', p.id, key.value); key.value = ''; await refresh(); await check(); });
    if (p.hasKey) form.append(el('button', { type: 'button', className: 'quiet', textContent: 'Remove key', onclick: redo(() => call('setKey', p.id, null)) }));
    if (p.custom) form.append(el('button', { type: 'button', className: 'quiet', textContent: 'Remove service', onclick: redo(() => call('removeProvider', p.id)) }));
    const box = el('section', {}, el('h3', { textContent: p.name }), status, form);
    if (p.editable) {
      const url = el('input', { value: p.baseURL, ariaLabel: `${p.name} address`, spellcheck: false });
      box.append(el('form', { className: 'row', onsubmit: redo((e) => { e.preventDefault(); return call('setUrl', p.id, url.value); }) }, url, el('button', { className: 'quiet', textContent: 'Save address' })));
    }
    if (p.keyPage) box.append(el('a', { href: p.keyPage, textContent: `Get a ${p.name} key` }));
    return box;
  });
  const name = el('input', { placeholder: 'Name', ariaLabel: 'Service name' });
  const url = el('input', { placeholder: 'https://example.com/v1', ariaLabel: 'Service address', spellcheck: false });
  const memory = el('select', { ariaLabel: 'Ollama chat memory' }, ...[8192, 16384, 32768, 65536, 131072].map((n) => el('option', { value: n, textContent: `${n / 1024}K tokens`, selected: n === state.settings.ollamaContext })));
  memory.onchange = attempt(() => call('set', { ollamaContext: Number(memory.value) }));
  $('settings-body').replaceChildren(
    el('p', { textContent: 'Keys are locked with your Windows account and stay on this computer. Messages, and any files a model reads, go to the service you pick. With Ollama or LM Studio on this computer, they stay here.' }),
    ...services,
    el('section', {}, el('h3', { textContent: 'Add another service' }), el('p', { textContent: 'Works with any service that offers an OpenAI-compatible address.' }),
      el('form', { className: 'row', onsubmit: redo((e) => { e.preventDefault(); return call('addProvider', { name: name.value, baseURL: url.value }); }) }, name, url, el('button', { className: 'primary', textContent: 'Add' }))),
    el('section', {}, el('h3', { textContent: 'Ollama chat memory' }), el('p', { textContent: 'More lets a model remember longer chats, but needs more graphics memory. Lower it if Ollama is slow or runs out.' }), memory),
    el('section', {}, el('h3', { textContent: 'Plugins' }), el('p', { textContent: 'Plugins add tools. They run with full access to this computer, so only add ones you trust. New ones work in new chats.' }),
      ...state.plugins.map((p) => el('p', { className: p.error ? 'warn' : 'status', textContent: p.error ? `${p.file}: ${p.error}` : `${p.name}: ${p.tools.join(', ')}` })),
      el('div', { className: 'row' }, el('button', { className: 'quiet', textContent: 'Open plugin folder', onclick: attempt(() => call('openPlugins')) }), el('button', { className: 'quiet', textContent: 'Reload plugins', onclick: redo(() => call('reloadPlugins')) }))));
}
$('open-settings').onclick = attempt(openSettings);

for (const d of document.querySelectorAll('dialog')) d.querySelector('[data-close]').onclick = () => d.close();
document.addEventListener('click', (e) => { const a = e.target.closest('a[href]'); if (a) { e.preventDefault(); call('openLink', a.href); } });

await refresh();
if (state.chats[0]) await openChat(state.chats[0].id); else welcome();

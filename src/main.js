import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, net, powerSaveBlocker, safeStorage, shell, Tray } from 'electron';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import electronUpdater from 'electron-updater';
import qrcode from 'qrcode-generator';
import { Harness } from './core/harness.js';
import { Remote, phoneCalls } from './core/remote.js';
import { Updates } from './core/updates.js';
import { cleanEnv, knowsKeyring, setAutostart, shellPath } from './core/linux.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const page = pathToFileURL(path.join(here, 'ui', 'index.html')).href;
const LINUX = process.platform === 'linux';
if (LINUX) {
  cleanEnv(process.env);
  if (!knowsKeyring(process.env) && !app.commandLine.hasSwitch('password-store')) app.commandLine.appendSwitch('password-store', 'gnome-libsecret');
}
if (process.env.HARNESS_DATA) app.setPath('userData', process.env.HARNESS_DATA);

let win;
let harness;
let remote;
let updates;
let tray;
let awake = null;
let quitting = false;

const calls = {
  state: () => harness.state(),
  set: (changes) => harness.set(changes),
  setKey: (id, key) => harness.setKey(id, key),
  setUrl: (id, url) => harness.setUrl(id, url),
  addProvider: (p) => harness.addProvider(p),
  removeProvider: (id) => harness.removeProvider(id),
  models: (id, fresh) => harness.models(id, fresh),
  setModel: (provider, id, changes) => harness.setModel(provider, id, changes),
  image: (chat, id) => harness.image(chat, id),
  addFile: (name, data) => harness.files.add(name, data),
  dropFile: (id) => harness.files.drop(id),
  reloadPlugins: () => harness.loadPlugins(),
  openPlugins: () => shell.openPath(harness.state().pluginFolder),
  chat: (id) => harness.chat(id),
  setReleases: (id, on) => harness.setReleases(id, on),
  createChat: (options) => harness.createChat(options),
  createFolder: (name) => harness.createFolder(name),
  deleteChat: (id) => harness.deleteChat(id),
  renameChat: (id, title) => harness.renameChat(id, title),
  // The answer arrives as events, so the window doesn't wait for it here.
  send: (id, text, options) => { harness.send(id, text, options); },
  queue: (id, text, options) => harness.queue(id, text, options),
  sendNow: (id, item) => { harness.sendNow(id, item); },
  unqueue: (id, item) => harness.unqueue(id, item),
  stop: (id) => harness.stop(id),
  setMode: (id, mode) => harness.setMode(id, mode),
  approve: (id, yes, always, values) => harness.approve(id, yes, always, values),
  showModel: (provider, id, on) => harness.showModel(provider, id, on),
  openFolder: (id, folder) => harness.openFolder(id, folder),
  askAgain: (tool) => harness.askAgain(tool),
  mcpAdd: (text, name) => harness.mcp.add(text, name),
  mcpRemove: (id) => harness.removeServer(id),
  mcpOn: (id, on) => harness.mcp.setOn(id, on),
  mcpTool: (id, tool, on) => harness.mcp.setTool(id, tool, on),
  mcpRetry: (id) => { harness.mcp.retry(id); },
  // Signing in waits for the person in their browser.
  mcpSignIn: (id) => { harness.mcp.signIn(id).catch((err) => { if (err.message !== 'Cancelled.') tell({ type: 'mcp', error: err.message }); }); },
  github: () => ({ ...harness.github.state(), folder: harness.repoFolder }),
  // Signing in waits for the person in their browser, so its progress arrives as events.
  githubSignIn: () => { harness.github.signIn().catch(() => {}); },
  githubCancel: () => harness.github.cancel(),
  githubSignOut: (login) => harness.github.signOut(login),
  githubUse: (login) => harness.github.use(login),
  githubRepos: () => harness.github.repos(),
  openRepo: (repo, account) => harness.openRepo(repo, account),
  repoFolder: (folder) => harness.setRepoFolder(folder),
  undo: (chat, id) => harness.undo(chat, id),
  undoJob: (chat, id, options) => harness.undoJob(chat, id, options),
  checkBalance: (id, asked) => harness.checkBalance(id, asked),
  pickFolder: async () => (await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'] })).filePaths[0] ?? null,
  update: () => updates.state(),
  updateCheck: () => { updates.check(); },
  updateInstall: () => updates.install(),
  phone: () => remote.state(),
  // Linking waits for the person in their browser, so its progress arrives as events.
  phoneLink: (address) => { remote.link(address).catch((err) => tell({ type: 'phone', error: err.message })); },
  phoneCancel: () => remote.cancel(),
  phoneOn: (on) => remote.setOn(on),
  phoneOptions: (options) => remote.setOptions(options),
  phoneUnlink: () => remote.unlink(),
  phoneRemove: (id) => remote.removeDevice(id),
  phoneNotify: (id, on) => remote.setNotify(id, on),
  phonePair: () => {
    const link = remote.pair();
    const qr = qrcode(0, 'M');
    qr.addData(link);
    qr.make();
    return { link, qr: `data:image/svg+xml;base64,${Buffer.from(qr.createSvgTag({ cellSize: 6, margin: 24, scalable: true })).toString('base64')}` };
  },
  openLink: (url) => { if (/^https:\/\//i.test(url)) shell.openExternal(url); },
};

ipcMain.handle('call', async (e, name, args) => {
  if (e.senderFrame?.url.split('#')[0] !== page || !Object.hasOwn(calls, name)) throw new Error('Not allowed.');
  try { return { value: await calls[name](...args) }; } catch (err) { return { error: err.message }; }
});

const tell = (event) => { if (win && !win.isDestroyed()) win.webContents.send('event', event); };

function show() {
  if (!win || win.isDestroyed()) return open();
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

/** While phone access is on, the app stays by the clock after its window is closed, and follows the person's choices. */
function phoneChanged() {
  const { on, awake: stay, autostart } = remote.options;
  if (on && !tray) {
    tray = new Tray(nativeImage.createFromPath(path.join(here, 'ui', 'logo.png')).resize({ width: 16, height: 16, quality: 'best' }));
    tray.setToolTip('NinjaCtrl Harness: phone access is on');
    tray.setContextMenu(Menu.buildFromTemplate([{ label: 'Open', click: show }, { label: 'Quit', click: () => app.quit() }]));
    tray.on('click', show);
  } else if (!on && tray) { tray.destroy(); tray = null; }
  if (on && stay && awake === null) awake = powerSaveBlocker.start('prevent-app-suspension');
  else if (!(on && stay) && awake !== null) { powerSaveBlocker.stop(awake); awake = null; }
  if (app.isPackaged && process.platform === 'win32') app.setLoginItemSettings({ openAtLogin: on && autostart, args: ['--hidden'] });
  if (app.isPackaged && LINUX) setAutostart(on && autostart, process.env.APPIMAGE ?? process.execPath).catch((err) => tell({ type: 'phone', error: `Starting with your desktop couldn't be set: ${err.message}` }));
  tell({ type: 'phone' });
}

function open(hidden = false) {
  win = new BrowserWindow({
    width: 1180, height: 800, minWidth: 720, minHeight: 520, backgroundColor: '#071c40', title: 'NinjaCtrl Harness', show: !hidden, ...(LINUX && { icon: path.join(here, 'ui', 'logo.png') }),
    webPreferences: { preload: path.join(here, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.on('close', (e) => { if (!quitting && remote.options.on) { e.preventDefault(); win.hide(); } });
  win.loadURL(page);
}

/** What replaces the installed app with a new version, or null where that isn't possible. */
function updaterHere() {
  if (!app.isPackaged) return null;
  if (process.platform === 'win32') return electronUpdater.autoUpdater;
  if (LINUX && process.env.APPIMAGE) return new electronUpdater.AppImageUpdater();
  return LINUX && existsSync(path.join(process.resourcesPath, 'package-type')) ? new electronUpdater.DebUpdater() : null;
}

async function start() {
  if (app.isPackaged) Menu.setApplicationMenu(null);
  if (LINUX && app.isPackaged) process.env.PATH = await shellPath(process.env);
  harness = new Harness({
    dataDir: app.getPath('userData'),
    lock: {
      available: () => safeStorage.isEncryptionAvailable(),
      encrypt: (s) => safeStorage.encryptString(s).toString('base64'),
      decrypt: (s) => safeStorage.decryptString(Buffer.from(s, 'base64')),
    },
    emit: (event) => { tell(event); remote?.send(event); },
    open: (url) => shell.openExternal(url),
    shrink: shrinkPicture,
    watchBalances: true,
    // Only for tests: stand-ins for GitHub, OpenRouter and the service that passes on notifications.
    fetch: (url, options) => net.fetch(!app.isPackaged && process.env.HARNESS_GITHUB ? String(url).replace('https://api.github.com', process.env.HARNESS_GITHUB).replace('https://fcm.googleapis.com', process.env.HARNESS_GITHUB).replace('https://openrouter.ai', process.env.HARNESS_GITHUB) : url, { ...options, credentials: 'omit' }),
  });
  await harness.start();
  remote = new Remote({
    dataDir: app.getPath('userData'), lock: harness.lock, uiDir: path.join(here, 'ui'), calls: phoneCalls(harness, () => updates), fetch: harness.fetch, changed: phoneChanged, chats: () => harness.state().chats,
    // Only for tests: a stand-in for Cloudflare's program.
    program: !app.isPackaged && process.env.HARNESS_TUNNEL ? { file: process.execPath, args: [process.env.HARNESS_TUNNEL], env: { ELECTRON_RUN_AS_NODE: '1' } } : null,
  });
  await remote.start();
  // Only for tests: a stand-in for the updater.
  const pretend = !app.isPackaged && process.env.HARNESS_UPDATER ? (await import(process.env.HARNESS_UPDATER)).default : null;
  updates = new Updates({
    updater: updaterHere() ?? pretend, password: app.isPackaged && LINUX && !process.env.APPIMAGE,
    // An AppImage opens its new version while this one is still closing.
    before: () => { if (process.env.APPIMAGE) app.releaseSingleInstanceLock(); },
    current: app.getVersion(), auto: () => harness.state().settings.autoUpdate, changed: () => { tell({ type: 'update' }); remote.send({ type: 'update' }); } });
  updates.start();
  phoneChanged();
  open(process.argv.includes('--hidden') && remote.options.on);
}

/** Pictures from attached zips, made small enough for every service. */
async function shrinkPicture({ data, type }) {
  let image = nativeImage.createFromBuffer(data);
  if (image.isEmpty()) return null;
  const { width, height } = image.getSize();
  if (Math.max(width, height) <= 1568 && data.length <= 1.1e6) return { data, type };
  if (Math.max(width, height) > 1568) image = image.resize({ [width >= height ? 'width' : 'height']: 1568, quality: 'best' });
  const png = image.toPNG();
  return png.length <= 1.1e6 ? { data: png, type: 'image/png' } : { data: image.toJPEG(88), type: 'image/jpeg' };
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', show);
  app.on('before-quit', () => { quitting = true; updates?.stop(); remote?.stop(); harness?.close(); });
  app.on('window-all-closed', () => app.quit());
  // Not a top-level await: Electron waits for this file to finish before it reports ready.
  app.whenReady().then(start).catch((err) => { dialog.showErrorBox('NinjaCtrl Harness could not start', err.message); app.quit(); });
}

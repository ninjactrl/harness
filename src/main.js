import { app, BrowserWindow, dialog, ipcMain, Menu, net, safeStorage, shell } from 'electron';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Harness } from './core/harness.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const page = pathToFileURL(path.join(here, 'ui', 'index.html')).href;
if (process.env.HARNESS_DATA) app.setPath('userData', process.env.HARNESS_DATA);

let win;
let harness;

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
  reloadPlugins: () => harness.loadPlugins(),
  openPlugins: () => shell.openPath(harness.state().pluginFolder),
  chat: (id) => harness.chat(id),
  createChat: (options) => harness.createChat(options),
  deleteChat: (id) => harness.deleteChat(id),
  // The answer arrives as events, so the window doesn't wait for it here.
  send: (id, text, options) => { harness.send(id, text, options); },
  stop: (id) => harness.stop(id),
  setMode: (id, mode) => harness.setMode(id, mode),
  approve: (id, yes) => harness.approve(id, yes),
  undo: (chat, id) => harness.undo(chat, id),
  pickFolder: async () => (await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'] })).filePaths[0] ?? null,
  openLink: (url) => { if (/^https:\/\//i.test(url)) shell.openExternal(url); },
};

ipcMain.handle('call', async (e, name, args) => {
  if (e.senderFrame?.url.split('#')[0] !== page || !Object.hasOwn(calls, name)) throw new Error('Not allowed.');
  try { return { value: await calls[name](...args) }; } catch (err) { return { error: err.message }; }
});

function open() {
  win = new BrowserWindow({
    width: 1180, height: 800, minWidth: 720, minHeight: 520, backgroundColor: '#071c40', title: 'NinjaCtrl Harness',
    webPreferences: { preload: path.join(here, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.loadURL(page);
}

async function start() {
  if (app.isPackaged) Menu.setApplicationMenu(null);
  harness = new Harness({
    dataDir: app.getPath('userData'),
    lock: {
      available: () => safeStorage.isEncryptionAvailable(),
      encrypt: (s) => safeStorage.encryptString(s).toString('base64'),
      decrypt: (s) => safeStorage.decryptString(Buffer.from(s, 'base64')),
    },
    emit: (event) => { if (win && !win.isDestroyed()) win.webContents.send('event', event); },
    fetch: (url, options) => net.fetch(url, { ...options, credentials: 'omit' }),
  });
  await harness.start();
  open();
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => { if (win.isMinimized()) win.restore(); win.focus(); });
  app.on('window-all-closed', () => app.quit());
  // Not a top-level await: Electron waits for this file to finish before it reports ready.
  app.whenReady().then(start).catch((err) => { dialog.showErrorBox('NinjaCtrl Harness could not start', err.message); app.quit(); });
}

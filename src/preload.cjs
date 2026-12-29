const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('harness', {
  call: (name, ...args) => ipcRenderer.invoke('call', name, args),
  onEvent: (fn) => ipcRenderer.on('event', (_e, event) => fn(event)),
});

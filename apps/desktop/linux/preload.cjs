const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('lumeDesktop', {
  invoke: (command, args = {}) => ipcRenderer.invoke('lume:assistance', command, args),
});
ipcRenderer.on('lume:open-code', (_event, code) => {
  window.dispatchEvent(new CustomEvent('lume:open-code', { detail: code }));
});

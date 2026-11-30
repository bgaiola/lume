const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('lumeDesktop', {
  invoke: (command, args = {}) => ipcRenderer.invoke('lume:assistance', command, args),
});

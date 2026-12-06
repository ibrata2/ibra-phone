'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');

const call = (ch, ...a) => ipcRenderer.invoke(ch, ...a).then(r => {
  if (!r.ok) throw new Error(r.error);
  return r.data;
});

contextBridge.exposeInMainWorld('ibra', {
  call,
  on: (ch, fn) => {
    const l = (_e, v) => fn(v);
    ipcRenderer.on(ch, l);
    return () => ipcRenderer.removeListener(ch, l);
  },
  filePath: f => (webUtils && webUtils.getPathForFile ? webUtils.getPathForFile(f) : f.path)
});

// The only things a page may ask this app. The app checks again who is asking.
const { contextBridge, ipcRenderer } = require('electron');
const call = async (name, ...a) => { const r = await ipcRenderer.invoke('afterglow', name, ...a); if (r?.error) throw new Error(r.error); return r?.value; };
contextBridge.exposeInMainWorld('AfterglowDesktop', {
  list: () => call('list'), get: (ids, quality) => call('get', ids, quality), remove: item => call('remove', item), stop: item => call('stop', item), retry: item => call('retry', item),
  state: () => call('state'), update: () => call('update'), check: () => call('check'), install: () => call('install'), go: (where, item) => call('go', where, item), connect: address => call('connect', address), scan: () => call('scan'),
  on: f => { const h = (_, what) => f(what); ipcRenderer.on('afterglow', h); return () => ipcRenderer.removeListener('afterglow', h); },
});

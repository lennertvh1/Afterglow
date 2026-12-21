// Afterglow for Windows and macOS. With a connection it shows your server; without one it shows what is kept here.
import { app, BrowserWindow, Menu, Notification, ipcMain, net, powerSaveBlocker, protocol, session, shell } from 'electron';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, rename, stat, statfs, writeFile } from 'node:fs/promises';
import { Updater } from './update.mjs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { Queue } from './queue.mjs';
import { Shelf } from './shelf.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url)), UI = path.join(HERE, 'ui'), LOCAL = 'afterglow://app', mac = process.platform === 'darwin';
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json' };
const CSP = "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; media-src 'self' blob:; font-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'";
protocol.registerSchemesAsPrivileged([{ scheme: 'afterglow', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }]);
if (process.env.AFTERGLOW_HOME) app.setPath('userData', process.env.AFTERGLOW_HOME);
if (!app.requestSingleInstanceLock()) app.quit();

let updater, win, shelf, queue, config = { server: null, profile: null }, reach = false, offline = false, awake = null;
const home = (...p) => path.join(app.getPath('userData'), ...p), tell = what => { if (win && !win.isDestroyed()) win.webContents.send('afterglow', what); };
const saveConfig = async () => { await writeFile(home('config.json.new'), JSON.stringify(config)); await rename(home('config.json.new'), home('config.json')); };
const me = () => config.profile?.id || null;

// ---------- The server ----------
const ses = () => session.defaultSession;
let refused = 0; // how often the system itself said no, without anything going out
async function hello(origin, ms = 4000) { try { const r = await ses().fetch(`${origin}/api/health`, { credentials: 'omit', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(ms) }), j = r.ok && await r.json(); return j?.app === 'afterglow' ? j : null; } catch (e) { if (/ERR_ADDRESS_UNREACHABLE|ERR_NETWORK_ACCESS_DENIED/.test(e?.message)) refused++; return null; } }
const BLOCKED = 'macOS is keeping Afterglow away from your network. Open System Settings > Privacy & Security > Local Network, turn Afterglow off and on again, and then restart Afterglow.';
const ask = (p, o = {}) => ses().fetch(config.server + p, { redirect: 'error', cache: 'no-store', credentials: 'include', ...o, headers: { ...(o.body ? { 'content-type': 'application/json' } : {}), ...o.headers } });
// Tells what was watched here and hears where everything stands. Runs now and then, and right after the connection returns.
let syncing = null; const sync = () => syncing ??= (async () => {
  const up = !!config.server && !!await hello(config.server); if (up !== reach) { reach = up; tell({ type: 'reach', up }); } if (!up) return;
  const a = await ask('/api/auth').then(r => r.ok ? r.json() : null).catch(() => null); if (!a || a.mode !== 'own') return;
  // Signed out on purpose: then the kept videos are not shown without a connection either.
  const p = a.profile ? { id: a.profile.id, name: a.profile.name, hue: a.profile.hue, account: a.account.name } : a.account ? config.profile : null; if (JSON.stringify(p) !== JSON.stringify(config.profile)) { config.profile = p; await saveConfig(); tell({ type: 'list' }); } if (!a.profile) return;
  const id = a.profile.id, events = shelf.pending(id), changed = shelf.mine.changed[id];
  const r = await ask('/api/downloads/sync', { method: 'POST', body: JSON.stringify({ profile: id, events: events.map(e => e.send), items: shelf.list(id).map(i => i.item) }) }); if (r.ok) { await shelf.told(id, events, await r.json()); if (events.length) tell({ type: 'synced', count: events.length }); }
  if (changed && Object.keys(changed).length) { const x = await ask('/api/settings', { method: 'PUT', body: JSON.stringify(changed) }); if (x.ok || x.status === 400) delete shelf.mine.changed[id]; } const s = await ask('/api/settings'); if (s.ok && !shelf.mine.changed[id]) { shelf.mine.settings[id] = await s.json(); await shelf.save('mine'); }
  queue.run(id); await news();
})().catch(() => {}).finally(() => { syncing = null; });

// New episodes, shown by the system. Only what arrived since the last look; the first time nothing.
let lastNews = 0; async function news() {
  if (Date.now() - lastNews < 5 * 60e3) return; lastNews = Date.now(); const r = await ask(`/api/news${config.newsSince ? `?since=${config.newsSince}` : ''}`).then(x => x.ok ? x.json() : null).catch(() => null); if (!r) return;
  const first = !config.newsSince; config.newsSince = r.now; await saveConfig(); if (first || !Notification.isSupported()) return; const shows = new Map(); for (const n of r.list || []) (shows.get(n.series) || shows.set(n.series, []).get(n.series)).push(n);
  for (const [series, l] of shows) { const one = l.length === 1 && l[0], n = new Notification({ title: l[0].show, body: one ? `S${one.season} E${one.episode} ${one.title} is ready to watch.` : `${l.length} new episodes are ready to watch.`, silent: false }); n.on('click', () => { if (!win) return; if (win.isMinimized()) win.restore(); win.show(); win.focus(); if (reach) win.loadURL(`${config.server}/title/${series}`).catch(() => {}); }); n.show(); }
}

// Looks around on the home network.
async function scan() {
  const out = new Set(), todo = []; for (const list of Object.values(os.networkInterfaces())) for (const i of list || []) if (i.family === 'IPv4' && !i.internal && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(i.address)) { const b = i.address.split('.').slice(0, 3).join('.'); for (let n = 1; n < 255; n++) for (const port of [8420, 8421]) todo.push(`http://${b}.${n}:${port}`); }
  const total = todo.length, from = Date.now(); refused = 0;
  await Promise.all([...Array(80)].map(async () => { for (let u; (u = todo.pop());) if ((await hello(u, 1500))?.tv) out.add(u); }));
  // Addresses without a computer answer slowly with silence; a block answers everything at once.
  if (mac && !out.size && total && refused > total * .9 && Date.now() - from < 6000) throw new Error(BLOCKED); return [...out];
}
async function connect(text) {
  let u; try { u = new URL(/^https?:\/\//i.test(text) ? text.trim() : `http://${String(text).trim()}`); } catch { throw new Error('That is not an address.'); } if (!/^https?:$/.test(u.protocol) || u.username || u.password) throw new Error('That is not an address.');
  refused = 0; const h = await hello(u.origin, 6000); if (!h && mac && refused) throw new Error(BLOCKED); if (!h) throw new Error('There is no Afterglow at that address. Is it on, and are you on the same network?'); if (!h.tv) throw new Error('That Afterglow still runs on Jellyfin. This app needs the version that works by itself.');
  if (config.server !== u.origin) { config.server = u.origin; config.profile = null; await saveConfig(); } reach = true; await online(); return true;
}

// ---------- The window ----------
const online = () => { offline = false; return win.loadURL(`${config.server}/`).catch(() => {}); }, away = (p = '/') => { offline = true; return win.loadURL(LOCAL + p).catch(() => {}); }, choose = () => { offline = true; return win.loadURL(`${LOCAL}/_start`).catch(() => {}); };
const mineUrl = u => { try { const x = new URL(u); return x.origin === config.server || (x.protocol === 'afterglow:' && x.host === 'app'); } catch { return false; } };
async function open() {
  win = new BrowserWindow({ width: 1360, height: 860, minWidth: 420, minHeight: 480, backgroundColor: '#17100d', title: 'Afterglow', autoHideMenuBar: true, show: false, webPreferences: { preload: path.join(HERE, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false, enableBlinkFeatures: 'AudioVideoTracks' } });
  win.once('ready-to-show', () => win.show()); const w = win.webContents;
  w.setWindowOpenHandler(({ url }) => { if (/^https:\/\//.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  for (const e of ['will-navigate', 'will-redirect']) w.on(e, ev => { if (!mineUrl(ev.url)) ev.preventDefault(); }); w.on('will-attach-webview', e => e.preventDefault());
  w.on('did-fail-load', (_, code, text, url, main) => { if (main && code !== -3 && !url.startsWith(LOCAL)) { reach = false; away(); } });
  w.on('media-started-playing', () => { awake ??= powerSaveBlocker.start('prevent-display-sleep'); }); const rest = () => { if (awake != null) powerSaveBlocker.stop(awake); awake = null; }; w.on('media-paused', rest); w.on('did-navigate', rest); win.on('closed', () => { rest(); win = null; });
  if (!config.server) return choose(); reach = !!await hello(config.server); return reach ? online() : away();
}

// ---------- What pages may ask ----------
const calls = {
  list: async () => { const s = await statfs(home()).catch(() => null), p = me(); return { items: p ? shelf.list(p) : [], queue: p ? queue.view(p) : [], used: p ? shelf.list(p).reduce((n, i) => n + (i.size || 0), 0) : 0, free: s ? s.bavail * s.bsize : null, reach, waiting: p ? shelf.mine.events.filter(e => e.profile === p).length : 0 }; },
  get: async (ids, quality) => { await sync(); if (!me() || !reach) throw new Error('The server is not responding.'); return queue.add(me(), ids, quality); },
  remove: async item => { if (me()) await shelf.drop(me(), item); tell({ type: 'list' }); }, stop: async item => { if (me()) await queue.stop(me(), item); }, retry: async item => { if (me()) await queue.retry(me(), item); },
  state: async () => ({ server: config.server, reach, offline, version: app.getVersion() }),
  go: async (where, item) => { if (where === 'offline') await away(/^[0-9a-f]{32}$/.test(item) ? `/watch/${item}` : '/'); else if (where === 'online') { if (!config.server) return choose(); reach = !!await hello(config.server); if (!reach) throw new Error('The server is still not responding.'); await syncing; await sync(); await online(); } else if (where === 'server') await choose(); },
  connect, scan,
  update: async () => updater.view(), check: async () => { await updater.check(true); return updater.view(); }, install: async () => updater.install(),
};
ipcMain.handle('afterglow', async (e, name, ...a) => {
  // Only the top page of your own server or of the app itself.
  const f = e.senderFrame; if (!f || f !== e.sender.mainFrame || !mineUrl(f.url) || !Object.hasOwn(calls, name)) return { error: 'Not allowed.' }; if ((name === 'connect' || name === 'scan') && !f.url.startsWith(`${LOCAL}/`)) return { error: 'Not allowed.' };
  try { return { value: await calls[name](...a) }; } catch (x) { return { error: x.message }; }
});

// ---------- Without a connection: the same screens, answered from this computer ----------
const json = (status, body) => new Response(body == null ? null : JSON.stringify(body), { status: body == null ? 204 : status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
async function send(req, { file, type }, head = {}) {
  const st = await stat(file).catch(() => null); if (!st?.isFile()) return json(404, { error: 'Not found.' }); const r = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get('range') || ''); let from = 0, to = st.size - 1, status = 200; const h = { 'content-type': type, 'accept-ranges': 'bytes', 'x-content-type-options': 'nosniff', 'cache-control': 'no-store', ...head };
  if (r && (r[1] || r[2])) { if (r[1]) { from = +r[1]; if (r[2]) to = Math.min(to, +r[2]); } else from = Math.max(0, st.size - +r[2]); if (from > to) return new Response(null, { status: 416, headers: { 'content-range': `bytes */${st.size}` } }); status = 206; h['content-range'] = `bytes ${from}-${to}/${st.size}`; }
  h['content-length'] = String(to - from + 1); return new Response(st.size ? Readable.toWeb(createReadStream(file, { start: from, end: to })) : null, { status, headers: h });
}
async function local(req) {
  const u = new URL(req.url), p = decodeURIComponent(u.pathname), id = me(); if (u.host !== 'app') return json(404, { error: 'Not found.' });
  if (p === '/_start') return send(req, { file: path.join(HERE, 'start.html'), type: TYPES['.html'] }, { 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'self'; img-src 'self'" }); if (p === '/_start.js') return send(req, { file: path.join(HERE, 'start.js'), type: TYPES['.js'] });
  const body = async () => { try { return JSON.parse(await req.text()); } catch { return {}; } };
  if (p === '/api/auth') { const who = config.profile && { id, name: config.profile.name, hue: config.profile.hue, pin: false }; return json(200, { mode: 'own', offline: true, setup: false, passkeys: false, account: who ? { id: 'offline', name: config.profile.account, role: 'member' } : null, profile: who, choose: false, profiles: who ? [who] : [], scan: null }); }
  if (p.startsWith('/api/') || p.startsWith('/jf/')) {
    if (!id) return json(401, { error: 'Sign in once while you are connected.' });
    if (p === '/api/settings') { if (req.method === 'PUT') { const b = await body(); shelf.mine.settings[id] = { ...shelf.mine.settings[id], ...b }; shelf.mine.changed[id] = { ...shelf.mine.changed[id], ...b }; await shelf.save('mine'); } return json(200, shelf.mine.settings[id] || {}); }
    if (p === '/api/downloads') return json(200, { list: [], more: false, admin: false }); if (p.startsWith('/api/')) return json(503, { error: 'This needs your server.' });
    const f = await shelf.file(id, p.slice(3)); if (f) return send(req, f); return json(200, shelf.call(id, req.method, p.slice(3), u.searchParams, req.method === 'POST' ? await body() : null));
  }
  const file = path.join(UI, path.normalize(p)), inside = file.startsWith(UI + path.sep), ext = path.extname(p); return send(req, { file: inside && ext ? file : path.join(UI, 'index.html'), type: TYPES[ext] || TYPES['.html'] }, { 'content-security-policy': CSP });
}

function menu() {
  const go = (label, where, accelerator) => ({ label, accelerator, click: () => calls.go(where).catch(() => {}) });
  Menu.setApplicationMenu(Menu.buildFromTemplate([...(mac ? [{ role: 'appMenu' }] : []), { label: mac ? 'File' : 'Afterglow', submenu: [go('On This Computer', 'offline'), go('Connect to Server', 'online'), go('Change Server', 'server'), { type: 'separator' }, mac ? { role: 'close' } : { role: 'quit' }] }, { role: 'editMenu' }, { label: 'View', submenu: [{ role: 'reload' }, { type: 'separator' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' }] }, { role: 'windowMenu' }]));
}

app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } }); app.on('window-all-closed', () => app.quit());
// Nothing that was watched may get lost on the way out.
let closing = false; app.on('before-quit', e => { if (closing || !shelf) return; e.preventDefault(); closing = true; Promise.race([shelf.writing, new Promise(r => setTimeout(r, 2000))]).finally(() => app.quit()); });
app.whenReady().then(async () => {
  await mkdir(home(), { recursive: true }); try { config = { ...config, ...JSON.parse(await readFile(home('config.json'), 'utf8')) }; } catch { /* first start */ }
  shelf = await new Shelf(home('library')).open(); let soon; queue = await new Queue({ shelf, file: home('queue.json'), ask, changed: () => { soon ??= setTimeout(() => { soon = null; tell({ type: 'list' }); }, 150); } }).open();
  ses().setUserAgent(ses().getUserAgent().replace(/ Electron\/\S+/, '').replace(/ [Aa]fterglow\S*\/\S+/, '') + ` AfterglowDesktop/${app.getVersion()} (${mac ? 'Mac' : process.platform === 'win32' ? 'Windows' : 'Linux'})`);
  ses().setPermissionRequestHandler((w, what, ok, d) => ok(['fullscreen', 'clipboard-sanitized-write', 'notifications'].includes(what) && mineUrl(d.requestingUrl))); ses().setPermissionCheckHandler((w, what, origin) => ['fullscreen', 'clipboard-sanitized-write'].includes(what) && mineUrl(origin));
  protocol.handle('afterglow', req => local(req).catch(e => json(e.status || 500, { error: e.status ? e.message : 'Something went wrong in the app.' })));
  if (process.platform === 'win32') app.setAppUserModelId('io.github.lennertvh1.afterglow');
  updater = new Updater({ dir: home('update'), version: app.getVersion(), feed: process.env.AFTERGLOW_UPDATE_URL, fetch: (u, o) => net.fetch(u, o), changed: () => tell({ type: 'update' }), quit: () => app.quit(), exe: app.getPath('exe'), packaged: app.isPackaged || !!process.env.AFTERGLOW_UPDATE_URL });
  menu(); await open(); await sync(); setInterval(sync, 20000); updater.start(); setInterval(() => { if (reach && queue.list.some(q => q.state === 'server') && me()) queue.run(me()); }, 3000);
});

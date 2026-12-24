import http from 'node:http';
import https from 'node:https';
import { readFile, stat } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { JsonFile, TvMaze, buildCalendar } from './tv.mjs';
import { Session, device, discover, sessionFor, stopAll } from './cast.mjs';
import { Activity, browserName } from './activity.mjs';
import { Own } from './own/own.mjs';
import { restoreIfAsked } from './own/backup.mjs';
import { Attempts } from './own/auth.mjs';
import { Visits, allowed, proxies, tokenOf, visitor } from './guard.mjs';

const root = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 8420);
const JELLYFIN = new URL(process.env.JELLYFIN_URL || 'http://127.0.0.1:8096');
// Without a Jellyfin address, Afterglow runs on its own: accounts, library and progress live here.
const OWN = !process.env.JELLYFIN_URL;
if (OWN) process.umask(0o077); // only this user may read the accounts
const DATA = process.env.DATA_DIR || path.join(root, 'data');
const DIST = path.join(root, 'dist');
// A restore chosen in Settings is put in place before anything is read.
if (OWN) await restoreIfAsked(DATA);
const basePath = JELLYFIN.pathname.replace(/\/$/, '');
const client = JELLYFIN.protocol === 'https:' ? https : http;
const agent = new client.Agent({ keepAlive: true, maxSockets: 128 });

const follows = await new JsonFile(path.join(DATA, 'follows.json'), {}).load();
const settings = await new JsonFile(path.join(DATA, 'settings.json'), {}).load();
const visits = new Visits(await new JsonFile(path.join(DATA, 'sessions.json'), {}).load()), attempts = new Attempts(), trusted = proxies(process.env.TRUST_PROXY);
const maze = new TvMaze(path.join(DATA, 'tv-cache.json'), { base: process.env.TVMAZE_URL || undefined });
await maze.load();
const activity = new Activity(await new JsonFile(path.join(DATA, 'activity.json'), { list: [] }).load(), (u, id) => OWN ? own.call(u.id, 'GET', `/Items/${id}`, new URLSearchParams()) : jf(u.token, `/Items/${encodeURIComponent(id)}?userId=${u.id}`));
const dirs = (v, d) => (v || d).split(':').map(x => x.trim()).filter(Boolean);
const own = OWN && new Own({
  data: DATA, maze, folders: { roots: dirs(process.env.MEDIA_ROOT, '/media'), first: { shows: dirs(process.env.SHOWS_DIR, '/media/shows'), movies: dirs(process.env.MOVIES_DIR, '/media/movies') }, preset: !!(process.env.SHOWS_DIR || process.env.MOVIES_DIR) }, tmdb: { env: process.env.TMDB_API_KEY || null, file: path.join(root, 'tmdb.key'), base: process.env.TMDB_URL || undefined },
  publicUrl: process.env.PUBLIC_URL || null, trustProxy: process.env.TRUST_PROXY || null, backupDir: process.env.BACKUP_DIR || null, backupFiles: ['settings.json', 'follows.json', 'activity.json'], wants: id => settings.data[id]?.notify !== false, onRestart: () => process.kill(process.pid, 'SIGTERM'), deviceName: browserName, activity: () => activity,
  onProfileGone: id => { delete follows.data[id]; delete settings.data[id]; follows.save(); settings.save(); activity.clear(id); },
});
// Emergency exit for a forgotten password, from the command line of the server.
if (process.argv[2] === 'reset-password') {
  if (!own || !process.argv[3]) { console.error('Usage: node server.mjs reset-password <name>, with the new password on standard input.'); process.exit(1); }
  let pw = ''; for await (const c of process.stdin) pw += c; try { await own.auth.resetPassword(process.argv[3], pw.replace(/\r?\n$/, '')); console.log('Password changed. All devices are signed out.'); process.exit(0); } catch (e) { console.error(e.message); process.exit(1); }
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const CSP = "default-src 'self'; img-src 'self' data: blob: https://static.tvmaze.com; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'self'; form-action 'self'";

// Nothing that comes from Jellyfin or the media folders may run as a page of its own.
const CSP_MEDIA = "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'";

class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const json = (res, status, body) => {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  res.end(JSON.stringify(body));
};

// --- Proxy to Jellyfin ----------------------------------------------------
const HOP = new Set(['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade', 'host', 'cookie', 'expect', 'content-length']);
// opts.body: the request body, always read completely first, so slow senders never hold a connection to Jellyfin. opts.done(status, response): called afterwards, for the activity log.
function proxy(req, res, url, opts = {}) {
  const headers = {};
  for (const [k, v] of Object.entries(req.headers)) if (!HOP.has(k)) headers[k] = v;
  headers.host = JELLYFIN.host;
  headers['x-forwarded-for'] = [req.headers['x-forwarded-for'], req.socket.remoteAddress].filter(Boolean).join(', ');
  if (opts.body) headers['content-length'] = opts.body.length;
  if (opts.tap) delete headers['accept-encoding'];
  const up = client.request({
    protocol: JELLYFIN.protocol, hostname: JELLYFIN.hostname, port: JELLYFIN.port || undefined, agent,
    method: req.method, path: basePath + url.pathname.slice(3) + url.search, headers,
  }, r => {
    const out = {};
    for (const [k, v] of Object.entries(r.headers)) if ((k === 'content-length' || !HOP.has(k)) && k !== 'set-cookie' && k !== 'content-security-policy' && k !== 'x-content-type-options') out[k] = v;
    res.writeHead(r.statusCode, out);
    r.pipe(res);
    if (opts.done) { const parts = []; let n = 0; r.on('data', c => { if (opts.tap && (n += c.length) < 262144) parts.push(c); }); r.on('end', () => Promise.resolve(opts.done(r.statusCode, Buffer.concat(parts))).catch(() => {})); }
    r.on('error', () => res.destroy());
  });
  up.on('error', e => {
    if (res.destroyed) return;
    if (res.headersSent) return res.destroy();
    console.error('Jellyfin:', e.message);
    json(res, 502, { error: 'Jellyfin cannot be reached.' });
  });
  res.on('close', () => up.destroy());
  up.end(opts.body);
}

async function jf(token, p, { method = 'GET', body } = {}) {
  if (OWN) { const who = own.auth.readTicket(token), u = new URL(p, 'http://own'); if (!who) throw new HttpError(401, 'Your session has expired.'); return own.call(who.id, method, u.pathname, u.searchParams, body, token); }
  const r = await fetch(`${JELLYFIN.origin}${basePath}${p}`, {
    method, body: body && JSON.stringify(body),
    headers: { ...(body ? { 'content-type': 'application/json' } : {}), authorization: `MediaBrowser Client="Afterglow", Device="Server", DeviceId="afterglow-server", Version="1.0.0", Token="${token}"` },
    signal: AbortSignal.timeout(20000),
  }).catch(() => { throw new HttpError(502, 'Jellyfin cannot be reached.'); });
  if (r.status === 401 || r.status === 403) throw new HttpError(401, 'Your session has expired.');
  if (!r.ok) throw new HttpError(502, `Jellyfin returned status ${r.status}.`);
  const text = await r.text();
  return text ? JSON.parse(text) : null;
}

// --- Casting: the server talks to the TV, the browser is the remote ---
const castIo = {
  fmp4: OWN,
  port: PORT, call: jf, seen: (user, kind, body, tv) => activity.playback(user, kind, body, tv).catch(() => {}),
  autoplay: id => settings.data[id]?.autoplay !== false,
  directUrl: (item, src, play, token) => `/jf/Videos/${item.Id}/stream.${src.Container?.split(',')[0] || 'mp4'}?static=true&mediaSourceId=${src.Id}&playSessionId=${play.PlaySessionId}&deviceId=afterglow-server&ApiKey=${token}`,
  // The next episode keeps the language of the one before; track numbers can differ per file.
  pick: (_, next, sel, src) => {
    const lang = (type, n) => src.MediaStreams.find(s => s.Type === type && s.Index === n)?.Language, list = next.MediaSources?.[0]?.MediaStreams || [];
    const find = (type, n) => lang(type, n) ? list.find(s => s.Type === type && s.Language === lang(type, n) && !s.IsForced)?.Index : undefined;
    return { audio: find('Audio', sel.audio), sub: sel.sub < 0 ? -1 : find('Subtitle', sel.sub) };
  },
};

// --- Who is asking? Every request needs a valid Jellyfin token. ---
// A session that was not used for a long time ends, also at Jellyfin itself.
function alive(token) {
  if (!visits.expired(token)) return;
  sessions.delete(token); visits.block(token);
  jf(token, '/Sessions/Logout', { method: 'POST' }).then(() => visits.forget(token), e => { if (e.status === 401) visits.forget(token); });
  throw new HttpError(401, 'Your session has expired.');
}
const sessions = new Map();
const whoami = req => OWN ? own.who(req) : byToken((req.headers['x-afterglow-token'] || '').trim());
async function byToken(token) {
  if (!/^[A-Za-z0-9]{16,128}$/.test(token)) throw new HttpError(401, 'Sign in first.');
  if (!OWN) alive(token);
  const hit = sessions.get(token);
  if (hit && Date.now() - hit.at < 60e3) { visits.touch(token); return hit; }
  const u = await jf(token, '/Users/Me');
  if (sessions.size > 500) sessions.clear();
  const s = { at: Date.now(), token, id: u.Id, name: u.Name, admin: !!u.Policy?.IsAdministrator };
  sessions.set(token, s); visits.touch(token);
  return s;
}
// --- Activity: note what passes through, then let it continue unchanged ---
async function rawBody(req, max = 262144) { const parts = []; let n = 0; for await (const c of req) { if ((n += c.length) > max) throw new HttpError(413, 'Too much data.'); parts.push(c); } return Buffer.concat(parts); }
const parse = b => { try { return JSON.parse(b.toString('utf8')); } catch { return null; } };
async function watched(req, res, url) {
  const p = url.pathname.slice(3), ip = visitor(req, trusted).ip, token = tokenOf(req, url), who = () => byToken(token || ''), device = browserName(req.headers['user-agent']);
  if (!allowed(req.method, p) || token === null) throw new HttpError(403, 'Not allowed.');
  if (req.method === 'POST' && /^\/Users\/AuthenticateByName$/i.test(p)) {
    // Only the outcome is kept, never what was typed.
    const body = await rawBody(req, 8192), keys = [`name:${String(parse(body)?.Username ?? '').normalize('NFKC').trim().toLowerCase().slice(0, 64)}`, `ip:${ip}`];
    attempts.guard(...keys); attempts.miss(...keys);
    return proxy(req, res, url, { body, tap: true, done: (status, b) => {
      const u = status === 200 && parse(b)?.User;
      if (u) { attempts.clear(...keys); activity.add({ id: u.Id, name: u.Name }, 'signin', { device, ip }); } else if (status === 401) activity.add(null, 'denied', { device, ip });
    } });
  }
  // A token that is new here is checked first, so only real sessions are remembered.
  if (token) { alive(token); if (visits.known(token)) visits.touch(token); else await byToken(token); }
  const body = req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS' ? undefined : await rawBody(req);
  if (token && /^\/Sessions\/Logout$/i.test(p)) {
    // Signed out here right away, also when Jellyfin does not answer.
    sessions.delete(token); visits.block(token);
    return proxy(req, res, url, { body, done: status => { sessions.delete(token); if (status < 300 || status === 401) visits.forget(token); } });
  }
  const play = req.method === 'POST' && /^\/Sessions\/Playing(\/Progress|\/Stopped)?$/i.exec(p);
  if (play) return proxy(req, res, url, { body, done: async status => { if (status < 300) await activity.playback(await who(), play[1] || '', parse(body), device); } });
  const mark = (req.method === 'POST' || req.method === 'DELETE') && /^\/User(Favorite|Played)Items\/([A-Za-z0-9-]+)$/i.exec(p);
  if (mark) return proxy(req, res, url, { body, done: async status => { if (status < 300) await activity.mark(await who(), mark[1].toLowerCase() === 'favorite' ? 'list' : 'watched', req.method === 'POST', mark[2]); } });
  proxy(req, res, url, { body });
}

const libCache = new Map();
async function librarySeries(u) {
  const c = libCache.get(u.id);
  if (c && Date.now() - c.at < 120e3) return c.items;
  const r = await jf(u.token, `/Items?userId=${u.id}&includeItemTypes=Series&recursive=true&fields=ProviderIds&enableImages=false`);
  libCache.set(u.id, { at: Date.now(), items: r.Items });
  return r.Items;
}
const epCache = new Map();
async function ownedEpisodes(u, seriesId) {
  const k = `${u.id}:${seriesId}`, c = epCache.get(k);
  if (c && Date.now() - c.at < 120e3) return c.map;
  const r = await jf(u.token, `/Shows/${encodeURIComponent(seriesId)}/Episodes?userId=${u.id}&isMissing=false&enableImages=false`);
  const map = new Map();
  for (const e of r.Items) for (let n = e.IndexNumber; n <= (e.IndexNumberEnd || e.IndexNumber); n++)
    map.set(`${e.ParentIndexNumber}x${n}`, { id: e.Id, played: !!e.UserData?.Played });
  if (epCache.size > 2000) epCache.clear();
  epCache.set(k, { at: Date.now(), map });
  return map;
}

// Every setting with the values it may have; anything else is refused.
const LANGS = ['', 'eng', 'dut', 'fre', 'ger', 'spa'];
const ALLOWED = { autoplay: [true, false], countdown: [5, 10, 15], nextCard: [15, 30, 45, 60], skipIntro: [true, false], audio: LANGS, subs: [...LANGS, 'off'], subSize: [80, 100, 125, 150], subLift: [4, 10, 16, 24], subBg: [true, false], subColor: ['white', 'yellow'], notify: [true, false] };
async function readBody(req) {
  let s = ''; for await (const c of req) { s += c; if (s.length > 4096) throw new HttpError(413, 'Too much data.'); }
  let v; try { v = JSON.parse(s); } catch { v = null; }
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new HttpError(400, 'Invalid data.');
  return v;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
async function api(req, res, url) {
  const p = url.pathname.slice(4), m = req.method;
  if (p === '/health') return json(res, 200, { ok: true, app: 'afterglow', tv: OWN ? 1 : 0 });
  if (OWN && (p === '/downloads' || p.startsWith('/downloads/'))) return own.downloadsApi(req, res, url);
  if (OWN && (p === '/auth' || p.startsWith('/auth/'))) return own.authApi(req, res, url);
  if (p === '/auth') return json(res, 200, { mode: 'jellyfin' });
  const u = await whoami(req);
  // One list per user, keyed by Jellyfin user id.
  const mine = follows.data[u.id] || [];

  if (p === '/settings' && m === 'GET') return json(res, 200, settings.data[u.id] || {});
  if (p === '/settings' && m === 'PUT') {
    const wanted = Object.entries(await readBody(req));
    if (wanted.some(([k, v]) => !Object.hasOwn(ALLOWED, k) || !ALLOWED[k].includes(v))) throw new HttpError(400, 'Unknown setting.');
    settings.data[u.id] = { ...settings.data[u.id], ...Object.fromEntries(wanted) };
    await settings.save();
    return json(res, 200, settings.data[u.id]);
  }
  if (p === '/cast' && m === 'GET') return json(res, 200, sessionFor(u.id)?.view() || null);
  if (p === '/cast/devices' && m === 'GET') return json(res, 200, (await discover()).map(({ id, name, model }) => ({ id, name, model })));
  if (p === '/cast' && m === 'POST') {
    const b = await readBody(req), num = v => Number.isInteger(v) ? v : undefined;
    if (b.action) {
      const s = sessionFor(u.id); if (!s) throw new HttpError(409, 'Nothing is playing on the TV.');
      if (!['play', 'pause', 'seek', 'volume', 'mute', 'next', 'stop'].includes(b.action)) throw new HttpError(400, 'Unknown action.');
      await s.control(b.action, b.value).catch(e => { throw new HttpError(502, e.message); });
    } else {
      if (!/^[A-Za-z0-9-]{1,64}$/.test(b.itemId || '')) throw new HttpError(400, 'Invalid data.');
      const d = device(String(b.device)) || (await discover()).find(x => x.id === b.device); if (!d) throw new HttpError(404, 'That TV is not on the network right now.');
      await Session.start(d, { id: u.id, name: u.name, token: u.token }, castIo, { itemId: b.itemId, at: Math.max(0, Number(b.at) || 0), audio: num(b.audio), sub: num(b.sub) }).catch(e => { throw new HttpError(e.status || 502, e.message); });
    }
    return json(res, 200, sessionFor(u.id)?.view() || null);
  }
  if (p === '/activity' && m === 'GET') {
    const q = url.searchParams, kinds = { watching: ['play'], changes: ['watched', 'list', 'follow'], signins: ['signin', 'denied'] }[q.get('show')];
    // Everyone sees their own activity; only administrators can look further.
    const userId = u.admin ? q.get('user') || null : u.id, r = activity.view({ userId, kinds, before: Number(q.get('before')) || 0 });
    const people = u.admin ? [...new Map(activity.list.filter(e => e.userId).map(e => [e.userId, { id: e.userId, name: e.user }])).values()] : [];
    return json(res, 200, { ...r, admin: u.admin, people });
  }
  if (p === '/activity' && m === 'DELETE') {
    const all = url.searchParams.get('all') === '1'; if (all && !u.admin) throw new HttpError(403, 'Only an administrator can clear everything.');
    await activity.clear(all ? null : u.id); return json(res, 200, { ok: true });
  }
  if (p === '/tv/search' && m === 'GET') {
    const q = (url.searchParams.get('q') || '').trim().slice(0, 100);
    if (q.length < 2) return json(res, 200, []);
    const found = await maze.search(q).catch(() => { throw new HttpError(502, 'The TV database is not responding. Try again in a moment.'); });
    return json(res, 200, found.map(s => ({ ...s, followed: mine.includes(s.id) })));
  }
  const f = p.match(/^\/follows\/(\d{1,9})$/);
  if (f && (m === 'PUT' || m === 'DELETE')) {
    const id = Number(f[1]);
    if (m === 'PUT') {
      const s = await maze.show(id, true).catch(() => { throw new HttpError(502, 'The TV database is not responding. Try again in a moment.'); });
      if (!s) throw new HttpError(404, 'That show does not exist.');
    }
    const cur = follows.data[u.id] || [];
    follows.data[u.id] = m === 'PUT' ? [...new Set([...cur, id])].slice(-500) : cur.filter(x => x !== id);
    await follows.save();
    const show = maze.cachedShow(id)?.show; if (show && cur.includes(id) !== (m === 'PUT')) activity.add(u, 'follow', { on: m === 'PUT', title: show.name, image: show.image });
    return json(res, 200, { followed: m === 'PUT' });
  }
  if (p === '/calendar' && m === 'GET') {
    const from = url.searchParams.get('from'), to = url.searchParams.get('to');
    if (!DAY.test(from || '') || !DAY.test(to || '') || from > to) throw new HttpError(400, 'Invalid period.');
    const library = await librarySeries(u);
    const cal = buildCalendar({ maze, library, follows: mine, from, to });
    const ids = [...new Set(cal.entries.filter(e => e.jellyfinId).map(e => e.jellyfinId))];
    const owned = new Map();
    for (let i = 0; i < ids.length; i += 6)
      await Promise.all(ids.slice(i, i + 6).map(async id => owned.set(id, await ownedEpisodes(u, id).catch(() => new Map()))));
    for (const e of cal.entries) {
      const hit = e.jellyfinId && owned.get(e.jellyfinId)?.get(`${e.season}x${e.number}`);
      e.episodeId = hit?.id || null; e.played = !!hit?.played;
    }
    return json(res, 200, cal);
  }
  throw new HttpError(404, 'Not found.');
}

// Short address to type on a TV: your-server:8421/tv
const TV_APP = 'https://github.com/lennertvh1/Afterglow/releases/download/tv-beta/afterglow-tv.apk';
async function serveStatic(req, res, url) {
  if (OWN && /^\/tv\/?$/.test(url.pathname)) { res.writeHead(302, { location: TV_APP, 'cache-control': 'no-store' }); return res.end(); }
  if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Not allowed.');
  let rel; try { rel = decodeURIComponent(url.pathname); } catch { throw new HttpError(400, 'Invalid address.'); }
  let file = path.join(DIST, path.normalize(rel));
  if (file !== DIST && !file.startsWith(DIST + path.sep)) throw new HttpError(400, 'Invalid address.');
  let st = await stat(file).catch(() => null);
  if (!st?.isFile()) {
    if (path.extname(rel)) throw new HttpError(404, 'Not found.');
    file = path.join(DIST, 'index.html'); st = await stat(file);
  }
  const hashed = /\/assets\//.test(file), worker = /[\\/]sw\.js$/.test(file);
  res.writeHead(200, {
    'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'content-length': st.size,
    'cache-control': hashed ? 'public, max-age=31536000, immutable' : 'no-cache', ...(worker && { 'service-worker-allowed': '/' }),
    'x-content-type-options': 'nosniff', 'referrer-policy': 'same-origin', 'content-security-policy': CSP,
  });
  if (req.method === 'HEAD') return res.end();
  createReadStream(file).on('error', () => res.destroy()).pipe(res);
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://afterglow');
    if (url.pathname.startsWith('/jf/')) { res.setHeader('content-security-policy', CSP_MEDIA); res.setHeader('x-content-type-options', 'nosniff'); }
    if (url.pathname.startsWith('/jf/')) return await (OWN ? own.http(req, res, url) : watched(req, res, url));
    if (OWN && url.pathname.startsWith('/api/news')) return await own.newsApi(req, res, url);
    if (url.pathname.startsWith('/api/')) return await api(req, res, url);
    await serveStatic(req, res, url);
  } catch (e) {
    if (!e.status && e.code !== 'ECONNRESET') console.error(e);
    if (res.headersSent) return res.destroy();
    json(res, e.status || 500, { error: e.status ? e.message : 'Something went wrong on the server.', ...(e.wait && { wait: e.wait }), ...(e.pin && { pin: true }), ...(e.confirm && { confirm: true }) });
  }
});
// Requests are small; only answers, such as video, may take long.
server.requestTimeout = 30e3;
server.listen(PORT, () => console.log(`Afterglow is running on port ${PORT}${OWN ? '' : `, Jellyfin at ${JELLYFIN.origin}${basePath}`}`));
if (own) own.start();
for (const s of ['SIGTERM', 'SIGINT']) process.on(s, async () => { await Promise.allSettled([stopAll(), own?.stop(), activity.flush(), follows.save(), settings.save(), !OWN && visits.file.save(), maze.cache.save()]); process.exit(0); });

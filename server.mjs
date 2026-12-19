import http from 'node:http';
import https from 'node:https';
import { readFile, stat } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { JsonFile, TvMaze, buildCalendar } from './tv.mjs';
import { Session, device, discover, sessionFor, stopAll } from './cast.mjs';

const root = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 8420);
const JELLYFIN = new URL(process.env.JELLYFIN_URL || 'http://127.0.0.1:8096');
const DATA = process.env.DATA_DIR || path.join(root, 'data');
const DIST = path.join(root, 'dist');
const basePath = JELLYFIN.pathname.replace(/\/$/, '');
const client = JELLYFIN.protocol === 'https:' ? https : http;
const agent = new client.Agent({ keepAlive: true, maxSockets: 128 });

const follows = await new JsonFile(path.join(DATA, 'follows.json'), {}).load();
const settings = await new JsonFile(path.join(DATA, 'settings.json'), {}).load();
const maze = new TvMaze(path.join(DATA, 'tv-cache.json'), { base: process.env.TVMAZE_URL || undefined });
await maze.load();

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const CSP = "default-src 'self'; img-src 'self' data: blob: https://static.tvmaze.com; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'self'; form-action 'self'";

class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const json = (res, status, body) => {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  res.end(JSON.stringify(body));
};

// --- Proxy to Jellyfin ----------------------------------------------------
const HOP = new Set(['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade', 'host', 'cookie']);
function proxy(req, res, url) {
  const headers = {};
  for (const [k, v] of Object.entries(req.headers)) if (!HOP.has(k)) headers[k] = v;
  headers.host = JELLYFIN.host;
  if (req.headers['transfer-encoding']) headers['transfer-encoding'] = req.headers['transfer-encoding'];
  headers['x-forwarded-for'] = [req.headers['x-forwarded-for'], req.socket.remoteAddress].filter(Boolean).join(', ');
  const up = client.request({
    protocol: JELLYFIN.protocol, hostname: JELLYFIN.hostname, port: JELLYFIN.port || undefined, agent,
    method: req.method, path: basePath + url.pathname.slice(3) + url.search, headers,
  }, r => {
    const out = {};
    for (const [k, v] of Object.entries(r.headers)) if (!HOP.has(k) && k !== 'set-cookie') out[k] = v;
    res.writeHead(r.statusCode, out);
    r.pipe(res);
    r.on('error', () => res.destroy());
  });
  up.on('error', e => {
    if (res.destroyed) return;
    if (res.headersSent) return res.destroy();
    console.error('Jellyfin:', e.message);
    json(res, 502, { error: 'Jellyfin cannot be reached.' });
  });
  res.on('close', () => up.destroy());
  req.pipe(up);
}

async function jf(token, p, { method = 'GET', body } = {}) {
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
  port: PORT, call: jf,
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
const sessions = new Map();
async function whoami(req) {
  const token = (req.headers['x-afterglow-token'] || '').trim();
  if (!/^[A-Za-z0-9]{16,128}$/.test(token)) throw new HttpError(401, 'Sign in first.');
  const hit = sessions.get(token);
  if (hit && Date.now() - hit.at < 60e3) return hit;
  const u = await jf(token, '/Users/Me');
  if (sessions.size > 500) sessions.clear();
  const s = { at: Date.now(), token, id: u.Id };
  sessions.set(token, s);
  return s;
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
const ALLOWED = { autoplay: [true, false], countdown: [5, 10, 15], nextCard: [15, 30, 45, 60], skipIntro: [true, false], audio: LANGS, subs: [...LANGS, 'off'], subSize: [80, 100, 125, 150], subLift: [4, 10, 16, 24], subBg: [true, false], subColor: ['white', 'yellow'] };
async function readBody(req) {
  let s = ''; for await (const c of req) { s += c; if (s.length > 4096) throw new HttpError(413, 'Too much data.'); }
  let v; try { v = JSON.parse(s); } catch { v = null; }
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new HttpError(400, 'Invalid data.');
  return v;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
async function api(req, res, url) {
  const p = url.pathname.slice(4), m = req.method;
  if (p === '/health') return json(res, 200, { ok: true });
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
      await Session.start(d, { id: u.id, token: u.token }, castIo, { itemId: b.itemId, at: Math.max(0, Number(b.at) || 0), audio: num(b.audio), sub: num(b.sub) }).catch(e => { throw new HttpError(e.status || 502, e.message); });
    }
    return json(res, 200, sessionFor(u.id)?.view() || null);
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

async function serveStatic(req, res, url) {
  if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Not allowed.');
  let rel; try { rel = decodeURIComponent(url.pathname); } catch { throw new HttpError(400, 'Invalid address.'); }
  let file = path.join(DIST, path.normalize(rel));
  if (file !== DIST && !file.startsWith(DIST + path.sep)) throw new HttpError(400, 'Invalid address.');
  let st = await stat(file).catch(() => null);
  if (!st?.isFile()) {
    if (path.extname(rel)) throw new HttpError(404, 'Not found.');
    file = path.join(DIST, 'index.html'); st = await stat(file);
  }
  const hashed = /\/assets\//.test(file);
  res.writeHead(200, {
    'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'content-length': st.size,
    'cache-control': hashed ? 'public, max-age=31536000, immutable' : 'no-cache',
    'x-content-type-options': 'nosniff', 'referrer-policy': 'same-origin', 'content-security-policy': CSP,
  });
  if (req.method === 'HEAD') return res.end();
  createReadStream(file).on('error', () => res.destroy()).pipe(res);
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://afterglow');
    if (url.pathname.startsWith('/jf/')) return proxy(req, res, url);
    if (url.pathname.startsWith('/api/')) return await api(req, res, url);
    await serveStatic(req, res, url);
  } catch (e) {
    if (!e.status) console.error(e);
    if (res.headersSent) return res.destroy();
    json(res, e.status || 500, { error: e.status ? e.message : 'Something went wrong on the server.' });
  }
});
server.requestTimeout = 0;
server.listen(PORT, () => console.log(`Afterglow is running on port ${PORT}, Jellyfin at ${JELLYFIN.origin}${basePath}`));
for (const s of ['SIGTERM', 'SIGINT']) process.on(s, async () => { await Promise.allSettled([stopAll(), follows.save(), settings.save(), maze.cache.save()]); process.exit(0); });

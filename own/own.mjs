// Afterglow without Jellyfin: accounts, profiles, library and progress from this server.
// The library answers in the same shape as Jellyfin, so the interface and casting work with both.
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { openDb } from './db.mjs';
import { Auth, Refused } from './auth.mjs';
import { Library, idOf } from './library.mjs';
import { Streams, Subtitles, plan } from './stream.mjs';
import { EVERY, GRID, Prep } from './prep.mjs';
import { Watcher } from './watch.mjs';
import { Tmdb } from './tmdb.mjs';
import { Downloads } from './downloads.mjs';
import { Folders } from './folders.mjs';
import { Backups } from './backup.mjs';
import { Push } from './push.mjs';
import { SESSION_DAYS, proxies, visitor } from '../guard.mjs';

const T = 1e7, HEX = /^[0-9a-f]{32}$/, MIME = { mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm', mkv: 'video/x-matroska' };
const tag = s => crypto.createHash('sha256').update(s).digest('hex').slice(0, 16);
const json = (res, status, body, headers) => { res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...headers }); res.end(JSON.stringify(body)); };
async function body(req, max = 262144) {
  if (!/^application\/json\b/.test(req.headers['content-type'] || '')) throw new Refused(415, 'Invalid data.');
  const parts = []; let n = 0; for await (const c of req) { if ((n += c.length) > max) throw new Refused(413, 'Too much data.'); parts.push(c); }
  try { const v = JSON.parse(Buffer.concat(parts)); if (v && typeof v === 'object' && !Array.isArray(v)) return v; } catch { /* below */ } throw new Refused(400, 'Invalid data.');
}

export class Own {
  constructor({ data, folders, maze, tmdb, publicUrl, trustProxy, deviceName, activity, onProfileGone, log, probeFile, fetchFn = fetch, backupDir, backupFiles = [], wants = () => true, onRestart = () => {} }) {
    this.db = openDb(path.join(data, 'afterglow.db')); this.art = path.join(data, 'artwork'); this.deviceName = deviceName; this.activity = activity; this.onProfileGone = onProfileGone || (() => {}); this.fetchFn = fetchFn; this.trustProxy = trustProxy;
    this.db.run('CREATE TABLE IF NOT EXISTS synced(id TEXT PRIMARY KEY, at INTEGER NOT NULL) STRICT'); this.db.run('CREATE TABLE IF NOT EXISTS news(profile TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE, item TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY(profile, item)) STRICT'); this.wants = wants; this.onRestart = onRestart; this.proxies = proxies(trustProxy); this.public = publicUrl ? new URL(publicUrl) : null; this.drawing = new Map(); this.streams = new Streams({ dir: path.join(data, 'playing'), log }); this.subs = new Subtitles({ dir: path.join(data, 'subtitles'), log }); this.lastFile = 0;
    this.prep = new Prep({ db: this.db, dir: path.join(data, 'thumbnails'), gpu: () => this.streams.gpu, busy: () => this.streams.busy || Date.now() - this.lastFile < 60000, log }); this.watcher = new Watcher(() => this.look());
    this.auth = new Auth(this.db, { webauthn: () => import('../webauthn.bundle.mjs').catch(() => import('./webauthn.mjs')), log }); this.folders = new Folders(this.db, folders); this.tmdb = new Tmdb(this.db, tmdb || {}); this.lib = new Library(this.db, { maze, roots: this.folders.active, tmdb: this.tmdb, log, probeFile }); this.downloads = new Downloads({ db: this.db, dir: path.join(data, 'downloads'), lib: this.lib, gpu: () => this.streams.gpu, log, side: async i => { const out = []; for (const s of (i.side || []).slice(0, 12)) { const f = await this.subs.file(i, s.Index).catch(() => null); if (f) out.push({ path: f, Language: s.Language }); } return out; } });
    this.lib.onNew = l => this.announce(l).catch(e => log?.(`Notifications: ${e.message}`)); this.backups = new Backups({ db: this.db, data, dir: backupDir || path.join(data, 'backups'), files: backupFiles, log }); this.push = new Push(this.db, { fetchFn, subject: () => this.public?.protocol === 'https:' ? this.public.origin : 'mailto:afterglow@example.invalid', log });
  }
  start() { this.backups.start(); this.streams.ready.then(() => this.downloads.start()).catch(e => this.lib.log(`Downloads: ${e.message}`)); this.look(); this.timer = setInterval(() => this.look(), 15 * 60e3); this.timer.unref(); }
  look() { return this.lib.scan(true).then(() => { if (this.closing) return; this.watcher.set(this.lib.dirs || []); if (this.lib.early) { clearTimeout(this.soon); this.soon = setTimeout(() => this.look(), 25000); this.soon.unref(); } this.warm(); }); }
  async stop() { this.backups.stop(); clearInterval(this.timer); this.closing = true; clearTimeout(this.soon); this.watcher.set([]); this.prep.stop(); this.downloads.stop(); await this.streams.end(); }
  // In quiet moments everything is made ready: subtitles, pictures for the timeline, and where intros and credits are.
  async warm() {
    if (this.warming) { this.again = true; return; } this.warming = true; const P = this.prep;
    try {
      do {
        this.again = false; await this.streams.ready; const all = [...this.lib.items.values()].filter(x => x.media).sort((a, b) => b.added - a.added), each = async (what, list, f) => { P.state = { what, done: 0, total: list.length }; for (const i of list) { while (P.busy() && !this.closing) await new Promise(r => setTimeout(r, 5000).unref()); if (this.closing) return; await f(i).catch(e => this.lib.log(`${what}, ${path.basename(i.path || i[0]?.path || '')}: ${e.message}`)); P.state.done++; } };
        const subs = []; for (const i of all) if (!await this.subs.has(i)) subs.push(i); await each('subtitles', subs, i => this.subs.take(i));
        const seasons = new Map(); for (const i of all) if (i.type === 'Episode' && i.season > 0) (seasons.get(`${i.series}:${i.season}`) || seasons.set(`${i.series}:${i.season}`, []).get(`${i.series}:${i.season}`)).push(i);
        await each('intros and credits', [...seasons.values()].filter(l => l.some(e => P.get(e, 'segments') === undefined)).map(l => l.sort((a, b) => a.episode - b.episode)), l => P.season(l));
        await each('timeline pictures', all.filter(i => P.get(i, 'thumbs') === undefined), i => P.thumbs(i)); if (!this.closing) await this.tidy();
      } while (this.again && !this.closing);
    } finally { this.warming = false; P.state = { what: null, done: 0, total: 0 }; }
  }
  // Removes prepared files of videos that are no longer in the library. Only touches Afterglow's own folder.
  async tidy() { if (this.lib.state.error || this.lib.state.running || !this.lib.items.size) return; const keep = new Set([...this.lib.items.values()].filter(i => i.media).map(i => `${i.id}-${i.mtime}`)); for (const d of [this.prep.dir, this.subs.dir]) for (const n of await readdir(d).catch(() => [])) { const k = /^[0-9a-f]{32}-\d+/.exec(n)?.[0]; if (k && !keep.has(k)) await rm(path.join(d, n), { recursive: true, force: true }); } }

  // ---------- Who is asking ----------
  ctx(req) {
    const host = req.headers.host || '', { ip, fwd } = visitor(req, this.proxies), secure = !!this.public && this.public.protocol === 'https:' && host === this.public.host;
    return { ip, away: !!fwd && !/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|127\.|fd|fe80|::1$)/.test(fwd), device: this.deviceName(req.headers['user-agent']), secure, origin: secure ? this.public.origin : `http://${host}` };
  }
  cookie(ctx, token) { return `${ctx.secure ? '__Host-afterglow' : 'afterglow'}=${token || ''}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${token ? SESSION_DAYS * 86400 : 0}${ctx.secure ? '; Secure' : ''}`; }
  secret(req, ctx) { const name = ctx.secure ? '__Host-afterglow' : 'afterglow', m = (req.headers.cookie || '').split(/;\s*/).find(c => c.startsWith(`${name}=`)); return m?.slice(name.length + 1); }
  session(req, ctx = this.ctx(req)) { return this.auth.session(this.secret(req, ctx)); }
  // Other websites cannot make changes in someone's name.
  sameSite(req, ctx) { if (req.method === 'GET' || req.method === 'HEAD') return; const o = req.headers.origin, f = req.headers['sec-fetch-site']; if ((o && o !== ctx.origin) || (f && f !== 'same-origin' && f !== 'none')) throw new Refused(403, 'This request came from another website.'); }
  // A signed-in profile, in the shape the rest of the server uses.
  who(req) { const ctx = this.ctx(req); this.sameSite(req, ctx); const s = this.session(req, ctx); if (!s) throw new Refused(401, 'Sign in first.'); if (!s.profile) throw new Refused(409, 'Choose a profile first.'); return { id: s.profile.id, name: s.profile.name, admin: s.account.role === 'owner', token: this.auth.ticket(s.profile.id) }; }

  state(s, ctx) { return { mode: 'own', setup: this.auth.needsSetup, passkeys: ctx.secure, away: ctx.away, address: this.public?.protocol === 'https:' ? this.public.origin : null, secure: ctx.secure, account: s?.account || null, profile: s?.profile || null, choose: s?.account.role === 'owner' && !this.folders.chosen, profiles: s ? this.auth.profiles(s.account.id) : [], scan: s ? { ...this.lib.state, prep: this.prep.state } : null }; }
  async authApi(req, res, url) {
    const p = url.pathname.slice('/api/auth'.length), m = req.method, ctx = this.ctx(req), A = this.auth; this.sameSite(req, ctx);
    const enter = r => { this.activity()?.add({ id: r.session.profile?.id || null, name: r.session.account.name }, 'signin', { device: ctx.device, ip: ctx.ip }); return json(res, 200, this.state(r.session, ctx), { 'set-cookie': this.cookie(ctx, r.token) }); };
    const attempt = async f => { try { return enter(await f()); } catch (e) { if (e.status === 401) this.activity()?.add(null, 'denied', { device: ctx.device, ip: ctx.ip }); throw e; } };
    let s = this.session(req, ctx); const again = () => json(res, 200, this.state(this.session(req, ctx), ctx));
    // Every visit starts here: the cookie gets its full time again, just like the session itself.
    if (p === '' && m === 'GET') return json(res, 200, this.state(s, ctx), s ? { 'set-cookie': this.cookie(ctx, this.secret(req, ctx)) } : {});
    if (p === '/setup/check' && m === 'POST') { A.checkSetup((await body(req)).code); return json(res, 200, { ok: true }); }
    if (p === '/setup' && m === 'POST') { const b = await body(req); return attempt(() => A.setup(b, ctx)); }
    if (p === '/signin' && m === 'POST') { const b = await body(req); return attempt(() => A.signIn(b, ctx)); }
    if (p === '/join' && m === 'POST') { const b = await body(req); return attempt(() => A.join(b, ctx)); }
    if (p === '/passkey/ask' && m === 'POST') return json(res, 200, await A.passkeyAsk(ctx));
    if (p === '/passkey/signin' && m === 'POST') { const b = await body(req); return attempt(() => A.passkeySignIn(b, ctx)); }
    if (p === '/tv/start' && m === 'POST') { await body(req); return json(res, 200, A.tvStart(ctx)); }
    if (p === '/tv/poll' && m === 'POST') { const r = A.tvPoll((await body(req)).token, ctx); return r ? enter(r) : json(res, 200, { waiting: true }); }
    if (!s) throw new Refused(401, 'Sign in first.');
    if (p === '/tv/look' && m === 'POST') return json(res, 200, A.tvLook(s, (await body(req)).code, ctx));
    if (p === '/tv/approve' && m === 'POST') { A.tvApprove(s, (await body(req)).code, ctx); return json(res, 200, { ok: true }); }
    if (p === '/signout' && m === 'POST') { A.close(s.hash); return json(res, 200, this.state(null, ctx), { 'set-cookie': this.cookie(ctx, '') }); }
    if (p === '/confirm' && m === 'POST') { await A.confirm(s, (await body(req)).password, ctx); return again(); }
    if (p === '/password' && m === 'PUT') { await A.changePassword(s, (await body(req)).password); return again(); }
    if (p === '/profiles' && m === 'POST') { await A.addProfile(s, await body(req)); return again(); }
    let k = p.match(/^\/profiles\/([0-9a-f]{32})(\/pick)?$/);
    if (k && k[2] && m === 'POST') { await A.pick(s, k[1], (await body(req)).pin); return again(); }
    if (k && !k[2] && m === 'PUT') { await A.editProfile(s, k[1], await body(req)); return again(); }
    if (k && !k[2] && m === 'DELETE') { this.onProfileGone(A.dropProfile(s, k[1])); return again(); }
    if (p === '/security' && m === 'GET') return json(res, 200, { devices: A.devices(s), passkeys: A.passkeys(s), members: s.account.role === 'owner' ? A.members(s) : null });
    if ((k = p.match(/^\/devices\/([0-9a-f]{24})$/)) && m === 'DELETE') { A.closeDevice(s, k[1]); return json(res, 200, { ok: true }); }
    if (p === '/passkey/options' && m === 'POST') return json(res, 200, await A.passkeyOptions(s, ctx));
    if (p === '/passkey' && m === 'POST') { await A.passkeyAdd(s, await body(req), ctx); return json(res, 200, { ok: true }); }
    if ((k = p.match(/^\/passkey\/([\w-]{1,1400})$/)) && m === 'DELETE') { A.passkeyDrop(s, k[1]); return json(res, 200, { ok: true }); }
    if (p === '/invites' && m === 'POST') return json(res, 200, A.invite(s));
    if ((k = p.match(/^\/members\/([0-9a-f]{32})$/)) && m === 'DELETE') { for (const id of A.removeMember(s, k[1])) this.onProfileGone(id); return json(res, 200, { ok: true }); }
    if (p === '/scan' && m === 'POST') { A.owner(s); this.look(); return json(res, 200, { ...this.lib.state, prep: this.prep.state }); }
    if (p === '/folders' && m === 'GET') { A.owner(s); return json(res, 200, await this.folders.view()); }
    if (p === '/folders/browse' && m === 'GET') { A.owner(s); return json(res, 200, await this.folders.browse(url.searchParams.get('path'))); }
    if (p === '/folders' && m === 'PUT') { A.owner(s); A.fresh(s); this.lib.roots = await this.folders.save(await body(req)); this.look(); return again(); }
    if ((k = p.match(/^\/artwork\/([0-9a-f]{32})$/)) && m === 'GET') { A.owner(s); return json(res, 200, await this.choices(k[1])); }
    if (k && m === 'PUT') { A.owner(s); const b = await body(req), offer = await this.choices(k[1]), list = Object.hasOwn(offer, b.kind) && offer[b.kind]; if (!list || (b.url !== null && !list.some(x => x.url === b.url))) throw new Refused(400, 'That picture is not available.'); const i = this.lib.items.get(k[1]), o = { ...i.own }; if (b.url === null) delete o[b.kind]; else o[b.kind] = b.url; this.lib.put({ ...i, own: o }); return json(res, 200, { ok: true }); }
    if ((k = p.match(/^\/match\/([0-9a-f]{32})$/)) && m === 'GET') { A.owner(s); const i = this.lib.items.get(k[1]); if (!i || i.type === 'Episode') throw new Refused(404, 'Not found.'); const list = await this.lib.matches(i, url.searchParams.get('q')); this.found ??= new Map(); if (this.found.size > 50) this.found.clear(); this.found.set(k[1], list); return json(res, 200, { list: list.map((x, n) => ({ ...x, poster: x.poster ? `/jf/Match/${k[1]}/${n}` : null, current: x.key === (i.type === 'Series' ? `maze:${i.maze}` : `tmdb:${i.tmdbId}`) })) }); }
    if (k && m === 'PUT') { A.owner(s); const b = await body(req), hit = this.found?.get(k[1])?.find(x => x.key === b.key), i = this.lib.items.get(k[1]); if (!hit || !i) throw new Refused(400, 'Search again and choose a title from the list.'); const n = await this.lib.rematch(i, hit.key); this.offers?.delete(k[1]); return json(res, 200, { name: n.name }); }
    if (p === '/backups' && m === 'GET') { A.owner(s); return json(res, 200, { list: await this.backups.list(), dir: this.backups.dir, error: this.backups.state.error }); }
    if (p === '/backups' && m === 'POST') { A.owner(s); await this.backups.make(); return json(res, 200, { list: await this.backups.list() }); }
    if ((k = p.match(/^\/backups\/([\dT-]{17})\/restore$/)) && m === 'POST') { A.owner(s); A.fresh(s); await this.backups.restore(k[1]); json(res, 200, { ok: true }); setTimeout(() => this.onRestart(), 400); return; }
    if (p === '/tmdb' && m === 'GET') { A.owner(s); return json(res, 200, this.tmdb.state); }
    if (p === '/tmdb' && m === 'PUT') { A.owner(s); A.fresh(s); const k = `tmdb:${s.account.id}`; A.guard(k); try { await this.tmdb.save((await body(req)).key ?? null); } catch (e) { A.miss(k); throw e; } A.clearMisses(k); this.offers?.clear(); this.look(); return json(res, 200, this.tmdb.state); }
    if (p === '/import' && m === 'POST') { A.owner(s); if (!s.profile) throw new Refused(409, 'Choose a profile first.'); return json(res, 200, await this.importFrom(await body(req), s.profile.id)); }
    throw new Refused(404, 'Not found.');
  }

  async downloadsApi(req, res, url) {
    const u = this.who(req), p = url.pathname.slice('/api/downloads'.length), D = this.downloads, m = req.method; let k;
    if (p === '' && m === 'GET') { const all = u.admin && url.searchParams.get('all') === '1'; return json(res, 200, { ...D.list(u.id, { all, before: url.searchParams.get('before') }), admin: u.admin }); }
    if (p === '/options' && m === 'POST') return json(res, 200, D.options((await body(req)).ids));
    if (p === '' && m === 'POST') { const b = await body(req), ids = await D.ask(u.id, b.ids, String(b.quality), this.ctx(req).device); return json(res, 200, { ids }); }
    if (p === '' && m === 'DELETE') { await D.clear(u.id); return json(res, 200, { ok: true }); }
    if (p === '/sync' && m === 'POST') return json(res, 200, await this.sync(u, await body(req), this.ctx(req).device));
    if ((k = p.match(/^\/([0-9a-f]{32})$/)) && m === 'DELETE') { await D.cancel(u.id, k[1]); return json(res, 200, { ok: true }); }
    throw new Refused(404, 'Not found.');
  }

  // ---------- New episodes ----------
  async newsApi(req, res, url) {
    const u = this.who(req), p = url.pathname.slice('/api/news'.length), m = req.method, ctx = this.ctx(req);
    if (p === '' && m === 'GET') { const since = Math.max(0, Number(url.searchParams.get('since')) || 0); return json(res, 200, { list: this.news(u.id, since), key: this.push.public, devices: this.push.count(u.id), now: Date.now() }); }
    if (p === '/push' && m === 'POST') { this.push.add(u.id, await body(req, 8192), ctx.device); return json(res, 200, { devices: this.push.count(u.id) }); }
    if (p === '/push' && m === 'DELETE') { this.push.drop(u.id, (await body(req, 8192)).endpoint); return json(res, 200, { devices: this.push.count(u.id) }); }
    if (p === '/test' && m === 'POST') { const n = await this.push.send(u.id, { title: 'Afterglow', body: 'Notifications work on this device.', url: '/settings', tag: 'test' }); return json(res, 200, { sent: n }); }
    throw new Refused(404, 'Not found.');
  }
  news(profile, since = 0) {
    return this.db.all('SELECT item, at FROM news WHERE profile=? AND at>? ORDER BY at DESC LIMIT 50', profile, since).map(r => { const e = this.lib.items.get(r.item), s = e && this.lib.items.get(e.series); return s ? { item: e.id, series: s.id, show: s.name, season: e.season, episode: e.episode, title: e.name, at: r.at } : null; }).filter(Boolean);
  }
  // New episodes of a show that someone is watching or has in their list. Old seasons that are added later do not count.
  async announce(list) {
    const now = Date.now(), fresh = list.filter(e => !e.aired || now - Date.parse(e.aired) < 30 * 864e5), shows = new Map(); for (const e of fresh) (shows.get(e.series) || shows.set(e.series, []).get(e.series)).push(e);
    this.db.run('DELETE FROM news WHERE at<?', now - 60 * 864e5);
    for (const { id: profile } of this.db.all('SELECT id FROM profiles')) {
      if (!this.wants(profile)) continue; const marks = this.marks(profile);
      for (const [sid, eps] of shows) {
        const s = this.lib.items.get(sid), all = this.lib.episodes.get(sid) || [], follows = marks.get(sid)?.fav || all.some(e => !eps.includes(e) && (marks.get(e.id)?.played || marks.get(e.id)?.pos)), mine = eps.filter(e => !marks.get(e.id)?.played).sort((a, b) => a.season - b.season || a.episode - b.episode);
        if (!s || !follows || !mine.length) continue; for (const e of mine) this.db.run('INSERT OR IGNORE INTO news VALUES(?,?,?)', profile, e.id, now);
        const one = mine.length === 1 && mine[0]; await this.push.send(profile, { title: s.name, body: one ? `S${one.season} E${one.episode}${one.name && !/^Episode \d+$/.test(one.name) ? ` ${one.name}` : ''} is ready to watch.` : `${mine.length} new episodes are ready to watch.`, url: `/title/${sid}`, tag: sid.slice(0, 32) });
      }
    }
  }

  // ---------- Watched without a connection ----------
  // The desktop app sends what was watched offline and gets back where everything stands. The newest always wins:
  // an episode that was watched further on the TV in the meantime is not set back.
  async sync(u, b, device) {
    if (b.profile !== u.id) throw new Refused(409, 'Another profile is active.');
    const events = Array.isArray(b.events) ? b.events.slice(0, 200) : [], items = Array.isArray(b.items) ? b.items.slice(0, 5000).filter(x => HEX.test(x)) : [], done = [], act = this.activity(), num = (v, max) => Math.max(0, Math.min(max, Number(v) || 0));
    for (const e of events.filter(e => e && HEX.test(e.id) && HEX.test(e.item)).sort((x, y) => num(y.age, 1e12) - num(x.age, 1e12))) {
      done.push(e.id); if (this.db.get('SELECT 1 AS x FROM synced WHERE id=?', e.id)) continue;
      // How long ago, not when: the clock of a laptop can be wrong.
      const at = Math.round(Date.now() - num(e.age, 366 * 864e5)), i = this.lib.items.get(e.item), len = i?.media?.duration; this.db.run('INSERT INTO synced VALUES(?,?)', e.id, Date.now()); if (!len) continue;
      const r = this.db.get('SELECT * FROM progress WHERE profile=? AND item=?', u.id, i.id), newer = (r?.last || 0) > at, pos = Math.round(num(e.pos, len));
      if (typeof e.played === 'boolean') { if (!newer) this.set(u.id, i.id, { played: +e.played, pos: 0, last: at }); continue; }
      if (!newer) { if (pos > len * .92) this.set(u.id, i.id, { played: 1, pos: 0, last: at, count: (r?.count || 0) + 1 }); else if (pos >= 30) this.set(u.id, i.id, { pos, played: 0, last: at }); }
      const watched = Math.round(num(e.seconds, 86400)); if (act && watched >= 15) await act.offline(u, i.id, { at: Math.round(at - num(e.length, 864e5)), end: at, from: Math.round(num(e.from, len)), to: pos, watched, device });
    }
    this.db.run('DELETE FROM synced WHERE at<?', Date.now() - 400 * 864e5);
    const marks = this.marks(u.id), data = {}; for (const id of items) { const i = this.lib.items.get(id); if (i) data[id] = this.data(i, marks); } return { done, data };
  }

  // ---------- Watch history from Jellyfin ----------
  async importFrom({ url, name, password }, profile) {
    let base; try { base = new URL(url); } catch { /* below */ } if (!base || !/^https?:$/.test(base.protocol)) throw new Refused(400, 'Enter the address of Jellyfin, for example http://192.168.1.10:8096.');
    const head = token => ({ authorization: `MediaBrowser Client="Afterglow", Device="Import", DeviceId="afterglow-import", Version="1"${token ? `, Token="${token}"` : ''}`, 'content-type': 'application/json' }), root = base.origin + base.pathname.replace(/\/$/, '');
    const ask = async (p, o = {}, token) => { const r = await this.fetchFn(root + p, { ...o, headers: head(token), redirect: 'error', signal: AbortSignal.timeout(30000) }).catch(() => { throw new Refused(502, 'Jellyfin cannot be reached at that address.'); }); if (r.status === 401) throw new Refused(400, 'Jellyfin did not accept that name and password.'); if (!r.ok) throw new Refused(502, `Jellyfin returned status ${r.status}.`); return r.status === 204 ? null : r.json().catch(() => { throw new Refused(502, 'That address is not a Jellyfin server.'); }); };
    const u = await ask('/Users/AuthenticateByName', { method: 'POST', body: JSON.stringify({ Username: String(name || ''), Pw: String(password || '') }) }), t = u.AccessToken, id = u.User?.Id; if (!t || !id) throw new Refused(502, 'That address is not a Jellyfin server.');
    try {
      const q = types => ask(`/Items?userId=${id}&recursive=true&includeItemTypes=${types}&fields=ProviderIds&limit=100000`, {}, t).then(r => r.Items), theirs = await q('Series'), shows = new Map();
      const mine = [...this.lib.items.values()], norm = s => (s || '').toLowerCase().replace(/[^a-z0-9]/g, ''), find = (i, type) => mine.find(x => x.type === type && ((i.ProviderIds?.Tvdb && String(x.ids?.tvdb) === i.ProviderIds.Tvdb) || (i.ProviderIds?.Imdb && x.ids?.imdb === i.ProviderIds.Imdb))) || mine.find(x => x.type === type && norm(x.name) === norm(i.Name) && (!x.year || !i.ProductionYear || Math.abs(x.year - i.ProductionYear) < 2));
      for (const s of theirs) { const x = find(s, 'Series'); if (x) shows.set(s.Id, x.id); }
      let watched = 0, begun = 0, listed = 0, missing = 0; const rows = [];
      for (const i of [...theirs, ...await q('Episode,Movie')]) {
        const d = i.UserData || {}; if (!d.Played && !d.PlaybackPositionTicks && !d.IsFavorite) continue; let target;
        if (i.Type === 'Episode') target = (this.lib.episodes.get(shows.get(i.SeriesId)) || []).find(e => e.season === i.ParentIndexNumber && i.IndexNumber >= e.episode && i.IndexNumber <= e.last)?.id; else target = i.Type === 'Series' ? shows.get(i.Id) : find(i, 'Movie')?.id;
        if (!target) { missing++; continue; } const seen = i.Type !== 'Series' && d.Played; rows.push([target, seen ? 1 : 0, i.Type === 'Series' ? 0 : Math.round((d.PlaybackPositionTicks || 0) / T), d.IsFavorite ? 1 : 0, Date.parse(d.LastPlayedDate) || null]);
        if (seen) watched++; else if (d.PlaybackPositionTicks && i.Type !== 'Series') begun++; if (d.IsFavorite) listed++;
      }
      // What was already watched here always stays.
      this.db.tx(() => { for (const [item, played, pos, fav, last] of rows) this.db.run('INSERT INTO progress VALUES(?,?,?,?,?,?,?) ON CONFLICT(profile,item) DO UPDATE SET played=max(played,excluded.played), pos=CASE WHEN coalesce(last,0)>=coalesce(excluded.last,0) THEN pos ELSE excluded.pos END, fav=max(fav,excluded.fav), last=max(coalesce(last,0),coalesce(excluded.last,0))', profile, item, played, pos, played, fav, last); });
      return { watched, begun, listed, missing };
    } finally { await ask('/Sessions/Logout', { method: 'POST' }, t).catch(() => {}); }
  }

  // ---------- The library ----------
  marks(profile) { return new Map(this.db.all('SELECT * FROM progress WHERE profile=?', profile).map(r => [r.item, r])); }
  data(i, marks) {
    if (i.type === 'Series') { const eps = (this.lib.episodes.get(i.id) || []).filter(e => e.season > 0), left = eps.filter(e => !marks.get(e.id)?.played).length; return { Played: eps.length > 0 && !left, UnplayedItemCount: left, IsFavorite: !!marks.get(i.id)?.fav, PlaybackPositionTicks: 0 }; }
    const r = marks.get(i.id), len = i.media?.duration || 0; return { Played: !!r?.played, PlaybackPositionTicks: (r?.pos || 0) * T, PlayedPercentage: r?.pos && len ? Math.min(100, r.pos / len * 100) : undefined, IsFavorite: !!r?.fav, LastPlayedDate: r?.last ? new Date(r.last).toISOString() : undefined };
  }
  dto(i, marks, full) {
    const L = this.lib, s = i.type === 'Episode' ? this.lib.items.get(i.series) : null, b = { Id: i.id, Name: i.name, Type: i.type, Overview: i.overview || '', UserData: this.data(i, marks), ImageTags: {}, BackdropImageTags: [], CommunityRating: i.rating || undefined };
    if (i.media) b.RunTimeTicks = Math.round(i.media.duration * T);
    if (s) Object.assign(b, { SeriesId: s.id, SeriesName: s.name, SeasonId: idOf(`season:${s.id}:${i.season}`), ParentIndexNumber: i.season, IndexNumber: i.episode, IndexNumberEnd: i.last > i.episode ? i.last : undefined, PremiereDate: i.aired, SeriesPrimaryImageTag: L.art(s, 'poster') ? tag(L.art(s, 'poster')) : undefined, ...(L.art(s, 'backdrop') ? { ParentBackdropItemId: s.id, ParentBackdropImageTags: [tag(L.art(s, 'backdrop'))] } : {}), ...(L.art(s, 'logo') ? { ParentLogoItemId: s.id, ParentLogoImageTag: tag(L.art(s, 'logo')) } : {}) }, i.still ? { ImageTags: { Primary: tag(i.still) } } : {});
    else Object.assign(b, { ProductionYear: i.year || undefined, Status: i.status, EndDate: i.ended || undefined, Genres: i.genres || [], ProviderIds: { Tvdb: i.ids?.tvdb ? String(i.ids.tvdb) : undefined, Imdb: i.ids?.imdb || undefined } }, { ImageTags: { ...(L.art(i, 'poster') ? { Primary: tag(L.art(i, 'poster')) } : {}), ...(L.art(i, 'logo') ? { Logo: tag(L.art(i, 'logo')) } : {}) } }, L.art(i, 'backdrop') ? { BackdropImageTags: [tag(L.art(i, 'backdrop'))] } : {});
    if (full) { b.Studios = i.studio ? [{ Name: i.studio }] : []; b.People = [...(i.cast || []).map(p => ({ Id: p.id, Name: p.name, Role: p.role, Type: 'Actor', PrimaryImageTag: p.image ? tag(p.image) : undefined })), ...(i.director || []).map(Name => ({ Name, Type: 'Director' })), ...(i.writer || []).map(Name => ({ Name, Type: 'Writer' }))]; if (i.media) { b.MediaSources = [this.source(i)]; const t = this.prep.get(i, 'thumbs'); if (t) b.Trickplay = { [i.id]: { [t.w]: { Width: t.w, Height: t.h, TileWidth: GRID, TileHeight: GRID, ThumbnailCount: t.n, Interval: EVERY * 1000 } } }; } }
    return b;
  }
  source(i) { const st = [...i.media.streams, ...(i.side || []).map(({ path: _, mtime, ...s }) => s)], pick = t => (st.find(s => s.Type === t && s.IsDefault) || (t === 'Audio' && st.find(s => s.Type === t)))?.Index; return { Id: i.id, Container: path.extname(i.path).slice(1).toLowerCase(), RunTimeTicks: Math.round(i.media.duration * T), Bitrate: i.media.bitrate, MediaStreams: st, DefaultAudioStreamIndex: pick('Audio'), DefaultSubtitleStreamIndex: pick('Subtitle') }; }
  nextUp(profile, marks, only) {
    const out = [];
    for (const [sid, all] of this.lib.episodes) {
      if (only && sid !== only) continue; const eps = all.filter(e => e.season > 0); let at = -1, last = 0;
      eps.forEach((e, n) => { const r = marks.get(e.id); if (r?.played || r?.pos) { last = Math.max(last, r.last || 0); } if (r?.played) at = n; });
      if (at < 0 && !only) continue; const next = eps.slice(at + 1).find(e => !marks.get(e.id)?.played) || (only ? eps.find(e => marks.get(e.id)?.pos) || (at < 0 ? all[0] : eps.find(e => !marks.get(e.id)?.played)) : null);
      if (next && (only || !marks.get(next.id)?.pos)) out.push([last, next]);
    }
    return out.sort((a, b) => b[0] - a[0]).map(x => x[1]);
  }
  set(profile, item, o) { const r = this.db.get('SELECT * FROM progress WHERE profile=? AND item=?', profile, item) || { played: 0, pos: 0, count: 0, fav: 0, last: null }, n = { ...r, ...o }; this.db.run('INSERT INTO progress VALUES(?,?,?,?,?,?,?) ON CONFLICT(profile,item) DO UPDATE SET played=excluded.played,pos=excluded.pos,count=excluded.count,fav=excluded.fav,last=excluded.last', profile, item, n.played, n.pos, n.count, n.fav, n.last); }

  // One call in Jellyfin's shape. profile: id of the profile that asks.
  call(profile, method, p, query, b, key) {
    const q = Object.fromEntries([...query].map(([k, v]) => [k.toLowerCase(), v])), L = this.lib, marks = this.marks(profile), list = (a, extra) => { const from = Math.max(0, Number(q.startindex) || 0), n = Math.min(100000, Number(q.limit) || 100000); return { Items: a.slice(from, from + n).map(i => this.dto(i, marks, extra)), TotalRecordCount: a.length }; };
    const item = id => { const i = L.items.get(id); if (!i) throw new Refused(404, 'This title is no longer in the library.'); return i; }; let m;
    if (method === 'GET') {
      if (p === '/UserItems/Resume') return list([...marks.values()].filter(r => r.pos && !r.played && L.items.has(r.item)).sort((a, c) => (c.last || 0) - (a.last || 0)).map(r => L.items.get(r.item)));
      if (p === '/Shows/NextUp') return list(this.nextUp(profile, marks, q.seriesid));
      if (p === '/Items/Latest') { const types = (q.includeitemtypes || '').split(','), a = [...L.items.values()]; if (types.includes('Movie')) return list(a.filter(i => i.type === 'Movie').sort((x, y) => y.added - x.added)).Items; const newest = s => Math.max(...(L.episodes.get(s.id) || [{ added: 0 }]).map(e => e.added)); return list(a.filter(i => i.type === 'Series').sort((x, y) => newest(y) - newest(x))).Items; }
      if (p === '/Genres') { const t = (q.includeitemtypes || 'Movie,Series').split(','); return { Items: [...new Set([...L.items.values()].filter(i => t.includes(i.type)).flatMap(i => i.genres || []))].sort().map(Name => ({ Id: idOf(`genre:${Name}`), Name })) }; }
      if (p === '/Items') {
        const types = (q.includeitemtypes || 'Movie,Series').split(','); let a = [...L.items.values()].filter(i => types.includes(i.type)); const s = (q.searchterm || '').toLowerCase().trim(), who = q.personids && L.people.get(q.personids);
        if (s) a = a.filter(i => i.name.toLowerCase().includes(s)); if (q.genres) a = a.filter(i => i.genres?.includes(q.genres)); if (q.personids) a = a.filter(i => who?.in.has(i.id)); if (q.isfavorite === 'true') a = a.filter(i => marks.get(i.id)?.fav); if (q.isplayed === 'false') a = a.filter(i => !this.data(i, marks).Played);
        const by = (q.sortby || 'SortName').split(',')[0], sort = i => i.name.replace(/^(the|a|an) /i, '').toLowerCase(), val = { DateCreated: i => i.added, PremiereDate: i => i.year || 0, CommunityRating: i => i.rating || 0 }[by], dir = q.sortorder === 'Descending' ? -1 : 1; a.sort((x, y) => (val ? (val(x) - val(y)) * dir : 0) || sort(x).localeCompare(sort(y)) * (val ? 1 : dir)); return list(a);
      }
      if ((m = p.match(/^\/Items\/([0-9a-f]{32})$/))) { const who = L.people.get(m[1]); return who ? { Id: who.id, Name: who.name, Type: 'Person' } : this.dto(item(m[1]), marks, true); }
      if ((m = p.match(/^\/Items\/([0-9a-f]{32})\/Similar$/))) { const i = item(m[1]), g = new Set(i.genres || []), score = x => (x.genres || []).filter(y => g.has(y)).length; return list([...L.items.values()].filter(x => x.type === i.type && x.id !== i.id && score(x)).sort((x, y) => score(y) - score(x))); }
      if ((m = p.match(/^\/Shows\/([0-9a-f]{32})\/Seasons$/))) { const s = item(m[1]), eps = L.episodes.get(s.id) || []; return { Items: [...new Set(eps.map(e => e.season))].map(n => ({ Id: idOf(`season:${s.id}:${n}`), Name: n ? `Season ${n}` : 'Specials', Type: 'Season', IndexNumber: n, SeriesId: s.id })) }; }
      if ((m = p.match(/^\/Shows\/([0-9a-f]{32})\/Episodes$/))) { let eps = L.episodes.get(item(m[1]).id) || []; if (q.seasonid) eps = eps.filter(e => idOf(`season:${m[1]}:${e.season}`) === q.seasonid); if (q.startitemid) eps = eps.slice(Math.max(0, eps.findIndex(e => e.id === q.startitemid))); return list(eps, /MediaSources/i.test(q.fields || '')); }
      if ((m = p.match(/^\/MediaSegments\/([0-9a-f]{32})$/))) return { Items: (this.prep.get(item(m[1]), 'segments') || []).map(s => ({ Type: s.type, StartTicks: Math.round(s.a * T), EndTicks: Math.round(s.z * T) })) };
    }
    if ((m = p.match(/^\/User(Favorite|Played)Items\/([0-9a-f]{32})$/)) && (method === 'POST' || method === 'DELETE')) {
      const i = item(m[2]), on = method === 'POST'; if (m[1] === 'Favorite') this.set(profile, i.id, { fav: +on }); else this.db.tx(() => { for (const e of i.type === 'Series' ? (L.episodes.get(i.id) || []).filter(e => e.season > 0) : [i]) this.set(profile, e.id, on ? { played: 1, pos: 0, last: Date.now() } : { played: 0, pos: 0 }); }); return this.data(i, this.marks(profile));
    }
    if (method === 'POST' && (m = p.match(/^\/Items\/([0-9a-f]{32})\/PlaybackInfo$/))) return this.playback(item(m[1]), b || {}, profile, key);
    if (method === 'POST' && (m = p.match(/^\/Sessions\/Playing(\/Progress|\/Stopped)?$/))) {
      if (m[1] === '/Stopped' && b?.PlaySessionId) this.streams.stop(String(b.PlaySessionId), profile); const i = L.items.get(b?.ItemId), len = i?.media?.duration; if (!len) return null; const pos = Math.max(0, Math.min(len, Math.round((Number(b.PositionTicks) || 0) / T))), r = marks.get(i.id);
      if (m[1] && pos > len * .92) this.set(profile, i.id, { played: 1, pos: 0, last: Date.now(), count: (r?.count || 0) + (r?.played && !r.pos ? 0 : 1) }); else if (pos >= 30) this.set(profile, i.id, { pos: Math.round(pos), played: 0, last: Date.now() }); return null;
    }
    throw new Refused(404, 'Not found.');
  }
  async playback(i, b, profile, key) {
    if (!await stat(i.path).catch(() => null)) return { MediaSources: [], ErrorCode: 'NotFound' };
    const s = this.source(i), p = plan(s, b), q = key ? `?ApiKey=${key}` : ''; if (!p) return { MediaSources: [], ErrorCode: 'NoCompatibleStream' };
    s.MediaStreams = s.MediaStreams.map(x => x.Type !== 'Subtitle' ? x : x.IsTextSubtitleStream ? { ...x, DeliveryMethod: 'External', DeliveryUrl: `/Videos/${i.id}/subs/${x.Index}.vtt${q}` } : { ...x, DeliveryMethod: 'Encode' });
    this.subs.take(i).catch(() => {}); if (p.direct) return { PlaySessionId: crypto.randomUUID(), MediaSources: [{ ...s, SupportsDirectPlay: true, SupportsDirectStream: false }] };
    const run = await this.streams.open(i.path, s, p, profile);
    return { PlaySessionId: run.id, MediaSources: [{ ...s, SupportsDirectPlay: false, SupportsDirectStream: run.p.copyVideo, TranscodingUrl: `/Videos/${i.id}/hls/${run.id}/master.m3u8${q}` }] };
  }
  async hls(res, profile, id, name, q, cors) {
    const s = this.streams.get(id, profile), send = (type, data, cache) => { res.writeHead(200, { 'content-type': type, 'content-length': Buffer.byteLength(data), 'cache-control': cache ? 'private, max-age=3600' : 'no-store', 'x-content-type-options': 'nosniff', ...cors }); res.end(data); }; s.used = Date.now();
    if (name === 'master.m3u8') return send('application/vnd.apple.mpegurl', await s.master(q)); if (name === 'main.m3u8') return send('application/vnd.apple.mpegurl', s.playlist(q)); if (name === 'init.mp4') return send('video/mp4', await s.header());
    const n = /^(\d{1,6})\.m4s$/.exec(name); if (!n) throw new Refused(404, 'Not found.'); for (let t = 0; ; t++) { const f = await s.segment(Number(n[1])), d = await readFile(f).catch(() => null); if (d) return send('video/mp4', d); s.files.delete(Number(n[1])); if (t) throw new Refused(404, 'Not found.'); }
  }

  async http(req, res, url) {
    const p = url.pathname.slice(3), ctx = this.ctx(req); let m, profile; const cors = url.searchParams.has('ApiKey') && /^\/(Videos|Items)\//.test(p) ? { 'access-control-allow-origin': '*' } : {};
    // A TV asks first whether it may load video from here. The signed link decides, not the website.
    if (req.method === 'OPTIONS' && cors['access-control-allow-origin']) { res.writeHead(204, { ...cors, 'access-control-allow-methods': 'GET, HEAD', 'access-control-allow-headers': 'range, content-type', 'access-control-max-age': '3600' }); return res.end(); } this.sameSite(req, ctx);
    const s = this.session(req, ctx), t = s ? null : this.auth.readTicket(url.searchParams.get('ApiKey')); if (!s && !t) throw new Refused(401, 'Sign in first.'); profile = s ? s.profile?.id : t.id; if (!profile) throw new Refused(409, 'Choose a profile first.');
    if (req.method === 'GET' && (m = p.match(/^\/Items\/([0-9a-f]{32})\/Images\/(Primary|Backdrop|Thumb|Logo)(?:\/0)?$/))) return this.image(res, m[1], m[2], Number(url.searchParams.get('maxWidth')) || 780);
    if ((req.method === 'GET' || req.method === 'HEAD') && (m = p.match(/^\/Videos\/([0-9a-f]{32})\/stream(?:\.\w+)?$/))) return this.file(req, res, m[1], cors);
    if (req.method === 'GET' && (m = p.match(/^\/Videos\/[0-9a-f]{32}\/hls\/([0-9a-f-]{36})\/([\w.]+)$/))) return this.hls(res, profile, m[1], m[2], t ? `?ApiKey=${url.searchParams.get('ApiKey')}` : '', cors);
    if (req.method === 'GET' && (m = p.match(/^\/Videos\/([0-9a-f]{32})\/subs\/(\d{1,5})\.vtt$/))) { const i = this.lib.items.get(m[1]); if (!i?.media) throw new Refused(404, 'Not found.'); const d = await readFile(await this.subs.file(i, Number(m[2]))); res.writeHead(200, { 'content-type': 'text/vtt; charset=utf-8', 'content-length': d.length, 'cache-control': 'private, max-age=86400', ...cors }); return res.end(d); }
    if (req.method === 'GET' && (m = p.match(/^\/Videos\/([0-9a-f]{32})\/Trickplay\/\d+\/(\d{1,4})\.jpg$/))) { const i = this.lib.items.get(m[1]), d = i?.media && await readFile(path.join(this.prep.folder(i), `${m[2]}.jpg`)).catch(() => null); if (!d) throw new Refused(404, 'Not found.'); res.writeHead(200, { 'content-type': 'image/jpeg', 'content-length': d.length, 'cache-control': 'private, max-age=604800', 'x-content-type-options': 'nosniff' }); return res.end(d); }
    if (req.method === 'GET' && (m = p.match(/^\/Match\/([0-9a-f]{32})\/(\d{1,2})$/)) && s?.account.role === 'owner') { const c = this.found?.get(m[1])?.[Number(m[2])]; if (!c?.poster) throw new Refused(404, 'Not found.'); return this.picture(res, c.poster, 240); }
    if (req.method === 'GET' && (m = p.match(/^\/Choices\/([0-9a-f]{32})\/(\w+)\/(\d{1,3})$/)) && s?.account.role === 'owner') { const c = (await this.choices(m[1]))[m[2]]?.[Number(m[3])]; if (!c) throw new Refused(404, 'Not found.'); return this.picture(res, c.url, 360); }
    if (t) throw new Refused(403, 'Not allowed.');
    if ((req.method === 'GET' || req.method === 'HEAD') && (m = p.match(/^\/Downloads\/([0-9a-f]{32})$/))) { const d = await this.downloads.open(profile, m[1]), plain = d.name.normalize('NFKD').replace(/[^\x20-\x7e]|["\\%]/g, ''); return this.send(req, res, d.file, { 'content-disposition': `attachment; filename="${plain}"; filename*=UTF-8''${encodeURIComponent(d.name).replace(/['()*]/g, c => `%${c.charCodeAt(0).toString(16)}`)}` }, () => this.downloads.saved(m[1], ctx.device)); }
    const b = req.method === 'POST' && /PlaybackInfo$|^\/Sessions\//.test(p) ? await body(req) : null, r = await this.call(profile, req.method, p, url.searchParams, b);
    const who = { id: s.profile.id, name: s.profile.name }, act = this.activity();
    if (act && b && (m = p.match(/^\/Sessions\/Playing(\/Progress|\/Stopped)?$/))) await act.playback(who, m[1] || '', b, ctx.device);
    if (act && (m = p.match(/^\/User(Favorite|Played)Items\/(.+)$/))) await act.mark(who, m[1] === 'Favorite' ? 'list' : 'watched', req.method === 'POST', m[2]);
    if (r == null) { res.writeHead(204); return res.end(); } json(res, 200, r);
  }

  // ---------- Artwork: fetched once, then kept here in the size that is asked for ----------
  async image(res, id, kind, width) {
    const i = this.lib.items.get(id) || this.lib.people.get(id), src = !i ? null : kind === 'Backdrop' ? this.lib.art(i, 'backdrop') : kind === 'Logo' ? this.lib.art(i, 'logo') : i.still || this.lib.art(i, 'poster') || i.image; if (!src) throw new Refused(404, 'No image.'); return this.picture(res, src, width);
  }
  async picture(res, src, width) {
    const w = [100, 200, 360, 600, 900, 1280, 1920].find(x => x >= width) || 1920, name = `${crypto.createHash('sha256').update(src).digest('hex').slice(0, 40)}-${w}.webp`, file = path.join(this.art, name);
    if (!await stat(file).catch(() => null)) { let job = this.drawing.get(name); if (!job) { job = this.draw(src, w, file).finally(() => this.drawing.delete(name)); this.drawing.set(name, job); } await job; }
    const data = await readFile(file); res.writeHead(200, { 'content-type': 'image/webp', 'content-length': data.length, 'cache-control': 'private, max-age=604800', 'x-content-type-options': 'nosniff' }); res.end(data);
  }
  async draw(src, w, file) {
    if (!/^https:\/\/(static\.tvmaze\.com|image\.tmdb\.org)\//.test(src) && !process.env.AFTERGLOW_TEST) throw new Refused(404, 'No image.'); await mkdir(this.art, { recursive: true }); const orig = file.replace(/-\d+\.webp$/, '.orig'), part = `${file}.${crypto.randomUUID()}.webp`;
    if (!await stat(orig).catch(() => null)) { const r = await this.fetchFn(src, { signal: AbortSignal.timeout(30000) }).catch(() => null); if (!r?.ok) throw new Refused(502, 'The image is not available right now.'); const b = Buffer.from(await r.arrayBuffer()); if (b.length > 40e6) throw new Refused(502, 'The image is too large.'); const tmp = `${orig}.${crypto.randomUUID()}`; await writeFile(tmp, b); await rename(tmp, orig); }
    try { await new Promise((ok, no) => execFile(process.env.FFMPEG || 'ffmpeg', ['-v', 'error', '-y', '-i', `file:${orig}`, '-frames:v', '1', '-vf', `scale='min(${w},iw)':-2:flags=lanczos`, '-c:v', 'libwebp', '-quality', '84', `file:${part}`], { timeout: 30000 }, e => e ? no(e) : ok())); await rename(part, file); } catch { await rm(part, { force: true }); throw new Refused(502, 'The image could not be read.'); }
  }
  // All artwork that exists for a title, to choose from.
  async choices(id) {
    const i = this.lib.items.get(id); if (!i || i.type === 'Episode') throw new Refused(404, 'Not found.'); this.offers ??= new Map(); const c = this.offers.get(id); if (c && Date.now() - c.at < 36e5) return c.out; const out = { backdrop: [], poster: [], logo: [] };
    if (i.maze) { for (const p of await this.lib.maze.get(`/shows/${i.maze}/images`, true).catch(() => null) || []) { const o = p.resolutions?.original, k = { background: 'backdrop', poster: 'poster' }[p.type]; if (k && o?.url && (k !== 'backdrop' || (o.width || 0) >= 1000)) out[k].push({ url: o.url }); } for (const e of (this.lib.episodes.get(id) || []).slice(0, 12)) if (e.still) out.backdrop.push({ url: e.still, still: true }); }
    if (i.tmdbId && this.tmdb.on) { const a = await this.tmdb.art(i.type === 'Movie' ? 'movie' : 'tv', i.tmdbId).catch(() => null); if (a) { out.backdrop.unshift(...a.backdrops.map(url => ({ url }))); out.poster.push(...a.posters.map(url => ({ url }))); for (const url of a.logos) if (await this.tmdb.clear(url)) out.logo.push({ url }); } }
    for (const k of Object.keys(out)) { for (const u of [i[k], i.own?.[k]]) if (u && !out[k].some(x => x.url === u)) out[k].unshift({ url: u }); out[k] = out[k].slice(0, 60); } if (this.offers.size > 50) this.offers.clear(); this.offers.set(id, { at: Date.now(), out }); return out;
  }
  async file(req, res, id, cors) {
    this.lastFile = Date.now(); const i = this.lib.items.get(id); if (!i?.path) throw new Refused(404, 'Not found.'); return this.send(req, res, i.path, cors);
  }
  // Sends a file, or the part of it that is asked for. done: called when the last byte has gone out.
  async send(req, res, file, extra, done) {
    const st = await stat(file).catch(() => { throw new Refused(404, 'The file is not available. Is the drive connected?'); }), h = { 'content-type': MIME[path.extname(file).slice(1).toLowerCase()] || 'application/octet-stream', 'accept-ranges': 'bytes', 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff', ...extra };
    const r = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || ''); let from = 0, to = st.size - 1, code = 200;
    if (r && (r[1] || r[2])) { if (r[1]) { from = +r[1]; if (r[2]) to = Math.min(to, +r[2]); } else from = Math.max(0, st.size - +r[2]); if (from > to) { res.writeHead(416, { 'content-range': `bytes */${st.size}` }); return res.end(); } code = 206; h['content-range'] = `bytes ${from}-${to}/${st.size}`; }
    res.writeHead(code, { ...h, 'content-length': to - from + 1 }); if (req.method === 'HEAD') return res.end(); const f = createReadStream(file, { start: from, end: to }); f.on('error', () => res.destroy()).pipe(res); res.on('close', () => { f.destroy(); if (res.writableFinished && to === st.size - 1) done?.(); });
  }
}

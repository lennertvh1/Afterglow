import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import http from 'node:http';
import net from 'node:net';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { allowed, tokenOf, visitor } from '../guard.mjs';
import { Activity } from '../activity.mjs';
import { openDb } from '../own/db.mjs';
import { Auth } from '../own/auth.mjs';

const id = 'a'.repeat(32), sha = s => crypto.createHash('sha256').update(s).digest('hex'), DAY = 864e5;

test('only what the app uses reaches Jellyfin', () => {
  for (const p of ['/Items', `/Items/${id}/Images/Backdrop/0`, '/Shows/NextUp', `/videos/${id}/master.m3u8`, `/videos/${id}/hls1/main/-1.mp4`, `/Videos/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/${id}/Subtitles/3/0/Stream.vtt`, `/Videos/${id}/stream.mkv`, `/Videos/${id}/Trickplay/320/4.jpg`, '/UserImage']) assert.ok(allowed('GET', p), p);
  for (const [m, p] of [['POST', `/Items/${id}/PlaybackInfo`], ['POST', '/Sessions/Playing/Progress'], ['DELETE', `/UserPlayedItems/${id}`], ['OPTIONS', `/Videos/${id}/stream.mp4`]]) assert.ok(allowed(m, p), p);
  for (const [m, p] of [['POST', '/Users/ForgotPassword'], ['POST', '/Users/New'], ['GET', '/web/index.html'], ['GET', '/emby/Items'], ['GET', '//Items'], ['GET', '/%49tems'], ['POST', '/ClientLog/Document'], ['POST', `/Videos/${id}/Subtitles`], ['DELETE', `/Items/${id}`], ['POST', '/Startup/User'], ['GET', '/System/Configuration'], ['PUT', '/Items']]) assert.ok(!allowed(m, p), `${m} ${p}`);
});

test('a token cannot hide', () => {
  const t = 'abcdef0123456789', u = q => new URL(`http://x/jf/Items${q || ''}`), a = v => ({ headers: { authorization: v } });
  assert.equal(tokenOf(a(`MediaBrowser Client="Afterglow", Version="1", Token="${t}"`), u()), t); assert.equal(tokenOf({ headers: {} }, u(`?ApiKey=${t}`)), t); assert.equal(tokenOf(a('MediaBrowser Client="Afterglow"'), u()), undefined);
  for (const [r, q] of [[a(`Emby Token=${t}`)], [a(`MediaBrowser Token="%61bcdef0123456789"`)], [a(`MediaBrowser Token="${t}", token="x"`)], [{ headers: { 'x-emby-token': t } }], [{ headers: {} }, `?API_KEY=${t}&ApiKey=${t}1`]]) assert.equal(tokenOf(r, u(q)), null);
});

test('the address of a visitor only comes from a proxy that is trusted', () => {
  const r = { socket: { remoteAddress: '::ffff:10.0.0.2' }, headers: { 'x-forwarded-for': '1.1.1.1, 2.2.2.2' } };
  assert.equal(visitor(r, []).ip, '10.0.0.2'); assert.equal(visitor(r, ['10.0.0.2']).ip, '2.2.2.2');
});

test('denied sign-ins do not push out the rest of the log', () => {
  const a = new Activity({ data: {}, save: async () => {} }, async () => null); a.add({ id: 'u', name: 'U' }, 'signin', {}); for (let i = 0; i < 6000; i++) a.add(null, 'denied', {});
  clearTimeout(a.timer); assert.equal(a.list.length, 501); assert.equal(a.list[0].kind, 'signin');
});

test('own accounts: 30 days without use, and many guesses at once do not slip through', async () => {
  const db = openDb(':memory:'); let t = 1e12, code; const make = () => new Auth(db, { now: () => t, log: s => { code ??= /code: ([\d ]+)/.exec(s)?.[1]; } }), a = make(), ctx = { ip: '1.1.1.1' }, pw = 'een rustige avond';
  const { token } = await a.setup({ code, name: 'Anna', password: pw }, ctx);
  t += 29 * DAY; assert.ok(a.session(token)); t += 29 * DAY; assert.ok(a.session(token), 'use makes it last longer'); t += 31 * DAY; assert.equal(a.session(token), null);
  const next = await a.signIn({ name: 'Anna', password: pw }, ctx); db.run('UPDATE sessions SET expires=used+?', 60 * DAY); make(); t += 31 * DAY; assert.equal(a.session(next.token), null, 'older sessions follow the new limit');
  const r = await Promise.allSettled(Array.from({ length: 20 }, () => a.signIn({ name: 'Anna', password: 'wrong wrong wrong' }, ctx))); assert.equal(r.filter(x => x.reason.status === 401).length, 5); assert.equal(r.filter(x => x.reason.status === 429).length, 15);
  db.close();
});

test('in front of Jellyfin: sessions end, guesses slow down and slow senders do not block others', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ag-')), T = n => `token${n}`.padEnd(32, '0'), live = new Set([1, 2, 3, 4].map(T)), seen = []; let down = false;
  const jelly = http.createServer((q, r) => {
    let b = ''; q.on('data', c => { b += c; }).on('end', () => {
      const u = new URL(q.url, 'http://x'), t = /Token="(\w+)"/.exec(q.headers.authorization || '')?.[1] || u.searchParams.get('ApiKey'), send = (s, o, h) => r.writeHead(s, { 'content-type': 'application/json', ...h }).end(o && JSON.stringify(o)); seen.push(`${q.method} ${u.pathname}`);
      if (u.pathname === '/Users/AuthenticateByName') return JSON.parse(b).Pw === 'good' ? send(200, { AccessToken: T(1), User: { Id: id, Name: 'An' } }) : send(401);
      if (/Images/.test(u.pathname)) return send(200, {}, { 'content-type': 'text/html', 'content-security-policy': 'default-src *' });
      if (!live.has(t)) return send(401); if (u.pathname === '/Sessions/Logout') { if (down) return send(500); live.delete(t); return send(204); }
      return send(200, u.pathname === '/Users/Me' ? { Id: id, Name: 'An' } : { Items: [], body: b });
    });
  }); await new Promise(ok => jelly.listen(0, '127.0.0.1', ok));
  // Token 2 was last used 31 days ago, token 3 yesterday.
  await writeFile(path.join(dir, 'sessions.json'), JSON.stringify({ [sha(T(2))]: Date.now() - 31 * DAY, [sha(T(3))]: Date.now() - DAY }));
  const free = net.createServer(); await new Promise(ok => free.listen(0, '127.0.0.1', ok)); const port = free.address().port; await new Promise(ok => free.close(ok));
  const app = spawn(process.execPath, ['server.mjs'], { cwd: path.join(import.meta.dirname, '..'), env: { ...process.env, PORT: port, DATA_DIR: dir, JELLYFIN_URL: `http://127.0.0.1:${jelly.address().port}`, TRUST_PROXY: '1' }, stdio: ['ignore', 'pipe', 'inherit'] });
  const socks = [];
  try {
    await new Promise((ok, no) => { app.stdout.on('data', d => /running/.test(d) && ok()); app.on('exit', no); });
    const go = (m, p, { t, body, ip } = {}) => fetch(`http://127.0.0.1:${port}${p}`, { method: m, body: body && JSON.stringify(body), headers: { ...(t && { authorization: `MediaBrowser Client="Afterglow", Token="${t}"`, 'x-afterglow-token': t }), ...(ip && { 'x-forwarded-for': ip }) }, signal: AbortSignal.timeout(8000) }), code = async (...a) => (await go(...a)).status;
    // Sessions.
    assert.equal(await code('GET', '/jf/Items', { t: T(2) }), 401); await new Promise(ok => setTimeout(ok, 200)); assert.ok(!live.has(T(2)), 'also ended at Jellyfin');
    assert.equal(await code('GET', '/jf/Items', { t: T(3) }), 200); assert.equal(await code('GET', '/jf/Items', { t: 'f'.repeat(32) }), 401);
    assert.equal(await code('GET', '/api/settings', { t: T(1) }), 200); assert.equal(await code('POST', '/jf/Sessions/Logout', { t: T(1) }), 204); assert.equal(await code('GET', '/api/settings', { t: T(1) }), 401, 'signing out works at once');
    down = true; assert.equal(await code('GET', '/jf/Items', { t: T(4) }), 200); assert.equal(await code('POST', '/jf/Sessions/Logout', { t: T(4) }), 500); assert.equal(await code('GET', '/jf/Items', { t: T(4) }), 401, 'also when Jellyfin fails'); down = false;
    const kept = JSON.parse(await readFile(path.join(dir, 'sessions.json'), 'utf8')); assert.ok(kept[sha(T(3))] > Date.now() - 60e3); assert.equal(kept[sha(T(4))], 0); assert.equal(kept[sha('f'.repeat(32))], undefined);
    // Bodies still arrive, other routes do not, and nothing can run as a page.
    assert.equal((await (await go('POST', `/jf/Items/${id}/PlaybackInfo`, { t: T(3), body: { a: 1 } })).json()).body, '{"a":1}');
    assert.equal(await code('POST', '/jf/Users/ForgotPassword', { body: {} }), 403); assert.ok(!seen.includes('POST /Users/ForgotPassword'));
    const h = (await go('GET', `/jf/Items/${id}/Images/Primary`)).headers; assert.match(h.get('content-security-policy'), /^default-src 'none'/); assert.equal(h.get('x-content-type-options'), 'nosniff');
    // Guessing.
    const guess = (Pw, ip, Username = 'An') => code('POST', '/jf/Users/AuthenticateByName', { body: { Username, Pw }, ip });
    assert.equal(await guess('good', '9.9.9.1'), 200); const l = await Promise.all(Array.from({ length: 12 }, () => guess('bad', '9.9.9.1'))); assert.equal(l.filter(s => s === 401).length, 5); assert.equal(l.filter(s => s === 429).length, 7);
    assert.equal(await guess('good', '9.9.9.2', 'Bo'), 200, 'someone else is not held up');
    // More slow senders than there are connections to Jellyfin.
    for (let i = 0; i < 140; i++) { const s = net.connect(port, '127.0.0.1'); s.on('error', () => {}); s.write('POST /jf/Users/AuthenticateByName HTTP/1.1\r\nHost: x\r\nContent-Length: 1000\r\n\r\n{'); socks.push(s); } await new Promise(ok => setTimeout(ok, 500));
    assert.equal(await code('GET', '/jf/Items', { t: T(3) }), 200);
  } finally { for (const s of socks) s.destroy(); app.removeAllListeners('exit'); const gone = new Promise(ok => app.on('exit', ok)); app.kill('SIGKILL'); await gone; jelly.closeAllConnections(); jelly.close(); await rm(dir, { recursive: true, force: true }); }
});

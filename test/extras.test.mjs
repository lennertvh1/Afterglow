import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile, readdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { encrypt, Push, SERVICES } from '../own/push.mjs';
import { restoreIfAsked } from '../own/backup.mjs';
import { Own } from '../own/own.mjs';

test('push messages are encrypted exactly as RFC 8291 says', () => {
  const body = encrypt(Buffer.from('V2hlbiBJIGdyb3cgdXAsIEkgd2FudCB0byBiZSBhIHdhdGVybWVsb24', 'base64url').toString(), { p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', auth: 'BTBZMqHH6r4Tts7J_aSIgg' }, { salt: Buffer.from('DGv6ra1nlYgDCS1FRnbzlw', 'base64url'), key: Buffer.from('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw', 'base64url') });
  assert.equal(body.toString('base64url'), 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN');
});
test('only real push services, and a valid signature for them', async () => {
  for (const u of ['https://fcm.googleapis.com/fcm/send/x', 'https://updates.push.services.mozilla.com/wpush/v2/x', 'https://web.push.apple.com/Q', 'https://wns2-db5p.notify.windows.com/w/?token=x']) assert.ok(SERVICES.test(u), u);
  for (const u of ['http://fcm.googleapis.com/x', 'https://fcm.googleapis.com.evil.com/x', 'https://10.10.10.2/x', 'https://evil.com/push.apple.com/']) assert.ok(!SERVICES.test(u), u);
  const rows = new Map(), meta = new Map(), db = { run: (sql, ...a) => { if (/INSERT INTO meta/.test(sql)) meta.set('vapid', a[0]); if (/INSERT INTO push/.test(sql)) rows.set(a[0], { endpoint: a[0], profile: a[1], p256dh: a[2], auth: a[3] }); if (/DELETE FROM push WHERE endpoint=\?/.test(sql)) rows.delete(a[0]); }, get: (sql) => /vapid/.test(sql) ? (meta.has('vapid') ? { value: meta.get('vapid') } : undefined) : { n: rows.size }, all: () => [...rows.values()] };
  const ua = crypto.createECDH('prime256v1'); ua.generateKeys(); const sent = []; const P = new Push(db, { fetchFn: async (u, o) => { sent.push([u, o]); return { ok: false, status: 410 }; }, subject: () => 'https://tv.example.be', log() {} });
  assert.throws(() => P.add('p', { endpoint: 'https://evil.example/x', keys: { p256dh: ua.getPublicKey('base64url'), auth: crypto.randomBytes(16).toString('base64url') } }), /does not know/);
  P.add('p', { endpoint: 'https://fcm.googleapis.com/fcm/send/abc', keys: { p256dh: ua.getPublicKey('base64url'), auth: crypto.randomBytes(16).toString('base64url') } }); assert.equal(await P.send('p', { title: 'x' }), 0); assert.equal(rows.size, 0, 'a gone subscription is removed');
  const [u, o] = sent[0], [, t, k] = /^vapid t=([^,]+), k=(.+)$/.exec(o.headers.authorization), [h, c, sig] = t.split('.'); assert.equal(JSON.parse(Buffer.from(c, 'base64url')).aud, 'https://fcm.googleapis.com'); assert.equal(u, 'https://fcm.googleapis.com/fcm/send/abc');
  const pub = crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: Buffer.from(k, 'base64url').subarray(1, 33).toString('base64url'), y: Buffer.from(k, 'base64url').subarray(33).toString('base64url') }, format: 'jwk' }); assert.ok(crypto.verify('sha256', Buffer.from(`${h}.${c}`), { key: pub, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig, 'base64url')));
});

const id = c => c.repeat(32), T = 1e7;
async function server(t, over = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'agx-')), sent = [], restarts = []; let shows = [];
  const own = new Own({ data: dir, folders: { roots: [dir], first: { shows: [], movies: [] }, preset: true }, maze: { get: async u => /search\/shows/.test(u) ? shows : /\/shows\/7\?/.test(u) ? { id: 7, name: 'The Right One', premiered: '2020-01-01', summary: '<p>Yes.</p>', _embedded: { episodes: [{ season: 1, number: 1, name: 'Proper title', airdate: '2020-01-01' }], cast: [] } } : [] }, deviceName: () => 'x', activity: () => null, log: () => {}, fetchFn: async () => ({ ok: true, status: 201 }), onRestart: () => restarts.push(1), ...over });
  own.push.send = async (p, m) => { sent.push([p, m]); return 1; };
  t.after(async () => { await own.stop(); own.db.close(); await rm(dir, { recursive: true, force: true }); });
  const cols = tb => own.db.all(`PRAGMA table_info(${tb})`), fill = (tb, o) => { const c = cols(tb).filter(x => o[x.name] !== undefined || (x.notnull && x.dflt_value == null)); own.db.run(`INSERT INTO ${tb}(${c.map(x => x.name)}) VALUES(${c.map(() => '?')})`, ...c.map(x => o[x.name] ?? (/INT/.test(x.type) ? 0 : 'x'))); };
  fill('accounts', { id: id('d'), name: 'A', name_key: 'a', role: 'owner' }); for (const p of ['a', 'b', 'c']) fill('profiles', { id: id(p), account: id('d'), name: p.toUpperCase(), hue: 1 });
  return { own, dir, sent, restarts, setShows: l => { shows = l; } };
}
const ep = (s, n, o) => ({ id: id(String(n)), type: 'Episode', series: s, season: 1, episode: n, name: `Part ${n}`, media: { duration: 100, streams: [] }, added: 1, ...o });

test('a new episode is announced only to who watches that show', async t => {
  const { own, sent } = await server(t), S = id('5'), lib = own.lib; lib.items.set(S, { id: S, type: 'Series', name: 'MobLand' }); for (const n of [1, 2]) lib.items.set(id(String(n)), ep(S, n)); lib.index();
  own.set(id('a'), id('1'), { played: 1 }); own.set(id('b'), S, { fav: 1 }); own.wants = p => p !== id('b');
  const e3 = ep(S, 3, { aired: new Date().toISOString(), name: 'Big Night' }), old = ep(S, 4, { aired: '2001-01-01' }); for (const e of [e3, old]) lib.items.set(e.id, e); lib.index();
  await own.announce([e3, old]); assert.deepEqual(sent.map(([p, m]) => [p, m.title, m.body, m.url]), [[id('a'), 'MobLand', 'S1 E3 Big Night is ready to watch.', `/title/${S}`]], 'not to b (turned off), not to c (does not watch), not the old one');
  assert.deepEqual(own.news(id('a')).map(n => n.item), [e3.id]); assert.equal(own.news(id('c')).length, 0);
  own.wants = () => true; sent.length = 0; const e5 = ep(S, 5), e6 = ep(S, 6); for (const e of [e5, e6]) lib.items.set(e.id, e); lib.index(); await own.announce([e5, e6]); assert.deepEqual(sent.map(([p, m]) => [p, m.body]).sort(), [[id('a'), '2 new episodes are ready to watch.'], [id('b'), '2 new episodes are ready to watch.']]);
});
test('a wrong match is fixed by hand and stays fixed', async t => {
  const { own } = await server(t), S = id('5'); own.lib.put({ id: S, type: 'Series', name: 'The Wrong One', added: 1, maze: 3, described: Date.now(), poster: 'https://static.tvmaze.com/old.jpg', own: { poster: 'https://static.tvmaze.com/mine.jpg' } }); own.lib.put(ep(S, 1, { season: 1, episode: 1 })); own.lib.index();
  const hit = n => ({ show: { id: n, name: `Show ${n}`, premiered: '2020-02-02', summary: '<b>About</b>', image: { medium: 'https://static.tvmaze.com/p.jpg' } } }); own.lib.maze.get = (u => async (p, f) => /search/.test(p) ? [hit(7), hit(3)] : u(p, f))(own.lib.maze.get);
  const list = await own.lib.matches(own.lib.items.get(S), 'right one'); assert.deepEqual(list.map(x => [x.key, x.name, x.year, x.overview]), [['maze:7', 'Show 7', 2020, 'About'], ['maze:3', 'Show 3', 2020, 'About']]);
  const n = await own.lib.rematch(own.lib.items.get(S), 'maze:7'); assert.equal(n.name, 'The Right One'); assert.equal(n.maze, 7); assert.equal(n.own, null, 'artwork chosen for the old match is dropped'); assert.equal(own.lib.episodes.get(S)[0].name, 'Proper title');
  await assert.rejects(own.lib.rematch(own.lib.items.get(S), 'tmdb:7')); await assert.rejects(own.lib.matches({ type: 'Movie', name: 'X' }, ''), /TMDB key/);
});
test('backups: made, pruned, and restored at the next start', async t => {
  const { own, dir, restarts } = await server(t); let now = Date.parse('2026-12-01T03:00:00Z'); own.backups.now = () => now; own.backups.keep = 3; await writeFile(path.join(dir, 'settings.json'), '{"a":1}'); own.backups.files = ['settings.json', 'activity.json'];
  for (let n = 0; n < 5; n++) { own.set(id('a'), id('9'), { pos: n }); await own.backups.make(); now += 864e5; }
  const list = await own.backups.list(); assert.deepEqual(list.map(b => b.name), ['2026-12-05T030000', '2026-12-04T030000', '2026-12-03T030000']); assert.ok(list[0].size > 1000);
  await assert.rejects(own.backups.restore('../../etc'), /does not exist/); await own.backups.restore('2026-12-03T030000'); await writeFile(path.join(dir, 'settings.json'), '{"a":2}'); await writeFile(path.join(dir, 'activity.json'), '{"new":1}');
  own.backups.stop(); own.db.close(); own.db = { close() {} }; own.stop = async () => {};
  assert.equal(await restoreIfAsked(dir, () => {}), '2026-12-03T030000'); assert.equal(await readFile(path.join(dir, 'settings.json'), 'utf8'), '{"a":1}'); await assert.rejects(readFile(path.join(dir, 'activity.json')), 'a file that did not exist then is gone again');
  const { DatabaseSync } = await import('node:sqlite'), d = new DatabaseSync(path.join(dir, 'afterglow.db')); assert.equal(d.prepare('SELECT pos FROM progress WHERE item=?').get(id('9')).pos, 2); d.close();
  assert.equal((await readdir(path.join(dir, 'backups'))).length, 4, 'what was there before is kept'); assert.equal(await restoreIfAsked(dir, () => {}), null, 'only once'); assert.equal(restarts.length, 0);
});
test('the address seen from outside only counts through the trusted proxy', async t => {
  const { own } = await server(t, { trustProxy: '10.66.0.1', publicUrl: 'https://tv.example.be' }), req = (peer, host, xff) => ({ headers: { host, 'x-forwarded-for': xff }, socket: { remoteAddress: peer } });
  assert.deepEqual((({ ip, away, secure }) => ({ ip, away, secure }))(own.ctx(req('10.66.0.1', 'tv.example.be', '81.82.83.84'))), { ip: '81.82.83.84', away: true, secure: true });
  assert.equal(own.ctx(req('10.10.10.154', '10.10.10.2:8421', '1.2.3.4')).ip, '10.10.10.154', 'someone at home cannot pretend to be elsewhere'); assert.equal(own.ctx(req('10.66.0.1', 'tv.example.be', '10.10.10.5')).away, false);
});

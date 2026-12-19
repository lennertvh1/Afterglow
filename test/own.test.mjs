import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { execFileSync, spawnSync } from 'node:child_process';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Own } from '../own/own.mjs';
import { nameAndYear, parseEpisode, parseMovie } from '../own/library.mjs';

const FF = process.env.FFMPEG || 'ffmpeg', none = spawnSync(FF, ['-version']).status !== 0 && 'ffmpeg is not installed';
const PW = 'een rustige avond';
const show = (id, name, year) => ({ id, name, premiered: `${year}-01-01`, status: 'Running', genres: ['Crime'], summary: '<p>About &amp; more</p>', externals: { thetvdb: 100 + id }, image: { original: 'https://static.tvmaze.com/p.jpg' }, rating: { average: 8 }, _embedded: { episodes: [1, 2, 3, 4].map(n => ({ id: n, season: 1, number: n, name: `Real ${n}`, summary: '<p>x</p>', image: { original: `https://static.tvmaze.com/${n}.jpg` } })), cast: [{ person: { id: 7, name: 'Ann Actor' }, character: { name: 'Boss' } }] } });
const maze = { get: async u => u.startsWith('/search') ? [{ show: show(1, 'MobLand', 1990) }, { show: show(2, 'MobLand', 2025) }] : /images/.test(u) ? [] : show(2, 'MobLand', 2025) };
const media = h => ({ duration: 3000, container: 'mp4', bitrate: 1, streams: [{ Type: 'Video', Index: 0, Codec: 'h264', Height: h, BitDepth: 8, VideoRangeType: 'SDR' }, { Type: 'Audio', Index: 1, Codec: 'aac', IsDefault: true }] });
async function rig(files, tmdb) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ag-')), shows = path.join(dir, 'shows'), movies = path.join(dir, 'movies'); await mkdir(shows); await mkdir(movies);
  const put = async f => { await mkdir(path.dirname(path.join(dir, f)), { recursive: true }); await writeFile(path.join(dir, f), 'video data 0123456789'); await utimes(path.join(dir, f), 1e9, 1e9); }; for (const f of files || []) await put(f);
  let code; const own = new Own({ data: dir, folders: { roots: [dir], first: { shows: [shows], movies: [movies] }, preset: true }, maze, tmdb, deviceName: () => 'Test', activity: () => null, log: s => { code ??= /code: ([\d ]+)/.exec(s)?.[1]; }, probeFile: async f => media(/2160/.test(f) ? 2160 : 1080), publicUrl: 'https://tv.example' });
  const srv = http.createServer(async (q, r) => { const u = new URL(q.url, 'http://x'); try { await (u.pathname.startsWith('/jf/') ? own.http(q, r, u) : own.authApi(q, r, u)); } catch (e) { r.writeHead(e.status || 500).end(JSON.stringify({ error: e.message, pin: e.pin, confirm: e.confirm })); if (!e.status) console.error(e); } });
  await new Promise(ok => srv.listen(0, '127.0.0.1', ok)); const base = `http://127.0.0.1:${srv.address().port}`;
  const client = () => { let jar = ''; const f = async (m, p, b, h = {}) => { const r = await fetch(base + p, { method: m, headers: { ...(jar && { cookie: jar }), ...(b && { 'content-type': 'application/json' }), ...h }, body: b && JSON.stringify(b) }), c = r.headers.get('set-cookie'); if (c) { f.raw = c; jar = c.split(';')[0]; } const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; } return { s: r.status, j, h: r.headers }; }; return f; };
  return { own, dir, put, code: () => code, client, end: async () => { srv.closeAllConnections(); srv.close(); own.db.close(); await rm(dir, { recursive: true }); } };
}

test('file names are understood', () => {
  const e = f => { const r = parseEpisode(f); return r && [r.show.name, r.show.year, r.season, r.episode, r.last, r.title]; };
  assert.deepEqual(e('Chicago P.D. (2014)/Season 14/Chicago P.D. - S14E02 - Some Title 1080p WEB.mkv'), ['Chicago P.D.', 2014, 14, 2, 2, 'Some Title']);
  assert.deepEqual(e('NCIS - Sydney (2023)/Season 3/NCIS - Sydney - S03E12 - Lone Wolf (1) 1080p WEB.mkv'), ['NCIS - Sydney', 2023, 3, 12, 12, 'Lone Wolf (1)']);
  assert.deepEqual(e('The.Show.S01E01E02.1080p.WEB-DL.x265.mkv'), ['The Show', null, 1, 1, 2, '']);
  assert.deepEqual(e('Show/Season 2/03 - Third.mkv')?.slice(2, 5), [2, 3, 3]);
  assert.deepEqual(e('The Show/1x05 Name.mkv')?.slice(2, 5), [1, 5, 5]);
  assert.deepEqual(e('Show/S01E05-1080p.mkv')?.slice(2, 5), [1, 5, 5]);
  assert.equal(e('Show/random clip.mkv'), null);
  assert.deepEqual(parseMovie('Blade Runner 2049 (2017)/Blade.Runner.2049.2017.2160p.mkv'), { name: 'Blade Runner 2049', year: 2017 });
  assert.deepEqual(nameAndYear('Some.Film.2160p.WEB.mkv'), { name: 'Some Film', year: null });
});

test('accounts, profiles and sessions hold up', async () => {
  const t = await rig(), a = t.client(), b = t.client(), x = t.client();
  try {
    assert.equal((await a('GET', '/api/auth')).j.setup, true);
    assert.equal((await x('POST', '/api/auth/setup', { code: '1', name: 'x', password: PW })).s, 403);
    assert.equal((await a('POST', '/api/auth/setup', { code: t.code(), name: 'Anna', password: 'short' })).s, 400);
    // Checking the code alone gives nothing away: no session, and it still has to be sent for the account.
    const c = await x('POST', '/api/auth/setup/check', { code: t.code() }); assert.deepEqual([c.s, c.j, x.raw], [200, { ok: true }, undefined]); assert.equal((await x('POST', '/api/auth/setup', { name: 'Eve', password: PW })).s, 403);
    const made = await a('POST', '/api/auth/setup', { code: t.code(), name: 'Anna', password: PW }); assert.equal(made.s, 200); assert.equal((await x('POST', '/api/auth/setup/check', { code: t.code() })).s, 409); assert.equal(made.j.profile.name, 'Anna');
    assert.match(a.raw, /HttpOnly/); assert.match(a.raw, /SameSite=Strict/);
    assert.equal((await x('POST', '/api/auth/setup', { code: t.code(), name: 'Evil', password: PW })).s, 409);
    const stored = t.own.db.get('SELECT * FROM accounts'); assert.match(stored.password, /^\$argon2id\$v=19\$m=65536,t=3/);
    const token = /afterglow=([^;]+)/.exec(a.raw)[1]; assert.ok(!JSON.stringify(t.own.db.all('SELECT * FROM sessions')).includes(token));
    // No session, no library; other websites cannot post.
    assert.equal((await x('GET', '/jf/Items')).s, 401); assert.equal((await a('GET', '/jf/Items')).s, 200);
    assert.equal((await a('POST', '/api/auth/profiles', { name: 'Zed' }, { origin: 'https://evil.example' })).s, 403);
    assert.equal((await a('POST', '/api/auth/profiles', { name: 'Zed' }, { 'sec-fetch-site': 'cross-site' })).s, 403);
    // Profiles with a PIN.
    let r = await a('POST', '/api/auth/profiles', { name: 'Kids', pin: '4821', hue: 55 }); const kids = r.j.profiles[1]; assert.equal(kids.locked, true); assert.equal(kids.pin, undefined);
    assert.equal((await a('POST', `/api/auth/profiles/${kids.id}/pick`, { pin: '0000' })).j.pin, true); assert.equal((await a('POST', `/api/auth/profiles/${kids.id}/pick`, { pin: '4821' })).j.profile.name, 'Kids');
    // Two profiles: a new sign-in has to choose first.
    r = await b('POST', '/api/auth/signin', { name: 'ANNA', password: PW }); assert.equal(r.j.profile, null); assert.equal((await b('GET', '/jf/Items')).s, 409);
    // Invitations work once; members are no owners and cannot touch other profiles.
    const { code } = (await a('POST', '/api/auth/invites', {})).j, m = t.client(); r = await m('POST', '/api/auth/join', { code, name: 'Bob', password: PW }); assert.equal(r.j.account.role, 'member');
    assert.equal((await x('POST', '/api/auth/join', { code, name: 'Eve', password: PW })).s, 403);
    assert.equal((await m('POST', '/api/auth/invites', {})).s, 403); assert.equal((await m('POST', `/api/auth/profiles/${kids.id}/pick`, { pin: '4821' })).s, 404); assert.equal((await m('DELETE', `/api/auth/profiles/${kids.id}`)).s, 404); assert.equal((await m('GET', '/api/auth/security')).j.members, null); assert.equal((await m('POST', '/api/auth/import', { url: 'http://127.0.0.1:1' })).s, 403);
    // Old proof: confirm again. A new password signs other devices out.
    t.own.db.run('UPDATE sessions SET proof=0'); assert.equal((await a('PUT', '/api/auth/password', { password: `${PW} nieuw` })).j.confirm, true);
    assert.equal((await a('POST', '/api/auth/confirm', { password: PW })).s, 200); assert.equal((await a('PUT', '/api/auth/password', { password: `${PW} nieuw` })).s, 200); assert.equal((await b('GET', '/api/auth')).j.account, null);
    // Guessing is slowed down, even with the right password afterwards.
    for (let i = 0; i < 5; i++) assert.equal((await x('POST', '/api/auth/signin', { name: 'Anna', password: 'wrong wrong wrong' })).s, 401);
    assert.equal((await x('POST', '/api/auth/signin', { name: 'Anna', password: `${PW} nieuw` })).s, 429);
    // Passkeys only on https, and the cookie is locked to the site there.
    assert.equal((await a('POST', '/api/auth/passkey/options', {})).s, 400);
    await a('POST', '/api/auth/signout', {}); assert.equal((await a('GET', '/api/auth')).j.account, null);
  } finally { await t.end(); }
});

test('guessing the setup code is slowed down, also when mixing both ways in', async () => {
  const t = await rig(), x = t.client(), y = t.client();
  try {
    for (let i = 0; i < 3; i++) assert.equal((await x('POST', '/api/auth/setup/check', { code: '00000000' })).s, 403);
    for (let i = 0; i < 2; i++) assert.equal((await y('POST', '/api/auth/setup', { code: '00000000', name: 'Eve', password: PW })).s, 403);
    assert.equal((await y('POST', '/api/auth/setup/check', { code: t.code() })).s, 429); assert.equal((await x('POST', '/api/auth/setup', { code: t.code(), name: 'Eve', password: PW })).s, 429);
    assert.equal((await x('POST', '/api/auth/setup/check', { code: t.code() }, { origin: 'https://evil.example' })).s, 403);
  } finally { await t.end(); }
});

test('a TV signs in with a code that someone approves', async () => {
  const t = await rig(), a = t.client(), box = t.client(), x = t.client();
  try {
    await a('POST', '/api/auth/setup', { code: t.code(), name: 'Anna', password: PW }); const p = (await box('POST', '/api/auth/tv/start', {})).j; assert.match(p.code, /^\d{6}$/);
    assert.deepEqual((await box('POST', '/api/auth/tv/poll', { token: p.token })).j, { waiting: true }); assert.equal((await x('POST', '/api/auth/tv/poll', { token: p.code })).s, 410);
    assert.equal((await x('POST', '/api/auth/tv/approve', { code: p.code })).s, 401); assert.equal((await a('POST', '/api/auth/tv/look', { code: p.code === '111111' ? '222222' : '111111' })).s, 404); assert.equal((await a('POST', '/api/auth/tv/look', { code: p.code })).j.device, 'Test');
    t.own.db.run('UPDATE sessions SET proof=0'); assert.equal((await a('POST', '/api/auth/tv/approve', { code: p.code })).j.confirm, true); await a('POST', '/api/auth/confirm', { password: PW }); assert.equal((await a('POST', '/api/auth/tv/approve', { code: p.code })).s, 200);
    const r = await box('POST', '/api/auth/tv/poll', { token: p.token }); assert.equal(r.j.account.name, 'Anna'); assert.match(box.raw, /HttpOnly/); assert.equal((await box('GET', '/jf/Items')).s, 200); assert.equal((await x('POST', '/api/auth/tv/poll', { token: p.token })).s, 410); assert.equal((await a('POST', '/api/auth/tv/approve', { code: p.code })).s, 404);
    const late = (await box('POST', '/api/auth/tv/start', {})).j; for (const q of t.own.auth.pairs.values()) q.until = 1; assert.equal((await box('POST', '/api/auth/tv/poll', { token: late.token })).s, 410);
  } finally { await t.end(); }
});

test('a file that is still being copied waits, and replaced artwork is used', async () => {
  const t = await rig(['shows/MobLand (2025)/Season 1/MobLand - S01E01.mp4']), a = t.client(), f = path.join(t.dir, 'shows/MobLand (2025)/Season 1/MobLand - S01E02.mp4');
  try {
    await a('POST', '/api/auth/setup', { code: t.code(), name: 'Anna', password: PW }); await writeFile(f, 'half'); await t.own.lib.scan(); assert.equal(t.own.lib.early, true); const s = [...t.own.lib.items.values()].find(i => i.type === 'Series'); assert.equal(t.own.lib.episodes.get(s.id).length, 1); await utimes(f, 1e9, 1e9); await t.own.lib.scan(); assert.equal(t.own.lib.episodes.get(s.id).length, 2);
    const c = (await a('GET', `/api/auth/artwork/${s.id}`)).j; assert.ok(c.backdrop.some(x => x.still)); const put = b => a('PUT', `/api/auth/artwork/${s.id}`, b), tagOf = async () => (await a('GET', `/jf/Items/${s.id}`)).j.BackdropImageTags[0], before = await tagOf();
    assert.equal((await put({ kind: 'backdrop', url: 'http://10.0.0.1/secret' })).s, 400); assert.equal((await put({ kind: '__proto__', url: null })).s, 400); assert.equal((await put({ kind: 'backdrop', url: c.backdrop.at(-1).url })).s, 200); const mine = await tagOf(); assert.notEqual(mine, before); await t.own.lib.scan(); assert.equal(await tagOf(), mine, 'survives a new scan'); await put({ kind: 'backdrop', url: null }); assert.equal(await tagOf(), before);
    const { code } = (await a('POST', '/api/auth/invites', {})).j, m = t.client(); await m('POST', '/api/auth/join', { code, name: 'Bob', password: PW }); assert.equal((await m('GET', `/api/auth/artwork/${s.id}`)).s, 403); assert.equal((await m('GET', `/jf/Choices/${s.id}/backdrop/0`)).s, 404);
  } finally { await t.end(); }
});

test('a TMDB key: checked, kept private, and only good artwork is used', { skip: none }, async () => {
  const good = 'a1'.repeat(16), env = 'b2'.repeat(16), v4 = `eyJ${'x'.repeat(20)}.${'y'.repeat(20)}.${'z'.repeat(20)}`, asked = [], png = (c, box) => execFileSync(FF, ['-v', 'error', '-f', 'lavfi', '-i', `color=${c}:s=200x80:d=0.1,format=rgba${box ? `,drawbox=x=40:y=20:w=120:h=40:color=${box}:t=fill:replace=1` : ''}`, '-frames:v', '1', '-f', 'image2pipe', '-c:v', 'png', '-']), pics = { '/solid.png': png('white', 'black'), '/dark.png': png('black@0', '0x101010'), '/nice.png': png('black@0', 'white') };
  const fetchFn = async (u, o = {}) => { u = new URL(u); if (u.host === 'image.tmdb.org') { const b = pics[u.pathname.replace('/t/p/w500', '')]; return { ok: !!b, arrayBuffer: async () => b }; } const key = u.searchParams.get('api_key') || /Bearer (.+)/.exec(o.headers?.authorization || '')?.[1]; asked.push([u.pathname, key]); if (![good, env, v4].includes(key)) return { ok: false, status: 401 }; const p = u.pathname.slice(2), im = { backdrops: [{ file_path: '/text.jpg', iso_639_1: 'en', width: 3840, vote_average: 9 }, { file_path: '/clean.jpg', iso_639_1: null, width: 3840, vote_average: 5 }], posters: [], logos: ['solid', 'dark', 'nice'].map((n, i) => ({ file_path: `/${n}.png`, iso_639_1: 'en', vote_average: 9 - i })) };
    return { ok: true, status: 200, json: async () => p === '/configuration' ? {} : p.startsWith('/find/102') ? { tv_results: [{ id: 5 }] } : /images$/.test(p) ? im : p === '/search/movie' ? { results: [{ id: 8 }] } : p === '/movie/8' ? { id: 8, title: 'The Film', release_date: '2019-01-01', overview: 'Story', credits: { cast: [{ id: 3, name: 'Star', character: 'Her' }] } } : {} }; };
  const t = await rig(['shows/MobLand (2025)/Season 1/MobLand - S01E01.mp4', 'movies/Film (2019).mp4'], { fetchFn, base: 'https://tmdb.test/3' }), a = t.client();
  try {
    await a('POST', '/api/auth/setup', { code: t.code(), name: 'Anna', password: PW }); await t.own.lib.scan(); const get = () => a('GET', '/api/auth/tmdb'), put = key => a('PUT', '/api/auth/tmdb', { key }), item = n => [...t.own.lib.items.values()].find(i => i.type === n); assert.deepEqual((await get()).j, { source: null, end: null, fallback: false, refused: false }); assert.equal(asked.length, 0, 'without a key TMDB is never asked'); assert.equal(item('Series').logo, null);
    assert.equal((await put('nonsense')).s, 400); assert.equal((await put('c3'.repeat(16))).s, 400); assert.equal(t.own.tmdb.saved, null); const r = await put(good); assert.deepEqual(r.j, { source: 'own', end: 'a1a1', fallback: false, refused: false }); assert.ok(!JSON.stringify([(await get()).j, (await a('GET', '/api/auth')).j]).includes(good));
    await t.own.lib.scan(true); assert.match(item('Series').backdrop, /clean\.jpg/); assert.match(item('Series').logo, /nice\.png/); assert.equal(item('Movie').name, 'The Film'); assert.equal(item('Movie').cast[0].role, 'Her'); const n = asked.length; await t.own.lib.scan(); assert.equal(asked.length, n, 'not looked up again');
    assert.equal((await put(v4)).j.source, 'own'); assert.equal((await put(null)).j.source, null); t.own.tmdb.env = env; t.own.tmdb.built = v4; assert.equal((await get()).j.source, 'environment'); assert.equal(t.own.tmdb.key, env); t.own.tmdb.env = null; assert.equal((await get()).j.source, 'included'); await put(good); assert.equal(t.own.tmdb.key, good);
    t.own.db.run("UPDATE meta SET value=? WHERE key='tmdb'", 'd4'.repeat(16)); await assert.rejects(t.own.tmdb.get('/x'), e => !e.message.includes('d4d4') && /not accept/.test(e.message)); assert.equal((await get()).j.refused, true);
    t.own.db.run('UPDATE sessions SET proof=0'); assert.equal((await put(null)).j.confirm, true); t.own.db.run('UPDATE sessions SET proof=?', Date.now()); const { code } = (await a('POST', '/api/auth/invites', {})).j, m = t.client(); await m('POST', '/api/auth/join', { code, name: 'Bob', password: PW }); assert.equal((await m('GET', '/api/auth/tmdb')).s, 403); assert.equal((await m('PUT', '/api/auth/tmdb', { key: good })).s, 403);
  } finally { await t.end(); }
});

test('a dash in a folder name does not hide the show', async () => {
  const t = await rig(['shows/Mob - Land (2025)/Season 1/Mob - Land - S01E01.mp4']);
  t.own.lib.maze = { get: async u => u.startsWith('/search') ? (u.includes('-') ? [] : [{ show: show(2, 'Mob: Land', 2025) }]) : /images/.test(u) ? [] : show(2, 'Mob: Land', 2025) };
  try { await t.own.lib.scan(); assert.equal([...t.own.lib.items.values()].find(i => i.type === 'Series').name, 'Mob: Land'); } finally { await t.end(); }
});

test('media folders can be chosen and changed, but nothing outside the media root', async () => {
  const t = await rig(['shows/A (2025)/Season 1/A - S01E01.mp4', 'tv/more/B (2020)/Season 2/B - S02E01.mp4', 'movies/Film (2019).mp4']), a = t.client(), m = t.client(), at = p => path.join(t.dir, p), types = () => [...t.own.lib.items.values()].filter(i => i.path).map(i => path.basename(i.path)).sort();
  try {
    assert.equal((await m('GET', '/api/auth/folders')).s, 401); const made = await a('POST', '/api/auth/setup', { code: t.code(), name: 'Anna', password: PW }); assert.equal(made.j.choose, true);
    const put = b => a('PUT', '/api/auth/folders', b), list = async p => (await a('GET', `/api/auth/folders/browse?path=${encodeURIComponent(p)}`));
    assert.deepEqual((await list(at('tv'))).j.dirs.map(d => d.name), ['more']); assert.equal((await list('/etc')).s, 403); assert.equal((await list(at('shows/../../../etc'))).s, 403);
    await symlink('/etc', at('tv/link')); assert.equal((await list(at('tv/link'))).s, 403); assert.deepEqual((await list(at('tv'))).j.dirs.map(d => d.name), ['more']);
    assert.equal((await put({ shows: ['/etc'], movies: [] })).s, 403); assert.equal((await put({ shows: [at('nope')], movies: [] })).s, 404); assert.match((await put({ shows: [at('tv')], movies: [at('tv/more')] })).j.error, /overlap/); assert.equal((await put({ shows: 'x', movies: [] })).s, 400);
    const r = await put({ shows: [at('shows'), at('tv')], movies: [at('movies')] }); assert.equal(r.s, 200); assert.equal(r.j.choose, false); await t.own.lib.scan(true); assert.deepEqual(types(), ['A - S01E01.mp4', 'B - S02E01.mp4', 'Film (2019).mp4']);
    const b = [...t.own.lib.items.values()].find(i => i.type === 'Episode' && i.season === 2); await a('POST', `/jf/UserPlayedItems/${b.id}`);
    // Taking a folder out removes its titles; putting it back, also one level deeper, restores what was watched.
    await put({ shows: [at('shows')], movies: [at('movies')] }); await t.own.lib.scan(true); assert.deepEqual(types(), ['A - S01E01.mp4', 'Film (2019).mp4']);
    await put({ shows: [at('shows'), at('tv/more')], movies: [at('movies')] }); await t.own.lib.scan(true); assert.equal(t.own.call(made.j.profile.id, 'GET', `/Items/${b.id}`, new URLSearchParams()).UserData.Played, true);
    // Members cannot look at folders, and an old sign-in has to be confirmed.
    const { code } = (await a('POST', '/api/auth/invites', {})).j; await m('POST', '/api/auth/join', { code, name: 'Bob', password: PW }); for (const x of [await m('GET', '/api/auth/folders'), await m('GET', '/api/auth/folders/browse'), await m('PUT', '/api/auth/folders', { shows: [], movies: [] })]) assert.equal(x.s, 403); assert.equal((await m('GET', '/api/auth')).j.choose, false);
    t.own.db.run('UPDATE sessions SET proof=0'); assert.equal((await put({ shows: [], movies: [] })).j.confirm, true);
  } finally { await t.end(); }
});

test('library, progress per profile and protection against an empty drive', async () => {
  const d = 'shows/MobLand (2025)/Season 1/MobLand - S01E0', t = await rig([1, 2, 3].map(n => `${d}${n} - T${n} 1080p WEB.mp4`)), a = t.client();
  try {
    await a('POST', '/api/auth/setup', { code: t.code(), name: 'Anna', password: PW }); await t.own.lib.scan(); assert.equal(t.own.lib.state.error, null);
    const q = async p => (await a('GET', `/jf${p}`)).j, s = (await q('/Items?includeItemTypes=Series')).Items[0]; assert.equal(s.Name, 'MobLand'); assert.equal(s.ProductionYear, 2025); assert.equal(s.Overview, 'About & more'); assert.equal(s.UserData.UnplayedItemCount, 3);
    const full = await q(`/Items/${s.Id}`); assert.deepEqual([full.People[0].Name, full.People[0].Role], ['Ann Actor', 'Boss']); assert.equal((await q(`/Items?personIds=${full.People[0].Id}`)).TotalRecordCount, 1);
    const eps = (await q(`/Shows/${s.Id}/Episodes`)).Items; assert.deepEqual(eps.map(e => e.Name), ['Real 1', 'Real 2', 'Real 3']);
    assert.equal((await q('/Shows/NextUp')).Items.length, 0); await a('POST', `/jf/UserPlayedItems/${eps[0].Id}`); assert.equal((await q('/Shows/NextUp')).Items[0].Id, eps[1].Id);
    await a('POST', '/jf/Sessions/Playing/Progress', { ItemId: eps[1].Id, PositionTicks: 600e7 }); assert.equal((await q('/UserItems/Resume')).Items[0].UserData.PlayedPercentage, 20);
    await a('POST', '/jf/Sessions/Playing/Stopped', { ItemId: eps[1].Id, PositionTicks: 2900e7 }); assert.equal((await q('/Shows/NextUp')).Items[0].Id, eps[2].Id);
    // A second profile starts fresh.
    const r = await a('POST', '/api/auth/profiles', { name: 'Kids' }); await a('POST', `/api/auth/profiles/${r.j.profiles[1].id}/pick`, {}); assert.equal((await q('/Items?includeItemTypes=Series')).Items[0].UserData.UnplayedItemCount, 3);
    // Files are only for signed-in people, or with a signed link that expires.
    const x = t.client(), f = `/jf/Videos/${eps[0].Id}/stream.mp4`; assert.equal((await x('GET', f)).s, 401); const part = await a('GET', f, null, { range: 'bytes=6-9' }); assert.equal(part.s, 206); assert.equal(part.j, 'data');
    const link = t.own.auth.ticket(r.j.profiles[1].id); assert.equal((await x('GET', `${f}?ApiKey=${link}`)).s, 200); assert.equal((await x('GET', `${f}?ApiKey=${link.slice(0, -2)}AA`)).s, 401); assert.equal((await x('GET', `/jf/Items?ApiKey=${link}`)).s, 403); assert.equal((await x('GET', `${f}?ApiKey=${t.own.auth.ticket(r.j.profiles[1].id, -1)}`)).s, 401);
    // Better copy wins, removed file disappears, a missing drive changes nothing.
    await t.put(`${d}3 - T3 2160p WEB.mp4`); await t.own.lib.scan(); assert.match(t.own.lib.items.get(eps[2].Id).path, /2160p/);
    await rm(path.join(t.dir, `${d}1 - T1 1080p WEB.mp4`)); await t.own.lib.scan(); assert.equal(t.own.lib.items.has(eps[0].Id), false);
    await rm(path.join(t.dir, 'shows'), { recursive: true }); await t.own.lib.scan(); assert.equal(t.own.lib.items.has(eps[1].Id), true); await mkdir(path.join(t.dir, 'shows')); await t.own.lib.scan(); assert.equal(t.own.lib.items.has(eps[1].Id), true);
  } finally { await t.end(); }
});

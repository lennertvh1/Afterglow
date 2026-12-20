import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Shelf } from '../desktop/shelf.mjs';
import { Queue } from '../desktop/queue.mjs';
import { Own } from '../own/own.mjs';

const T = 1e7, id = n => String(n).padStart(32, '0'), A = id('a'), B = id('b'), S = id(5), q = s => new URLSearchParams(s);
const ep = n => ({ Id: id(n), Type: 'Episode', Name: `Part ${n}`, SeriesId: S, SeriesName: 'The Show', SeasonId: id(51), ParentIndexNumber: 1, IndexNumber: n, RunTimeTicks: 1000 * T, People: [{ Type: 'Actor', Name: 'X' }], UserData: { Played: false, PlaybackPositionTicks: 0 }, MediaSources: [{ Id: id(n), MediaStreams: [{ Index: 0, Type: 'Video' }, { Index: 1, Type: 'Audio' }, { Index: 2, Type: 'Subtitle', IsTextSubtitleStream: true }, { Index: 3, Type: 'Subtitle' }] }] });
async function shelf(dir, clock) { const s = await new Shelf(dir, () => clock.t).open(); return s; }
test('kept on the computer: browsing, watching and telling the server later', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ags-')), clock = { t: 1e12 }; let s = await shelf(dir, clock);
  try {
    for (const n of [1, 2, 3]) { await mkdir(s.folder(id(n)), { recursive: true }); await writeFile(s.video(id(n)), 'video'); await s.put(A, { item: ep(n), show: { Id: S, Type: 'Series', Name: 'The Show', Genres: ['Drama'] }, segments: [], quality: '1080', size: 5 }); }
    const get = (p, x = '') => s.call(A, 'GET', p, q(x)), play = (kind, n, pos, paused = false) => s.call(A, 'POST', `/Sessions/Playing${kind}`, q(''), { ItemId: id(n), PositionTicks: pos * T, IsPaused: paused });
    assert.equal(get('/Items', 'includeItemTypes=Series').Items[0].Name, 'The Show'); assert.equal(get('/Shows/NextUp').Items[0].IndexNumber, 1); const full = get(`/Items/${id(1)}`); assert.equal(full.People.length, 0); assert.equal(full.MediaSources[0].Container, 'mp4'); assert.deepEqual(full.MediaSources[0].MediaStreams.map(x => x.Index), [0, 1, 2], 'picture subtitles are not in the copy');
    // Someone else on this computer sees nothing of it.
    assert.equal(s.call(B, 'GET', '/Items', q('')).Items.length, 0); assert.throws(() => s.call(B, 'GET', `/Items/${id(1)}`, q(''))); await assert.rejects(s.file(B, `/Videos/${id(1)}/stream.mp4`)); assert.equal(await s.file(A, '/Videos/../../x/stream.mp4'), null);
    play('', 1, 0); for (let n = 1; n <= 12; n++) { clock.t += 10e3; play('/Progress', 1, n * 10); } assert.equal(s.pending(A).length, 0, 'still watching'); play('/Stopped', 1, 120);
    assert.equal(get('/UserItems/Resume').Items[0].UserData.PlaybackPositionTicks, 120 * T); assert.equal(get('/Shows/NextUp').Items.length, 0); play('', 2, 900); clock.t += 10e3; play('/Progress', 2, 950); play('/Stopped', 2, 950); assert.equal(get(`/Items/${id(2)}`).UserData.Played, true); s.call(A, 'POST', `/UserPlayedItems/${id(3)}`, q(''));
    await s.writing; s = await shelf(dir, clock); clock.t += 3600e3; const p = s.pending(A); assert.deepEqual(p.map(e => [e.send.item, e.send.pos, e.send.played]), [[id(1), 120, undefined], [id(2), 950, undefined], [id(3), undefined, true]], 'survives a restart'); assert.equal(p[0].send.seconds, 120); assert.ok(p[0].send.age >= 3600e3); assert.equal(s.pending(B).length, 0);
    // While it was being told, watching went on: that part stays for the next time.
    s.mine.events[0].rev++; await s.told(A, p, { done: p.map(e => e.send.id), data: { [id(1)]: { Played: true }, [id(2)]: { Played: true } } }); assert.equal(s.pending(A).length, 1); assert.equal(s.data(A, id(1)).Played, false, 'what is not told yet is not overwritten');
    await s.told(A, s.pending(A), { done: [p[0].send.id], data: { [id(1)]: { Played: false, PlaybackPositionTicks: 500 * T } } }); assert.equal(s.data(A, id(1)).PlaybackPositionTicks, 500 * T, 'watched further elsewhere');
    await writeFile(path.join(dir, 'progress.json'), '{"data":'); s = await shelf(dir, clock); assert.equal(s.list(A).length, 3); assert.ok(s.data(A, id(2)).Played, 'a broken file falls back to the one before');
    await s.drop(A, id(1)); assert.equal(s.list(A).length, 2); await s.drop(A, id(2)); await s.drop(A, id(3)); assert.deepEqual(s.lib, { items: {}, shows: {} });
  } finally { await s.writing; await rm(dir, { recursive: true }); }
});
test('the server: offline progress is merged, the newest wins, and nothing counts twice', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'agm-')), log = []; const own = new Own({ data: dir, folders: { roots: [dir], first: { shows: [], movies: [] }, preset: true }, maze: { get: async () => [] }, deviceName: () => 'x', activity: () => ({ add() {}, offline: async (u, i, o) => log.push(o) }), log: () => {} });
  try {
    const pid = id('c'), acc = id('d'), cols = t => own.db.all(`PRAGMA table_info(${t})`), fill = (t, o) => { const c = cols(t).filter(x => o[x.name] !== undefined || (x.notnull && x.dflt_value == null)); own.db.run(`INSERT INTO ${t}(${c.map(x => x.name)}) VALUES(${c.map(() => '?')})`, ...c.map(x => o[x.name] ?? (/INT/.test(x.type) ? 0 : 'x'))); };
    fill('accounts', { id: acc, name: 'A', role: 'owner' }); fill('profiles', { id: pid, account: acc, name: 'A' });
    for (const n of [1, 2]) own.lib.items.set(id(n), { id: id(n), type: 'Movie', name: 'M', path: '/x.mkv', media: { duration: 1000, streams: [] } }); const u = { id: pid, name: 'A' }, at = n => own.db.get('SELECT * FROM progress WHERE profile=? AND item=?', pid, id(n)), E = (k, n, o) => ({ id: id(k), item: id(n), seconds: 60, length: 60e3, ...o });
    const r = await own.sync(u, { profile: pid, items: [id(1), id(9)], events: [E(71, 1, { pos: 400, age: 1000 }), E(70, 1, { pos: 200, age: 9e6 }), E(72, 2, { pos: 960, age: 5000 }), E(73, 9, { pos: 5, age: 0 }), { id: 'x' }, null] }, 'Afterglow on Windows'); assert.equal(r.done.length, 4); assert.equal(at(1).pos, 400, 'in the order of watching'); assert.equal(at(2).played, 1); assert.deepEqual(Object.keys(r.data), [id(1)]); assert.equal(log.length, 3);
    own.set(pid, id(1), { pos: 700, last: Date.now() }); await own.sync(u, { profile: pid, events: [E(74, 1, { pos: 450, age: 60000 })] }); assert.equal(at(1).pos, 700, 'watched further on the TV in the meantime'); await own.sync(u, { profile: pid, events: [E(72, 2, { pos: 100, age: 0 })] }); assert.equal(at(2).played, 1, 'the same message again changes nothing');
    await assert.rejects(own.sync(u, { profile: id('e'), events: [] }), /Another profile/); await own.sync(u, { profile: pid, events: [E(75, 2, { played: false, age: -5e9 })] }); assert.equal(at(2).played, 0); assert.ok(at(2).last <= Date.now(), 'a wrong clock cannot put it in the future');
  } finally { await own.stop(); own.db.close(); await rm(dir, { recursive: true }); }
});
test('a broken download goes on where it stopped', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'agq-')), s = await new Shelf(dir).open(), all = Buffer.from(Array.from({ length: 300000 }, (_, n) => n % 251)), D = id('f'), asked = []; let cut = true, status = 'waiting', there = true;
  const json = (o, st = 200) => new Response(JSON.stringify(o), { status: st, headers: { 'content-type': 'application/json' } });
  const ask = async (p, o = {}) => {
    if (p === '/api/downloads' && o.method === 'POST') return json({ ids: [D] }); if (p.startsWith('/api/downloads')) return json({ list: there ? [{ id: D, at: 1, status, title: 'Part 1', size: status === 'ready' ? all.length : null }] : [], more: false });
    if (p.startsWith('/jf/Downloads/')) { const from = Number(/bytes=(\d+)-/.exec(o.headers?.range || '')?.[1] || 0); asked.push(from); const part = all.subarray(from), stop = cut ? 120000 : part.length; let sent = 0; const body = new ReadableStream({ pull(c) { if (sent >= stop) return cut ? c.error(new Error('gone')) : c.close(); c.enqueue(new Uint8Array(part.subarray(sent, sent + 40000))); sent += 40000; } }, { highWaterMark: 0 }); return new Response(body, { status: from ? 206 : 200, headers: from ? { 'content-range': `bytes ${from}-${all.length - 1}/${all.length}` } : { 'content-length': String(all.length) } }); }
    if (p === `/jf/Items/${id(1)}`) return json({ ...ep(1), SeriesId: undefined }); if (p.includes('/subs/2.vtt')) return new Response('WEBVTT\n'); return new Response('', { status: 404 });
  };
  const open = () => new Queue({ shelf: s, file: path.join(dir, 'queue.json'), ask, log() {} }).open(), still = async () => { while (u.busy) await new Promise(r => setTimeout(r, 10)); }; let u = await open();
  try {
    await u.add(A, [id(1)], '1080'); await still(); assert.equal(u.view(A)[0].state, 'server', 'the server is still working on it'); await assert.rejects(u.add(A, [id(1)], '1080'), /already/); await assert.rejects(u.add(A, ['../x'], '1080')); await assert.rejects(u.add(A, [id(2)], 'original'));
    status = 'ready'; await u.run(A); assert.equal(u.view(A)[0].state, 'server'); u = await open(); cut = false; await u.run(B); assert.equal(asked.length, 1, 'only for the profile that asked'); await u.run(A); assert.equal(asked[0], 0); assert.ok(asked[1] >= 80000, `went on at ${asked[1]}`); assert.equal(u.list.length, 0);
    assert.deepEqual(await readFile(s.video(id(1))), all); assert.equal(s.list(A)[0].size, all.length); assert.deepEqual(s.call(A, 'GET', `/Items/${id(1)}`, q('')).MediaSources[0].MediaStreams.map(x => x.Index), [0, 1, 2]);
    await s.drop(A, id(1)); await u.add(A, [id(1)], '720').catch(() => {}); await still(); there = false; await s.drop(A, id(1)); await u.add(A, [id(1)], '720'); await still(); assert.equal(u.view(A)[0].state, 'failed'); await u.stop(A, id(1)); assert.equal(u.view(A).length, 0);
  } finally { await s.writing; await rm(dir, { recursive: true }); }
});
test('the Mac app gets a UUID of its own, and nothing else changes', async () => {
  const { renew } = await import('../desktop/build/unique.mjs'), b = Buffer.alloc(200); b.writeUInt32LE(0xfeedfacf, 0); b.writeUInt32LE(0x0100000c, 4); b.writeUInt32LE(2, 16); b.writeUInt32LE(0x19, 32); b.writeUInt32LE(40, 36); b.writeUInt32LE(0x1b, 72); b.writeUInt32LE(24, 76); b.fill(7, 80, 96); const was = Buffer.from(b);
  assert.equal(renew(b, 'a').length, 1); assert.ok(!b.subarray(80, 96).equals(was.subarray(80, 96))); b.fill(7, 80, 96); assert.ok(b.equals(was)); assert.deepEqual(renew(Buffer.from('#!/bin/sh no program at all here, really'), 'a'), []);
});

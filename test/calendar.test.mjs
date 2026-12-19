import test from 'node:test'; import assert from 'node:assert/strict'; import { mkdtemp, writeFile, readdir } from 'node:fs/promises'; import os from 'node:os'; import path from 'node:path';
import { TvMaze, JsonFile, buildCalendar } from '../tv.mjs';
const tmp = () => mkdtemp(path.join(os.tmpdir(), 'afterglow-'));
const ok = b => ({ ok: true, status: 200, json: async () => b });
const show = (id, eps) => ({ id, name: `S${id}`, status: 'Running', externals: {}, _embedded: { episodes: eps } });
const ep = (id, airdate) => ({ id, name: 'x', season: 1, number: id, airdate, airtime: '21:00', airstamp: `${airdate}T20:00:00Z` });
test('calendar merges library and followed shows without duplicates', async () => {
  const maze = new TvMaze(path.join(await tmp(), 'c.json'), { gap: 0, fetchFn: async u => u.includes('/lookup/') ? ok({ id: 5 }) : ok(show(+u.match(/shows\/(\d+)/)[1], [ep(1, '2026-12-20'), ep(2, '2027-02-01')])) });
  await maze.load(); const a = { maze, library: [{ Id: 'j1', Name: 'My show', ProviderIds: { Tvdb: '99' } }, { Id: 'j2', Name: 'No id', ProviderIds: {} }], follows: [5, 6], from: '2026-12-01', to: '2026-12-31' };
  assert.ok(buildCalendar(a).pending > 0); await new Promise(r => setTimeout(r, 120));
  const c = buildCalendar(a); assert.equal(c.pending, 0); assert.equal(c.entries.length, 2); assert.deepEqual(c.entries.map(e => e.jellyfinId).sort(), ['j1', null].sort()); assert.deepEqual(c.unmatched, ['No id']);
});
test('retries when the source is busy', async () => { let n = 0; const m = new TvMaze(path.join(await tmp(), 'c.json'), { gap: 1, fetchFn: async () => ++n < 3 ? { ok: false, status: 429 } : ok([{ show: show(1, []) }]) }); await m.load(); assert.equal((await m.search('ab')).length, 1); assert.equal(n, 3); });
test('keeps a damaged file', async () => { const d = await tmp(), f = path.join(d, 'a.json'); await writeFile(f, '{broken'); const j = await new JsonFile(f, {}).load(); assert.deepEqual(j.data, {}); assert.ok((await readdir(d)).some(x => x.includes('broken-'))); });

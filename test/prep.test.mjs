import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, rename, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Prep, agree, rolling, shared } from '../own/prep.mjs';
import { Watcher } from '../own/watch.mjs';

const FF = process.env.FFMPEG || 'ffmpeg', none = spawnSync(FF, ['-version']).status !== 0 && 'ffmpeg is not installed';
// Measured on real episodes: percent of black per keyframe, two seconds apart. The | is where the credits start.
const REAL = { 'letters and a logo': '71 62 48 37 59 49 |100 98 100 100 98 96 97 98 98 98 98 96 90 89 93 93 93 94 88 37 62 28 100', 'a dark show': '82 63 70 67 71 85 87 |99 99 99 99 99 98 97 99 99 96 97 95 96 96 97 97 96 96 98 98 94 83 94 100 96 98 96 96 100', 'dark moments before': '88 53 90 91 91 50 53 45 38 70 41 43 53 71 88 63 27 27 72 65 40 42 |99 99 99 99 97 99 99 96 98 98 96 96 97 100', 'logos at the end': '99 98 4 0 0 26 0 72 10 0 50 50 |99 99 98 97 94 94 95 95 95 95 93 0 0 0 0', 'a logo early on': '73 87 86 |100 100 100 0 3 100 100 98 99 94 95 90 94 98 0 0 18 100 100 95 97 96 93 92' };
test('credits are found in measurements of real episodes', () => {
  for (const [name, t] of Object.entries(REAL)) { const p = t.split(' '), at = p.findIndex(x => x[0] === '|'), l = p.map((x, i) => [i * 2, Number(x.replace('|', ''))]); assert.equal(rolling(l, p.length * 2), at * 2, name); }
  assert.equal(rolling([...Array(60)].map((_, i) => [i * 2, 40 + i % 30]), 120), null); assert.equal(rolling([], 100), null);
});

test('an intro is what episodes have in common, not one chance match', () => {
  let s = 7; const rnd = () => (s = Math.imul(s ^ s >>> 15, 2246822519) + 0x9e3779b9 >>> 0), noise = n => Uint32Array.from({ length: n }, rnd), song = noise(480), join = (...p) => Uint32Array.from(p.flatMap(x => [...x])), near = p => p.map((v, i) => i % 4 ? (v ^ 1 << rnd() % 32) >>> 0 : v), sec = n => n * 4096 / 3 / 11025;
  const a = join(noise(900), song, noise(2000)), b = join(noise(250), near(song), noise(1500)), m = shared(a, b)[0]; assert.ok(Math.abs(m[0] - sec(900)) < 1 && Math.abs(m[1] - sec(1380)) < 1 && Math.abs(m[2] - sec(250)) < 1, String(m)); assert.equal(shared(noise(3000), noise(3000)).length, 0); assert.equal(shared(new Uint32Array(3000), new Uint32Array(3000)).length, 0, 'silence is not an intro');
  assert.deepEqual(agree([{ of: 1, a: 100, z: 160 }, { of: 2, a: 101, z: 161 }, { of: 3, a: 300, z: 400 }], 2), [101, 161]); assert.equal(agree([{ of: 1, a: 100, z: 160 }, { of: 3, a: 300, z: 400 }], 2), null);
});

test('timeline pictures show the right moment', { skip: none, timeout: 60000 }, async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'agp-')), f = path.join(dir, 'v.mkv');
  try {
    // Every ten seconds another shade of grey, a keyframe every two seconds.
    execFileSync(FF, ['-v', 'error', '-f', 'lavfi', '-i', "color=black:s=320x180:r=24:d=125,format=gray,geq=lum='16+floor(T/10)*16',format=yuv420p", '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '48', f]); let busy = false; const p = new Prep({ db: null, dir: path.join(dir, 't'), busy: () => busy, log: () => {} }), i = { id: 'a'.repeat(32), mtime: 5, path: f, media: { duration: 125, streams: [{ Type: 'Video', Index: 0, Width: 320, Height: 180, VideoRangeType: 'SDR' }] } };
    await p.thumbs(i); assert.deepEqual(p.get(i, 'thumbs'), { w: 320, h: 180, n: 13 }); assert.equal(p.get({ ...i, mtime: 6 }, 'thumbs'), undefined, 'a replaced file is done again');
    const raw = execFileSync(FF, ['-v', 'error', '-i', path.join(p.folder(i), '0.jpg'), '-vf', 'scale=in_range=full:out_range=limited,format=gray', '-f', 'rawvideo', '-'], { maxBuffer: 64e6 }), at = n => raw[(Math.floor(n / 10) * 180 + 90) * 3200 + n % 10 * 320 + 160]; const shades = [...Array(12)].map((_, n) => Math.round((at(n) - 16) / 16)); assert.deepEqual(shades, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    busy = true; const t = Date.now(), job = p.run(['-v', 'error', '-re', '-f', 'lavfi', '-i', 'color=d=2', '-f', 'null', '-']); setTimeout(() => { busy = false; }, 3500); assert.ok((await job).ok); assert.ok(Date.now() - t > 3400, 'waits while someone watches');
  } finally { await rm(dir, { recursive: true }); }
});

test('new files are noticed, half-finished downloads are not', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'agw-')), sub = path.join(dir, 'Show'); await mkdir(sub); let n = 0; const w = new Watcher(() => n++, { wait: 150 }), sleep = ms => new Promise(r => setTimeout(r, ms));
  try { w.set([dir, sub]); await sleep(50); await writeFile(path.join(sub, 'a.mkv.part'), 'x'); await sleep(350); assert.equal(n, 0); for (let i = 0; i < 4; i++) { await writeFile(path.join(sub, 'b.mkv'), 'x'.repeat(i)); await sleep(60); } await sleep(350); assert.equal(n, 1, 'once, after it is quiet'); await rename(path.join(sub, 'b.mkv'), path.join(dir, 'c.mkv')); await sleep(350); assert.equal(n, 2); w.set([]); await writeFile(path.join(dir, 'd'), ''); await sleep(250); assert.equal(n, 2); } finally { w.set([]); await rm(dir, { recursive: true }); }
});

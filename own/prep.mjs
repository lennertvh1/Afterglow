// Work that is done ahead, in quiet moments: pictures for the timeline, and finding intros and credits.
// It runs with low priority and pauses completely while someone is watching.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { mkdir, readdir, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';

const FFMPEG = process.env.FFMPEG || 'ffmpeg', POINT = 4096 / 3 / 11025; // seconds per point of a sound fingerprint
export const EVERY = 10, WIDE = 320, GRID = 10;

// ---------- Comparing sound ----------
const bits = x => { x -= x >>> 1 & 0x55555555; x = (x & 0x33333333) + (x >>> 2 & 0x33333333); return Math.imul(x + (x >>> 4) & 0x0f0f0f0f, 0x01010101) >>> 24; };
// Finds stretches that sound the same in both. Gives [startA, endA, startB, endB] in seconds, longest first.
export function shared(a, b, { min = 15, max = 120, off = 6 } = {}) {
  const where = new Map(); b.forEach((v, j) => { const l = where.get(v); if (!l) where.set(v, [j]); else if (l.length < 12) l.push(j); });
  const votes = new Map(); a.forEach((v, i) => { const l = where.get(v); if (l && l.length < 12) for (const j of l) votes.set(j - i, (votes.get(j - i) || 0) + 1); });
  const tops = [...votes].sort((x, y) => y[1] - x[1]).slice(0, 12).filter(x => x[1] >= 4).map(x => x[0]), gap = Math.round(2.5 / POINT), out = [];
  for (const d of tops) {
    let start = -1, last = -1, good = 0; const end = () => { if (start >= 0) { const len = (last - start + 1) * POINT; if (len >= min && len <= max && good / (last - start + 1) > .55) out.push([start * POINT, (last + 1) * POINT, (start + d) * POINT, (last + d + 1) * POINT]); } start = -1; good = 0; };
    for (let i = Math.max(0, -d); i < a.length && i + d < b.length; i++) { if (bits(a[i] ^ b[i + d]) <= off) { if (start < 0) start = i; last = i; good++; } else if (start >= 0 && i - last > gap) end(); } end();
  }
  return out.sort((x, y) => (y[1] - y[0]) - (x[1] - x[0]));
}
// What most other episodes agree on counts; one chance match does not.
export function agree(list, need) {
  let best = null; for (const x of list) { const same = list.filter(y => y.of !== x.of && Math.abs(y.a - x.a) < 4 && Math.abs(y.z - x.z) < 4), n = new Set(same.map(y => y.of)).size + 1, score = n * 1000 + (x.z - x.a); if (n >= need && (!best || score > best.score)) best = { score, all: [x, ...same] }; }
  if (!best) return null; const mid = k => { const l = best.all.map(x => x[k]).sort((x, y) => x - y); return l[l.length >> 1]; }; return [mid('a'), mid('z')];
}
// Credits are small letters on pure black, without a break until the end; only a logo may come in between.
// black: [time, percent black] for every keyframe.
export function rolling(black, dur) {
  const l = black.filter(x => x[0] < dur - .5), dark = l.map(x => x[1] >= 88); let start = null, gap = 0;
  for (let i = l.length - 1; i >= 0; i--) { if (dark[i]) { gap = 0; if (dark[i + 1]) start = i; } else if (++gap > 5) break; }
  return start == null || dur - l[start][0] < 12 ? null : l[start][0];
}

export class Prep {
  constructor({ db, dir, gpu = () => null, busy = () => false, log = console.log }) { Object.assign(this, { db, dir, gpu, busy, log }); this.kids = new Set(); this.state = { what: null, done: 0, total: 0 }; db?.run('CREATE TABLE IF NOT EXISTS prep(item TEXT NOT NULL, kind TEXT NOT NULL, mtime INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY(item,kind)) STRICT, WITHOUT ROWID'); this.mem = new Map((db?.all('SELECT * FROM prep') || []).map(r => [`${r.item}:${r.kind}`, { mtime: r.mtime, data: JSON.parse(r.data) }])); }
  get(i, kind) { const r = this.mem.get(`${i.id}:${kind}`); return r && r.mtime === i.mtime ? r.data : undefined; }
  put(i, kind, data) { this.mem.set(`${i.id}:${kind}`, { mtime: i.mtime, data }); this.db?.run('INSERT INTO prep VALUES(?,?,?,?) ON CONFLICT(item,kind) DO UPDATE SET mtime=excluded.mtime,data=excluded.data', i.id, kind, i.mtime, JSON.stringify(data)); return data; }
  stop() { this.closing = true; for (const k of this.kids) k.kill('SIGKILL'); }
  // Runs ffmpeg in the background. Gives { ok, out, err }.
  run(args, limit = 900) {
    if (this.closing) return Promise.resolve({ ok: false, out: Buffer.alloc(0), err: 'closing' });
    return new Promise(ok => {
      const p = spawn('nice', ['-n', '15', FFMPEG, '-nostdin', '-hide_banner', ...args], { stdio: ['ignore', 'pipe', 'pipe'] }), out = []; let err = '', held = false, used = 0; this.kids.add(p);
      const t = setInterval(() => { const b = this.busy(); if (b !== held) { held = b; p.kill(b ? 'SIGSTOP' : 'SIGCONT'); } if (!held && (used += 1) > limit) p.kill('SIGKILL'); }, 1000);
      p.stdout.on('data', c => out.push(c)); p.stderr.on('data', c => { err += c; if (err.length > 4e6) err = err.slice(-2e6); }); p.on('error', e => { err += e.message; });
      p.on('close', code => { clearInterval(t); this.kids.delete(p); ok({ ok: code === 0, out: Buffer.concat(out), err }); });
    });
  }

  // ---------- Pictures for the timeline: one every 10 seconds, 100 on a sheet ----------
  folder(i) { return path.join(this.dir, `${i.id}-${i.mtime}`); }
  async thumbs(i) {
    const v = i.media.streams.find(s => s.Type === 'Video'); if (!v?.Width || !v.Height || i.media.duration < 60 || this.get(i, 'thumbs') !== undefined) return;
    const h = Math.max(2, Math.round(WIDE * v.Height / v.Width / 2) * 2), hdr = v.VideoRangeType && v.VideoRangeType !== 'SDR' && v.VideoRangeType !== 'DOVIWithSDR', to = this.folder(i), tmp = `${to}.${crypto.randomUUID()}`, fps = `fps=1/${EVERY}:round=up:start_time=0`, end = ['-an', '-sn', '-dn', '-q:v', '5', '-f', 'image2', '-start_number', '0', `${tmp}/%d.jpg`], tile = `tile=${GRID}x${GRID}`;
    // Only keyframes are read and decoded, so a whole episode takes seconds instead of minutes.
    const read = ['-v', 'error', '-skip_frame', 'nokey', '-discard:v', 'nokey', '-discard:a', 'all', '-discard:s', 'all'], from = ['-i', `file:${i.path}`, '-map', `0:${v.Index}`]; await mkdir(tmp, { recursive: true });
    let r = { ok: false }; if (this.gpu()) r = await this.run([...read.slice(0, 2), '-init_hw_device', 'cuda=cu:0', '-filter_hw_device', 'cu', '-hwaccel', 'cuda', '-hwaccel_device', 'cu', '-hwaccel_output_format', 'cuda', ...read.slice(2), ...from, '-vf', [fps, `scale_cuda=w=${WIDE}:h=${h}:format=${hdr ? 'p010' : 'yuv420p'}`, hdr && 'tonemap_cuda=format=yuv420p:p=bt709:t=bt709:m=bt709:tonemap=bt2390:peak=100:desat=0', 'hwdownload', 'format=yuv420p', tile].filter(Boolean).join(), ...end]);
    if (!r.ok && !this.closing) r = await this.run([...read, ...from, '-vf', [fps, `scale=${WIDE}:${h}`, hdr && 'tonemapx=tonemap=bt2390:desat=0:peak=100:t=bt709:m=bt709:p=bt709:format=yuv420p', 'format=yuv420p', tile].filter(Boolean).join(), ...end]);
    const n = r.ok ? (await readdir(tmp)).length : 0; if (this.closing || !n) { await rm(tmp, { recursive: true, force: true }); if (!this.closing) { this.log(`No timeline pictures for ${path.basename(i.path)}: ${r.err?.trim().split('\n').at(-1) || 'nothing came out'}`); this.put(i, 'thumbs', null); } return; }
    await rm(to, { recursive: true, force: true }); await rename(tmp, to); this.put(i, 'thumbs', { w: WIDE, h, n: Math.min(n * GRID * GRID, Math.floor(i.media.duration / EVERY) + 1) });
  }

  // ---------- Intros and credits ----------
  async print(i, tail) { const d = i.media.duration, from = tail ? Math.max(0, d - 420) : 0, a = i.media.streams.find(s => s.Type === 'Audio' && s.IsDefault) || i.media.streams.find(s => s.Type === 'Audio'); if (!a) return null; const r = await this.run(['-v', 'error', '-discard:v', 'all', '-discard:s', 'all', ...(from ? ['-ss', String(from)] : []), '-t', String(tail ? 420 : Math.min(720, d * .35)), '-i', `file:${i.path}`, '-map', `0:${a.Index}`, '-ac', '1', '-ar', '11025', '-f', 'chromaprint', '-fp_format', 'raw', '-']); if (!r.ok || r.out.length < 400) return null; const p = new Uint32Array(r.out.length >> 2); for (let n = 0; n < p.length; n++) p[n] = r.out.readUInt32LE(n * 4); return { p, from }; }
  async black(i) { const d = i.media.duration, v = i.media.streams.find(s => s.Type === 'Video'), from = Math.max(0, d - 300), r = await this.run(['-v', 'info', '-nostats', '-skip_frame', 'nokey', '-discard:a', 'all', '-ss', String(from), '-copyts', '-i', `file:${i.path}`, '-map', `0:${v.Index}`, '-vf', 'scale=320:-2,format=yuv420p,blackframe=amount=0:threshold=32', '-an', '-f', 'null', '-']); return [...r.err.matchAll(/pblack:(\d+)[^\n]* t:([\d.]+)/g)].map(m => [Number(m[2]), Number(m[1])]); }
  async chapters(i) { const marks = i.media.chapters || [], out = {}; for (const c of marks) { const t = (c.title || '').toLowerCase(), len = c.end - c.start; if (/^(intro|opening|op\b|title sequence|main title)/.test(t) && len > 8 && len < 200) out.intro ??= [c.start, c.end]; if (/^(recap|previously)/.test(t) && len < 300) out.recap ??= [c.start, c.end]; if (/(credits|outro|^ending|^ed\b)/.test(t) && !/opening/.test(t) && c.start > i.media.duration * .6) out.outro ??= [c.start, c.end]; } return out; }
  // All episodes of one season together, because an intro is what they have in common.
  async season(eps) {
    const todo = eps.filter(e => this.get(e, 'segments') === undefined); if (!todo.length) return; const heads = new Map(), tails = new Map(), near = e => eps.filter(x => x !== e).sort((x, y) => Math.abs(x.episode - e.episode) - Math.abs(y.episode - e.episode)).slice(0, 7);
    const head = async e => { if (!heads.has(e.id)) heads.set(e.id, await this.print(e, false)); return heads.get(e.id); }, tail = async e => { if (!tails.has(e.id)) tails.set(e.id, await this.print(e, true)); return tails.get(e.id); };
    for (const e of todo) {
      if (this.closing) return; const dur = e.media.duration, out = await this.chapters(e), need = eps.length > 3 ? 2 : 1;
      if (!out.intro) { const a = await head(e), l = []; if (a) for (const o of near(e)) { const b = await head(o); if (b) for (const m of shared(a.p, b.p).slice(0, 3)) l.push({ of: o.id, a: m[0], z: m[1] }); } const x = agree(l, need); if (x) out.intro = x; }
      if (!out.outro) { const a = await tail(e), l = []; if (a) for (const o of near(e)) { const b = await tail(o); if (b) for (const m of shared(a.p, b.p, { min: 12, max: 400 }).slice(0, 3)) l.push({ of: o.id, a: a.from + m[0], z: a.from + m[1] }); } const x = agree(l, need), dark = await this.black(e); let roll = rolling(dark, dur); if (roll != null && x && dur - x[1] < 25 && roll < x[0] - 12) roll = rolling(dark.filter(y => y[0] >= x[0] - 8), dur); // a dark scene just before the credits
        out.seen = { sound: x, black: roll }; const start = roll ?? (x && dur - x[1] < 25 ? x[0] : null); if (start != null) out.outro = [start, dur]; }
      if (this.closing) return; const list = [['Intro', out.intro], ['Recap', out.recap], ['Outro', out.outro]].filter(x => x[1]).map(([type, [a, z]]) => ({ type, a: Math.round(a * 10) / 10, z: Math.round(z * 10) / 10 })); this.seen?.(e, out); this.put(e, 'segments', list);
    }
  }
}

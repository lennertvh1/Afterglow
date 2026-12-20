// Downloads to watch without internet. The original goes out as it is; the other choices become an MP4 that
// plays on every phone, with all subtitles inside. The history stays, also when the file is long gone.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { mkdir, readdir, rename, rm, stat, statfs } from 'node:fs/promises';
import path from 'node:path';
import { Refused } from './auth.mjs';

const FFMPEG = process.env.FFMPEG || 'ffmpeg', HOUR = 36e5, ID = /^[0-9a-f]{32}$/;
export const QUALITY = { original: null, 1080: { w: 1920, rate: 5e6, cq: 24 }, 720: { w: 1280, rate: 2.2e6, cq: 26 } };
const clean = s => s.normalize('NFC').replace(/[\\/:*?"<>|\p{C}]+/gu, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+|\.+$/g, '').slice(0, 140);

// What has to happen for this quality. A video that already fits is copied, which takes seconds.
export function recipe(i, quality) {
  const q = QUALITY[quality], v = i.media.streams.find(s => s.Type === 'Video'), sounds = i.media.streams.filter(s => s.Type === 'Audio'); if (!q || !v) return null;
  const w = Math.min(v.Width, q.w), h = Math.round(v.Height * w / v.Width / 2) * 2, copy = v.Codec === 'h264' && v.BitDepth === 8 && v.Width <= q.w && (i.media.bitrate || 1e9) <= q.rate * 1.3;
  return { copy, w: Math.round(w / 2) * 2, h, rate: q.rate, cq: q.cq, v, sounds, hdr: !!v.VideoRangeType && v.VideoRangeType !== 'SDR' && v.VideoRangeType !== 'DOVIWithSDR', size: Math.round(copy ? i.size : i.media.duration * (q.rate * .85 + 192e3 * Math.max(1, sounds.length)) / 8) };
}
// side: loose subtitle files, already turned into clean text. plain: without any subtitles, as a last resort.
export function args(i, r, level, out, side = [], plain = false) {
  const gpu = level < 2, hw = level === 0, a = ['-v', 'error', '-nostdin', '-y', '-progress', 'pipe:1', '-nostats'], f = [];
  if (!r.copy && gpu) a.push('-init_hw_device', 'cuda=cu:0', '-filter_hw_device', 'cu', ...(hw ? ['-hwaccel', 'cuda', '-hwaccel_device', 'cu', '-hwaccel_output_format', 'cuda'] : []));
  a.push('-i', `file:${i.path}`, ...side.flatMap(s => ['-i', `file:${s.path}`]), '-map', `0:${r.v.Index}`, ...r.sounds.flatMap(s => ['-map', `0:${s.Index}`]));
  const subs = plain ? [] : i.media.streams.filter(s => s.Type === 'Subtitle' && s.IsTextSubtitleStream); a.push(...subs.flatMap(s => ['-map', `0:${s.Index}`]), ...side.flatMap((_, n) => ['-map', `${n + 1}:0`]));
  if (r.copy) a.push('-c:v', 'copy'); else {
    if (gpu) { if (!hw) f.push(`format=${r.v.BitDepth > 8 ? 'p010' : 'nv12'}`, 'hwupload_cuda'); if (r.hdr) f.push('tonemap_cuda=format=yuv420p:p=bt709:t=bt709:m=bt709:tonemap=bt2390:peak=100:desat=0'); f.push(`scale_cuda=w=${r.w}:h=${r.h}:format=yuv420p`); } else f.push(`scale=${r.w}:${r.h}`, ...(r.hdr ? ['tonemapx=tonemap=bt2390:desat=0:peak=100:t=bt709:m=bt709:p=bt709:format=yuv420p'] : ['format=yuv420p']));
    a.push('-vf', f.join(), ...(gpu ? ['-c:v', 'h264_nvenc', '-preset', 'p5', '-rc', 'vbr', '-cq', String(r.cq), '-b:v', '0'] : ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', String(r.cq - 1)]), '-profile:v', 'high', '-maxrate', String(r.rate), '-bufsize', String(r.rate * 2));
  }
  a.push('-c:a', 'aac', '-ac', '2', '-ar', '48000', '-b:a', '192k', '-c:s', 'mov_text', ...side.flatMap((s, n) => s.Language ? [`-metadata:s:s:${subs.length + n}`, `language=${s.Language}`] : []), '-map_chapters', '-1', '-max_muxing_queue_size', '4096', '-movflags', '+faststart', '-f', 'mp4', `file:${out}`); return a;
}

export class Downloads {
  constructor({ db, dir, lib, gpu = () => null, side = async () => [], log = console.log, now = Date.now, room = 5e9 }) {
    Object.assign(this, { db, dir, lib, gpu, side, log, now, room }); this.live = new Map(); // id -> { done: 0..1, proc }
    db.run(`CREATE TABLE IF NOT EXISTS downloads(id TEXT PRIMARY KEY, profile TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE, item TEXT NOT NULL, series TEXT, title TEXT NOT NULL, quality TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN('waiting','preparing','ready','failed','stopped','gone')), size INTEGER, asked INTEGER NOT NULL, ready INTEGER, saved INTEGER, times INTEGER NOT NULL DEFAULT 0, device TEXT, name TEXT NOT NULL) STRICT`);
  }
  file(id) { return path.join(this.dir, `${id}.mp4`); }
  async start() { await mkdir(this.dir, { recursive: true }); this.db.run("UPDATE downloads SET status='waiting' WHERE status='preparing'"); await this.tidy(); this.timer = setInterval(() => this.tidy().catch(() => {}), HOUR); this.timer.unref(); this.next(); }
  stop() { this.closing = true; clearInterval(this.timer); for (const l of this.live.values()) l.proc?.kill('SIGKILL'); }

  pick(ids) { if (!Array.isArray(ids) || !ids.length || ids.length > 100) throw new Refused(400, 'Choose up to 100 titles at a time.'); return [...new Set(ids)].map(id => { const i = ID.test(id) && this.lib.items.get(id); if (!i?.media) throw new Refused(404, 'This title is no longer in the library.'); return i; }); }
  // Sizes to choose from, before anything happens.
  options(ids) { const l = this.pick(ids), sum = f => l.reduce((n, i) => n + (f(i) || 0), 0); return { count: l.length, original: sum(i => i.size), exts: [...new Set(l.map(i => path.extname(i.path).slice(1).toUpperCase()))], 1080: sum(i => recipe(i, 1080)?.size), 720: sum(i => recipe(i, 720)?.size) }; }
  async ask(profile, ids, quality, device) {
    if (!Object.hasOwn(QUALITY, quality)) throw new Refused(400, 'Choose a quality.'); const list = this.pick(ids), out = [], t = this.now();
    const open = this.db.get("SELECT count(*) AS n FROM downloads WHERE profile=? AND status IN('waiting','preparing')", profile).n; if (quality !== 'original' && open + list.length > 150) throw new Refused(409, 'There are already many downloads waiting. Try again when some are done.');
    if (quality !== 'original') { const need = list.reduce((n, i) => n + (recipe(i, quality)?.size || 0), 0), s = await statfs(this.dir).catch(() => null); if (s && s.bavail * s.bsize < need + this.room) throw new Refused(507, 'The server has not enough free space to prepare this.'); }
    for (const i of list) {
      const s = i.type === 'Episode' ? this.lib.items.get(i.series) : null, title = { name: i.name, series: s?.name, season: i.season, episode: i.episode }, p2 = n => String(n).padStart(2, '0');
      const had = quality !== 'original' && this.db.get("SELECT id FROM downloads WHERE profile=? AND item=? AND quality=? AND status IN('waiting','preparing','ready')", profile, i.id, quality); if (had) { out.push(had.id); continue; }
      const id = crypto.randomBytes(16).toString('hex'), name = `${clean(s ? `${s.name} S${p2(i.season)}E${p2(i.episode)} ${i.name}` : `${i.name}${i.year ? ` (${i.year})` : ''}`)}${quality === 'original' ? path.extname(i.path) : '.mp4'}`;
      this.db.run('INSERT INTO downloads VALUES(?,?,?,?,?,?,?,?,?,?,NULL,0,?,?)', id, profile, i.id, i.series || null, JSON.stringify(title), quality, quality === 'original' ? 'ready' : 'waiting', quality === 'original' ? i.size : null, t + out.length, quality === 'original' ? t : null, device || null, name); out.push(id);
    }
    this.next(); return out;
  }
  row(r, names) { const t = JSON.parse(r.title), i = this.lib.items.get(r.item), l = this.live.get(r.id); return { id: r.id, ...t, item: i ? r.item : null, series: r.series && this.lib.items.has(r.series) ? r.series : null, title: t.name, show: t.series, quality: r.quality, status: r.quality === 'original' && r.status === 'ready' && !i ? 'gone' : r.status, done: l ? l.done : undefined, size: r.size, at: r.asked, saved: r.saved, times: r.times, device: r.device, file: r.name, ...(names ? { person: names.get(r.profile) } : {}) }; }
  list(profile, { all = false, before } = {}) {
    const lim = 60, b = Number(before) || Number.MAX_SAFE_INTEGER, rows = all ? this.db.all('SELECT * FROM downloads WHERE asked<? ORDER BY asked DESC LIMIT ?', b, lim + 1) : this.db.all('SELECT * FROM downloads WHERE profile=? AND asked<? ORDER BY asked DESC LIMIT ?', profile, b, lim + 1);
    const names = all ? new Map(this.db.all('SELECT id,name FROM profiles').map(p => [p.id, p.name])) : null; return { list: rows.slice(0, lim).map(r => this.row(r, names)), more: rows.length > lim };
  }
  mine(profile, id) { const r = ID.test(id) && this.db.get('SELECT * FROM downloads WHERE id=? AND profile=?', id, profile); if (!r) throw new Refused(404, 'This download does not exist.'); return r; }
  // Stops what is busy or throws the prepared file away. The line in the history stays.
  async cancel(profile, id) { const r = this.mine(profile, id); if (r.status === 'waiting' || r.status === 'preparing') { this.db.run("UPDATE downloads SET status='stopped' WHERE id=?", id); this.live.get(id)?.proc?.kill('SIGKILL'); } else if (r.status === 'ready' && r.quality !== 'original') { this.db.run("UPDATE downloads SET status='gone' WHERE id=?", id); } await rm(this.file(id), { force: true }); }
  // Clears the history: everything that is finished, not what is still busy.
  async clear(profile) { const l = this.db.all("SELECT id FROM downloads WHERE profile=? AND status NOT IN('waiting','preparing')", profile); for (const { id } of l) { this.db.run('DELETE FROM downloads WHERE id=?', id); await rm(this.file(id), { force: true }); } }
  async open(profile, id) {
    const r = this.mine(profile, id); if (r.status !== 'ready') throw new Refused(409, r.status === 'gone' ? 'This file is no longer kept. Download it again.' : 'This download is not ready yet.');
    const file = r.quality === 'original' ? this.lib.items.get(r.item)?.path : this.file(id); if (!file || !await stat(file).catch(() => null)) { if (r.quality !== 'original') this.db.run("UPDATE downloads SET status='gone' WHERE id=?", id); throw new Refused(404, 'The file is not available. Is the drive connected?'); } return { file, name: r.name };
  }
  saved(id, device) { this.db.run('UPDATE downloads SET saved=?, times=times+1, device=coalesce(?,device) WHERE id=?', this.now(), device || null, id); }

  // ---------- One at a time ----------
  next() { if (this.closing || this.working) return; const r = this.db.get("SELECT * FROM downloads WHERE status='waiting' ORDER BY asked LIMIT 1"); if (!r) return; this.working = true; this.make(r).catch(e => { this.log(`Download ${r.name}: ${e.message}`); this.db.run("UPDATE downloads SET status='failed' WHERE id=? AND status<>'stopped'", r.id); }).finally(() => { this.live.delete(r.id); this.working = false; this.next(); }); }
  async make(r) {
    const i = this.lib.items.get(r.item), live = { done: 0, proc: null }, tmp = `${this.file(r.id)}.part`; this.live.set(r.id, live); this.db.run("UPDATE downloads SET status='preparing' WHERE id=? AND status='waiting'", r.id); if (!i) throw new Error('no longer in the library'); const how = recipe(i, r.quality); if (!how) throw new Error('no video'); let err = '';
    const halted = () => this.closing || this.db.get('SELECT status FROM downloads WHERE id=?', r.id)?.status !== 'preparing';
    const side = await this.side(i), from = how.copy || !this.gpu() ? 2 : 0;
    for (const [level, plain] of [...[0, 1, 2].filter(l => l >= from).map(l => [l, false]), [from, true]]) {
      if (halted()) break; err = ''; const code = await new Promise(ok => { const p = live.proc = spawn('nice', ['-n', '10', FFMPEG, ...args(i, how, level, tmp, plain ? [] : side, plain)], { stdio: ['ignore', 'pipe', 'pipe'] }); p.stdout.on('data', d => { const m = [...String(d).matchAll(/out_time_us=(\d+)/g)].at(-1); if (m) live.done = Math.min(.99, Number(m[1]) / 1e6 / i.media.duration); }); p.stderr.on('data', d => { err = (err + d).slice(-2000); }); p.on('error', e => { err += e.message; }); p.on('close', ok); });
      if (code === 0 && !halted()) { if (plain) this.log(`Download ${r.name}: made without subtitles, because they could not be read.`); const s = await stat(tmp); await rename(tmp, this.file(r.id)); this.db.run("UPDATE downloads SET status='ready', size=?, ready=? WHERE id=?", s.size, this.now(), r.id); return; }
    }
    await rm(tmp, { force: true }); if (!halted()) throw new Error(err.trim().split('\n').at(-1) || 'ffmpeg failed');
  }
  // Prepared files go a day after they were saved, or after a week when nobody came for them.
  async tidy() { const t = this.now(); for (const r of this.db.all("SELECT * FROM downloads WHERE status='ready' AND quality<>'original'")) if (r.saved ? t - r.saved > 24 * HOUR : t - r.ready > 7 * 24 * HOUR) { this.db.run("UPDATE downloads SET status='gone' WHERE id=?", r.id); await rm(this.file(r.id), { force: true }); } const keep = new Set(this.db.all("SELECT id FROM downloads WHERE status IN('ready','preparing')").map(r => r.id)); for (const n of await readdir(this.dir).catch(() => [])) { const id = /^([0-9a-f]{32})\.mp4/.exec(n)?.[1]; if (id && !keep.has(id)) await rm(path.join(this.dir, n), { force: true }); } }
}

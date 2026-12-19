// Playback of files that a browser cannot play as they are.
// The picture is passed on untouched whenever possible; only sound is converted then. Otherwise the
// graphics card converts the picture, and HDR becomes normal colours. ffmpeg writes one long stream that
// is cut here into HLS segments exactly on keyframes, so seeking is precise and nothing is converted twice.
import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { mkdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Refused } from './auth.mjs';
import { find, findAll, keyframes } from './mediaindex.mjs';

const FFMPEG = process.env.FFMPEG || 'ffmpeg', BASE = 10, STEP = 4, AHEAD = 60, KEEP = 60; // BASE: room for frames that start before zero
const run = (args, timeout = 20000) => new Promise(ok => execFile(FFMPEG, ['-v', 'error', '-nostdin', ...args], { timeout }, (e, _, err) => ok({ ok: !e, err: String(err || e?.message || '') })));

// ---------- What can this device play? ----------
const within = (v, conds) => conds.every(c => { const x = { VideoBitDepth: v.BitDepth, VideoLevel: v.Level, Width: v.Width, Height: v.Height, VideoRangeType: v.VideoRangeType, AudioChannels: v.Channels }[c.Property]; if (x == null) return true; return c.Condition === 'LessThanEqual' ? x <= Number(c.Value) : c.Condition === 'EqualsAny' ? c.Value.split('|').includes(String(x)) : true; });
const conds = (p, type, codec) => (p?.CodecProfiles || []).filter(c => c.Type === type && (!c.Codec || c.Codec.split(',').includes(codec))).flatMap(c => c.Conditions || []);
const has = (l, x) => !l || l.split(',').includes(x);
export function plan(s, b) {
  const p = b.DeviceProfile || {}, list = s.MediaStreams, v = list.find(x => x.Type === 'Video'), a = list.find(x => x.Type === 'Audio' && x.Index === b.AudioStreamIndex) || list.find(x => x.Index === s.DefaultAudioStreamIndex), sub = list.find(x => x.Type === 'Subtitle' && x.Index === (b.SubtitleStreamIndex ?? s.DefaultSubtitleStreamIndex)), burn = sub && !sub.IsTextSubtitleStream ? sub.Index : null, max = Number(b.MaxStreamingBitrate) || 200e6;
  if (!v) return null; const fits = within(v, conds(p, 'Video', v.Codec)) && (!s.Bitrate || s.Bitrate <= max) && burn == null;
  if (b.EnableDirectPlay !== false && fits && (p.DirectPlayProfiles || []).some(d => d.Type === 'Video' && has(d.Container, s.Container) && has(d.VideoCodec, v.Codec) && (!a || has(d.AudioCodec, a.Codec))) && (!a || ((p.AnyAudioTrack === true || a.Index === s.DefaultAudioStreamIndex) && within(a, conds(p, 'VideoAudio', a.Codec))))) return { direct: true, v, a };
  const t = (p.TranscodingProfiles || []).find(x => x.Type === 'Video' && x.Protocol === 'hls') || { VideoCodec: 'h264', AudioCodec: 'aac' }, wide = conds(p, 'Video', 'h264').find(c => c.Property === 'Width'), maxCh = Number(t.MaxAudioChannels) || 2;
  return { v, a, burn, max, copyVideo: b.AllowVideoStreamCopy !== false && fits && ['h264', 'hevc', 'av1'].includes(v.Codec) && has(t.VideoCodec, v.Codec), copyAudio: !!a && b.AllowAudioStreamCopy !== false && ['aac', 'ac3', 'eac3', 'flac', 'opus'].includes(a.Codec) && has(t.AudioCodec, a.Codec) && a.Channels <= Math.max(2, maxCh), channels: Math.min(a?.Channels || 2, maxCh), maxWidth: wide ? Number(wide.Value) : 3840 };
}
// Size and bitrate that belong to the chosen quality.
export function target(v, max, bitrate, maxWidth, gpu) {
  const w0 = v.Width || 1920, h0 = v.Height || 1080, box = max >= 40e6 ? 3840 : max >= 15e6 ? 2560 : max >= 6e6 ? 1920 : max >= 3e6 ? 1280 : 854, w = Math.min(w0, box, maxWidth, gpu ? 3840 : 1920), h = Math.round(h0 * w / w0 / 2) * 2;
  const good = { 3840: 40e6, 2560: 20e6, 1920: 12e6, 1280: 5e6, 854: 2e6 }[[854, 1280, 1920, 2560, 3840].find(x => x >= w) || 3840]; return { w: Math.round(w / 2) * 2, h, rate: Math.round(Math.min(good, max, Math.max(4e6, (bitrate || good) * 2))) };
}

// ---------- The converter ----------
export class Streams {
  constructor({ dir, log = console.log }) { Object.assign(this, { dir, log }); this.map = new Map(); this.gpu = null; this.ready = this.look(); this.sweep = setInterval(() => this.tidy(), 15000); this.sweep.unref(); }
  async look() {
    await rm(this.dir, { recursive: true, force: true }); await mkdir(this.dir, { recursive: true }); if (process.env.GPU === 'off') return;
    const r = await run(['-init_hw_device', 'cuda=cu:0', '-f', 'lavfi', '-i', 'color=s=640x360:d=0.2', '-c:v', 'h264_nvenc', '-f', 'null', '-']); this.gpu = r.ok ? 'nvidia' : null; this.log(this.gpu ? 'Video conversion uses the NVIDIA graphics card.' : 'No usable NVIDIA graphics card found; video conversion uses the processor.');
  }
  get busy() { return [...this.map.values()].some(s => s.proc || Date.now() - s.used < 60000); }
  async open(file, source, p, owner) {
    await this.ready; const keys = p.copyVideo ? await keyframes(file) : null; if (!keys) p.copyVideo = false;
    // Too many at once would make all of them stutter.
    if ([...this.map.values()].filter(s => Date.now() - s.used < 60000).length >= 8) throw new Refused(503, 'Too many videos are playing at the same time.');
    const s = new Stream(this, file, source, p, owner, keys); this.map.set(s.id, s); return s;
  }
  get(id, owner) { const s = this.map.get(id); if (!s || s.owner !== owner) throw new Refused(404, 'This video is no longer playing here. Start it again.'); return s; }
  stop(id, owner) { const s = this.map.get(id); if (s && s.owner === owner) { s.close(); this.map.delete(id); } }
  // Paused for a while: stop converting, but remember everything so it continues on the next request.
  tidy() { for (const [id, s] of this.map) { const idle = Date.now() - s.used; if (idle > 12 * 36e5) { s.close(); this.map.delete(id); } else if (idle > 120000) s.close(); } }
  async end() { for (const s of this.map.values()) s.close(); this.map.clear(); await rm(this.dir, { recursive: true, force: true }).catch(() => {}); }
}

class Stream {
  constructor(all, file, source, p, owner, keys) {
    Object.assign(this, { all, file, source, p, owner, id: crypto.randomUUID(), used: Date.now(), level: all.gpu ? 0 : 2, files: new Map(), waiting: new Map(), writing: new Set(), want: 0, init: null }); this.dir = path.join(all.dir, this.id); this.dur = source.RunTimeTicks / 1e7;
    const at = []; if (keys) { for (const k of keys) if (!at.length || k - at.at(-1) >= STEP - .05) at.push(k); } else for (let t = 0; t < this.dur; t += STEP) at.push(t); if (at.length > 1 && this.dur - at.at(-1) < 2) at.pop(); this.at = at;
  }
  len(n) { return (this.at[n + 1] ?? Math.max(this.dur, this.at[n] + .5)) - this.at[n]; }
  playlist(q) { return `#EXTM3U\n#EXT-X-VERSION:7\n#EXT-X-TARGETDURATION:${Math.ceil(Math.max(...this.at.map((_, n) => this.len(n))))}\n#EXT-X-MEDIA-SEQUENCE:0\n#EXT-X-PLAYLIST-TYPE:VOD\n#EXT-X-INDEPENDENT-SEGMENTS\n#EXT-X-MAP:URI="init.mp4${q}"\n${this.at.map((_, n) => `#EXTINF:${this.len(n).toFixed(5)},\n${n}.m4s${q}\n`).join('')}#EXT-X-ENDLIST\n`; }
  async master(q) { const c = codecs(await this.header()), t = this.size(); return `#EXTM3U\n#EXT-X-VERSION:7\n#EXT-X-INDEPENDENT-SEGMENTS\n#EXT-X-STREAM-INF:BANDWIDTH=${Math.round((this.p.copyVideo ? this.source.Bitrate || 2e7 : t.rate) * 1.4)},RESOLUTION=${t.w}x${t.h}${c ? `,CODECS="${c}"` : ''}${this.p.copyVideo && this.p.v.VideoRange === 'HDR' ? `,VIDEO-RANGE=${/HLG/.test(this.p.v.VideoRangeType) ? 'HLG' : 'PQ'}` : ''}\nmain.m3u8${q}\n`; }
  size() { const { v, max, maxWidth, copyVideo } = this.p; return copyVideo ? { w: v.Width, h: v.Height } : target(v, max, this.source.Bitrate, maxWidth, this.level < 2); }

  args(n) {
    const { v, a, copyVideo, copyAudio, channels, burn } = this.p, t = this.at[n], gpu = this.level < 2, hw = this.level === 0, out = [];
    if (copyVideo) out.push('-noaccurate_seek'); else if (gpu) out.push('-init_hw_device', 'cuda=cu:0', '-filter_hw_device', 'cu', ...(hw ? ['-hwaccel', 'cuda', '-hwaccel_device', 'cu', '-hwaccel_output_format', 'cuda'] : []));
    // Land just past the keyframe, so rounding can never pick the one before it.
    if (t > 0) out.push('-ss', String(copyVideo ? t + .05 : t)); out.push('-copyts', '-i', `file:${this.file}`);
    if (copyVideo) out.push('-map', `0:${v.Index}`, '-c:v', 'copy', ...(v.Codec === 'hevc' ? ['-tag:v', 'hvc1'] : []));
    else {
      const { w, h, rate } = this.size(), hdr = v.VideoRangeType && v.VideoRangeType !== 'SDR' && v.VideoRangeType !== 'DOVIWithSDR', f = [], px = burn != null ? 'nv12' : 'yuv420p';
      if (gpu) { if (!hw) f.push(`format=${v.BitDepth > 8 ? 'p010' : 'nv12'}`, 'hwupload_cuda'); if (hdr) f.push('tonemap_cuda=format=yuv420p:p=bt709:t=bt709:m=bt709:tonemap=bt2390:peak=100:desat=0'); f.push(`scale_cuda=w=${w}:h=${h}:format=${px}`); if (burn != null) f.push('hwdownload', 'format=nv12'); }
      else f.push(`scale=${w}:${h}`, ...(hdr ? ['tonemapx=tonemap=bt2390:desat=0:peak=100:t=bt709:m=bt709:p=bt709:format=yuv420p'] : ['format=yuv420p']));
      if (burn == null) out.push('-map', `0:${v.Index}`, '-vf', f.join(',')); else out.push('-filter_complex', `[0:${v.Index}]${f.join(',')}[v];[0:${burn}]scale=${w}:-1[s];[v][s]overlay=(W-w)/2:(H-h)/2:eof_action=pass:repeatlast=0,format=yuv420p[o]`, '-map', '[o]');
      out.push(...(gpu ? ['-c:v', 'h264_nvenc', '-preset', 'p4', '-rc', 'vbr', '-cq', '21', '-forced-idr', '1'] : ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21']), '-profile:v', 'high', '-b:v', gpu ? String(rate) : '0', '-maxrate', String(rate), '-bufsize', String(rate * 2), '-g', '600', '-bf', '2', '-force_key_frames', `expr:gte(t,n_forced*${STEP})`);
    }
    if (a) out.push('-map', `0:${a.Index}`, ...(copyAudio ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-ac', String(channels), '-ar', '48000', '-b:a', channels > 2 ? '448k' : '224k']));
    return [...out, '-sn', '-dn', '-map_metadata', '-1', '-map_chapters', '-1', '-max_muxing_queue_size', '4096', '-output_ts_offset', String(BASE), '-avoid_negative_ts', 'disabled', '-f', 'mp4', '-movflags', '+frag_keyframe+delay_moov+default_base_moof+frag_discont', '-use_editlist', '0', 'pipe:1'];
  }
  start(n) {
    this.close(); const proc = this.proc = spawn(FFMPEG, ['-v', 'error', '-nostdin', ...this.args(n)], { stdio: ['ignore', 'pipe', 'pipe'] }), chunks = [], pend = []; for (const [i, l] of this.waiting) if (i < n) { this.waiting.delete(i); l.forEach(w => w.no(new Refused(409, 'Skipped.'))); } let have = 0, need = 8, err = '', any = false, seg = null, parts = [], track = 1, scale = 1, moof = null; this.cur = n; this.from = n;
    const mine = () => this.proc === proc;
    const flush = () => { if (seg == null || !parts.length) return; const i = seg, data = Buffer.concat(parts); parts = []; pend.push(this.keep(i, data)); };
    const box = (type, b) => {
      if (type === 'ftyp') this.ftyp = b; else if (type === 'moov') { const trak = findAll(b, 'trak', find(b, 'moov')).find(t => { const h = find(b, 'mdia/hdlr', t); return b.toString('latin1', h.start + 8, h.start + 12) === 'vide'; }), tk = find(b, 'tkhd', trak), md = find(b, 'mdia/mdhd', trak); track = b.readUInt32BE(tk.start + (b[tk.start] ? 20 : 12)); scale = b.readUInt32BE(md.start + (b[md.start] ? 20 : 12)); if (!this.init) { this.init = Buffer.concat([this.ftyp, b]); for (const w of this.waitInit || []) w.ok(this.init); this.waitInit = []; } }
      else if (type === 'moof') moof = b;
      else if (type === 'mdat' && moof) {
        const t = when(moof, track, scale); if (t != null) { const real = t - BASE; let i = this.at.findLastIndex(x => x <= real + .03); if (i < 0) i = 0; if (i !== seg) { flush(); seg = i; this.cur = Math.max(this.cur, i); } }
        if (seg != null && seg >= n) { parts.push(moof, b); any = true; } moof = null; this.pace();
      }
    };
    proc.stdout.on('data', c => {
      if (!mine()) return; chunks.push(c); have += c.length;
      while (have >= need) { let b = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks); let size = b.readUInt32BE(0); if (size === 1) { if (b.length < 16) { chunks.splice(0, chunks.length, b); need = 16; return; } size = Number(b.readBigUInt64BE(8)); } if (size < 8 || size > 1e9) { proc.kill('SIGKILL'); return; } if (b.length < size) { chunks.splice(0, chunks.length, b); need = size; return; } try { box(b.toString('latin1', 4, 8), b.subarray(0, size)); } catch (e) { err += e.message; proc.kill('SIGKILL'); return; } b = b.subarray(size); chunks.splice(0, chunks.length, b); have = b.length; need = 8; }
    });
    proc.stderr.on('data', c => { err = (err + c).slice(-3000); }); proc.on('error', e => { err += e.message; });
    proc.on('close', async code => {
      if (!mine()) return; if (code === 0) flush(); await Promise.allSettled(pend); if (!mine()) return; this.proc = null;
      if (code === 0) { const last = seg ?? n; for (const [i, l] of this.waiting) if (!this.files.has(i)) { this.waiting.delete(i); l.forEach(w => w.no(new Refused(404, 'The video ends here.'))); } this.over = last; return; }
      this.all.log(`Converting ${path.basename(this.file)} stopped (${code}): ${err.trim().split('\n').slice(-3).join(' | ')}`);
      // Try again in a simpler way: decode without the graphics card, then everything on the processor.
      if (!any && this.level < 2 && !this.p.copyVideo) { this.level++; this.init = null; return this.start(n); } this.fail(new Refused(500, 'This video could not be converted. The log of Afterglow shows why.'));
    });
  }
  fail(e) { for (const l of this.waiting.values()) l.forEach(w => w.no(e)); this.waiting.clear(); for (const w of this.waitInit || []) w.no(e); this.waitInit = []; }
  // Write first, announce after: nobody ever gets half a segment.
  async keep(i, data) { this.writing.add(i); try { await this.store(i, data); } finally { this.writing.delete(i); } }
  async store(i, data) { const f = path.join(this.dir, `${i}.m4s`), tmp = `${f}.${crypto.randomUUID()}`; try { await mkdir(this.dir, { recursive: true }); await writeFile(tmp, data); await rename(tmp, f); } catch (e) { this.all.log(`Cannot save video for playback: ${e.message}`); this.fail(new Refused(507, 'The server has no room to prepare this video.')); return this.close(); } this.files.set(i, f); this.waiting.get(i)?.forEach(w => w.ok(f)); this.waiting.delete(i); }
  // Enough ready: let ffmpeg wait. Old parts go.
  pace() { const p = this.proc; if (!p) return; const far = this.at[this.cur] - this.at[this.want] > AHEAD; if (far !== p.stdout.isPaused()) far ? p.stdout.pause() : p.stdout.resume(); for (const [i, f] of this.files) if (this.at[i] < this.at[this.want] - KEEP || this.at[i] > this.at[this.want] + AHEAD * 4) { this.files.delete(i); rm(f, { force: true }).catch(() => {}); } }
  async header() { this.used = Date.now(); if (this.init) return this.init; const p = new Promise((ok, no) => (this.waitInit ??= []).push({ ok, no })); if (!this.proc) this.start(this.want); return p; }
  segment(i) {
    this.used = Date.now(); if (!(i >= 0 && i < this.at.length)) throw new Refused(404, 'Not found.'); this.want = i; this.pace(); if (this.files.has(i)) return Promise.resolve(this.files.get(i));
    const p = new Promise((ok, no) => (this.waiting.get(i) || this.waiting.set(i, []).get(i)).push({ ok, no })), coming = this.writing.has(i) || this.proc && i >= this.from && i >= this.cur && i <= this.cur + 5; if (!coming) this.start(i); return p;
  }
  begin(sec) { const n = this.at.findLastIndex(x => x <= sec); this.want = Math.max(0, n); }
  close() { const p = this.proc; this.proc = null; if (p) p.kill('SIGKILL'); }
}
// Start of the picture in one fragment, in seconds.
function when(b, track, scale) { for (const t of findAll(b, 'traf', find(b, 'moof'))) { const h = find(b, 'tfhd', t); if (b.readUInt32BE(h.start + 4) !== track) continue; const d = find(b, 'tfdt', t), r = find(b, 'trun', t); if (!d || !r) return null; let at = b[d.start] ? Number(b.readBigUInt64BE(d.start + 4)) : b.readUInt32BE(d.start + 4); const f = b.readUIntBE(r.start + 1, 3); if (f & 0x800) { let p = r.start + 8; if (f & 1) p += 4; if (f & 4) p += 4; if (f & 0x100) p += 4; if (f & 0x200) p += 4; if (f & 0x400) p += 4; at += b.readInt32BE(p); } return at / scale; } return null; }
// Names of the codecs, as TVs and Safari want to see them.
export function codecs(init) {
  const out = []; for (const t of findAll(init, 'trak', find(init, 'moov'))) {
    const sd = find(init, 'mdia/minf/stbl/stsd', t), e = [...findAll(init, 'avc1', { start: sd.start + 8, end: sd.end }), ...findAll(init, 'hvc1', { start: sd.start + 8, end: sd.end })][0];
    if (e) { const type = init.toString('latin1', e.start - 4, e.start), at = { start: e.start + 78, end: e.end }; if (type === 'avc1') { const c = find(init, 'avcC', at); out.push(`avc1.${init.toString('hex', c.start + 1, c.start + 4)}`); } else { const c = find(init, 'hvcC', at).start, b1 = init[c + 1], compat = init.readUInt32BE(c + 2); let rev = 0; for (let i = 0; i < 32; i++) if (compat >>> i & 1) rev |= 1 << (31 - i); const cons = [...init.subarray(c + 6, c + 12)]; while (cons.length && !cons.at(-1)) cons.pop(); out.push(['hvc1', `${['', 'A', 'B', 'C'][b1 >> 6]}${b1 & 31}`, (rev >>> 0).toString(16).toUpperCase(), `${b1 & 32 ? 'H' : 'L'}${init[c + 12]}`, ...cons.map(x => x.toString(16).toUpperCase())].join('.')); } continue; }
    const name = init.toString('latin1', sd.start + 12, sd.start + 16), known = { mp4a: 'mp4a.40.2', 'ac-3': 'ac-3', 'ec-3': 'ec-3', fLaC: 'fLaC', Opus: 'opus' }[name]; if (!known) return null; out.push(known); } return out.join(',');
}

// ---------- Subtitles: taken out once, then kept ----------
export class Subtitles {
  constructor({ dir, log = console.log }) { Object.assign(this, { dir, log }); this.jobs = new Map(); this.bad = new Set(); }
  name(i, n) { return path.join(this.dir, `${i.id}-${i.mtime}-${n}.vtt`); }
  text(i) { return i.media.streams.filter(s => s.Type === 'Subtitle' && s.IsTextSubtitleStream); }
  async has(i) { for (const s of this.text(i)) if (!await stat(this.name(i, s.Index)).catch(() => null)) return false; return true; }
  async take(i) { if (this.bad.has(`${i.id}-${i.mtime}`) || await this.has(i)) return; let j = this.jobs.get(i.id); if (!j) { j = this.work(i).finally(() => this.jobs.delete(i.id)); this.jobs.set(i.id, j); } return j; }
  async work(i) {
    await mkdir(this.dir, { recursive: true }); const list = this.text(i), tmp = list.map(s => `${this.name(i, s.Index)}.${crypto.randomUUID()}.tmp`);
    // Sound and picture are skipped, so for most files only a fraction has to be read.
    const r = await run(['-discard:v', 'all', '-discard:a', 'all', '-copyts', '-i', `file:${i.path}`, ...list.flatMap((s, n) => ['-map', `0:${s.Index}`, '-c:s', 'webvtt', '-f', 'webvtt', `file:${tmp[n]}`])], 900000);
    if (!r.ok) this.log(`Subtitles of ${path.basename(i.path)}: ${r.err.trim().split('\n').at(-1)}`);
    for (const [n, s] of list.entries()) { const st = await stat(tmp[n]).catch(() => null); if (r.ok && st) await rename(tmp[n], this.name(i, s.Index)); else { await rm(tmp[n], { force: true }); this.bad.add(`${i.id}-${i.mtime}`); } }
  }
  async side(i, side, n) { const out = this.name(i, `x${side.mtime}-${n}`); if (await stat(out).catch(() => null)) return out; await mkdir(this.dir, { recursive: true }); const tmp = `${out}.${crypto.randomUUID()}.tmp`; let r = await run(['-i', `file:${side.path}`, '-c:s', 'webvtt', '-f', 'webvtt', `file:${tmp}`]); if (!r.ok) r = await run(['-sub_charenc', 'CP1252', '-y', '-i', `file:${side.path}`, '-c:s', 'webvtt', '-f', 'webvtt', `file:${tmp}`]); if (!r.ok) { await rm(tmp, { force: true }); throw new Refused(502, 'These subtitles could not be read.'); } await rename(tmp, out); return out; }
  async file(i, n) { const side = i.side?.find(x => x.Index === n); if (side) return this.side(i, side, n); if (!this.text(i).some(s => s.Index === n)) throw new Refused(404, 'Not found.'); await this.take(i); const f = this.name(i, n); if (!await stat(f).catch(() => null)) throw new Refused(404, 'These subtitles could not be read.'); return f; }
}

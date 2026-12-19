// Finds the keyframes of a video from the index inside the file. Takes milliseconds, also for 10 GB.
// Returns seconds, ascending, or null when the file has no usable index.
import { open } from 'node:fs/promises';

export async function keyframes(file) {
  const f = await open(file, 'r');
  try {
    const size = (await f.stat()).size, read = async (pos, len) => { const b = Buffer.alloc(Math.max(0, Math.min(len, size - pos))); await f.read(b, 0, b.length, pos); return b; }, head = await read(0, 12);
    const list = head.readUInt32BE(0) === 0x1a45dfa3 ? await mkv(read, size) : head.toString('latin1', 4, 8) === 'ftyp' ? await mp4(read, size) : null;
    if (!list?.length) return null; const out = [...new Set(list)].sort((a, b) => a - b); return out[0] < 5 ? out : null;
  } catch { return null; } finally { await f.close(); }
}

function* boxes(b, from = 0, to = b.length) { while (from + 8 <= to) { let n = b.readUInt32BE(from), h = 8; if (n === 1) { n = Number(b.readBigUInt64BE(from + 8)); h = 16; } if (n === 0) n = to - from; if (n < h || from + n > to) return; yield { type: b.toString('latin1', from + 4, from + 8), start: from + h, end: from + n }; from += n; } }
export const find = (b, p, at = { start: 0, end: b.length }) => { for (const t of p.split('/')) { let hit; for (const x of boxes(b, at.start, at.end)) if (x.type === t) { hit = x; break; } if (!hit) return null; at = hit; } return at; };
export const findAll = (b, type, at = { start: 0, end: b.length }) => [...boxes(b, at.start, at.end)].filter(x => x.type === type);

async function mp4(read, size) {
  let pos = 0, moov; while (pos < size) { const h = await read(pos, 16); if (h.length < 8) return null; let n = h.readUInt32BE(0); if (n === 1) n = Number(h.readBigUInt64BE(8)); if (n === 0) n = size - pos; if (n < 8) return null; if (h.toString('latin1', 4, 8) === 'moov') { if (n > 200e6) return null; moov = await read(pos, n); break; } pos += n; }
  if (!moov) return null; const top = find(moov, 'moov'), mvhd = find(moov, 'mvhd', top), movie = moov.readUInt32BE(mvhd.start + (moov[mvhd.start] ? 20 : 12));
  for (const trak of findAll(moov, 'trak', top)) {
    const hdlr = find(moov, 'mdia/hdlr', trak); if (moov.toString('latin1', hdlr.start + 8, hdlr.start + 12) !== 'vide') continue;
    const mdhd = find(moov, 'mdia/mdhd', trak), scale = moov.readUInt32BE(mdhd.start + (moov[mdhd.start] ? 20 : 12)), tbl = find(moov, 'mdia/minf/stbl', trak), stts = find(moov, 'stts', tbl), ctts = find(moov, 'ctts', tbl), stss = find(moov, 'stss', tbl); if (!stss) continue;
    let shift = 0; const elst = find(moov, 'edts/elst', trak); // edit list: where the presentation really starts
    if (elst) { const v = moov[elst.start], n = moov.readUInt32BE(elst.start + 4); let p = elst.start + 8; for (let i = 0; i < n; i++, p += v ? 20 : 12) { const len = v ? Number(moov.readBigUInt64BE(p)) : moov.readUInt32BE(p), at = v ? Number(moov.readBigInt64BE(p + 8)) : moov.readInt32BE(p + 4); if (at === -1) shift += len / movie; else { shift -= at / scale; break; } } }
    const runs = (box, signed) => { let i = 0, left = 0, val = 0, p = box.start + 8; const n = moov.readUInt32BE(box.start + 4); return { next(count) { const out = []; while (count > 0) { if (!left) { if (i++ >= n) return out; left = moov.readUInt32BE(p); val = signed ? moov.readInt32BE(p + 4) : moov.readUInt32BE(p + 4); p += 8; } const k = Math.min(left, count); out.push([k, val]); left -= k; count -= k; } return out; } }; };
    const t = runs(stts), c = ctts && runs(ctts, true), out = [], n = moov.readUInt32BE(stss.start + 4); let at = 1, dts = 0, cat = 1;
    for (let i = 0; i < n; i++) { const s = moov.readUInt32BE(stss.start + 8 + i * 4); for (const [k, v] of t.next(s - at)) dts += k * v; at = s; let off = 0; if (c) { c.next(s - cat); off = c.next(1)[0]?.[1] || 0; cat = s + 1; } out.push((dts + off) / scale + shift); }
    return out;
  }
  return null;
}

async function mkv(read, size) {
  const vint = (b, p, keep) => { const f = b[p]; if (!f) return null; const n = Math.clz32(f) - 23; let v = keep ? f : f & (0xff >> n), all = v === 0xff >> n; for (let i = 1; i < n; i++) { v = v * 256 + b[p + i]; if (b[p + i] !== 0xff) all = false; } return { n, v, unknown: !keep && all }; };
  const el = (b, p) => { const id = vint(b, p, true); if (!id || p + id.n >= b.length) return null; const len = vint(b, p + id.n); return len && { id: id.v, start: p + id.n + len.n, len: len.unknown ? Infinity : len.v }; };
  function* kids(b, p = 0, end = b.length) { while (p < end) { const e = el(b, p); if (!e) return; yield e; p = e.start + e.len; } }
  const uint = (b, e) => { let v = 0; for (let i = 0; i < e.len; i++) v = v * 256 + b[e.start + i]; return v; };
  const first = await read(0, 1 << 20); let seg; for (const e of kids(first)) if (e.id === 0x18538067) { seg = e; break; } if (!seg) return null;
  let scale = 1e6, video = null, cues = null;
  const tracks = b => { for (const t of kids(b)) if (t.id === 0xae) { let no, type; for (const x of kids(b, t.start, t.start + t.len)) { if (x.id === 0xd7) no = uint(b, x); if (x.id === 0x83) type = uint(b, x); } if (type === 1) video ??= no; } };
  const whole = async (pos) => { const h = await read(pos, 16), e = el(h, 0); return e && e.len < 100e6 ? { id: e.id, b: await read(pos + e.start, e.len) } : null; };
  const take = async (id, pos) => { if (id === 0x1549a966) { const x = await whole(pos); for (const e of kids(x.b)) if (e.id === 0x2ad7b1) scale = uint(x.b, e); } if (id === 0x1654ae6b) tracks((await whole(pos)).b); if (id === 0x1c53bb6b) cues = pos; if (id === 0x114d9b74) { const x = await whole(pos); for (const s of kids(x.b)) if (s.id === 0x4dbb) { let i, p; for (const e of kids(x.b, s.start, s.start + s.len)) { if (e.id === 0x53ab) i = uint(x.b, e); if (e.id === 0x53ac) p = uint(x.b, e); } if (i === 0x1c53bb6b) cues = seg.start + p; if (i === 0x114d9b74 && seg.start + p !== pos) await take(i, seg.start + p); } } };
  let p = seg.start; for (let n = 0; n < 40 && p < size; n++) { const h = await read(p, 16), e = el(h, 0); if (!e || e.id === 0x1f43b675) break; await take(e.id, p); p += e.start + e.len; }
  if (cues == null || video == null) return null; const x = await whole(cues); if (x?.id !== 0x1c53bb6b) return null; const out = [];
  for (const c of kids(x.b)) if (c.id === 0xbb) { let t, mine = false; for (const e of kids(x.b, c.start, c.start + c.len)) { if (e.id === 0xb3) t = uint(x.b, e); if (e.id === 0xb7) for (const y of kids(x.b, e.start, e.start + e.len)) if (y.id === 0xf7 && uint(x.b, y) === video) mine = true; } if (mine) out.push(t * scale / 1e9); }
  return out;
}

// The library: finds files, recognises titles and looks up descriptions, cast and artwork.
// Shows come from TVmaze, which needs no key. Movies use TMDB when a key is available.
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { pic } from './tmdb.mjs';
import { Refused } from './auth.mjs';
import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';

const VIDEO = /\.(mkv|mp4|m4v|webm|avi|mov|ts|m2ts|wmv|mpg|mpeg)$/i, SUBS = /\.(srt|vtt|ass|ssa)$/i, SKIP = /^(\.|@eaDir|#recycle|lost\+found)|(^|[ ._-])(sample|trailer|extras?|featurettes?|behind the scenes|deleted scenes)([ ._-]|$)/i;
export const idOf = s => crypto.createHash('sha256').update(s).digest('hex').slice(0, 32);
const plain = s => (s || '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]+/g, ' ').trim();
const strip = s => (s || '').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&#39;|&rsquo;/g, '’').replace(/&quot;/g, '"').trim();
const JUNK = /[ ._([-]+(2160p|1080p|720p|480p|4k|uhd|web([ .-]?(dl|rip))?|blu[ .-]?ray|bdrip|brrip|hdtv|dvdrip|remux|x26[45]|h\.?26[45]|hevc|avc|hdr\d*|dv|dts|ddp?\d?|aac|proper|repack|extended|unrated|multi|internal|amzn|nf|dsnp|hmax)\b.*$/i;

export function nameAndYear(text) {
  const s = text.replace(VIDEO, ''), y = [...s.matchAll(/[[( ._-]((?:19|20)\d{2})(?=[\]) ._-]|$)/g)].at(-1);
  const head = y && y.index > 0 ? s.slice(0, y.index) : s.replace(JUNK, '');
  return { name: (/ /.test(head) ? head : head.replace(/[._]+/g, ' ')).replace(/[ _([-]+$/, '').trim(), year: y && y.index > 0 ? Number(y[1]) : null };
}
export function parseEpisode(rel) {
  const parts = rel.split('/'), file = parts.at(-1).replace(VIDEO, ''); let m = /(?:^|[ ._[(-])s(\d{1,4})[ ._-]?e(\d{1,4})(?:(?:[ ._-]?e|-)(\d{1,4})(?!\d|p))?/i.exec(file) || /(?:^|[ ._[(-])(\d{1,2})x(\d{2,3})(?:-(\d{2,3}))?(?!\d)/i.exec(file);
  let season, episode, last; if (m) { season = +m[1]; episode = +m[2]; last = m[3] ? +m[3] : episode; }
  else { const dir = /^(?:season|seizoen|series|s)[ ._-]*(\d{1,4})$/i.exec(parts.at(-2) || ''), e = /(?:^|[ ._-])(?:episode|aflevering|ep?)[ ._-]?(\d{1,4})\b|^(\d{1,3})(?=[ ._-]|$)/i.exec(file); if (!dir || !e) return null; season = +dir[1]; last = episode = +(e[1] || e[2]); m = e; }
  if (last < episode || last - episode > 10) last = episode;
  // The show is the folder above the season, whichever folder was chosen as the top.
  let d = parts.length - 2; while (d >= 0 && (/^(?:season|seizoen|series|s)[ ._-]*\d{1,4}$|^specials$/i.test(parts[d]) || /(?:^|[ ._-])s\d{1,4}[ ._-]?e\d/i.test(parts[d]))) d--;
  const show = nameAndYear(d >= 0 ? parts[d].replace(/[ ._-]+s\d{1,2}(?=[ ._-]|$).*$/i, '') : file.slice(0, m.index)); if (!show.name) return null;
  const title = file.slice(m.index + m[0].length).replace(JUNK, '').replace(/^[ ._-]+|[ ._-]+$/g, ''); return { show, season, episode, last, title: / /.test(title) ? title : title.replace(/[._]+/g, ' ') };
}
export function parseMovie(rel) { const parts = rel.split('/'), dir = parts.length > 1 ? nameAndYear(parts.at(-2)) : null, file = nameAndYear(parts.at(-1)); return dir?.year ? dir : file; }

const LANG = { eng: 'English', dut: 'Dutch', nld: 'Dutch', fre: 'French', fra: 'French', ger: 'German', deu: 'German', spa: 'Spanish', ita: 'Italian', jpn: 'Japanese', por: 'Portuguese' };
const run = (cmd, args, opts) => new Promise((ok, no) => execFile(cmd, args, { maxBuffer: 32e6, timeout: 60000, ...opts }, (e, out) => e ? no(e) : ok(out)));
async function probe(file) {
  const r = JSON.parse(await run(process.env.FFPROBE || 'ffprobe', ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', '-show_chapters', `file:${file}`]));
  const streams = [];
  for (const s of r.streams || []) {
    if (s.disposition?.attached_pic) continue; const lang = s.tags?.language && s.tags.language !== 'und' ? s.tags.language : null, label = [LANG[lang] || lang, s.tags?.title].filter(Boolean);
    const base = { Index: s.index, Codec: s.codec_name, Language: lang, IsDefault: !!s.disposition?.default, IsForced: !!s.disposition?.forced, Title: s.tags?.title || null };
    if (s.codec_type === 'video') streams.push({ ...base, Type: 'Video', Width: s.width, Height: s.height, BitDepth: /10/.test(s.pix_fmt) ? 10 : /12/.test(s.pix_fmt) ? 12 : 8, Level: s.level, VideoRange: /smpte2084|arib-std-b67/.test(s.color_transfer) ? 'HDR' : 'SDR', VideoRangeType: rangeOf(s), DisplayTitle: `${s.height}p ${s.codec_name}` });
    else if (s.codec_type === 'audio') streams.push({ ...base, Type: 'Audio', Channels: s.channels, DisplayTitle: [...label, s.codec_name?.toUpperCase(), s.channels > 2 ? `${s.channels - 1}.1` : s.channels === 2 ? 'stereo' : 'mono'].join(', ') });
    else if (s.codec_type === 'subtitle') streams.push({ ...base, Type: 'Subtitle', IsTextSubtitleStream: /subrip|ass|ssa|webvtt|mov_text|text/.test(s.codec_name), DisplayTitle: [...label, base.IsForced && 'forced'].filter(Boolean).join(', ') || `Track ${s.index}` });
  }
  const chapters = (r.chapters || []).slice(0, 200).map(c => ({ start: Number(c.start_time), end: Number(c.end_time), title: c.tags?.title || '' }));
  return { ...(chapters.length ? { chapters } : {}), duration: Number(r.format?.duration) || 0, container: r.format?.format_name || '', bitrate: Number(r.format?.bit_rate) || 0, streams };
}
function rangeOf(s) { const dv = s.side_data_list?.find(d => /DOVI/.test(d.side_data_type)), hdr = s.color_transfer === 'smpte2084' ? 'HDR10' : s.color_transfer === 'arib-std-b67' ? 'HLG' : 'SDR'; return dv ? dv.dv_bl_signal_compatibility_id ? `DOVIWith${hdr}` : 'DOVI' : hdr; }

// Subtitles next to the video: Name.srt, Name.en.srt, Name.nl.forced.srt.
const SHORT = { en: 'eng', nl: 'dut', fr: 'fre', de: 'ger', es: 'spa', it: 'ita', ja: 'jpn', pt: 'por', english: 'eng', dutch: 'dut', nederlands: 'dut', french: 'fre', german: 'ger', spanish: 'spa' };
async function beside(video, files) {
  const base = path.basename(video).replace(VIDEO, '').toLowerCase(), out = [];
  for (const f of files.sort()) { const n = path.basename(f).replace(SUBS, ''), low = n.toLowerCase(); if (low !== base && !low.startsWith(`${base}.`)) continue; const st = await stat(f).catch(() => null); if (!st || st.size > 20e6) continue; const w = low.slice(base.length).split(/[._ -]+/).filter(Boolean), raw = w.find(x => SHORT[x] || LANG[x]), lang = SHORT[raw] || raw || null, forced = w.includes('forced'), sdh = w.includes('sdh') || w.includes('cc'); out.push({ path: f, mtime: Math.round(st.mtimeMs), Index: 1000 + out.length, Codec: path.extname(f).slice(1).toLowerCase(), Language: lang, Type: 'Subtitle', IsTextSubtitleStream: true, IsDefault: false, IsForced: forced, DisplayTitle: [LANG[lang] || lang || 'Subtitles', forced && 'forced', sdh && 'for the hard of hearing'].filter(Boolean).join(', ') }); }
  return out;
}

async function* walk(root, rel = '', depth = 0) {
  let list; try { list = await readdir(path.join(root, rel), { withFileTypes: true }); } catch (e) { if (!depth) throw e; return; }
  for (const d of list.sort((a, b) => a.name.localeCompare(b.name))) { if (SKIP.test(d.name) && !(depth === 0 && d.isDirectory() && !d.name.startsWith('.') && !/^[@#]/.test(d.name))) continue; const r = rel ? `${rel}/${d.name}` : d.name; if (d.isDirectory()) { if (depth < 5) yield* walk(root, r, depth + 1); } else if (d.isFile() && (VIDEO.test(d.name) || SUBS.test(d.name))) yield r; }
}

const LOOK = 2; // raise this to look up every show again after a change in how artwork is chosen
export class Library {
  constructor(db, { maze, roots, tmdb = null, now = Date.now, log = console.log, probeFile = probe }) { Object.assign(this, { db, maze, roots, tmdb, now, log, probeFile }); this.items = new Map(); this.state = { running: false, done: 0, total: 0, at: null, error: null }; for (const r of db.all('SELECT * FROM items')) this.items.set(r.id, { ...JSON.parse(r.data), id: r.id, type: r.type, series: r.series, path: r.path, size: r.size, mtime: r.mtime, added: r.added }); this.index(); }
  // Own choice of artwork goes before what was found.
  art(i, kind) { return i?.own?.[kind] || i?.[kind] || null; }
  put(i) { const { id, type, series = null, path: p = null, size = null, mtime = null, added, ...data } = i; this.db.run('INSERT INTO items VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET type=excluded.type,series=excluded.series,path=excluded.path,size=excluded.size,mtime=excluded.mtime,data=excluded.data', id, type, series, p, size, mtime, added, JSON.stringify(data)); this.items.set(id, i); }
  drop(id) { this.db.run('DELETE FROM items WHERE id=?', id); this.items.delete(id); }
  index() {
    this.episodes = new Map(); this.people = new Map();
    for (const i of this.items.values()) { if (i.type === 'Episode') (this.episodes.get(i.series) || this.episodes.set(i.series, []).get(i.series)).push(i); for (const p of i.cast || []) { const x = this.people.get(p.id) || this.people.set(p.id, { id: p.id, name: p.name, image: p.image, in: new Set() }).get(p.id); x.in.add(i.id); } }
    for (const l of this.episodes.values()) l.sort((a, b) => (a.season || 1e4) - (b.season || 1e4) || a.episode - b.episode);
  }
  // Two copies of one episode: the better picture wins, the other stays untouched on disk.
  // Asked again while busy: run once more afterwards, so a change of folders is never missed.
  scan(again) { if (this.scanning && again) return this.scanning.then(() => this.scan()); return this.scanning ??= this.scanNow().catch(e => { this.state.error = e.message; this.log(`Library scan failed: ${e.message}`); }).finally(() => { this.state.running = false; this.state.at = this.now(); this.scanning = null; }); }
  async scanNow() {
    const roots = this.roots, all = [...roots.shows, ...roots.movies];
    Object.assign(this.state, { running: true, done: 0, total: 0, error: null }); const found = [], loose = new Map(), seen = new Set(), readable = [];
    const dirs = new Set(); for (const kind of ['shows', 'movies']) for (const root of roots[kind]) { dirs.add(root); try { for await (const rel of walk(root)) { const file = path.join(root, rel); for (let d = path.dirname(file); d.startsWith(root) && !dirs.has(d); d = path.dirname(d)) dirs.add(d); if (SUBS.test(rel)) (loose.get(path.dirname(file)) || loose.set(path.dirname(file), []).get(path.dirname(file))).push(file); else found.push({ kind, root, rel, file }); } readable.push(root); } catch (e) { this.state.error = `Cannot read ${root}: ${e.code || e.message}`; } }
    this.dirs = dirs; this.state.total = found.length; this.early = false; const before = new Set(this.items.keys());
    const byPath = new Map([...this.items.values()].filter(i => i.path).map(i => [i.path, i])), jobs = [...found];
    await Promise.all([1, 2, 3].map(async () => { for (let f; (f = jobs.shift());) { try { await this.take(f, byPath, seen); } catch (e) { this.log(`Skipped ${f.rel}: ${e.message.split('\n')[0]}`); } this.state.done++; if (this.state.done % 10 === 0) this.index(); } }));
    // Files outside the chosen folders leave the library; progress is kept for when they come back.
    for (const i of [...this.items.values()]) if (i.path && !all.some(r => i.path.startsWith(`${r}/`))) this.drop(i.id);
    // A drive that is not mounted must never empty the library.
    for (const i of [...this.items.values()]) if (i.path && !seen.has(i.path) && readable.some(r => i.path.startsWith(`${r}/`)) && found.some(f => readable.includes(f.root) && i.path.startsWith(`${f.root}/`))) this.drop(i.id);
    const used = new Set([...this.items.values()].filter(i => i.type === 'Episode').map(i => i.series)); for (const i of [...this.items.values()]) if (i.type === 'Series' && !used.has(i.id)) this.drop(i.id);
    for (const i of [...this.items.values()]) if (i.path && seen.has(i.path)) { const side = await beside(i.path, loose.get(path.dirname(i.path)) || []); if (JSON.stringify(side) !== JSON.stringify(i.side || [])) this.put({ ...i, side }); }
    this.index(); for (const i of [...this.items.values()]) if (i.type !== 'Episode') await this.describe(i).catch(e => this.log(`No details for ${i.name}: ${e.message}`)); this.index();
    const added = [...this.items.values()].filter(i => i.type === 'Episode' && !before.has(i.id)); if (added.length && before.size) await this.onNew?.(added);
  }
  async take({ kind, root, rel, file }, byPath, seen) {
    const s = await stat(file), old = byPath.get(file), same = old && old.size === s.size && old.mtime === Math.round(s.mtimeMs); if (same && old.root === root && (old.type === 'Episode') === (kind === 'shows')) { seen.add(file); return; }
    const ep = kind === 'shows' ? parseEpisode(rel) : null; // Still being copied: wait until nothing has been written for a while.
    if (!old && this.now() - s.mtimeMs < 20000 && this.now() - s.mtimeMs > -60000) { this.early = true; return; }
    if (kind === 'shows' && !ep) { if (old) this.drop(old.id); return this.log(`No season and episode number in ${rel}`); }
    const media = same ? old.media : await this.probeFile(file); if (!media.streams.some(x => x.Type === 'Video')) return; const t = this.now(), height = m => m.streams.find(x => x.Type === 'Video')?.Height || 0;
    const base = { root, path: file, size: s.size, mtime: Math.round(s.mtimeMs), media };
    if (ep) {
      const key = `${plain(ep.show.name)}:${ep.show.year || ''}`, series = idOf(`show:${key}`), id = idOf(`episode:${key}:${ep.season}:${ep.episode}`), there = this.items.get(id);
      if (!this.items.has(series)) this.put({ id: series, type: 'Series', name: ep.show.name, year: ep.show.year, added: t });
      if (there && there.path !== file && (seen.has(there.path) || await stat(there.path).catch(() => null)) && height(there.media) >= height(media)) return;
      if (old && old.id !== id) this.drop(old.id); seen.add(file); this.put({ ...there, id, type: 'Episode', series, season: ep.season, episode: ep.episode, last: ep.last, fileTitle: ep.title, name: there?.name || ep.title || `Episode ${ep.episode}`, added: there?.added || t, ...base });
    } else {
      const m = parseMovie(rel), id = idOf(`movie:${plain(m.name)}:${m.year || ''}`), there = this.items.get(id); if (there && there.path !== file && (seen.has(there.path) || await stat(there.path).catch(() => null)) && height(there.media) >= height(media)) return;
      if (old && old.id !== id) this.drop(old.id); seen.add(file); this.put({ ...there, id, type: 'Movie', name: there?.name || m.name, fileName: m.name, year: m.year, added: there?.added || t, ...base });
    }
  }
  async describe(i) {
    const eps = this.episodes.get(i.id) || [], age = this.now() - (i.described || 0), lost = eps.some(e => !e.described);
    if (i.described && !(this.tmdb?.on && !i.viaTmdb && !this.tmdb.state.refused) && (i.type !== 'Series' || !i.maze || i.look === LOOK) && age < (i.type === 'Series' && !i.maze ? 1 / 96 : i.status === 'Ended' ? 14 : 1) * 864e5 && !lost) return;
    if (i.type === 'Series') await this.show(i, eps); else if (this.tmdb?.on) await this.movie(i);
  }
  async show(i, eps) {
    let id = i.maze; const q = s => this.maze.get(s);
    if (!id) { let hits = []; for (const text of new Set([i.name.replace(/\s+[-–]\s+/g, ' '), plain(i.name)])) { hits = (await q(`/search/shows?q=${encodeURIComponent(text)}`) || []).map(x => x.show); if (hits.length) break; } const want = plain(i.name), year = s => Number(s.premiered?.slice(0, 4)) || 0, score = s => (plain(s.name) === want ? 10 : 0) + (i.year ? (Math.abs(year(s) - i.year) === 0 ? 6 : Math.abs(year(s) - i.year) === 1 ? 4 : -8) : 0) + (s.weight || 0) / 100; const best = hits.sort((a, b) => score(b) - score(a))[0]; if (!best || score(best) < 4) { this.put({ ...i, described: this.now() }); for (const e of eps) this.put({ ...e, described: this.now() }); return; } id = best.id; }
    const s = await q(`/shows/${id}?embed[]=episodes&embed[]=cast`), pics = await q(`/shows/${id}/images`).catch(() => null) || []; if (!s) return;
    const url = (type, best) => pics.filter(p => p.type === type).sort(best)[0]?.resolutions?.original?.url, wide = p => p.resolutions?.original?.width || 0;
    const listed = s._embedded?.episodes || [], byNo = new Map(listed.map(e => [`${e.season}x${e.number}`, e]));
    this.put({ ...i, name: s.name, maze: s.id, look: LOOK, viaTmdb: false, ids: { tvdb: s.externals?.thetvdb || null, imdb: s.externals?.imdb || null }, year: Number(s.premiered?.slice(0, 4)) || i.year, ended: s.ended, status: s.status === 'Ended' ? 'Ended' : 'Continuing', overview: strip(s.summary), genres: s.genres || [], rating: s.rating?.average || null, studio: s.webChannel?.name || s.network?.name || null, poster: s.image?.original || url('poster', (a, b) => b.main - a.main) || null, logo: i.logo?.includes('image.tmdb.org') ? i.logo : null, // A scene from the first episode never has a title or an air date printed on it; promotional pictures often do.
      backdrop: i.viaTmdb && i.backdrop?.includes('image.tmdb.org') ? i.backdrop : eps.map(e => byNo.get(`${e.season}x${e.episode}`)).find((m, n) => m?.image?.original && eps[n].season > 0)?.image.original || url('background', (a, b) => (wide(b) >= 1900) - (wide(a) >= 1900) || b.main - a.main || Math.min(wide(b), 3840) - Math.min(wide(a), 3840)) || null, described: this.now(),
      cast: (s._embedded?.cast || []).slice(0, 24).map(c => ({ id: idOf(`person:${c.person.id}`), name: c.person.name, role: c.character?.name || '', image: c.person.image?.original || c.character?.image?.original || null })) });
    for (const e of eps) { const m = byNo.get(`${e.season}x${e.episode}`); this.put({ ...e, described: this.now(), ...(m ? { name: m.name, overview: strip(m.summary), still: m.image?.original || null, aired: m.airstamp || m.airdate || null, rating: m.rating?.average || null } : {}) }); }
    // Better artwork when there is a TMDB key. Without it everything else still works.
    if (this.tmdb?.on) { const x = this.items.get(i.id), tid = x.tmdbId || await this.tmdb.show(x.ids, x.name, x.year), a = tid ? await this.tmdb.art('tv', tid) : null; this.put({ ...this.items.get(i.id), tmdbId: tid, viaTmdb: true, ...(a ? { backdrop: a.backdrops[0] || x.backdrop, logo: await this.tmdb.logo(a.logos) } : {}) }); }
  }
  // Another match, chosen by hand: shows from TVmaze, movies from TMDB.
  async matches(i, text) {
    const q = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 100) || i.fileName || i.name;
    if (i.type === 'Series') return (await this.maze.get(`/search/shows?q=${encodeURIComponent(q)}`, true) || []).slice(0, 12).map(({ show: s }) => ({ key: `maze:${s.id}`, name: s.name, year: Number(s.premiered?.slice(0, 4)) || null, about: [s.network?.name || s.webChannel?.name, s.status === 'Ended' ? 'Ended' : s.status === 'Running' ? 'Running' : null, s.language].filter(Boolean).join(', '), overview: strip(s.summary).slice(0, 260), poster: s.image?.medium || null }));
    if (!this.tmdb?.on) throw new Refused(409, 'Movies are looked up with TMDB. Add a TMDB key in Settings first.');
    const y = /^(.*?)[ (]*((?:19|20)\d{2})\)?$/.exec(q), r = await this.tmdb.get('/search/movie', { query: y ? y[1] : q, ...(y ? { year: y[2] } : {}) });
    return (r?.results || []).slice(0, 12).map(m => ({ key: `tmdb:${m.id}`, name: m.title, year: Number(m.release_date?.slice(0, 4)) || null, about: m.original_title && m.original_title !== m.title ? m.original_title : '', overview: (m.overview || '').slice(0, 260), poster: pic(m.poster_path, 'w342') }));
  }
  async rematch(i, key) {
    const [src, n] = key.split(':'), id = Number(n); if (!Number.isSafeInteger(id) || id <= 0) throw new Refused(400, 'Choose a title from the list.');
    if (i.type === 'Series' && src === 'maze') { this.put({ ...i, maze: id, tmdbId: null, ids: null, look: 0, described: 0, viaTmdb: false, logo: null, backdrop: null, poster: null, own: null, fixed: true }); await this.show(this.items.get(i.id), this.episodes.get(i.id) || []); }
    else if (i.type === 'Movie' && src === 'tmdb') { this.put({ ...i, tmdbId: id, described: 0, own: null, fixed: true }); await this.movie(this.items.get(i.id)); }
    else throw new Refused(400, 'Choose a title from the list.');
    this.index(); return this.items.get(i.id);
  }
  async movie(i) {
    const get = (p, q) => this.tmdb.get(p, q);
    const hit = i.tmdbId ? { id: i.tmdbId } : (await get('/search/movie', { query: i.fileName || i.name, ...(i.year ? { year: i.year } : {}) }))?.results?.[0]; if (!hit) return this.put({ ...i, viaTmdb: true, described: this.now() });
    const m = await get(`/movie/${hit.id}`, { append_to_response: 'credits,external_ids' }); if (!m) return; const a = await this.tmdb.art('movie', hit.id);
    this.put({ ...i, name: m.title, tmdbId: m.id, ids: { tmdb: m.id, imdb: m.external_ids?.imdb_id }, year: Number(m.release_date?.slice(0, 4)) || i.year, overview: m.overview, genres: (m.genres || []).map(g => g.name), rating: m.vote_average || null, studio: m.production_companies?.[0]?.name || null, poster: pic(m.poster_path), backdrop: a.backdrops[0] || pic(m.backdrop_path), logo: await this.tmdb.logo(a.logos), viaTmdb: true, director: m.credits?.crew?.filter(c => c.job === 'Director').map(c => c.name), writer: m.credits?.crew?.filter(c => /Screenplay|Writer/.test(c.job)).map(c => c.name), described: this.now(), cast: (m.credits?.cast || []).slice(0, 24).map(c => ({ id: idOf(`tmdb:${c.id}`), name: c.name, role: c.character, image: pic(c.profile_path) })) });
  }
}

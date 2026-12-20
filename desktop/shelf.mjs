// What is kept on this computer: the videos with everything around them, and what was watched without a connection.
// Answers in the same shape as the server, so the same screens and player work offline.
import crypto from 'node:crypto';
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

const T = 1e7, ID = /^[0-9a-f]{32}$/, sortName = s => s.replace(/^(the|a|an) /i, '').toLowerCase();
export class Missing extends Error { status = 404; }

export class Shelf {
  constructor(dir, now = Date.now) { this.dir = dir; this.now = now; this.live = new Map(); this.writing = Promise.resolve(); }
  async open() {
    await mkdir(path.join(this.dir, 'videos'), { recursive: true }); await mkdir(path.join(this.dir, 'art'), { recursive: true });
    const read = async (f, d) => { for (const n of [f, `${f}.old`]) { try { return { ...d, ...JSON.parse(await readFile(path.join(this.dir, n), 'utf8')) }; } catch { /* try the copy before it */ } } return d; };
    this.lib = await read('library.json', { items: {}, shows: {} }); this.mine = await read('progress.json', { data: {}, events: [], settings: {}, changed: {} });
    // Files can be removed by hand; what is gone is not offered any more.
    for (const [id, e] of Object.entries(this.lib.items)) if (!(await stat(this.video(id)).catch(() => null))?.size) delete this.lib.items[id]; else e.size = (await stat(this.video(id))).size;
    for (const n of await readdir(path.join(this.dir, 'videos'))) if (ID.test(n) && !this.lib.items[n] && !(await stat(path.join(this.dir, 'videos', n, 'video.mp4.part')).catch(() => null))) await rm(path.join(this.dir, 'videos', n), { recursive: true, force: true });
    return this;
  }
  folder(id) { if (!ID.test(id)) throw new Missing('Not found.'); return path.join(this.dir, 'videos', id); }
  video(id) { return path.join(this.folder(id), 'video.mp4'); }
  // Written next to the old one and then swapped, so a crash never leaves half a file.
  save(which) { const name = which === 'lib' ? 'library.json' : 'progress.json', f = path.join(this.dir, name); return this.writing = this.writing.catch(() => {}).then(async () => { await writeFile(`${f}.new`, JSON.stringify(this[which])); await rename(f, `${f}.old`).catch(() => {}); await rename(`${f}.new`, f); }); }

  // ---------- Keeping and removing ----------
  async put(profile, { item, show, segments, quality, size }) {
    const had = this.lib.items[item.Id], strip = ({ UserData, ...i }) => ({ ...i, People: (i.People || []).filter(p => p.Type !== 'Actor' && p.Type !== 'GuestStar') });
    this.lib.items[item.Id] = { dto: strip(item), segments, quality, size, added: this.now(), owners: [...new Set([...(had?.owners || []), profile])] }; if (show) this.lib.shows[show.Id] = strip(show);
    this.take(profile, { [item.Id]: item.UserData }); await this.save('lib'); await this.save('mine');
  }
  async drop(profile, id) {
    const e = this.lib.items[id]; if (!e) return; e.owners = e.owners.filter(o => o !== profile); const show = e.dto.SeriesId;
    if (!e.owners.length) { delete this.lib.items[id]; if (show && !Object.values(this.lib.items).some(x => x.dto.SeriesId === show)) { delete this.lib.shows[show]; await this.unart(show); } await this.unart(id); await rm(this.folder(id), { recursive: true, force: true }); }
    await this.save('lib');
  }
  async unart(id) { for (const n of await readdir(path.join(this.dir, 'art'))) if (n.startsWith(id)) await rm(path.join(this.dir, 'art', n), { force: true }); }
  list(profile) { return Object.entries(this.lib.items).filter(([, e]) => e.owners.includes(profile)).map(([id, e]) => ({ item: id, series: e.dto.SeriesId || null, show: e.dto.SeriesName || null, title: e.dto.Name, season: e.dto.ParentIndexNumber, episode: e.dto.IndexNumber, quality: e.quality, size: e.size, added: e.added, data: this.data(profile, id) })).sort((a, b) => b.added - a.added); }

  // ---------- Progress ----------
  marks(profile) { return this.mine.data[profile] ??= {}; }
  data(profile, id) { const m = this.marks(profile)[id] || {}, len = this.lib.items[id]?.dto.RunTimeTicks || 0; return { Played: !!m.played, PlaybackPositionTicks: (m.pos || 0) * T, PlayedPercentage: m.pos && len ? Math.min(100, m.pos * T / len * 100) : undefined, IsFavorite: false, LastPlayedDate: m.last ? new Date(m.last).toISOString() : undefined }; }
  // What the server says, except for what was watched here and has not been told yet.
  take(profile, data) { const wait = new Set(this.mine.events.filter(e => e.profile === profile).map(e => e.item)); for (const [id, d] of Object.entries(data)) if (d && this.lib.items[id] && !wait.has(id)) this.marks(profile)[id] = { played: !!d.Played, pos: Math.round((d.PlaybackPositionTicks || 0) / T), last: Date.parse(d.LastPlayedDate) || null }; }
  event(profile, item, o) { const e = { id: crypto.randomBytes(16).toString('hex'), profile, item, rev: 0, ...o }; this.mine.events.push(e); if (this.mine.events.length > 2000) this.mine.events.shift(); return e; }
  watch(profile, kind, b) {
    const id = b?.ItemId, len = (this.lib.items[id]?.dto.RunTimeTicks || 0) / T; if (!len) return; const key = `${profile}:${id}`, t = this.now(), pos = Math.max(0, Math.min(len, (Number(b.PositionTicks) || 0) / T)); let s = this.live.get(key);
    if (!kind || !s) { if (kind === '/Stopped') return; const same = this.mine.events.findLast(e => e.profile === profile && e.item === id && e.played === undefined && t - e.end < 5 * 60e3); s = { last: t, paused: !!b.IsPaused, e: same || this.event(profile, id, { from: Math.round(pos), pos: Math.round(pos), begin: t, end: t, seconds: 0 }) }; this.live.set(key, s); if (!kind) return this.save('mine'); }
    if (!this.mine.events.includes(s.e)) { s.e = { ...s.e, id: crypto.randomBytes(16).toString('hex'), from: s.e.pos, begin: s.last, seconds: 0 }; this.mine.events.push(s.e); }
    if (!s.paused) s.e.seconds += Math.min(20, Math.max(0, (t - s.last) / 1000)); Object.assign(s, { last: t, paused: !!b.IsPaused }); Object.assign(s.e, { pos: Math.round(pos), end: t, rev: s.e.rev + 1 });
    if (pos > len * .92) this.marks(profile)[id] = { played: true, pos: 0, last: t }; else if (pos >= 30) this.marks(profile)[id] = { played: false, pos: Math.round(pos), last: t };
    if (kind === '/Stopped') this.live.delete(key); return this.save('mine');
  }
  // What still has to be told to the server. Ages instead of times, because the clock of a laptop can be wrong.
  pending(profile) { const t = this.now(); return this.mine.events.filter(e => e.profile === profile && !([...this.live.values()].some(s => s.e === e && t - s.last < 60e3))).slice(0, 200).map(e => ({ rev: e.rev, send: { id: e.id, item: e.item, pos: e.pos, from: e.from, seconds: Math.round(e.seconds || 0), length: Math.max(0, e.end - e.begin), played: e.played, age: Math.max(0, t - e.end) } })); }
  async told(profile, sent, { done, data }) { const ok = new Map(sent.map(s => [s.send.id, s.rev])); this.mine.events = this.mine.events.filter(e => !(done.includes(e.id) && ok.get(e.id) === e.rev)); this.take(profile, data || {}); await this.save('mine'); }

  // ---------- The same questions the server answers ----------
  dto(profile, e, full) { const { MediaSources, ...d } = e.dto, o = { ...d, UserData: this.data(profile, d.Id) }; if (full) o.MediaSources = MediaSources?.map(m => this.source(m)); return o; }
  // Pictures as subtitles cannot be in the file; the sound is always AAC in the kept copy.
  source(m) { return { ...m, Container: 'mp4', Local: true, MediaStreams: m.MediaStreams.filter(s => s.Type !== 'Subtitle' || s.IsTextSubtitleStream).map(s => s.Type === 'Subtitle' ? { ...s, DeliveryMethod: 'External', DeliveryUrl: `/Videos/${m.Id}/subs/${s.Index}.vtt` } : s) }; }
  show(profile, id) { const s = this.lib.shows[id], eps = this.episodes(profile, id), left = eps.filter(e => !this.marks(profile)[e.dto.Id]?.played).length; return { ...s, UserData: { Played: !left, UnplayedItemCount: left, IsFavorite: false, PlaybackPositionTicks: 0 } }; }
  entries(profile) { return Object.values(this.lib.items).filter(e => e.owners.includes(profile)); }
  episodes(profile, show) { return this.entries(profile).filter(e => e.dto.SeriesId === show).sort((a, b) => (a.dto.ParentIndexNumber || 1e4) - (b.dto.ParentIndexNumber || 1e4) || a.dto.IndexNumber - b.dto.IndexNumber); }
  next(profile, show, only) { const eps = this.episodes(profile, show), m = e => this.marks(profile)[e.dto.Id] || {}, at = eps.findLastIndex(e => m(e).played); const n = eps.slice(at + 1).find(e => !m(e).played) || eps.find(e => !m(e).played) || (only ? eps[0] : null); return n && (only || !m(n).pos) ? n : null; }
  call(profile, method, p, query, body) {
    const q = Object.fromEntries([...query].map(([k, v]) => [k.toLowerCase(), v])), all = this.entries(profile), shows = [...new Set(all.map(e => e.dto.SeriesId).filter(Boolean))].filter(id => this.lib.shows[id]), wrap = a => ({ Items: a, TotalRecordCount: a.length }), one = id => { const e = this.lib.items[id]; if (!e?.owners.includes(profile)) throw new Missing('This title is not on this computer.'); return e; }; let m;
    if (method === 'GET') {
      const last = e => this.marks(profile)[e.dto.Id]?.last || 0;
      if (p === '/UserItems/Resume') return wrap(all.filter(e => this.marks(profile)[e.dto.Id]?.pos).sort((a, b) => last(b) - last(a)).map(e => this.dto(profile, e)));
      if (p === '/Shows/NextUp') return wrap((q.seriesid ? [q.seriesid] : shows).map(id => this.next(profile, id, !!q.seriesid)).filter(Boolean).map(e => this.dto(profile, e)));
      const films = all.filter(e => e.dto.Type === 'Movie'), newest = id => Math.max(...this.episodes(profile, id).map(e => e.added));
      if (p === '/Items/Latest') return /Movie/.test(q.includeitemtypes) ? films.sort((a, b) => b.added - a.added).map(e => this.dto(profile, e)) : shows.sort((a, b) => newest(b) - newest(a)).map(id => this.show(profile, id));
      if (p === '/Genres' || p === '/Items') {
        const types = (q.includeitemtypes || 'Movie,Series').split(','); let a = [...(types.includes('Movie') ? films.map(e => ({ ...this.dto(profile, e), at: e.added })) : []), ...(types.includes('Series') ? shows.map(id => ({ ...this.show(profile, id), at: newest(id) })) : [])];
        if (p === '/Genres') return wrap([...new Set(a.flatMap(i => i.Genres || []))].sort().map(Name => ({ Id: Name, Name })));
        const s = (q.searchterm || '').toLowerCase().trim(); if (s) a = a.filter(i => i.Name.toLowerCase().includes(s)); if (q.genres) a = a.filter(i => i.Genres?.includes(q.genres)); if (q.isplayed === 'false') a = a.filter(i => !i.UserData.Played); if (q.isfavorite === 'true' || q.personids) a = [];
        const val = { DateCreated: i => i.at, PremiereDate: i => i.ProductionYear || 0, CommunityRating: i => i.CommunityRating || 0 }[(q.sortby || '').split(',')[0]], dir = q.sortorder === 'Descending' ? -1 : 1, from = Math.max(0, Number(q.startindex) || 0); a.sort((x, y) => (val ? (val(x) - val(y)) * dir : 0) || sortName(x.Name).localeCompare(sortName(y.Name)) * (val ? 1 : dir));
        return { Items: a.slice(from, from + (Number(q.limit) || 1e5)), TotalRecordCount: a.length };
      }
      if ((m = p.match(/^\/Items\/([0-9a-f]{32})$/))) return shows.includes(m[1]) ? this.show(profile, m[1]) : this.dto(profile, one(m[1]), true);
      if (/^\/Items\/[0-9a-f]{32}\/Similar$/.test(p)) return wrap([]);
      if ((m = p.match(/^\/Shows\/([0-9a-f]{32})\/Seasons$/))) { const eps = this.episodes(profile, m[1]), seen = new Map(); for (const { dto: e } of eps) if (!seen.has(e.SeasonId)) seen.set(e.SeasonId, { Id: e.SeasonId, Name: e.ParentIndexNumber ? `Season ${e.ParentIndexNumber}` : 'Specials', Type: 'Season', IndexNumber: e.ParentIndexNumber, SeriesId: m[1] }); return wrap([...seen.values()]); }
      if ((m = p.match(/^\/Shows\/([0-9a-f]{32})\/Episodes$/))) { let eps = this.episodes(profile, m[1]); if (q.seasonid) eps = eps.filter(e => e.dto.SeasonId === q.seasonid); if (q.startitemid) eps = eps.slice(Math.max(0, eps.findIndex(e => e.dto.Id === q.startitemid))); return wrap(eps.slice(0, Number(q.limit) || 1e5).map(e => this.dto(profile, e))); }
      if ((m = p.match(/^\/MediaSegments\/([0-9a-f]{32})$/))) return wrap(one(m[1]).segments || []);
    }
    if ((m = p.match(/^\/UserPlayedItems\/([0-9a-f]{32})$/)) && (method === 'POST' || method === 'DELETE')) {
      const on = method === 'POST', t = this.now(), list = shows.includes(m[1]) ? this.episodes(profile, m[1]).filter(e => e.dto.ParentIndexNumber) : [one(m[1])]; for (const e of list) { this.marks(profile)[e.dto.Id] = { played: on, pos: 0, last: t }; this.mine.events = this.mine.events.filter(x => !(x.profile === profile && x.item === e.dto.Id && x.played !== undefined)); this.event(profile, e.dto.Id, { played: on, begin: t, end: t }); }
      this.save('mine'); return shows.includes(m[1]) ? this.show(profile, m[1]).UserData : this.data(profile, m[1]);
    }
    if (method === 'POST' && (m = p.match(/^\/Items\/([0-9a-f]{32})\/PlaybackInfo$/))) { const s = this.dto(profile, one(m[1]), true).MediaSources[0]; return { PlaySessionId: crypto.randomUUID(), MediaSources: [{ ...s, SupportsDirectPlay: true, SupportsDirectStream: false }] }; }
    if (method === 'POST' && (m = p.match(/^\/Sessions\/Playing(\/Progress|\/Stopped)?$/))) { this.watch(profile, m[1] || '', body); return null; }
    throw new Missing('This needs your server.');
  }
  // Files that belong to a question, or null.
  async file(profile, p) {
    let m; const owned = id => { if (!this.lib.items[id]?.owners.includes(profile)) throw new Missing('Not found.'); return this.folder(id); };
    if ((m = p.match(/^\/Videos\/([0-9a-f]{32})\/stream(\.\w+)?$/))) return { file: path.join(owned(m[1]), 'video.mp4'), type: 'video/mp4' };
    if ((m = p.match(/^\/Videos\/([0-9a-f]{32})\/subs\/(\d{1,5})\.vtt$/))) return { file: path.join(owned(m[1]), `${m[2]}.vtt`), type: 'text/vtt; charset=utf-8' };
    if ((m = p.match(/^\/Videos\/([0-9a-f]{32})\/Trickplay\/\d+\/(\d{1,4})\.jpg$/))) return { file: path.join(owned(m[1]), `t${m[2]}.jpg`), type: 'image/jpeg' };
    if ((m = p.match(/^\/Items\/([0-9a-f]{32})\/Images\/(Primary|Backdrop|Thumb|Logo)(?:\/0)?$/))) return { file: path.join(this.dir, 'art', `${m[1]}-${m[2]}.webp`), type: 'image/webp' };
    return null;
  }
}

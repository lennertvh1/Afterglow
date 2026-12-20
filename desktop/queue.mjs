// Fetches what was asked for, one at a time: first the server makes the file ready, then it comes here.
// An interrupted download goes on where it stopped, also after a restart.
import { mkdir, open, readFile, rename, rm, stat, statfs, writeFile } from 'node:fs/promises';
import path from 'node:path';

const ID = /^[0-9a-f]{32}$/, HOLD = 500e6;
export class Queue {
  // ask(path, init): a request to the server as the person who is signed in.
  constructor({ shelf, file, ask, changed = () => {}, log = console.error }) { Object.assign(this, { shelf, file, ask, changed, log }); this.list = []; }
  async open() { try { this.list = JSON.parse(await readFile(this.file, 'utf8')).filter(q => ID.test(q.id) && ID.test(q.item)); for (const q of this.list) if (q.state === 'saving') q.state = 'server'; } catch { /* nothing waiting */ } return this; }
  async save() { await writeFile(`${this.file}.new`, JSON.stringify(this.list.map(({ stop, ...q }) => q))); await rename(`${this.file}.new`, this.file); this.changed(); }
  view(profile) { return this.list.filter(q => q.profile === profile).map(({ stop, profile: _, ...q }) => q); }
  async json(p, init) { const r = await this.ask(p, init), b = await r.json().catch(() => null); if (!r.ok) throw Object.assign(new Error(b?.error || 'The server is not responding.'), { status: r.status }); return b; }
  async add(profile, ids, quality) {
    if (!Array.isArray(ids) || !ids.length || ids.length > 100 || !ids.every(i => ID.test(i)) || !['1080', '720'].includes(String(quality))) throw new Error('Choose what to download.');
    const want = ids.filter(i => !this.shelf.lib.items[i]?.owners.includes(profile) && !this.list.some(q => q.profile === profile && q.item === i && q.state !== 'failed')); if (!want.length) throw new Error(ids.length > 1 ? 'These are already on this computer.' : 'This is already on this computer.');
    this.list = this.list.filter(q => !(q.profile === profile && want.includes(q.item))); const r = await this.json('/api/downloads', { method: 'POST', body: JSON.stringify({ ids: want, quality: String(quality) }) });
    want.forEach((item, n) => this.list.push({ id: r.ids[n], item, profile, quality: String(quality), state: 'server', done: 0 })); await this.save(); this.run(profile); return want.length;
  }
  async stop(profile, item) { const q = this.list.find(q => q.profile === profile && q.item === item); if (!q) return; this.list = this.list.filter(x => x !== q); q.stop?.abort(); await this.save(); this.ask(`/api/downloads/${q.id}`, { method: 'DELETE' }).catch(() => {}); if (!this.shelf.lib.items[item]) await rm(this.shelf.folder(item), { recursive: true, force: true }).catch(() => {}); }
  async retry(profile, item) { const q = this.list.find(q => q.profile === profile && q.item === item); if (q) await this.add(profile, [item], q.quality); }

  // Called regularly while there is a connection.
  async run(profile) {
    if (this.busy) return; const mine = () => this.list.filter(q => q.profile === profile && q.state === 'server'); if (!mine().length) return; this.busy = true;
    try {
      for (;;) {
        const known = new Map(); let before; for (let n = 0; n < 12; n++) { const r = await this.json(`/api/downloads${before ? `?before=${before}` : ''}`); for (const d of r.list) known.set(d.id, d); if (!r.more || mine().every(q => known.has(q.id))) break; before = r.list.at(-1).at; }
        let next = null; for (const q of mine()) { const d = known.get(q.id); if (!d || ['failed', 'stopped', 'gone'].includes(d.status)) { Object.assign(q, { state: 'failed', error: d?.status === 'failed' ? 'The server could not make this file.' : 'The server no longer has this file.' }); continue; } Object.assign(q, { title: d.title, show: d.show, season: d.season, episode: d.episode, series: d.series, made: d.status === 'ready' ? 1 : d.done || 0, size: d.size || q.size }); if (d.status === 'ready') next ??= q; }
        if (!next) { await this.save(); break; }
        next.state = 'saving'; await this.save(); try { await this.fetch(next); this.list = this.list.filter(q => q !== next); } catch (e) { if (this.list.includes(next)) { if (e.lost) { next.state = 'server'; throw e; } this.log(`Download ${next.title}: ${e.message}`); Object.assign(next, { state: 'failed', error: e.message }); } } finally { await this.save(); }
      }
    } catch { /* no connection: goes on later */ } finally { this.busy = false; }
  }
  async fetch(q) {
    const dir = this.shelf.folder(q.item), part = path.join(dir, 'video.mp4.part'), lost = () => Object.assign(new Error('The connection was lost.'), { lost: true }); await mkdir(dir, { recursive: true }); q.stop = new AbortController();
    const mark = path.join(dir, 'part.json'), same = await readFile(mark, 'utf8').then(t => t === q.id, () => false); if (!same) { await rm(part, { force: true }); await writeFile(mark, q.id); }
    let have = (await stat(part).catch(() => null))?.size || 0; if (!q.size || have !== q.size) {
      const s = await statfs(dir); if (q.size && s.bavail * s.bsize < q.size - have + HOLD) throw new Error('There is not enough free space on this computer.');
      const r = await this.ask(`/jf/Downloads/${q.id}`, { headers: have ? { range: `bytes=${have}-` } : {}, signal: q.stop.signal }).catch(() => { throw lost(); }); if (!r.ok) { if (r.status === 416) await rm(part, { force: true }); throw r.status === 404 || r.status === 409 ? new Error('The server no longer has this file.') : lost(); }
      if (have && r.status !== 206) have = 0; const total = r.status === 206 ? Number(/\/(\d+)$/.exec(r.headers.get('content-range') || '')?.[1]) : Number(r.headers.get('content-length')); q.size = total || q.size; let seen = 0, fail;
      // Every piece is on disk before the next one is read, so whatever came in counts.
      const f = await open(part, r.status === 206 ? 'a' : 'w'); try { for await (const c of r.body) { await f.write(c); have += c.length; if (Date.now() - seen > 400) { seen = Date.now(); q.done = q.size ? have / q.size : 0; this.changed(); } } } catch (e) { fail = e; } finally { await f.close(); } if (fail) { if (fail.code === 'ENOSPC') throw new Error('There is not enough free space on this computer.'); throw lost(); } if ((await stat(part)).size !== total) throw lost();
    }
    q.done = 1; this.changed(); const item = await this.json(`/jf/Items/${q.item}`).catch(() => { throw lost(); }), show = item.SeriesId ? await this.json(`/jf/Items/${item.SeriesId}`).catch(() => { throw lost(); }) : null, segments = (await this.json(`/jf/MediaSegments/${q.item}`).catch(() => null))?.Items || [];
    // Everything around it: subtitles, the pictures of the timeline and the artwork. What fails is left out.
    const get = async (p, f) => { if (await stat(f).catch(() => null)) return true; const r = await this.ask(p).catch(() => null); if (!r?.ok) return false; await writeFile(`${f}.new`, Buffer.from(await r.arrayBuffer())); await rename(`${f}.new`, f); return true; }, src = item.MediaSources?.[0]; if (!src) throw new Error('This title is no longer on the server.');
    const keep = []; for (const s of src.MediaStreams) if (s.Type !== 'Subtitle') keep.push(s); else if (s.IsTextSubtitleStream && await get(`/jf/Videos/${q.item}/subs/${s.Index}.vtt`, path.join(dir, `${s.Index}.vtt`))) keep.push(s); src.MediaStreams = keep;
    const t = Object.entries(Object.values(item.Trickplay || {})[0] || {})[0]; if (t) for (let n = 0; n < Math.ceil(t[1].ThumbnailCount / (t[1].TileWidth * t[1].TileHeight)); n++) await get(`/jf/Videos/${q.item}/Trickplay/${t[0]}/${n}.jpg`, path.join(dir, `t${n}.jpg`));
    const art = (id, kind, w) => get(`/jf/Items/${id}/Images/${kind}${kind === 'Backdrop' ? '/0' : ''}?maxWidth=${w}`, path.join(this.shelf.dir, 'art', `${id}-${kind}.webp`)); for (const i of [item, show].filter(Boolean)) { if (i.ImageTags?.Primary) await art(i.Id, 'Primary', 600); if (i.BackdropImageTags?.length) await art(i.Id, 'Backdrop', 1920); if (i.ImageTags?.Logo) await art(i.Id, 'Logo', 900); }
    if (!this.list.includes(q)) throw new Error('Stopped'); await rename(part, this.shelf.video(q.item)); await rm(mark, { force: true }); await this.shelf.put(q.profile, { item, show, segments, quality: q.quality, size: q.size });
  }
}

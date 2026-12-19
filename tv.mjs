// Calendar source: TVmaze (free, no key needed, max. 20 requests per 10 s).
import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import path from 'node:path';

const HOUR = 3600e3;

export class JsonFile {
  constructor(file, fallback) { this.file = file; this.data = fallback; this.chain = Promise.resolve(); }
  async load() {
    await mkdir(path.dirname(this.file), { recursive: true });
    try { this.data = JSON.parse(await readFile(this.file, 'utf8')); }
    catch (e) {
      if (e.code === 'ENOENT') return this;
      // Keep a damaged file instead of silently overwriting it.
      await rename(this.file, `${this.file}.broken-${Date.now()}`);
      console.error(`${this.file} was unreadable and has been set aside: ${e.message}`);
    }
    return this;
  }
  save() {
    this.chain = this.chain.catch(() => {}).then(async () => {
      const tmp = `${this.file}.tmp`;
      await writeFile(tmp, JSON.stringify(this.data));
      await rename(tmp, this.file);
    });
    return this.chain;
  }
}

const slimShow = s => ({
  id: s.id, name: s.name, status: s.status, premiered: s.premiered, ended: s.ended,
  channel: s.webChannel?.name || s.network?.name || null,
  image: s.image?.medium || null, imageLarge: s.image?.original || null,
  url: s.url, summary: (s.summary || '').replace(/<[^>]+>/g, '').slice(0, 600),
  tvdb: s.externals?.thetvdb || null, imdb: s.externals?.imdb || null,
});
const slimEpisode = e => ({
  id: e.id, name: e.name, season: e.season, number: e.number, type: e.type,
  airdate: e.airdate || null, airstamp: e.airstamp || null, hasTime: !!e.airtime,
  runtime: e.runtime, image: e.image?.medium || null,
});

export class TvMaze {
  constructor(cacheFile, { base = 'https://api.tvmaze.com', gap = 550, fetchFn = fetch } = {}) {
    this.base = base; this.gap = gap; this.fetchFn = fetchFn;
    this.cache = new JsonFile(cacheFile, { lookup: {}, shows: {} });
    this.urgent = []; this.queue = []; this.inflight = new Map(); this.running = false; this.dirty = false;
  }
  load() { return this.cache.load(); }

  get(url, urgent = false) {
    if (this.inflight.has(url)) return this.inflight.get(url);
    const p = new Promise((resolve, reject) => {
      (urgent ? this.urgent : this.queue).push({ url, resolve, reject, tries: 0 });
      this.pump();
    }).finally(() => this.inflight.delete(url));
    this.inflight.set(url, p);
    return p;
  }
  async pump() {
    if (this.running) return;
    this.running = true;
    let job;
    while ((job = this.urgent.shift() || this.queue.shift())) {
      try {
        const r = await this.fetchFn(this.base + job.url, { signal: AbortSignal.timeout(12000) });
        if (r.status === 404) job.resolve(null);
        else if (r.status === 429 && job.tries++ < 4) { this.queue.unshift(job); await new Promise(r => setTimeout(r, this.gap * 8)); }
        else if (!r.ok) job.reject(new Error(`TVmaze returned status ${r.status}`));
        else job.resolve(await r.json());
      } catch (e) { job.reject(e); }
      await new Promise(r => setTimeout(r, this.gap));
    }
    this.running = false;
    if (this.dirty) { this.dirty = false; this.cache.save().catch(e => console.error('Saving the cache failed:', e.message)); }
  }

  async search(q) {
    const r = await this.get(`/search/shows?q=${encodeURIComponent(q)}`, true);
    return (r || []).map(x => slimShow(x.show));
  }

  // TVmaze id for a library show. undefined = not looked up yet, null = not found.
  lookupKey(ids) {
    const tvdb = ids?.Tvdb, imdb = ids?.Imdb;
    if (/^\d+$/.test(tvdb || '')) return `thetvdb=${tvdb}`;
    if (/^tt\d+$/.test(imdb || '')) return `imdb=${imdb}`;
    return null;
  }
  cachedLookup(key) {
    const c = this.cache.data.lookup[key];
    if (!c) return undefined;
    if (c.id === null && Date.now() - c.at > 72 * HOUR) return undefined;
    return c.id;
  }
  async lookup(key) {
    const s = await this.get(`/lookup/shows?${key}`);
    this.cache.data.lookup[key] = { id: s?.id ?? null, at: Date.now() };
    this.dirty = true;
    return s?.id ?? null;
  }

  isStale(c) { return Date.now() - c.at > (c.show.status === 'Ended' ? 14 * 24 : 8) * HOUR; }
  cachedShow(id) { return this.cache.data.shows[id]; }
  async show(id, urgent = false) {
    const c = this.cachedShow(id);
    if (c && !this.isStale(c)) return c;
    try {
      const s = await this.get(`/shows/${id}?embed=episodes`, urgent);
      if (!s) return c || null;
      const entry = { at: Date.now(), show: slimShow(s), episodes: (s._embedded?.episodes || []).map(slimEpisode) };
      this.cache.data.shows[id] = entry; this.dirty = true;
      return entry;
    } catch (e) { if (c) return c; throw e; }
  }
}

// Merges library shows and followed shows into one calendar.
export function buildCalendar({ maze, library, follows, from, to }) {
  const shows = new Map(); let pending = 0; const unmatched = [];
  for (const s of library) {
    const key = maze.lookupKey(s.ProviderIds);
    if (!key) { unmatched.push(s.Name); continue; }
    const id = maze.cachedLookup(key);
    if (id === undefined) { pending++; maze.lookup(key).then(i => i && maze.show(i)).catch(() => {}); continue; }
    if (id === null) { unmatched.push(s.Name); continue; }
    shows.set(id, { jellyfinId: s.Id, title: s.Name });
  }
  for (const id of follows) if (!shows.has(id)) shows.set(id, { jellyfinId: null, title: null });
  const entries = [], list = [];
  for (const [id, meta] of shows) {
    const c = maze.cachedShow(id);
    if (!c) pending++;
    if (!c || maze.isStale(c)) maze.show(id).catch(() => {});
    if (!c) continue;
    const base = { showId: id, jellyfinId: meta.jellyfinId, title: meta.title || c.show.name, channel: c.show.channel };
    const now = Date.now();
    const next = c.episodes.filter(e => e.airstamp && Date.parse(e.airstamp) > now).sort((a, b) => a.airstamp.localeCompare(b.airstamp))[0] || null;
    list.push({ ...base, image: c.show.image, status: c.show.status, url: c.show.url, followed: follows.includes(id), next });
    for (const e of c.episodes) {
      // The client asks for a day of slack on both sides and sorts by its own time zone.
      if (!e.airdate || e.airdate < from || e.airdate > to) continue;
      entries.push({ ...base, showImage: c.show.image, showImageLarge: c.show.imageLarge, ...e });
    }
  }
  entries.sort((a, b) => (a.airstamp || a.airdate).localeCompare(b.airstamp || b.airdate) || a.title.localeCompare(b.title));
  return { entries, shows: list, pending, unmatched };
}

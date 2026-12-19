// The Movie Database: movies, and artwork without text for shows. Works with a v3 key or a v4 access token.
// The key of the owner goes first, then TMDB_API_KEY, then the one that came with the image (if any).
// A key is never sent to the browser and never written to a log.
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { Refused } from './auth.mjs';

export const keyOk = k => typeof k === 'string' && (/^[0-9a-f]{32}$/i.test(k) || /^eyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,}$/.test(k));
export const pic = (p, size = 'original') => p ? `https://image.tmdb.org/t/p/${size}${p}` : null;

export class Tmdb {
  constructor(db, { env = null, file = null, fetchFn = fetch, base = 'https://api.themoviedb.org/3' } = {}) { let built = null; try { built = readFileSync(file, 'utf8').trim(); } catch { /* none in this image */ } Object.assign(this, { db, env: keyOk(env?.trim()) ? env.trim() : null, built: keyOk(built) ? built : null, fetchFn, base, chain: Promise.resolve() }); }
  get saved() { return this.db.get("SELECT value FROM meta WHERE key='tmdb'")?.value || null; }
  get key() { return this.saved || this.env || this.built; }
  get on() { return !!this.key; }
  // What the owner may see: where the key comes from, not the key itself.
  get state() { const s = this.saved; return { source: s ? 'own' : this.env ? 'environment' : this.built ? 'included' : null, end: s ? s.slice(-4) : null, fallback: !!(this.env || this.built), refused: this.refused === this.key && !!this.key }; }
  async call(key, p, q = {}) {
    const v4 = key.startsWith('eyJ'), u = `${this.base}${p}?${new URLSearchParams({ ...q, ...(v4 ? {} : { api_key: key }) })}`;
    for (let n = 0; ; n++) {
      const r = await this.fetchFn(u, { headers: { accept: 'application/json', ...(v4 ? { authorization: `Bearer ${key}` } : {}) }, redirect: 'error', signal: AbortSignal.timeout(12000) }).catch(() => { throw new Error('TMDB cannot be reached.'); }); // no details: the address holds the key
      if (r.status === 429 && n < 3) { await new Promise(x => setTimeout(x, 1500 * (n + 1))); continue; } if (r.status === 401) throw Object.assign(new Error('TMDB does not accept the key.'), { denied: true }); if (r.status === 404) return null; if (!r.ok) throw new Error(`TMDB returned status ${r.status}.`); return r.json();
    }
  }
  // One request at a time, so a large library stays well below the limit.
  get(p, q) { const run = async () => { const key = this.key; if (!key) throw new Error('No TMDB key.'); try { const r = await this.call(key, p, q); if (this.refused === key) this.refused = null; return r; } catch (e) { if (e.denied) this.refused = key; throw e; } }; return this.chain = this.chain.then(run, run); }
  async save(key) {
    if (key === null || key === '') { this.db.run("DELETE FROM meta WHERE key='tmdb'"); return; } key = String(key).trim(); if (!keyOk(key)) throw new Refused(400, 'That does not look like a TMDB key. Copy the API key (32 characters) or the read access token.');
    try { await this.call(key, '/configuration'); } catch (e) { throw new Refused(e.denied ? 400 : 502, e.denied ? 'TMDB does not accept this key. Is it copied completely?' : e.message); } this.refused = null; this.db.run("INSERT INTO meta VALUES('tmdb',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", key);
  }
  // Artwork without text, and logos that are really transparent and light enough to read on a dark picture.
  async art(kind, id) {
    const r = await this.get(`/${kind}/${id}/images`, { include_image_language: 'en,null' }) || {}, good = (a, b) => (b.vote_average || 0) - (a.vote_average || 0) || (b.vote_count || 0) - (a.vote_count || 0);
    return { backdrops: (r.backdrops || []).filter(x => !x.iso_639_1 && x.width >= 1900).sort(good).slice(0, 30).map(x => pic(x.file_path)), posters: (r.posters || []).sort(good).slice(0, 30).map(x => pic(x.file_path)), logos: (r.logos || []).filter(x => /\.png$/i.test(x.file_path) && x.iso_639_1 === 'en').sort(good).slice(0, 8).map(x => pic(x.file_path, 'w500')) };
  }
  async logo(list) { for (const u of list.slice(0, 5)) if (await this.clear(u)) return u; return null; }
  async clear(url) { this.seen ??= new Map(); if (!this.seen.has(url)) { const r = await this.fetchFn(url, { signal: AbortSignal.timeout(15000) }).catch(() => null); if (!r?.ok) return false; const b = Buffer.from(await r.arrayBuffer()); if (b.length > 5e6) return false; if (this.seen.size > 500) this.seen.clear(); this.seen.set(url, await readable(b)); } return this.seen.get(url); }
  async show(ids, name, year) { for (const [src, id] of [['tvdb_id', ids?.tvdb], ['imdb_id', ids?.imdb]]) if (id) { const r = (await this.get(`/find/${encodeURIComponent(id)}`, { external_source: src }))?.tv_results?.[0]; if (r) return r.id; } const l = (await this.get('/search/tv', { query: name, ...(year ? { first_air_date_year: year } : {}) }))?.results || [], same = s => (s || '').toLowerCase().replace(/[^a-z0-9]/g, ''); return l.find(x => same(x.name) === same(name))?.id || null; }
}

// Transparent around the letters, and the letters not too dark?
export function readable(png) {
  return new Promise(ok => {
    const p = execFile(process.env.FFMPEG || 'ffmpeg', ['-v', 'error', '-i', 'pipe:0', '-frames:v', '1', '-vf', 'scale=120:-2,format=rgba', '-f', 'rawvideo', 'pipe:1'], { encoding: 'buffer', maxBuffer: 8e6, timeout: 15000 }, (e, d) => {
      if (e || d.length < 400) return ok(false); let clear = 0, n = 0, light = 0; for (let i = 0; i < d.length; i += 4) { if (d[i + 3] < 40) clear++; else if (d[i + 3] > 160) { n++; light += .2126 * d[i] + .7152 * d[i + 1] + .0722 * d[i + 2]; } } ok(clear / (d.length / 4) > .12 && n > 40 && light / n > 85);
    }); p.stdin.on('error', () => {}); p.stdin.end(png);
  });
}

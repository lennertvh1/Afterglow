// Activity log: what was watched, changed and who signed in. Recorded by the server from
// the traffic that already passes through it, so it also covers casting.
const MAX = 5000, MAX_DENIED = 500, TICKS = 1e7;

export function browserName(ua = '') {
  const tv = /AfterglowTV\/[\d.]+ \(([\w .+-]{1,40})\)/.exec(ua); if (tv) return tv[1];
  const pc = /AfterglowDesktop\/[\d.]+ \((Windows|Mac|Linux)\)/.exec(ua); if (pc) return `Afterglow on ${pc[1]}`;
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? (/Mobile/.test(ua) ? 'Android phone' : 'Android') : /Windows/.test(ua) ? 'Windows' : /Mac OS X/.test(ua) ? 'Mac' : /CrOS/.test(ua) ? 'Chromebook' : /Linux/.test(ua) ? 'Linux' : '';
  const app = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Firefox\/|FxiOS/.test(ua) ? 'Firefox' : /Chrome\/|CriOS/.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : '';
  return app && os ? `${app} on ${os}` : app || os || 'Unknown device';
}

export class Activity {
  // file: JsonFile with { list: [] }, newest last. lookup(user, itemId) returns a Jellyfin item.
  constructor(file, lookup, now = Date.now) { this.file = file; this.lookup = lookup; this.now = now; this.live = new Map(); this.items = new Map(); this.seq = Math.max(0, ...this.list.map(e => e.id || 0)); }
  get list() { return this.file.data.list ??= []; }
  save(soon = 4000) { this.timer ??= setTimeout(() => { this.timer = null; this.file.save().catch(e => console.error('Saving the activity log failed:', e.message)); }, soon); this.timer.unref?.(); }
  flush() { clearTimeout(this.timer); this.timer = null; return this.file.save(); }
  add(user, kind, o) {
    const e = { id: ++this.seq, at: this.now(), kind, userId: user?.id || null, user: user?.name || null, ...o };
    // Someone who keeps guessing passwords must not push everything else out of the log.
    if (kind === 'denied' && this.list.filter(x => x.kind === 'denied').length >= MAX_DENIED) this.list.splice(this.list.findIndex(x => x.kind === 'denied'), 1);
    this.list.push(e); if (this.list.length > MAX) this.list.splice(0, this.list.length - MAX); this.save(); return e;
  }
  async item(user, id) {
    const hit = this.items.get(id); if (hit) return hit;
    const i = await this.lookup(user, id); if (!i) return null;
    const o = { itemId: i.Id, type: i.Type, title: i.Name, ...(i.Type === 'Episode' ? { seriesId: i.SeriesId, series: i.SeriesName, season: i.ParentIndexNumber, episode: i.IndexNumber } : {}), dur: i.RunTimeTicks ? Math.round(i.RunTimeTicks / TICKS) : 0 };
    if (this.items.size > 400) this.items.clear(); this.items.set(id, o); return o;
  }

  // kind: '' (start), '/Progress' or '/Stopped', as Jellyfin names them.
  async playback(user, kind, body, device) {
    if (!body?.ItemId) return;
    const key = `${user.id}:${device}:${body.ItemId}`, pos = Math.max(0, Math.round((body.PositionTicks || 0) / TICKS)), t = this.now();
    let s = this.live.get(key);
    if (!s) {
      if (kind === '/Stopped') return;
      s = { at: t, last: t, paused: !!body.IsPaused, playing: true }; this.live.set(key, s);
      let info; try { info = await this.item(user, body.ItemId); } catch { /* handled below */ }
      if (!info) { this.live.delete(key); return; }
      // Changing quality or language restarts the stream; that is still the same sitting.
      const before = this.list.findLast(e => e.kind === 'play' && e.userId === user.id && e.itemId === info.itemId && e.device === device);
      s.entry = before && t - before.end < 5 * 60e3 ? before : { kind: 'play', at: s.at, end: t, userId: user.id, user: user.name, ...info, device, from: pos, to: pos, watched: 0 };
    }
    if (!s.entry) { if (kind === '/Stopped') this.live.delete(key); return; }
    if (!s.paused) s.entry.watched += Math.min(20, Math.max(0, (t - s.last) / 1000));
    s.last = t; s.paused = !!body.IsPaused; s.entry.to = pos; s.entry.end = t; s.entry.method = body.PlayMethod || s.entry.method;
    if (!s.entry.id && s.entry.watched >= 15) { s.entry.id = ++this.seq; this.list.push(s.entry); if (this.list.length > MAX) this.list.splice(0, this.list.length - MAX); }
    if (s.entry.id) this.save(kind === '/Stopped' ? 1000 : 30000);
    if (kind === '/Stopped') this.live.delete(key);
  }
  // Watched without a connection, reported afterwards.
  async offline(user, itemId, o) { const i = await this.item(user, itemId).catch(() => null); if (i) this.add(user, 'play', { ...i, ...o, offline: true }); }
  // Marking a season sends one request per episode; show that as one line.
  async mark(user, kind, on, itemId) {
    const i = await this.item(user, itemId).catch(() => null); if (!i) return;
    const last = this.list.at(-1), group = i.seriesId || i.itemId;
    if (last?.kind === kind && last.on === on && last.userId === user.id && (last.seriesId || last.itemId) === group && i.seriesId && this.now() - last.at < 15000) { if (last.itemId !== itemId) { last.count = (last.count || 1) + 1; last.at = this.now(); this.save(); } return; }
    this.add(user, kind, { on, ...i });
  }

  now_() { const t = this.now(); for (const [k, s] of this.live) if (t - s.last > 90e3) this.live.delete(k); return [...this.live.values()].filter(s => s.entry).map(s => ({ ...s.entry, paused: s.paused, live: true })); }
  view({ userId, kinds, before, limit = 60 }) {
    const mine = e => (!userId || e.userId === userId), live = this.now_().filter(mine), playing = new Set(this.live.size ? [...this.live.values()].map(s => s.entry) : []);
    const all = this.list.filter(e => mine(e) && (!kinds || kinds.includes(e.kind)) && !playing.has(e)).sort((a, b) => b.at - a.at || b.id - a.id), rest = before ? all.filter(e => e.at < before) : all;
    const week = this.list.filter(e => mine(e) && e.kind === 'play' && this.now() - e.at < 7 * 864e5), seen = type => new Set(week.filter(e => e.type === type && (e.dur ? e.to / e.dur > .85 : false)).map(e => e.itemId)).size;
    return { live, entries: rest.slice(0, limit), more: rest.length > limit, week: { seconds: Math.round(week.reduce((n, e) => n + e.watched, 0)), episodes: seen('Episode'), movies: seen('Movie') } };
  }
  clear(userId) { this.file.data.list = userId ? this.list.filter(e => e.userId !== userId) : []; return this.flush(); }
}

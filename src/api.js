const read = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const write = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } };
const rnd = () => [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join('');

export const deviceId = (() => { let d = read('afterglow.device'); if (!d) write('afterglow.device', d = rnd()); return d; })();
export const prefs = { get: (k, d) => read(`afterglow.${k}`, d), set: (k, v) => write(`afterglow.${k}`, v) };

let accounts = read('afterglow.accounts', []);
let current = accounts.find(a => a.id === read('afterglow.current')) || null;
const listeners = new Set();
const emit = () => listeners.forEach(f => f());
export const session = {
  get user() { return current; },
  get accounts() { return accounts; },
  subscribe(f) { listeners.add(f); return () => listeners.delete(f); },
  use(id) { current = accounts.find(a => a.id === id) || null; write('afterglow.current', current?.id ?? null); cache.clear(); emit(); },
  add(a) { accounts = [...accounts.filter(x => x.id !== a.id), a]; write('afterglow.accounts', accounts); this.use(a.id); },
  drop(id) { accounts = accounts.filter(a => a.id !== id); write('afterglow.accounts', accounts); if (current?.id === id) this.use(null); else emit(); },
};

// Without Jellyfin the session is a cookie that scripts cannot read; this only knows who is signed in.
export const own = { state: null, set(s) { const was = current?.id, p = s.profile; this.state = s; current = p ? { id: p.id, name: p.name, hue: p.hue, token: '', admin: s.account.role === 'owner' } : null; if (was !== current?.id) cache.clear(); emit(); } };
export async function boot() { const r = await fetch('/api/auth'); if (!r.ok) throw new Error('The server is not responding.'); const s = await r.json(); if (s.mode === 'own') own.set(s); }
export async function auth(p, method = 'GET', body) { const r = await request(`/api/auth${p}`, { method, body }); if (r?.mode) own.set(r); return r; }

const header = token => `MediaBrowser Client="Afterglow", Device="Browser", DeviceId="${deviceId}", Version="1.0.0"${token ? `, Token="${token}"` : ''}`;
const qs = o => { const p = new URLSearchParams(); for (const [k, v] of Object.entries(o || {})) if (v !== undefined && v !== null && v !== '') p.set(k, v); const s = p.toString(); return s ? `?${s}` : ''; };

async function request(url, { method = 'GET', body, token = current?.token, app, keepalive } = {}) {
  let r;
  try {
    r = await fetch(url, {
      method, keepalive,
      headers: { ...(own.state ? {} : app ? { 'x-afterglow-token': token } : { authorization: header(token) }), ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch { throw new Error('The server is not responding. Check your connection.'); }
  if (own.state && (r.status === 401 || r.status === 409) && !url.startsWith('/api/auth')) { const s = await fetch('/api/auth').then(x => x.json()).catch(() => null); if (s && !s.profile) { own.set(s); throw new Error(s.account ? 'Choose a profile.' : 'Your session has expired. Sign in again.'); } }
  if (r.status === 401 && token && token === current?.token) { session.drop(current.id); throw new Error('Your session has expired. Sign in again.'); }
  if (!r.ok) {
    const x = await r.json().catch(() => null);
    throw Object.assign(new Error(x?.error || `The server returned an error (${r.status}).`), { status: r.status, pin: x?.pin, confirm: x?.confirm, wait: x?.wait });
  }
  if (r.status === 204) return null;
  const t = await r.text();
  return t ? JSON.parse(t) : null;
}
export const jf = (p, query, opts) => request(`/jf${p}${qs(query)}`, opts);
export const server = (p, query, opts) => request(`/api${p}${qs(query)}`, { ...opts, app: true });

// Small in-memory cache: going back is instant, then refreshed.
const cache = new Map();
export const peek = k => cache.get(k);
export const put = (k, v) => { if (cache.size > 120) cache.delete(cache.keys().next().value); cache.set(k, v); };
export const forget = () => cache.clear();

export async function login(Username, Pw) {
  let r;
  try { r = await request('/jf/Users/AuthenticateByName', { method: 'POST', body: { Username, Pw }, token: null }); }
  catch (e) { throw e.status === 401 || e.status === 400 ? new Error('Incorrect name or password.') : e; }
  session.add({ id: r.User.Id, name: r.User.Name, token: r.AccessToken, tag: r.User.PrimaryImageTag || null });
}
export async function logout() {
  const u = current; if (!u) return;
  await jf('/Sessions/Logout', null, { method: 'POST', token: u.token }).catch(() => {});
  session.drop(u.id);
}

const uid = () => current?.id;
const F = 'Overview,Genres,PrimaryImageAspectRatio';
export const api = {
  resume: () => jf('/UserItems/Resume', { userId: uid(), limit: 16, mediaTypes: 'Video', fields: F }).then(r => r.Items),
  nextUp: seriesId => jf('/Shows/NextUp', { userId: uid(), limit: 16, seriesId, fields: F, enableResumable: seriesId ? true : false }).then(r => r.Items),
  latest: includeItemTypes => jf('/Items/Latest', { userId: uid(), limit: 20, includeItemTypes, fields: F }),
  item: id => jf(`/Items/${id}`, { userId: uid() }),
  items: q => jf('/Items', { userId: uid(), recursive: true, fields: 'PrimaryImageAspectRatio', ...q }),
  seasons: id => jf(`/Shows/${id}/Seasons`, { userId: uid(), isMissing: false }).then(r => r.Items),
  episodes: (id, seasonId) => jf(`/Shows/${id}/Episodes`, { userId: uid(), seasonId, isMissing: false, fields: 'Overview' }).then(r => r.Items),
  allEpisodes: id => jf(`/Shows/${id}/Episodes`, { userId: uid(), isMissing: false, enableImages: false }).then(r => r.Items),
  after: ep => jf(`/Shows/${ep.SeriesId}/Episodes`, { userId: uid(), startItemId: ep.Id, limit: 2, isMissing: false }).then(r => r.Items[1] || null),
  similar: id => jf(`/Items/${id}/Similar`, { userId: uid(), limit: 14 }).then(r => r.Items),
  genres: t => jf('/Genres', { userId: uid(), includeItemTypes: t }).then(r => r.Items),
  favorite: (id, on) => jf(`/UserFavoriteItems/${id}`, { userId: uid() }, { method: on ? 'POST' : 'DELETE' }),
  played: (id, on) => jf(`/UserPlayedItems/${id}`, { userId: uid() }, { method: on ? 'POST' : 'DELETE' }),
  playback: (id, body) => jf(`/Items/${id}/PlaybackInfo`, null, { method: 'POST', body: { UserId: uid(), ...body } }),
  segments: id => jf(`/MediaSegments/${id}`).then(r => r.Items).catch(() => []),
  report: (kind, body, keepalive) => jf(`/Sessions/Playing${kind}`, null, { method: 'POST', body, keepalive }).catch(() => {}),
  calendar: (from, to) => server('/calendar', { from, to }),
  activity: q => server('/activity', q),
  clearActivity: all => server('/activity', all ? { all: 1 } : null, { method: 'DELETE' }),
  serverLog: startIndex => jf('/System/ActivityLog/Entries', { startIndex, limit: 60 }),
  tvSearch: q => server('/tv/search', { q }),
  downloads: (o = {}) => request(`/api/downloads?${new URLSearchParams(o)}`),
  downloadOptions: ids => request('/api/downloads/options', { method: 'POST', body: { ids } }),
  download: (ids, quality) => request('/api/downloads', { method: 'POST', body: { ids, quality } }),
  dropDownload: id => request(`/api/downloads/${id}`, { method: 'DELETE' }),
  clearDownloads: () => request('/api/downloads', { method: 'DELETE' }),
  artwork: id => request(`/api/auth/artwork/${id}`),
  setArtwork: (id, kind, url) => request(`/api/auth/artwork/${id}`, { method: 'PUT', body: { kind, url } }),
  matches: (id, q) => request(`/api/auth/match/${id}?${new URLSearchParams({ q })}`),
  rematch: (id, key) => request(`/api/auth/match/${id}`, { method: 'PUT', body: { key } }),
  news: since => request(`/api/news${since ? `?since=${since}` : ''}`),
  pushAdd: s => request('/api/news/push', { method: 'POST', body: s }),
  pushDrop: endpoint => request('/api/news/push', { method: 'DELETE', body: { endpoint } }),
  pushTest: () => request('/api/news/test', { method: 'POST', body: {} }),
  follow: (id, on) => server(`/follows/${id}`, null, { method: on ? 'PUT' : 'DELETE' }),
};

const img = (id, type, tag, w) => `/jf/Items/${id}/Images/${type}?tag=${tag}&maxWidth=${w}&quality=88`;
export const poster = (i, w = 360) => {
  if (i.Type === 'Episode' && i.SeriesPrimaryImageTag) return img(i.SeriesId, 'Primary', i.SeriesPrimaryImageTag, w);
  return i.ImageTags?.Primary ? img(i.Id, 'Primary', i.ImageTags.Primary, w) : null;
};
export const backdrop = (i, w = 1920) => {
  if (i.BackdropImageTags?.length) return img(i.Id, 'Backdrop/0', i.BackdropImageTags[0], w);
  if (i.ParentBackdropImageTags?.length) return img(i.ParentBackdropItemId, 'Backdrop/0', i.ParentBackdropImageTags[0], w);
  return null;
};
export const still = (i, w = 560) => {
  if (i.Type === 'Episode') return i.ImageTags?.Primary ? img(i.Id, 'Primary', i.ImageTags.Primary, w) : backdrop(i, w);
  return i.ImageTags?.Thumb ? img(i.Id, 'Thumb', i.ImageTags.Thumb, w) : backdrop(i, w);
};
export const logo = i => i.ImageTags?.Logo ? img(i.Id, 'Logo', i.ImageTags.Logo, 900) : i.ParentLogoImageTag ? img(i.ParentLogoItemId, 'Logo', i.ParentLogoImageTag, 900) : null;
export const face = (p, w = 200) => p.PrimaryImageTag ? img(p.Id, 'Primary', p.PrimaryImageTag, w) : null;
export const avatar = u => u.tag ? `/jf/UserImage?userId=${u.id}&tag=${u.tag}` : null;

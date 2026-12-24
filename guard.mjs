// What stands between the internet and Jellyfin: which requests may pass, how long a sign-in
// lasts, and which address someone really comes from.
import crypto from 'node:crypto';

export const SESSION_DAYS = 30; // without use
const LIMIT = SESSION_DAYS * 864e5, HOUR = 36e5;

// Only what the app itself needs. Everything else of Jellyfin, such as managing users, resetting
// passwords or uploading files, is not reachable through Afterglow.
const ID = '[a-z0-9-]{1,64}', NAME = '[\\w-]{1,64}', rule = (...l) => new RegExp(`^/(?:${l.join('|')})$`, 'i');
const READ = rule(
  'Items', `Items/${ID}`, `Items/${ID}/Similar`, `Items/${ID}/Images/[a-z]+(?:/\\d+)?`, 'UserItems/Resume', 'UserImage', 'Genres',
  'Shows/NextUp', `Shows/${ID}/(?:Seasons|Episodes)`, `MediaSegments/${ID}`, 'System/ActivityLog/Entries',
  `Videos/${ID}/stream(?:\\.\\w+)?`, `Videos/${ID}/(?:master|main|live)\\.m3u8`, `Videos/${ID}/hls1?/${NAME}/${NAME}\\.\\w+`,
  `Videos/${ID}/Trickplay/\\d+/\\d+\\.jpg`, `Videos/${ID}/${ID}/Subtitles/\\d+/(?:\\d+/)?Stream\\.\\w+`, `Videos/${ID}/${ID}/Subtitles/\\d+/subtitles\\.m3u8`,
);
const SEND = rule('Users/AuthenticateByName', 'Sessions/Logout', 'Sessions/Playing(?:/Progress|/Stopped)?', `Items/${ID}/PlaybackInfo`, `User(?:Favorite|Played)Items/${ID}`);
const DROP = rule(`User(?:Favorite|Played)Items/${ID}`);
export const allowed = (method, p) => ({ GET: READ, HEAD: READ, OPTIONS: READ, POST: SEND, DELETE: DROP })[method]?.test(p) || false;

// The token of a request, wherever it is. undefined: none. null: written in a way the app never does, so refused.
export function tokenOf(req, url) {
  const found = [], auth = req.headers.authorization;
  for (const h of ['x-emby-token', 'x-mediabrowser-token', 'x-emby-authorization']) if (req.headers[h] !== undefined) return null;
  if (auth !== undefined) { const n = auth.match(/token\s*=/gi)?.length || 0, m = /(?:^MediaBrowser |, )Token="([A-Za-z0-9]{16,128})"$/.exec(auth); if (n > 1 || (n && !m)) return null; if (m) found.push(m[1]); }
  for (const [k, v] of url.searchParams) if (/^api_?key$/i.test(k)) { if (!/^[A-Za-z0-9]{16,128}$/.test(v)) return null; found.push(v); }
  return new Set(found).size > 1 ? null : found[0];
}

// Jellyfin never ends a session by itself, so Afterglow remembers when each one was last used.
// Only a hash is kept. 0 means: signed out, but Jellyfin has not confirmed that yet.
export class Visits {
  constructor(file, now = Date.now) { Object.assign(this, { file, now }); }
  key(token) { return crypto.createHash('sha256').update(token).digest('hex'); }
  save() { this.file.save().catch(e => console.error('Saving the sessions failed:', e.message)); }
  last(token) { const k = this.key(token); return Object.hasOwn(this.file.data, k) ? this.file.data[k] : undefined; }
  known(token) { return this.last(token) !== undefined; }
  expired(token) { const l = this.last(token); return l !== undefined && this.now() - l > LIMIT; }
  touch(token) { const l = this.last(token), t = this.now(); if (l === 0 || (l && t - l < HOUR)) return; this.file.data[this.key(token)] = t; this.save(); }
  block(token) { this.file.data[this.key(token)] = 0; this.save(); }
  forget(token) { delete this.file.data[this.key(token)]; this.save(); }
}

// TRUST_PROXY: 1, or the addresses of the reverse proxies that may say who is visiting.
export const proxies = v => v === '1' || v === true ? true : String(v || '').split(',').map(s => s.trim()).filter(Boolean);
export function visitor(req, trusted) {
  const peer = (req.socket.remoteAddress || '').replace(/^::ffff:/, ''), fwd = trusted === true || trusted.includes(peer) ? req.headers['x-forwarded-for']?.split(',').at(-1).trim() || null : null;
  return { ip: fwd || peer, fwd };
}

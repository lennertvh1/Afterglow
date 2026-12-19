// Google Cast, spoken by the server itself. The browser is only a remote control,
// so casting works from any device and keeps going when that device is put away.
import tls from 'node:tls';
import dgram from 'node:dgram';
import os from 'node:os';

// ---------- Finding devices (mDNS) ----------
const QUESTION = (() => { const n = Buffer.concat([...['_googlecast', '_tcp', 'local'].map(p => Buffer.concat([Buffer.from([p.length]), Buffer.from(p)])), Buffer.from([0, 0, 12, 0x80, 1])]); return Buffer.concat([Buffer.from([0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0]), n]); })();
function readName(b, o) {
  const parts = []; let end = null, hops = 0;
  while (o < b.length && b[o]) {
    if ((b[o] & 0xc0) === 0xc0) { end ??= o + 2; o = b.readUInt16BE(o) & 0x3fff; if (++hops > 20) throw new Error('loop'); continue; }
    parts.push(b.toString('utf8', o + 1, o + 1 + b[o])); o += b[o] + 1;
  }
  return [parts.join('.'), end ?? o + 1];
}
export function parseMdns(b) {
  const out = { srv: {}, txt: {}, a: {} }; let o = 12;
  for (let q = b.readUInt16BE(4); q > 0; q--) o = readName(b, o)[1] + 4;
  for (let n = b.readUInt16BE(6) + b.readUInt16BE(8) + b.readUInt16BE(10); n > 0 && o < b.length; n--) {
    const [name, p] = readName(b, o), type = b.readUInt16BE(p), len = b.readUInt16BE(p + 8), d = p + 10; o = d + len;
    if (type === 33) out.srv[name] = { port: b.readUInt16BE(d + 4), target: readName(b, d + 6)[0] };
    else if (type === 1) out.a[name] = [...b.subarray(d, d + 4)].join('.');
    else if (type === 16) { const t = {}; for (let i = d; i < d + len; i += b[i] + 1) { const [k, ...v] = b.toString('utf8', i + 1, i + 1 + b[i]).split('='); if (k) t[k] = v.join('='); } out.txt[name] = t; }
  }
  return out;
}
const fixed = (process.env.CAST_DEVICES || '').split(',').map(s => /^\s*([^=]+)=([\w.-]+)(?::(\d+))?\s*$/.exec(s)).filter(Boolean).map(m => ({ id: `fixed-${m[2]}-${m[3] || 8009}`, name: m[1].trim(), model: 'Chromecast', host: m[2], port: Number(m[3] || 8009) }));
const known = new Map(fixed.map(d => [d.id, d])); let scanning = null, scanned = 0;
export const device = id => known.get(id);
export function discover() {
  if (Date.now() - scanned < 15000) return Promise.resolve([...known.values()]);
  return scanning ??= new Promise(done => {
    const socks = [];
    for (const [name, list] of Object.entries(os.networkInterfaces())) for (const i of list) {
      if (i.family !== 'IPv4' || i.internal || /^(docker|br-|veth|virbr|vnet)/.test(name)) continue;
      const s = dgram.createSocket({ type: 'udp4', reuseAddr: true }); socks.push(s);
      s.on('error', () => {});
      s.on('message', (b, from) => {
        try {
          const r = parseMdns(b);
          for (const [n, t] of Object.entries(r.txt)) {
            if (!n.includes('_googlecast') || !t.id || !(Number(t.ca) & 1)) continue; // bit 1: can show video
            const srv = r.srv[n]; known.set(t.id, { id: t.id, name: t.fn || 'Chromecast', model: t.md || 'Chromecast', host: r.a[srv?.target] || from.address, port: srv?.port || 8009, seen: Date.now() });
          }
        } catch { /* not a usable answer */ }
      });
      s.bind(0, i.address, () => { try { s.setMulticastInterface(i.address); s.setMulticastTTL(4); } catch { return; } for (const ms of [0, 400, 1000]) setTimeout(() => { try { s.send(QUESTION, 5353, '224.0.0.251', () => {}); } catch { /* closed */ } }, ms); });
    }
    setTimeout(() => {
      for (const s of socks) try { s.close(); } catch { /* already closed */ }
      for (const [id, d] of known) if (d.seen && Date.now() - d.seen > 10 * 60e3) known.delete(id);
      scanned = Date.now(); scanning = null; done([...known.values()]);
    }, 1800);
  });
}

// ---------- Cast channel: length-prefixed protobuf over TLS ----------
const varint = n => { const o = []; do { o.push((n & 0x7f) | (n > 127 ? 0x80 : 0)); n >>>= 7; } while (n); return Buffer.from(o); };
export function encode({ src, dst, ns, data }) {
  const str = (f, s) => { const b = Buffer.from(s); return Buffer.concat([Buffer.from([f << 3 | 2]), varint(b.length), b]); };
  const body = Buffer.concat([Buffer.from([0x08, 0]), str(2, src), str(3, dst), str(4, ns), Buffer.from([0x28, 0]), str(6, data)]), head = Buffer.alloc(4);
  head.writeUInt32BE(body.length); return Buffer.concat([head, body]);
}
export function decode(b) {
  const m = {}, names = { 2: 'src', 3: 'dst', 4: 'ns', 6: 'data' }; let o = 0;
  const num = () => { let n = 0, s = 0, c; do { c = b[o++]; n += (c & 0x7f) * 2 ** s; s += 7; } while (c & 0x80); return n; };
  while (o < b.length) { const k = num(); if ((k & 7) === 0) num(); else if ((k & 7) === 2) { const l = num(); if (names[k >> 3]) m[names[k >> 3]] = b.toString('utf8', o, o + l); o += l; } else throw new Error('Unexpected data'); }
  return m;
}
const NS = { conn: 'urn:x-cast:com.google.cast.tp.connection', beat: 'urn:x-cast:com.google.cast.tp.heartbeat', recv: 'urn:x-cast:com.google.cast.receiver', media: 'urn:x-cast:com.google.cast.media' };

export class Channel {
  constructor(dev, on) { this.dev = dev; this.on = on; this.id = 0; this.wait = new Map(); this.last = Date.now(); }
  open() {
    return new Promise((ok, no) => {
      // Cast devices use their own certificate, so it cannot be verified against a public authority.
      const s = this.sock = tls.connect({ host: this.dev.host, port: this.dev.port, rejectUnauthorized: false });
      const t = setTimeout(() => s.destroy(new Error('timeout')), 6000); let buf = Buffer.alloc(0);
      s.once('secureConnect', () => { clearTimeout(t); this.local = s.localAddress; s.setKeepAlive(true); this.send(NS.conn, { type: 'CONNECT' }); this.timer = setInterval(() => { if (Date.now() - this.last > 20000) return s.destroy(); this.send(NS.beat, { type: 'PING' }); }, 5000); ok(this); });
      s.on('data', d => { this.last = Date.now(); buf = Buffer.concat([buf, d]); while (buf.length >= 4) { const n = buf.readUInt32BE(0); if (n > 1 << 20) return s.destroy(); if (buf.length < 4 + n) break; const m = buf.subarray(4, 4 + n); buf = buf.subarray(4 + n); try { this.take(decode(m)); } catch { /* binary or unknown message */ } } });
      s.on('error', () => {});
      s.on('close', () => { clearTimeout(t); clearInterval(this.timer); for (const w of this.wait.values()) w.no(new Error('The TV disconnected.')); this.wait.clear(); no(new Error(`${this.dev.name} cannot be reached.`)); this.on.close?.(); });
    });
  }
  take({ src, ns, data }) {
    const m = JSON.parse(data);
    if (ns === NS.beat) { if (m.type === 'PING') this.send(NS.beat, { type: 'PONG' }, src); return; }
    if (ns === NS.conn) { if (m.type === 'CLOSE' && src === this.app) this.on.appClosed?.(); return; }
    const w = this.wait.get(m.requestId); if (w) { this.wait.delete(m.requestId); clearTimeout(w.t); w.ok(m); }
    if (ns === NS.media && m.type === 'MEDIA_STATUS') this.on.media?.(m.status?.[0]);
    if (ns === NS.recv && m.type === 'RECEIVER_STATUS') this.on.receiver?.(m.status);
  }
  send(ns, o, dst = 'receiver-0') { if (!this.sock.destroyed) this.sock.write(encode({ src: 'sender-afterglow', dst, ns, data: JSON.stringify(o) })); }
  ask(ns, o, dst, ms = 10000) { const requestId = ++this.id; return new Promise((ok, no) => { if (this.sock.destroyed) return no(new Error('The TV disconnected.')); const t = setTimeout(() => { this.wait.delete(requestId); no(new Error('The TV did not answer.')); }, ms); this.wait.set(requestId, { ok, no, t }); this.send(ns, { ...o, requestId }, dst); }); }
  async launch() {
    const r = await this.ask(NS.recv, { type: 'LAUNCH', appId: 'CC1AD845' }, undefined, 25000), a = r.status?.applications?.find(x => x.appId === 'CC1AD845');
    if (!a) throw new Error(`${this.dev.name} could not start the player.`);
    this.app = a.transportId; this.session = a.sessionId; this.send(NS.conn, { type: 'CONNECT' }, this.app); return r.status;
  }
  media(o, ms) { return this.ask(NS.media, o, this.app, ms); }
  receiver(o) { return this.ask(NS.recv, o); }
  end() { clearInterval(this.timer); this.sock?.destroy(); }
}

// ---------- What the TV can play ----------
export function castProfile(model, safe) {
  const strong = !safe && /shield|ultra|4k|google tv|streamer/i.test(model), v = strong ? 'h264,hevc' : 'h264';
  const le = (Property, Value) => ({ Condition: 'LessThanEqual', Property, Value: String(Value), IsRequired: false });
  return { strong, profile: {
    Name: 'Afterglow Cast', MaxStreamingBitrate: strong ? 80e6 : 12e6, MaxStaticBitrate: strong ? 80e6 : 12e6,
    DirectPlayProfiles: safe ? [] : [{ Type: 'Video', Container: 'mp4,m4v', VideoCodec: v, AudioCodec: 'aac,mp3' }],
    TranscodingProfiles: [{ Type: 'Video', Context: 'Streaming', Protocol: 'hls', Container: strong ? 'mp4' : 'ts', VideoCodec: v, AudioCodec: 'aac', MaxAudioChannels: '2', MinSegments: 2, BreakOnNonKeyFrames: false }],
    ContainerProfiles: [],
    CodecProfiles: [
      { Type: 'Video', Codec: 'h264', Conditions: [le('VideoBitDepth', 8), le('VideoLevel', strong ? 52 : 41), le('Width', strong ? 3840 : 1920)] },
      { Type: 'Video', Codec: 'hevc', Conditions: [{ Condition: 'EqualsAny', Property: 'VideoRangeType', Value: 'SDR|HDR10|HDR10Plus|HLG|DOVIWithHDR10|DOVIWithHDR10Plus|DOVIWithHLG|DOVIWithSDR', IsRequired: false }] },
      { Type: 'VideoAudio', Codec: 'aac', Conditions: [le('AudioChannels', 2)] },
    ],
    SubtitleProfiles: [{ Format: 'vtt', Method: 'External' }],
  } };
}

// ---------- One show on one TV ----------
const TICKS = 1e7, sessions = new Map();
export const sessionFor = userId => [...sessions.values()].find(s => s.user.id === userId);
export class Session {
  // io: { call(token, path, opts), directUrl(item, source, play, token), autoplay(userId), port }
  constructor(dev, user, io) { Object.assign(this, { dev, user, io, pos: 0, at: Date.now(), state: 'LOADING', volume: null, muted: false, error: null, tries: 0 }); }
  static async start(dev, user, io, want) {
    for (const s of sessions.values()) if (s.dev.id === dev.id && s.user.id !== user.id || s.user.id === user.id && s.dev.id !== dev.id) await s.stop();
    let s = sessions.get(dev.id);
    if (!s) { s = new Session(dev, user, io); sessions.set(dev.id, s); try { await s.connect(); } catch (e) { sessions.delete(dev.id); s.chan?.end(); throw e; } }
    s.user = user; await s.load(want); return s;
  }
  async connect() {
    this.chan = new Channel(this.dev, { media: m => this.onMedia(m), receiver: r => this.onReceiver(r), close: () => this.gone(), appClosed: () => this.gone() });
    await this.chan.open(); this.onReceiver(await this.chan.launch());
    this.timer = setInterval(() => { if (this.item && this.state !== 'IDLE') { this.chan.media({ type: 'GET_STATUS' }).catch(() => {}); this.report('/Progress'); } }, 10000);
  }
  get now() { return Math.min(this.dur || 1e9, this.pos + (this.state === 'PLAYING' ? (Date.now() - this.at) / 1000 : 0)); }
  async load({ itemId, at = 0, audio, sub, safe = false }) {
    const turn = this.turn = (this.turn || 0) + 1; await this.report('/Stopped'); this.item = null; this.state = 'LOADING'; this.error = null; this.ended = false; if (!safe) this.tries = 0;
    const { id, token } = this.user, item = await this.io.call(token, `/Items/${itemId}?userId=${id}`), { profile, strong } = castProfile(this.dev.model, safe);
    const play = await this.io.call(token, `/Items/${itemId}/PlaybackInfo`, { method: 'POST', body: { UserId: id, DeviceProfile: profile, MaxStreamingBitrate: profile.MaxStreamingBitrate, AudioStreamIndex: audio ?? undefined, SubtitleStreamIndex: sub ?? undefined, EnableDirectPlay: !safe, EnableDirectStream: true, EnableTranscoding: true, AllowVideoStreamCopy: !safe, AllowAudioStreamCopy: !safe, AutoOpenLiveStream: true } });
    const src = play.MediaSources?.[0]; if (!src || play.ErrorCode) throw new Error(play.ErrorCode === 'NeedsConversion' ? 'This file has to be converted for the TV, which this version cannot do yet.' : 'This file cannot be played on the TV.');
    if (turn !== this.turn) return;
    const direct = src.SupportsDirectPlay && !src.TranscodingUrl, base = `http://${this.chan.local.replace(/^::ffff:/, '')}:${this.io.port}`, subIndex = sub ?? src.DefaultSubtitleStreamIndex ?? -1;
    const st = src.MediaStreams.find(x => x.Type === 'Subtitle' && x.Index === subIndex && x.DeliveryMethod === 'External' && x.DeliveryUrl), ep = item.Type === 'Episode';
    const art = item.ImageTags?.Primary ? [item.Id, 'Primary'] : ep && item.SeriesId ? [item.SeriesId, 'Primary'] : null;
    Object.assign(this, { item, src, play, sel: { audio: audio ?? src.DefaultAudioStreamIndex, sub: subIndex }, dur: (src.RunTimeTicks || item.RunTimeTicks || 0) / TICKS, pos: at, at: Date.now(), method: direct ? 'DirectPlay' : safe ? 'Transcode' : 'DirectStream', next: null });
    if (ep && item.SeriesId) this.io.call(token, `/Shows/${item.SeriesId}/Episodes?userId=${id}&startItemId=${item.Id}&limit=2&isMissing=false&fields=MediaSources`).then(r => { if (turn === this.turn) this.next = r.Items[1] || null; }).catch(() => {});
    const media = {
      contentId: base + (direct ? this.io.directUrl(item, src, play, token) : `/jf${src.TranscodingUrl}`), contentType: direct ? 'video/mp4' : 'application/x-mpegURL', streamType: 'BUFFERED', duration: this.dur,
      ...(direct ? {} : strong ? { hlsSegmentFormat: 'fmp4', hlsVideoSegmentFormat: 'fmp4' } : { hlsSegmentFormat: 'ts_aac', hlsVideoSegmentFormat: 'mpeg2_ts' }),
      metadata: { metadataType: ep ? 2 : 1, title: item.Name, ...(ep ? { seriesTitle: item.SeriesName, season: item.ParentIndexNumber, episode: item.IndexNumber } : {}), images: art ? [{ url: `${base}/jf/Items/${art[0]}/Images/${art[1]}?maxWidth=780&ApiKey=${token}` }] : [] },
      ...(st ? { tracks: [{ trackId: 1, type: 'TEXT', subtype: 'SUBTITLES', trackContentId: `${base}/jf${st.DeliveryUrl}`, trackContentType: 'text/vtt', language: (st.Language || 'en').slice(0, 2), name: st.DisplayTitle || 'Subtitles' }], textTrackStyle: { backgroundColor: '#00000000', foregroundColor: '#FFFFFFFF', edgeType: 'OUTLINE', edgeColor: '#000000FF', fontScale: 1, fontGenericFamily: 'SANS_SERIF' } } : {}),
    };
    const r = await this.chan.media({ type: 'LOAD', media, autoplay: true, currentTime: at, sessionId: this.chan.session, ...(st ? { activeTrackIds: [1] } : {}) }, 45000);
    if (turn !== this.turn) return;
    if (r.type !== 'MEDIA_STATUS') { if (!safe) return this.load({ itemId, at, audio, sub, safe: true }); this.item = null; this.state = 'IDLE'; throw new Error(this.error = `${this.dev.name} cannot play this file.`); }
    this.report('');
  }
  onMedia(m) {
    if (!m) return; this.mediaId = m.mediaSessionId;
    if (m.playerState === 'IDLE') {
      if (m.idleReason === 'FINISHED' && this.item && this.state !== 'LOADING') return this.finished();
      if (m.idleReason === 'ERROR' && this.item && this.state !== 'LOADING') { const o = { itemId: this.item.Id, at: this.now, audio: this.sel.audio, sub: this.sel.sub, safe: true }; if (this.tries++ < 1) return void this.load(o).catch(e => { this.error = e.message; }); this.error = `${this.dev.name} cannot play this file.`; this.state = 'IDLE'; }
      return;
    }
    if (m.currentTime != null && this.item) { this.pos = m.currentTime; this.at = Date.now(); }
    if (this.item) this.state = m.playerState;
  }
  onReceiver(r) { if (r?.volume) { this.volume = r.volume.level ?? this.volume; this.muted = !!r.volume.muted; } if (r && this.chan?.app && !r.applications?.some(a => a.transportId === this.chan.app)) this.gone(); }
  async finished() {
    this.pos = this.dur; this.state = 'IDLE'; const next = this.next; await this.report('/Stopped'); this.item = null;
    if (next && this.io.autoplay(this.user.id)) { try { await this.load({ itemId: next.Id, at: 0, ...this.io.pick(this.user.id, next, this.sel, this.src) }); } catch (e) { this.error = e.message; } } else this.stop();
  }
  report(kind) {
    if (!this.item || kind === '/Progress' && this.state === 'LOADING') return Promise.resolve();
    const body = { ItemId: this.item.Id, MediaSourceId: this.src.Id, PlaySessionId: this.play.PlaySessionId, PositionTicks: Math.round(this.now * TICKS), IsPaused: this.state === 'PAUSED', IsMuted: this.muted, VolumeLevel: Math.round((this.volume ?? 1) * 100), AudioStreamIndex: this.sel.audio, SubtitleStreamIndex: this.sel.sub, PlayMethod: this.method, CanSeek: true, RepeatMode: 'RepeatNone' };
    this.io.seen?.(this.user, kind, body, this.dev.name);
    return this.io.call(this.user.token, `/Sessions/Playing${kind}`, { method: 'POST', body }).catch(() => {});
  }
  async control(action, value) {
    const m = o => this.chan.media({ ...o, mediaSessionId: this.mediaId });
    if (action === 'pause') await m({ type: 'PAUSE' }); else if (action === 'play') await m({ type: 'PLAY' });
    else if (action === 'seek') { const t = Math.max(0, Math.min(Number(value) || 0, (this.dur || 1e9) - 2)); this.pos = t; this.at = Date.now(); await m({ type: 'SEEK', currentTime: t }); this.report('/Progress'); }
    else if (action === 'volume') await this.chan.receiver({ type: 'SET_VOLUME', volume: { level: this.volume = Math.max(0, Math.min(1, Number(value) || 0)) } });
    else if (action === 'mute') await this.chan.receiver({ type: 'SET_VOLUME', volume: { muted: this.muted = !!value } });
    else if (action === 'next' && this.next) { const n = this.next; await this.load({ itemId: n.Id, at: 0, ...this.io.pick(this.user.id, n, this.sel, this.src) }); }
    else if (action === 'stop') await this.stop();
  }
  async stop() { if (this.closing) return; this.closing = true; await this.report('/Stopped'); this.item = null; try { await this.chan.receiver({ type: 'STOP', sessionId: this.chan.session }); } catch { /* already gone */ } this.gone(true); }
  gone(clean) { if (sessions.get(this.dev.id) === this) sessions.delete(this.dev.id); clearInterval(this.timer); if (!clean) this.report('/Stopped'); this.item = null; this.turn = -1; this.chan?.end(); }
  view() { const i = this.item; return { device: { id: this.dev.id, name: this.dev.name }, state: this.state, error: this.error, pos: this.now, dur: this.dur || 0, volume: this.volume, muted: this.muted, item: i && { Id: i.Id, Name: i.Name, Type: i.Type, SeriesId: i.SeriesId, SeriesName: i.SeriesName, SeriesPrimaryImageTag: i.SeriesPrimaryImageTag, ParentIndexNumber: i.ParentIndexNumber, IndexNumber: i.IndexNumber, ImageTags: i.ImageTags, BackdropImageTags: i.BackdropImageTags, ParentBackdropItemId: i.ParentBackdropItemId, ParentBackdropImageTags: i.ParentBackdropImageTags }, next: this.next && { Id: this.next.Id, Name: this.next.Name } }; }
}
export const stopAll = () => Promise.allSettled([...sessions.values()].map(s => s.report('/Stopped')));

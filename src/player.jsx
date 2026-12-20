import Hls from 'hls.js';
import { useEffect, useRef, useState } from 'preact/hooks';
import { api, backdrop, deviceId, forget, prefs, session } from './api.js';
import { Icon, back, epCode, go, ticks, useRoom } from './lib.jsx';
import { castMenu } from './cast.jsx';
import { isOffline } from './desk.js';
import { Captions, NextCard, SeekBar } from './player-ui.jsx';
import { change, pickStreams, remember, settings, useSettings } from './settings.js';

const probe = document.createElement('video');
const can = t => !!(window.MediaSource?.isTypeSupported?.(t) || window.ManagedMediaSource?.isTypeSupported?.(t) || probe.canPlayType(t));
const nativeHls = !Hls.isSupported() && !!probe.canPlayType('application/vnd.apple.mpegurl');
function profile(max) {
  const v = [['h264', 'avc1.640029'], ['hevc', 'hvc1.1.6.L120.B0'], ['av1', 'av01.0.08M.08'], ['vp9', 'vp09.00.40.08']].filter(([, c]) => can(`video/mp4; codecs="${c}"`)).map(x => x[0]);
  const a = [['aac', 'mp4a.40.2'], ['mp3', 'mp4a.69'], ['ac3', 'ac-3'], ['eac3', 'ec-3'], ['flac', 'flac'], ['opus', 'opus']].filter(([, c]) => can(`audio/mp4; codecs="${c}"`)).map(x => x[0]);
  if (!v.length) v.push('h264'); if (!a.includes('aac')) a.unshift('aac');
  const webm = can('video/webm; codecs="vp9"');
  return {
    Name: 'Afterglow', MaxStreamingBitrate: max, MaxStaticBitrate: max,
    DirectPlayProfiles: [{ Type: 'Video', Container: 'mp4,m4v', VideoCodec: v.join(), AudioCodec: a.join() }, ...(webm ? [{ Type: 'Video', Container: 'webm', VideoCodec: ['vp8', 'vp9', ...(v.includes('av1') ? ['av1'] : [])].join(), AudioCodec: 'opus,vorbis' }] : [])],
    TranscodingProfiles: [{ Type: 'Video', Context: 'Streaming', Protocol: 'hls', Container: 'mp4', VideoCodec: v.filter(x => x !== 'vp9').join(), AudioCodec: a.filter(x => x !== 'mp3').join(), MaxAudioChannels: '6', MinSegments: 1, BreakOnNonKeyFrames: false }],
    ContainerProfiles: [],
    CodecProfiles: [
      { Type: 'Video', Codec: 'h264', Conditions: [{ Condition: 'LessThanEqual', Property: 'VideoBitDepth', Value: '8', IsRequired: false }, { Condition: 'LessThanEqual', Property: 'VideoLevel', Value: '52', IsRequired: false }] },
      // Dolby Vision without an HDR10 layer shows wrong colours in browsers: let Jellyfin convert it.
      { Type: 'Video', Codec: 'hevc,av1', Conditions: [{ Condition: 'EqualsAny', Property: 'VideoRangeType', Value: 'SDR|HDR10|HDR10Plus|HLG|DOVIWithHDR10|DOVIWithHDR10Plus|DOVIWithHLG|DOVIWithSDR', IsRequired: false }] },
    ],
    SubtitleProfiles: [{ Format: 'vtt', Method: 'External' }],
  };
}
const QUALITY = [[200e6, 'Original'], [20e6, '20 Mbps'], [8e6, '8 Mbps'], [4e6, '4 Mbps'], [1.5e6, '1.5 Mbps']];
const streamName = s => s.Title && s.Language ? `${s.DisplayTitle}` : s.DisplayTitle || s.Language || `Track ${s.Index}`;

export function Player({ id }) {
  const video = useRef(), root = useRef(), S = useRef({}), hide = useRef();
  const [item, setItem] = useState(null), [next, setNext] = useState(null), [segs, setSegs] = useState([]), [src, setSrc] = useState(null), [err, setErr] = useState(null);
  const [t, setT] = useState(0), [dur, setDur] = useState(0), [buf, setBuf] = useState(0), [paused, setPaused] = useState(true), [wait, setWait] = useState(true), [vol, setVol] = useState(() => prefs.get('volume', 1)), [muted, setMuted] = useState(false);
  const [show, setShow] = useState(true), [menu, setMenu] = useState(null), [sel, setSel] = useState({ audio: null, sub: -1, q: prefs.get('quality', QUALITY[0][0]) }), [drag, setDrag] = useState(null), [noNext, setNoNext] = useState(false), [cap, setCap] = useState(null), [ended, setEnded] = useState(false);
  const cfg = useSettings();
  useRoom(item && backdrop(item, 160));

  const body = () => { const s = S.current; return { ItemId: id, MediaSourceId: s.source?.Id, PlaySessionId: s.session, PositionTicks: Math.round((s.pos || 0) * ticks), IsPaused: video.current?.paused ?? true, IsMuted: video.current?.muted ?? false, VolumeLevel: Math.round((video.current?.volume ?? 1) * 100), AudioStreamIndex: s.audio, SubtitleStreamIndex: s.sub, PlayMethod: s.method, CanSeek: true, RepeatMode: 'RepeatNone' }; };
  const stop = keep => { const s = S.current; if (!s.reported) return; s.reported = false; clearInterval(s.timer); return api.report('/Stopped', body(), keep); };
  const tear = () => { const s = S.current; s.hls?.destroy(); s.hls = null; const v = video.current; if (v) { v.querySelectorAll('track').forEach(x => x.remove()); v.removeAttribute('src'); v.load(); } };

  const caption = (source, index) => {
    const v = video.current; v.querySelectorAll('track').forEach(x => x.remove()); setCap(null);
    const st = source.MediaStreams.find(x => x.Type === 'Subtitle' && x.Index === index);
    if (!st?.DeliveryUrl || st.DeliveryMethod !== 'External') return;
    const el = document.createElement('track'); el.kind = 'subtitles'; el.label = streamName(st); el.srclang = (st.Language || 'und').slice(0, 2); el.src = st.IsExternalUrl ? st.DeliveryUrl : `/jf${st.DeliveryUrl}`; el.default = true;
    v.appendChild(el); el.track.mode = 'hidden'; setCap(el.track); // drawn by Captions, so size, height and style are ours
  };
  // A kept copy has every language in it; the app switches without loading again.
  const sound = (source, index) => { const l = video.current.audioTracks, n = source.MediaStreams.filter(x => x.Type === 'Audio').findIndex(x => x.Index === index); if (!l || n < 0 || !l[n]) return false; for (let k = 0; k < l.length; k++) l[k].enabled = k === n; return true; };
  async function load({ at, audio, sub, q, autoplay = true }) {
    const s = S.current, n = s.n = (s.n || 0) + 1;
    stop(); tear(); setWait(true); setErr(null); s.pos = at;
    try {
      const first = s.source, base = first?.DefaultAudioStreamIndex ?? s.base, custom = audio != null && base != null && audio !== base;
      const r = await api.playback(id, { DeviceProfile: profile(q), MaxStreamingBitrate: q, MediaSourceId: first?.Id, AudioStreamIndex: audio ?? undefined, SubtitleStreamIndex: sub ?? undefined, EnableDirectPlay: !custom && !s.noDirect, EnableDirectStream: true, EnableTranscoding: true, AllowVideoStreamCopy: !s.noCopy, AllowAudioStreamCopy: !s.noCopy, AutoOpenLiveStream: true });
      if (n !== s.n) return;
      const m = r.MediaSources?.[0];
      if (!m || r.ErrorCode) throw new Error(r.ErrorCode === 'NotAllowed' ? 'Your account is not allowed to play this.' : r.ErrorCode === 'NotFound' ? 'The file is not there right now. Is the drive connected?' : 'This file cannot be played.');
      const direct = m.SupportsDirectPlay && !m.TranscodingUrl, a = audio ?? m.DefaultAudioStreamIndex, want = sub ?? m.DefaultSubtitleStreamIndex ?? -1;
      Object.assign(s, { source: { ...m, DefaultAudioStreamIndex: base ?? m.DefaultAudioStreamIndex }, session: r.PlaySessionId, audio: a, sub: want, method: direct ? 'DirectPlay' : m.TranscodingInfo || !m.SupportsDirectStream ? 'Transcode' : 'DirectStream', q });
      setSrc(m); setSel({ audio: a, sub: want, q }); setDur((m.RunTimeTicks || 0) / ticks);
      const v = video.current, play = () => autoplay && v.play().catch(() => setPaused(true));
      const seek = () => { if (at > 1 && Math.abs(v.currentTime - at) > 2) v.currentTime = at; };
      if (direct) { v.src = `/jf/Videos/${id}/stream.${m.Container?.split(',')[0] || 'mp4'}?static=true&mediaSourceId=${m.Id}&playSessionId=${r.PlaySessionId}&deviceId=${deviceId}&ApiKey=${session.user.token}${m.ETag ? `&tag=${m.ETag}` : ''}`; v.addEventListener('loadedmetadata', () => { if (m.Local) sound(m, a); seek(); }, { once: true }); play(); }
      else if (nativeHls) { v.src = `/jf${m.TranscodingUrl}`; v.addEventListener('loadedmetadata', seek, { once: true }); play(); }
      else {
        const h = s.hls = new Hls({ startPosition: at || 0, maxBufferLength: 40, maxMaxBufferLength: 90, backBufferLength: 60, manifestLoadingTimeOut: 30000, fragLoadPolicy: { default: { maxTimeToFirstByteMs: 40000, maxLoadTimeMs: 120000, timeoutRetry: { maxNumRetry: 3, retryDelayMs: 500, maxRetryDelayMs: 4000 }, errorRetry: { maxNumRetry: 5, retryDelayMs: 1000, maxRetryDelayMs: 8000 } } } });
        h.on(Hls.Events.MANIFEST_PARSED, play);
        h.on(Hls.Events.ERROR, (_, e) => { if (!e.fatal || s.hls !== h) return; if (e.type === Hls.ErrorTypes.MEDIA_ERROR && !s.healed) { s.healed = true; h.recoverMediaError(); } else fallback(); });
        h.loadSource(`/jf${m.TranscodingUrl}`); h.attachMedia(v);
      }
      caption(m, want);
      api.report('', body()); s.reported = true; s.timer = setInterval(() => api.report('/Progress', body()), 10000);
    } catch (e) { if (n === s.n) { setErr(e.message); setWait(false); } }
  }
  // If direct play fails, try remuxing first and a full transcode after that.
  const fallback = () => { const s = S.current; if (!s.source || s.stuck) return; const o = { at: s.pos, audio: s.audio, sub: s.sub, q: s.q }; if (!s.noDirect && s.method === 'DirectPlay') s.noDirect = true; else if (!s.noCopy) s.noCopy = s.noDirect = true; else { s.stuck = true; stop(); setWait(false); return setErr('This file cannot be played. The server log shows why.'); } load(o); };

  useEffect(() => {
    let on = true; const v = video.current; v.volume = vol;
    api.item(id).then(i => {
      if (!on) return; setItem(i); document.title = `${i.SeriesName ? `${i.SeriesName} ${epCode(i)}` : i.Name} | Afterglow`;
      S.current.base = i.MediaSources?.[0]?.DefaultAudioStreamIndex;
      const fresh = new URLSearchParams(location.search).has('restart'); if (fresh) history.replaceState(history.state, '', location.pathname);
      load({ at: fresh ? 0 : (i.UserData?.PlaybackPositionTicks || 0) / ticks, ...pickStreams(i.MediaSources?.[0]), q: sel.q });
      api.segments(id).then(x => on && setSegs(x));
      if (i.Type === 'Episode' && i.SeriesId) api.after(i).then(x => on && setNext(x)).catch(() => {});
    }).catch(e => on && (setErr(e.message), setWait(false)));
    const leave = () => stop(true); addEventListener('pagehide', leave);
    // iPhone full screen uses Apple's own player, which can only show native subtitles.
    const native = mode => () => { for (const x of v.textTracks) x.mode = mode; }, nOn = native('showing'), nOff = native('hidden'); v.addEventListener('webkitbeginfullscreen', nOn); v.addEventListener('webkitendfullscreen', nOff);
    return () => { on = false; S.current.n = -1e9; removeEventListener('pagehide', leave); stop(true); tear(); forget(); clearTimeout(hide.current); };
  }, [id]);

  const wake = () => { setShow(true); clearTimeout(hide.current); hide.current = setTimeout(() => setShow(false), 3200); };
  const seekTo = x => { const v = video.current; x = Math.max(0, Math.min(x, (dur || v.duration || 0) - 1)); v.currentTime = x; S.current.pos = x; setT(x); setEnded(false); wake(); };
  const toggle = () => { const v = video.current; v.paused ? v.play().catch(() => {}) : v.pause(); wake(); };
  const full = () => document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen ? document.documentElement.requestFullscreen() : video.current.webkitEnterFullscreen?.();
  const volume = x => { x = Math.max(0, Math.min(1, x)); const v = video.current; v.volume = x; v.muted = false; prefs.set('volume', x); };
  const toNext = () => { if (!next) return; const done = S.current.cardAt != null; stop()?.then(() => done && api.played(id, true)).catch(() => {}); go(`/watch/${next.Id}`, true); };
  const leave = () => { if (document.fullscreenElement) document.exitFullscreen(); back(item ? `/title/${item.SeriesId || item.Id}` : '/'); };
  useEffect(() => {
    const f = e => { if (e.ctrlKey || e.metaKey || e.altKey) return; const v = video.current, btn = e.target.closest?.('button,input');
      const k = { ' ': () => !btn && toggle(), k: toggle, ArrowLeft: () => seekTo(v.currentTime - 10), ArrowRight: () => seekTo(v.currentTime + 10), ArrowUp: () => volume(v.volume + .05), ArrowDown: () => volume(v.volume - .05), f: full, m: () => { v.muted = !v.muted; }, n: toNext, Escape: () => menu ? setMenu(null) : !document.fullscreenElement && leave() }[e.key];
      wake(); if (!k || (btn && e.key === ' ') || (menu && e.key.startsWith('Arrow'))) return; e.preventDefault(); k(); };
    addEventListener('keydown', f); return () => removeEventListener('keydown', f);
  });
  const choose = (k, val) => { const o = { at: S.current.pos, audio: sel.audio, sub: sel.sub, q: sel.q, [k]: val, autoplay: !video.current.paused }; setMenu(null); if (k === 'q') prefs.set('quality', val); else remember(k === 'sub' ? 'subs' : 'audio', src.MediaStreams.find(x => x.Index === val));
    const st = i => src.MediaStreams.find(x => x.Type === 'Subtitle' && x.Index === i), burned = i => i >= 0 && st(i)?.DeliveryMethod !== 'External';
    if (k === 'audio' && src.Local) { if (sound(src, val)) { S.current.audio = val; setSel(s => ({ ...s, audio: val })); } return; }
    if (k === 'sub' && !burned(val) && !burned(sel.sub)) { S.current.sub = val; setSel(s => ({ ...s, sub: val })); caption(src, val); } else load(o); };

  const pos = drag ?? t, seg = segs.find(s => t >= s.StartTicks / ticks && t < s.EndTicks / ticks - 1), skip = seg && { Intro: 'Skip intro', Recap: 'Skip recap', Commercial: 'Skip ad' }[seg.Type];
  // Known credits: a short countdown from where they start. Otherwise the card counts down to the real end, so nothing is cut off.
  const outro = segs.find(s => s.Type === 'Outro'), due = !!next && !noNext && dur > 120 && (ended || (outro ? t >= outro.StartTicks / ticks && t < outro.EndTicks / ticks : dur - t < cfg.nextCard));
  if (!due || t < S.current.cardAt) S.current.cardAt = due ? t : null; else S.current.cardAt ??= t;
  const total = outro ? cfg.countdown : cfg.nextCard, remain = outro ? Math.min(cfg.countdown - (t - S.current.cardAt), dur - t) : dur - t;
  useEffect(() => { if (due && outro && cfg.autoplay && !ended && drag == null && remain <= .2) toNext(); }, [due, remain, cfg.autoplay]);
  useEffect(() => { if (cfg.skipIntro && seg?.Type === 'Intro' && S.current.skipped !== seg) { S.current.skipped = seg; seekTo(seg.EndTicks / ticks); } }, [seg, cfg.skipIntro]);
  const trick = item?.Trickplay && (item.Trickplay[src?.Id] || Object.values(item.Trickplay)[0]), widths = Object.keys(trick || {}).map(Number).sort((a, b) => a - b), tw = widths.find(w => w >= 240) || widths.at(-1);
  const tile = n => `/jf/Videos/${id}/Trickplay/${tw}/${n}.jpg?mediaSourceId=${src?.Id || id}&ApiKey=${session.user.token}`, streams = k => src?.MediaStreams.filter(s => s.Type === k) || [], visible = show || paused || menu || err;
  return <div class="player" ref={root} data-ui={!!visible} onPointerMove={e => e.pointerType === 'mouse' && wake()}>
    <video ref={video} playsInline onClick={() => { if (menu) return setMenu(null); matchMedia('(hover: hover)').matches ? toggle() : show ? setShow(false) : wake(); }} onDblClick={full}
      onTimeUpdate={e => { const v = e.target; if (v.readyState < 1) return; S.current.pos = v.currentTime; setT(v.currentTime); for (let i = 0; i < v.buffered.length; i++) if (v.buffered.start(i) <= v.currentTime && v.buffered.end(i) >= v.currentTime) setBuf(v.buffered.end(i)); }}
      onDurationChange={e => isFinite(e.target.duration) && !dur && setDur(e.target.duration)} onPlay={() => { setPaused(false); wake(); }} onPause={() => { setPaused(true); if (S.current.reported) api.report('/Progress', body()); }} onWaiting={() => setWait(true)} onPlaying={() => setWait(false)} onCanPlay={() => setWait(false)} onSeeked={() => S.current.reported && api.report('/Progress', body())}
      onVolumeChange={e => { setVol(e.target.volume); setMuted(e.target.muted); }} onError={() => S.current.reported && !S.current.hls && video.current.getAttribute('src') && fallback()} onEnded={() => !next || noNext ? leave() : settings().autoplay ? toNext() : setEnded(true)} />
    <Captions track={cap} raised={!!visible} look={cfg} />
    {wait && !err && <div class="spin"><i /></div>}
    {err && <div class="notice over" role="alert"><p>{err}</p><button class="btn main" onClick={leave}>Back</button></div>}
    <div class="ptop"><button class="ico" onClick={leave} aria-label="Back"><Icon n="left" s={28} /></button><p><b>{item?.SeriesName || item?.Name}</b>{item?.Type === 'Episode' && <span>{epCode(item)} {item.Name}</span>}</p>{!isOffline() && <button class="ico tv" aria-haspopup="menu" onClick={e => castMenu(e.currentTarget, id, () => { video.current.pause(); stop(); return { at: S.current.pos || 0, audio: S.current.audio, sub: S.current.sub }; }, leave)} aria-label="Play on TV"><Icon n="cast" /></button>}</div>
    {skip && !due && <button class="btn main float" onClick={() => seekTo(seg.EndTicks / ticks)}>{skip}</button>}
    {due && !err && <NextCard next={next} left={remain} total={total} auto={cfg.autoplay && !ended} onGo={toNext} onStay={() => ended ? leave() : setNoNext(true)} />}
    <div class="pbot">
      <SeekBar pos={pos} dur={dur} buf={buf} dragging={drag != null} info={trick?.[tw]} tile={tile} onDrag={x => { setDrag(x); wake(); }} onSeek={x => { seekTo(x); setDrag(null); }} />
      <div class="ctl"><button class="ico big" onClick={toggle} aria-label={paused ? 'Play' : 'Pause'}><Icon n={paused ? 'play' : 'pause'} s={32} /></button><button class="ico" onClick={() => seekTo(t - 10)} aria-label="Back 10 seconds"><Icon n="back10" s={26} /></button><button class="ico" onClick={() => seekTo(t + 10)} aria-label="Forward 10 seconds"><Icon n="fwd10" s={26} /></button>
        <span class="vol"><button class="ico" onClick={() => { video.current.muted = !muted; }} aria-label={muted ? 'Unmute' : 'Mute'}><Icon n={muted || !vol ? 'mute' : 'vol'} /></button><input type="range" min="0" max="1" step=".02" value={muted ? 0 : vol} style={{ '--p': `${(muted ? 0 : vol) * 100}%`, '--b': 0 }} aria-label="Volume" onInput={e => volume(+e.target.value)} /></span>
        <span class="gap" />{next && <button class="ico" onClick={toNext} aria-label="Next episode"><Icon n="next" /></button>}
        <button class="ico" aria-expanded={menu === 'tracks'} onClick={() => setMenu(menu === 'tracks' ? null : 'tracks')} aria-label="Subtitles and audio"><Icon n="subs" /></button><button class="ico" aria-expanded={menu === 'q'} onClick={() => setMenu(menu === 'q' ? null : 'q')} aria-label="Quality"><Icon n="gear" /></button>
        {document.pictureInPictureEnabled && <button class="ico nomob" onClick={() => document.pictureInPictureElement ? document.exitPictureInPicture() : video.current.requestPictureInPicture().catch(() => {})} aria-label="Picture in picture"><Icon n="pip" /></button>}<button class="ico" onClick={full} aria-label="Full screen"><Icon n="full" /></button></div>
      {menu === 'tracks' && <div class="menu"><div><h2>Subtitles</h2>{[{ Index: -1 }, ...streams('Subtitle')].map(s => <button key={s.Index} aria-pressed={sel.sub === s.Index} onClick={() => choose('sub', s.Index)}>{s.Index < 0 ? 'Off' : streamName(s)}</button>)}</div><div><h2>Subtitle size</h2>{[[80, 'Small'], [100, 'Normal'], [125, 'Large'], [150, 'Extra large']].map(([v, n]) => <button key={v} aria-pressed={cfg.subSize === v} onClick={() => change('subSize', v)}>{n}</button>)}</div><div><h2>Audio</h2>{streams('Audio').map(s => <button key={s.Index} aria-pressed={sel.audio === s.Index} onClick={() => choose('audio', s.Index)}>{streamName(s)}</button>)}</div></div>}
      {menu === 'q' && <div class="menu"><div hidden={src?.Local}><h2>Quality</h2>{QUALITY.map(([v, n]) => <button key={v} aria-pressed={sel.q === v} onClick={() => choose('q', v)}>{n}</button>)}</div><div><h2>Autoplay next</h2>{[[true, 'On'], [false, 'Off']].map(([v, n]) => <button key={n} aria-pressed={cfg.autoplay === v} onClick={() => change('autoplay', v)}>{n}</button>)}</div></div>}
    </div></div>;
}

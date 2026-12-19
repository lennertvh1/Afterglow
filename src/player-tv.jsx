// The player for TVs: the app plays the video underneath this page, this draws everything on top of it.
import { useEffect, useRef, useState } from 'preact/hooks';
import { api, forget, prefs, session } from './api.js';
import { Icon, back, clock, epCode, go, ticks, toast } from './lib.jsx';
import { CaptionLines, Frame, NextCard } from './player-ui.jsx';
import { change, pickStreams, remember, settings, useSettings } from './settings.js';
import { focusOn, onBack, onTv, step, tv, tvProfile } from './tv.js';

const QUALITY = [[200e6, 'Original'], [20e6, '20 Mbps'], [8e6, '8 Mbps'], [4e6, '4 Mbps'], [1.5e6, '1.5 Mbps']], name = s => s.DisplayTitle || s.Language || `Track ${s.Index}`;
const stamp = s => { const p = s.trim().split(':').map(Number); return p.reduce((n, x) => n * 60 + x, 0); };
export const parseVtt = text => text.replace(/\r/g, '').split(/\n\n+/).flatMap(b => { const l = b.split('\n'), i = l.findIndex(x => x.includes('-->')); if (i < 0) return []; const [a, z] = l[i].split('-->'); return [{ a: stamp(a), z: stamp(z.trim().split(/\s/)[0]), text: l.slice(i + 1).join('\n') }]; });

export function TvPlayer({ id }) {
  const S = useRef({ pos: 0, at: 0, playing: false }), root = useRef(), hide = useRef(), [, draw] = useState(0);
  const [item, setItem] = useState(null), [next, setNext] = useState(null), [segs, setSegs] = useState([]), [src, setSrc] = useState(null), [err, setErr] = useState(null), [wait, setWait] = useState(true), [playing, setPlaying] = useState(false), [show, setShow] = useState(true), [menu, setMenu] = useState(null), [sel, setSel] = useState({ audio: null, sub: -1, q: prefs.get('quality', QUALITY[0][0]) }), [cues, setCues] = useState([]), [scrub, setScrub] = useState(null), [noNext, setNoNext] = useState(false), [ended, setEnded] = useState(false);
  const cfg = useSettings(), dur = (src?.RunTimeTicks || item?.RunTimeTicks || 0) / ticks, s = S.current;
  const pos = () => Math.max(0, Math.min(dur || 1e9, s.pos + (s.playing ? (performance.now() - s.at) / 1000 : 0)));
  const body = () => ({ ItemId: id, MediaSourceId: s.source?.Id, PlaySessionId: s.session, PositionTicks: Math.round(pos() * ticks), IsPaused: !s.playing, AudioStreamIndex: s.audio, SubtitleStreamIndex: s.sub, PlayMethod: s.method, CanSeek: true });
  const stop = keep => { if (!s.reported) return; s.reported = false; clearInterval(s.timer); return api.report('/Stopped', body(), keep); };
  const wake = () => { setShow(true); clearTimeout(hide.current); hide.current = setTimeout(() => setShow(false), 4000); };
  const leave = () => { tv.stop(); back(item ? `/title/${item.SeriesId || item.Id}` : '/'); };

  const caption = (m, index) => { setCues([]); const n = s.cap = (s.cap || 0) + 1, st = m.MediaStreams.find(x => x.Type === 'Subtitle' && x.Index === index); if (!st?.DeliveryUrl) return; fetch(`/jf${st.DeliveryUrl}`).then(r => r.ok ? r.text() : Promise.reject()).then(t => { if (n === s.cap) setCues(parseVtt(t)); }).catch(() => n === s.cap && toast('These subtitles could not be loaded')); };
  async function load({ at, audio, sub, q }) {
    const n = s.n = (s.n || 0) + 1; stop(); setWait(true); setErr(null); Object.assign(s, { pos: at, at: performance.now(), playing: false });
    try {
      const r = await api.playback(id, { DeviceProfile: tvProfile(q), MaxStreamingBitrate: q, AudioStreamIndex: audio ?? undefined, SubtitleStreamIndex: sub ?? undefined, EnableDirectPlay: !s.noDirect, AllowVideoStreamCopy: !s.noCopy, AllowAudioStreamCopy: !s.noCopy }); if (n !== s.n) return;
      const m = r.MediaSources?.[0]; if (!m || r.ErrorCode) throw new Error(r.ErrorCode === 'NotFound' ? 'The file is not there right now. Is the drive connected?' : 'This file cannot be played.');
      const direct = m.SupportsDirectPlay && !m.TranscodingUrl, a = audio ?? m.DefaultAudioStreamIndex, want = sub ?? m.DefaultSubtitleStreamIndex ?? -1, sounds = m.MediaStreams.filter(x => x.Type === 'Audio');
      Object.assign(s, { source: m, session: r.PlaySessionId, audio: a, sub: want, q, method: direct ? 'DirectPlay' : m.SupportsDirectStream ? 'DirectStream' : 'Transcode' }); setSrc(m); setSel({ audio: a, sub: want, q });
      tv.play({ url: new URL(direct ? `/jf/Videos/${id}/stream.${m.Container || 'mkv'}?static=true` : `/jf${m.TranscodingUrl}`, location.origin).href, hls: !direct, at: at || 0, audio: direct ? sounds.findIndex(x => x.Index === a) : -1 });
      caption(m, want); api.report('', body()); s.reported = true; s.timer = setInterval(() => api.report('/Progress', body()), 10000);
    } catch (e) { if (n === s.n) { setErr(e.message); setWait(false); } }
  }
  // Not playable after all: let the server repack it first, and convert it after that.
  const fallback = why => { const o = { at: pos(), audio: s.audio, sub: s.sub, q: s.q }; if (!s.noDirect && s.method === 'DirectPlay') s.noDirect = true; else if (!s.noCopy) s.noDirect = s.noCopy = true; else { stop(); setWait(false); return setErr(`This file cannot be played. ${why || ''}`); } load(o); };

  useEffect(() => {
    let on = true; document.documentElement.classList.add('playing');
    api.item(id).then(i => { if (!on) return; setItem(i); const fresh = new URLSearchParams(location.search).has('restart'); if (fresh) history.replaceState(history.state, '', location.pathname); load({ at: fresh ? 0 : (i.UserData?.PlaybackPositionTicks || 0) / ticks, ...pickStreams(i.MediaSources?.[0]), q: sel.q }); api.segments(id).then(x => on && setSegs(x)); if (i.Type === 'Episode' && i.SeriesId) api.after(i).then(x => on && setNext(x)).catch(() => {}); }).catch(e => on && (setErr(e.message), setWait(false)));
    const t = setInterval(() => draw(n => n + 1), 200); wake();
    return () => { on = false; s.n = -1e9; clearInterval(t); clearTimeout(hide.current); clearTimeout(s.commit); stop(true); tv.stop(); document.documentElement.classList.remove('playing'); forget(); };
  }, [id]);

  const seekTo = x => { x = Math.max(0, Math.min(x, dur - 1)); Object.assign(s, { pos: x, at: performance.now() }); setEnded(false); tv.control('seek', x); };
  const toggle = () => { tv.control(s.playing ? 'pause' : 'resume'); wake(); };
  // Arrows move the line first; the video jumps once you stop pressing.
  const nudge = d => { const b = s.scrub ?? pos(), x = Math.max(0, Math.min(b + d, dur - 1)); s.scrub = x; setScrub(x); wake(); clearTimeout(s.commit); s.commit = setTimeout(() => { seekTo(s.scrub); s.scrub = null; setScrub(null); }, 450); };
  const toNext = () => { if (!next) return; const done = s.cardAt != null; stop()?.then(() => done && api.played(id, true)).catch(() => {}); go(`/watch/${next.Id}`, true); };
  const choose = (k, v) => { setMenu(null); wake(); if (k === 'q') prefs.set('quality', v); else remember(k === 'sub' ? 'subs' : 'audio', src.MediaStreams.find(x => x.Index === v)); const burned = i => i >= 0 && src.MediaStreams.find(x => x.Index === i)?.DeliveryMethod === 'Encode'; if (k === 'sub' && !burned(v) && !burned(sel.sub)) { s.sub = v; setSel({ ...sel, sub: v }); return caption(src, v); } s.noDirect = s.noCopy = false; load({ at: pos(), audio: sel.audio, sub: sel.sub, q: sel.q, [k]: v }); };

  const now = pos(), seg = segs.find(x => now >= x.StartTicks / ticks && now < x.EndTicks / ticks - 1), skip = seg && { Intro: 'Skip intro', Recap: 'Skip recap', Commercial: 'Skip ad' }[seg.Type], outro = segs.find(x => x.Type === 'Outro');
  const due = !!next && !noNext && dur > 120 && (ended || (outro ? now >= outro.StartTicks / ticks && now < outro.EndTicks / ticks : dur - now < cfg.nextCard)); if (!due || now < s.cardAt) s.cardAt = due ? now : null; else s.cardAt ??= now;
  const total = outro ? cfg.countdown : cfg.nextCard, remain = outro ? Math.min(cfg.countdown - (now - s.cardAt), dur - now) : dur - now;
  useEffect(() => { if (due && outro && cfg.autoplay && !ended && remain <= .2) toNext(); }, [due, remain <= .2, cfg.autoplay]);
  useEffect(() => { if (cfg.skipIntro && seg?.Type === 'Intro' && s.skipped !== seg) { s.skipped = seg; seekTo(seg.EndTicks / ticks); } }, [seg, cfg.skipIntro]);
  useEffect(() => { if (due) { setMenu(null); setTimeout(() => focusOn(root.current?.querySelector('.nextcard .btn')), 60); } }, [due]);
  useEffect(() => { if (menu) focusOn(root.current?.querySelector('.menu [aria-pressed=true]') || root.current?.querySelector('.menu button')); }, [menu]);

  useEffect(() => onTv(e => {
    if (e.type === 'time') { Object.assign(s, { pos: e.pos, at: performance.now(), playing: e.playing }); setPlaying(e.playing); setWait(e.waiting); }
    else if (e.type === 'ended') { Object.assign(s, { playing: false, pos: dur }); setPlaying(false); if (!next || noNext) leave(); else if (settings().autoplay) toNext(); else setEnded(true); }
    else if (e.type === 'error') fallback(e.message);
    else if (e.type === 'key') ({ playpause: toggle, play: () => tv.control('resume'), pause: () => tv.control('pause'), forward: () => nudge(30), rewind: () => nudge(-30), next: toNext, stop: leave })[e.key]?.();
  }));
  useEffect(() => onBack(() => { if (menu) { setMenu(null); return true; } if (due && !ended) { setNoNext(true); return true; } if (show && s.playing && !err) { setShow(false); return true; } leave(); return true; }));
  useEffect(() => {
    const f = e => {
      if (menu || due || err) return; const in_ = root.current?.querySelector('.ctl')?.contains(document.activeElement) && show, k = e.key;
      if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Enter'].includes(k)) return;
      if (in_) { wake(); if (k === 'ArrowUp') { e.preventDefault(); document.activeElement.blur(); } else if (k !== 'Enter') { e.preventDefault(); if (k !== 'ArrowDown') step(k === 'ArrowLeft' ? 'left' : 'right'); } else if (!e.repeat) { e.preventDefault(); document.activeElement.click(); } return; }
      e.preventDefault(); if (k === 'ArrowLeft' || k === 'ArrowRight') return nudge((k === 'ArrowLeft' ? -1 : 1) * (e.repeat ? 20 : 10));
      if (k === 'Enter') { if (e.repeat) return; if (skip) return seekTo(seg.EndTicks / ticks); return toggle(); } wake(); focusOn(root.current.querySelector('.ctl .big'));
    };
    addEventListener('keydown', f); return () => removeEventListener('keydown', f);
  });
  const trick = item?.Trickplay && Object.values(item.Trickplay)[0], tw = trick && Object.keys(trick)[0], tile = n => `/jf/Videos/${id}/Trickplay/${tw}/${n}.jpg`;
  const at = scrub ?? now, visible = show || !playing || menu || err || scrub != null, streams = k => src?.MediaStreams.filter(x => x.Type === k) || [], lines = cues.filter(c => now >= c.a && now < c.z).map(c => c.text);
  useEffect(() => { if (!visible) document.activeElement?.blur?.(); }, [!!visible]);
  return <div class="player onscreen" ref={root} data-ui={!!visible}>
    <CaptionLines cues={lines} raised={!!visible} look={cfg} />
    {wait && !err && <div class="spin"><i /></div>}
    {err && <div class="notice over" role="alert"><p>{err}</p><button class="btn main" autofocus onClick={leave}>Back</button></div>}
    <div class="ptop"><p><b>{item?.SeriesName || item?.Name}</b>{item?.Type === 'Episode' && <span>{epCode(item)} {item.Name}</span>}</p></div>
    {skip && !due && <p class="btn main float">{skip}<small>Press OK</small></p>}
    {due && !err && <NextCard next={next} left={remain} total={total} auto={cfg.autoplay && !ended} onGo={toNext} onStay={() => ended ? leave() : setNoNext(true)} />}
    <div class="pbot"><div class="seek"><span>{clock(at)}</span><div class="tline" role="progressbar" aria-label="Time" aria-valuenow={Math.round(at)} aria-valuemax={Math.round(dur)} data-move={scrub != null}>{scrub != null && trick && <span class="peek" data-pic="true" style={{ left: `${Math.max(11, Math.min(89, at / dur * 100))}%` }}><Frame info={trick[tw]} tile={tile} at={at} wide={300} /></span>}<i style={{ width: `${dur ? at / dur * 100 : 0}%` }} /></div><span>-{clock(dur - at)}</span></div>
      <div class="ctl"><button class="ico big" onClick={toggle} aria-label={playing ? 'Pause' : 'Play'}><Icon n={playing ? 'pause' : 'play'} s={32} /></button><button class="ico" onClick={() => { seekTo(0); wake(); }} aria-label="From the beginning"><Icon n="undo" /></button>{next && <button class="ico" onClick={toNext} aria-label="Next episode"><Icon n="next" /></button>}<span class="gap" />
        <button class="ico" onClick={() => setMenu('tracks')} aria-label="Subtitles and audio"><Icon n="subs" /></button><button class="ico" onClick={() => setMenu('q')} aria-label="Quality"><Icon n="gear" /></button></div>
      {menu === 'tracks' && <div class="menu"><div><h2>Subtitles</h2>{[{ Index: -1 }, ...streams('Subtitle')].map(x => <button key={x.Index} aria-pressed={sel.sub === x.Index} onClick={() => choose('sub', x.Index)}>{x.Index < 0 ? 'Off' : name(x)}</button>)}</div><div><h2>Audio</h2>{streams('Audio').map(x => <button key={x.Index} aria-pressed={sel.audio === x.Index} onClick={() => choose('audio', x.Index)}>{name(x)}</button>)}</div><div><h2>Subtitle size</h2>{[[80, 'Small'], [100, 'Normal'], [125, 'Large'], [150, 'Extra large']].map(([v, n]) => <button key={v} aria-pressed={cfg.subSize === v} onClick={() => change('subSize', v)}>{n}</button>)}</div></div>}
      {menu === 'q' && <div class="menu"><div><h2>Quality</h2>{QUALITY.map(([v, n]) => <button key={v} aria-pressed={sel.q === v} onClick={() => choose('q', v)}>{n}</button>)}</div><div><h2>Now playing</h2><p class="facts">{s.method === 'DirectPlay' ? 'The original file' : s.method === 'DirectStream' ? 'Original picture, converted sound' : 'Converted by the server'}<br />{(v => v && `${v.Width} x ${v.Height}${v.VideoRange === 'HDR' ? ', HDR' : ''}`)(streams('Video')[0])}</p></div></div>}</div></div>;
}

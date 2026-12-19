import { useEffect, useRef, useState } from 'preact/hooks';
import { still } from './api.js';
import { Icon, clock, epCode } from './lib.jsx';

// Only bold and italic survive; everything else in a cue is plain text.
function cueText(text) {
  const out = []; let b = 0, i = 0;
  for (const part of text.split(/(<[^>]*>)/)) {
    const tag = /^<(\/?)([bi])\b[^>]*>$/.exec(part);
    if (tag) { if (tag[2] === 'b') b += tag[1] ? -1 : 1; else i += tag[1] ? -1 : 1; continue; }
    if (/^<[^>]*>$/.test(part) || !part) continue;
    const s = part.replace(/\{\\[^}]*\}/g, '').replace(/&lrm;|&rlm;/g, '').replace(/&nbsp;/g, '\u00a0').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
    out.push(b > 0 ? <b>{i > 0 ? <i>{s}</i> : s}</b> : i > 0 ? <i>{s}</i> : s);
  }
  return out;
}
export const captionStyle = o => ({ '--size': o.subSize / 100, '--lift': o.subLift, '--ccolor': o.subColor === 'yellow' ? '#ffe45c' : '#fff' });
export function Captions({ track, raised, look }) {
  const [cues, set] = useState([]);
  useEffect(() => {
    if (!track) { set([]); return; }
    const f = () => set([...(track.activeCues || [])].map(c => c.text).filter(Boolean)); f();
    track.addEventListener('cuechange', f); return () => track.removeEventListener('cuechange', f);
  }, [track]);
  return <CaptionLines cues={cues} raised={raised} look={look} />;
}
export function CaptionLines({ cues, raised, look }) {
  return cues.length > 0 && <div class="caps" data-raised={raised} data-bg={look.subBg} style={captionStyle(look)}>{cues.map((c, n) => <p key={n}><span>{cueText(c)}</span></p>)}</div>;
}

// One picture out of a sheet with many.
export function Frame({ info, tile, at, wide = 248 }) {
  const w = Math.min(wide, innerWidth * .44), h = w * info.Height / info.Width, n = Math.max(0, Math.min(info.ThumbnailCount - 1, Math.floor(at * 1000 / info.Interval))), per = info.TileWidth * info.TileHeight, k = n % per;
  return <i style={{ width: `${w}px`, height: `${h}px`, backgroundImage: `url("${tile(Math.floor(n / per))}")`, backgroundSize: `${w * info.TileWidth}px auto`, backgroundPosition: `${-(k % info.TileWidth) * w}px ${-Math.floor(k / info.TileWidth) * h}px` }} />;
}
export function SeekBar({ pos, dur, buf, dragging, info, tile, onDrag, onSeek }) {
  const ref = useRef(), [hover, setHover] = useState(null), max = dur || 1;
  const width = () => ref.current?.clientWidth || 1, at = dragging ? pos : hover;
  const move = e => { if (e.pointerType !== 'mouse') return; const r = ref.current.getBoundingClientRect(); setHover(Math.max(0, Math.min(1, (e.clientX - r.left - 10.5) / (r.width - 21))) * max); };
  const pic = at != null && info ? <Frame info={info} tile={tile} at={at} /> : null;
  const half = info ? Math.min(124, innerWidth * .22) : 32, x = at == null ? 0 : 10.5 + at / max * (width() - 21);
  return <div class="seek"><span>{clock(pos)}</span><div class="line-wrap" ref={ref} onPointerMove={move} onPointerLeave={() => setHover(null)}>
    {at != null && dur > 0 && <div class="peek" data-pic={!!pic} style={{ left: `${Math.max(half - 40, Math.min(width() - half + 40, x))}px` }}>{pic}<b>{clock(at)}</b></div>}
    <input type="range" min="0" max={max} step="1" value={pos} aria-label="Time" aria-valuetext={`${clock(pos)} of ${clock(dur)}`} style={{ '--p': `${pos / max * 100}%`, '--b': `${Math.max(pos, buf) / max * 100}%` }} onInput={e => onDrag(+e.target.value)} onChange={e => onSeek(+e.target.value)} /></div><span>-{clock(dur - pos)}</span></div>;
}

export function NextCard({ next, left, total, auto, onGo, onStay }) {
  const s = Math.max(0, Math.ceil(left));
  return <section class="nextcard" aria-label="Next episode"><span class="pic">{still(next, 480) && <img src={still(next, 480)} alt="" />}</span>
    <div><p>{auto ? `Next episode in ${s}` : 'Next episode'}</p><h2>{epCode(next)} {next.Name}</h2>
      <div class="acts"><button class="btn main run" onClick={onGo} style={{ '--run': auto ? `${Math.max(0, Math.min(1, 1 - left / total)) * 100}%` : '0%' }}><span><Icon n="play" />Play now</span></button><button class="btn" onClick={onStay}>Watch credits</button></div></div></section>;
}

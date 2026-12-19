// Remote control for a TV. The server does the casting, see cast.mjs.
import { useEffect, useState } from 'preact/hooks';
import { api, put, peek, server, session, still, poster } from './api.js';
import { A, Icon, epCode, menuAt, toast } from './lib.jsx';
import { pickStreams } from './settings.js';
import { SeekBar } from './player-ui.jsx';

let state = null, devices = [], got = 0, timer; const subs = new Set(), emit = () => subs.forEach(f => f());
export const casting = () => state;
function take(s) { const was = state?.item?.Id; state = s; got = performance.now(); emit(); if (was && was !== s?.item?.Id) dispatchEvent(new Event('afterglow:seen')); clearTimeout(timer); if (s) timer = setTimeout(poll, document.hidden ? 8000 : 2000); }
async function poll() { if (!session.user) return take(null); try { take(await server('/cast')); } catch { clearTimeout(timer); timer = setTimeout(poll, 6000); } }
async function scan() { if (!session.user) return []; devices = await server('/cast/devices'); emit(); return devices; }
let who = null; const start = () => { if (session.user?.id === who) return; who = session.user?.id; state = null; devices = []; emit(); if (who) { poll(); scan().catch(() => {}); } };
session.subscribe(start); start(); document.addEventListener('visibilitychange', () => !document.hidden && state && poll());

export function useCast() { const [, set] = useState(0); useEffect(() => { const f = () => set(n => n + 1); subs.add(f); return () => subs.delete(f); }, []); return { state, devices }; }
export async function castTo(dev, itemId, o) {
  toast(`Starting on ${dev.name}`);
  try { const p = o || await api.item(itemId).then(i => ({ at: (i.UserData?.PlaybackPositionTicks || 0) / 1e7, ...pickStreams(i.MediaSources?.[0]) })); take(await server('/cast', null, { method: 'POST', body: { device: dev.id, itemId, ...p } })); return true; } catch (e) { toast(e.message); poll(); return false; }
}
export const control = async (action, value) => { try { take(await server('/cast', null, { method: 'POST', body: { action, value } })); } catch (e) { toast(e.message); poll(); } };
// Opens the list of TVs. Looks again if none were found earlier.
export async function castMenu(el, itemId, get, done) {
  let list = devices; if (!list.length) { toast('Looking for TVs'); try { list = await scan(); } catch (e) { return toast(e.message); } toast(''); } else scan().catch(() => {});
  if (!list.length) return toast('No Chromecast or Android TV found on this network');
  menuAt(el, () => ({ title: 'Play on', items: [...list.map(d => ({ icon: 'cast', label: d.name, run: async () => { const o = get?.(); if (await castTo(d, itemId, o)) done?.(); } })), state && '-', state && { icon: 'x', label: `Stop on ${state.device.name}`, run: () => control('stop') }] }));
}

export function CastBar() {
  const { state: s } = useCast(), [drag, setDrag] = useState(null), [, tick] = useState(0);
  useEffect(() => { if (s?.state !== 'PLAYING') return; const t = setInterval(() => tick(n => n + 1), 500); return () => clearInterval(t); }, [s?.state]);
  useEffect(() => { document.documentElement.toggleAttribute('data-cast', !!s); }, [!!s]);
  if (!s) return null;
  const i = s.item, pos = drag ?? Math.min(s.dur || 0, s.pos + (s.state === 'PLAYING' ? (performance.now() - got) / 1000 : 0)), busy = s.state === 'LOADING' || s.state === 'BUFFERING', paused = s.state === 'PAUSED';
  return <section class="castbar" aria-label={`Playing on ${s.device.name}`}>
    <span class="thumb">{i && (still(i, 240) || poster(i, 240)) && <img src={still(i, 240) || poster(i, 240)} alt="" />}</span>
    <div class="info"><b>{i ? <A href={`/title/${i.SeriesId || i.Id}`}>{i.SeriesName || i.Name}</A> : s.error || 'Starting'}</b><span>{s.error && i ? s.error : `${i?.Type === 'Episode' ? `${epCode(i)}, ` : ''}${busy ? 'loading on' : paused ? 'paused on' : 'on'} ${s.device.name}`}</span></div>
    <div class="knobs"><button class="ico" onClick={() => control('seek', pos - 10)} disabled={!i} aria-label="Back 10 seconds"><Icon n="back10" /></button><button class="ico big" onClick={() => control(paused ? 'play' : 'pause')} disabled={!i || s.state === 'LOADING'} aria-label={paused ? 'Play on TV' : 'Pause TV'}><Icon n={paused ? 'play' : 'pause'} s={26} /></button><button class="ico" onClick={() => control('seek', pos + 10)} disabled={!i} aria-label="Forward 10 seconds"><Icon n="fwd10" /></button>{s.next && <button class="ico" onClick={() => control('next')} aria-label="Next episode on TV"><Icon n="next" /></button>}</div>
    {s.volume != null && <span class="vol"><button class="ico" onClick={() => control('mute', !s.muted)} aria-label={s.muted ? 'Unmute TV' : 'Mute TV'}><Icon n={s.muted ? 'mute' : 'vol'} /></button><input type="range" min="0" max="1" step=".02" defaultValue={s.volume} key={Math.round(s.volume * 50)} style={{ '--p': `${s.volume * 100}%`, '--b': 0 }} aria-label="TV volume" onChange={e => control('volume', +e.target.value)} /></span>}
    <button class="ico end" onClick={() => control('stop')} aria-label={`Stop on ${s.device.name}`}><Icon n="x" /></button>
    <SeekBar pos={pos} dur={s.dur} buf={0} dragging={drag != null} onDrag={setDrag} onSeek={x => { setDrag(null); s.pos = x; got = performance.now(); control('seek', x); }} />
  </section>;
}

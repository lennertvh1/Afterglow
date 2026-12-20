import { useEffect, useLayoutEffect, useState, useRef, useCallback } from 'preact/hooks';
import { options } from 'preact';
import { peek, prefs, put } from './api.js';

// --- Navigation ---
const subs = new Set();
const fire = () => subs.forEach(f => f());
addEventListener('popstate', fire);
// Render right away. Not taken from preact/compat, because that turns every onChange on a slider into onInput.
const flushSync = f => { const was = options.debounceRendering; options.debounceRendering = r => r(); try { f(); } finally { options.debounceRendering = was; } };
const calm = matchMedia('(prefers-reduced-motion: reduce)');
// With a source element (from), the clicked card grows into the stage of the next page.
export function go(to, replace, from) {
  if (to === location.pathname + location.search) return;
  const move = () => { history[replace ? 'replaceState' : 'pushState']({ app: true }, '', to); flushSync(fire); if (!replace) scrollTo(0, 0); };
  if (!document.startViewTransition || calm.matches || replace) return move();
  if (from) from.style.viewTransitionName = 'stage';
  const t = document.startViewTransition(() => { if (from) from.style.viewTransitionName = ''; move(); });
  t.finished.catch(() => {}); t.ready.catch(() => {});
}
export const back = (fallback = '/') => history.state?.app ? history.back() : go(fallback, true);
export function useLocation() {
  const [, set] = useState(0);
  useEffect(() => { const f = () => set(n => n + 1); subs.add(f); return () => subs.delete(f); }, []);
  return location.pathname;
}
export const A = ({ href, onClick, grow, ...p }) => <a href={href} {...p} onClick={e => {
  onClick?.(e);
  if (e.defaultPrevented || e.button || e.metaKey || e.ctrlKey || e.shiftKey) return;
  e.preventDefault(); go(href, false, grow && (e.currentTarget.matches('.art') ? e.currentTarget : e.currentTarget.querySelector('.art')));
}} />;

// --- Data loading, showing stale data while refreshing ---
export function useData(key, load) {
  const [state, set] = useState({ key, data: peek(key), error: null });
  const live = useRef(0);
  const reload = useCallback(async () => {
    const n = ++live.current;
    try { const data = await load(); put(key, data); if (n === live.current) set({ key, data, error: null }); }
    catch (error) { if (n === live.current) set(s => ({ key, data: s.key === key ? s.data : peek(key), error })); }
  }, [key]);
  useEffect(() => { set({ key, data: peek(key), error: null }); reload(); return () => { live.current++; }; }, [key]);
  useEffect(() => { addEventListener('afterglow:seen', reload); return () => removeEventListener('afterglow:seen', reload); }, [reload]);
  const cur = state.key === key ? state : { data: peek(key), error: null };
  return { ...cur, reload, mutate: f => set(s => { const data = f(s.data); put(key, data); return { ...s, data }; }) };
}

// --- Room light: the artwork sets the colour of the whole app ---
const tones = new Map();
async function tone(src) {
  if (tones.has(src)) return tones.get(src);
  const im = new Image(); im.src = src; await im.decode();
  const c = document.createElement('canvas'); c.width = 40; c.height = 24;
  const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(im, 0, 0, 40, 24);
  const d = x.getImageData(0, 0, 40, 24).data, lin = v => (v /= 255) <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4;
  const bins = new Float32Array(24), A = new Float32Array(24), B = new Float32Array(24); let chroma = 0;
  for (let i = 0; i < d.length; i += 4) {
    const r = lin(d[i]), g = lin(d[i + 1]), b = lin(d[i + 2]);
    const l = Math.cbrt(.4122214708 * r + .5363325363 * g + .0514459929 * b), m = Math.cbrt(.2119034982 * r + .6806995451 * g + .1073969566 * b), s = Math.cbrt(.0883024619 * r + .2817188376 * g + .6299787005 * b);
    const L = .2104542553 * l + .793617785 * m - .0040720468 * s, a = 1.9779984951 * l - 2.428592205 * m + .4505937099 * s, bb = .0259040371 * l + .7827717662 * m - .808675766 * s;
    const C = Math.hypot(a, bb), w = C * C * Math.min(1, L * 2), k = Math.floor(((Math.atan2(bb, a) / Math.PI + 1) * 12)) % 24;
    bins[k] += w; A[k] += a * w; B[k] += bb * w; chroma += C;
  }
  let best = 0, score = -1;
  for (let k = 0; k < 24; k++) { const s = bins[(k + 23) % 24] + bins[k] * 2 + bins[(k + 1) % 24]; if (s > score) { score = s; best = k; } }
  const sum = v => v[(best + 23) % 24] + v[best] + v[(best + 1) % 24];
  const t = { h: (Math.atan2(sum(B), sum(A)) * 180 / Math.PI + 360) % 360, k: Math.min(1, chroma / (d.length / 4) / .045) };
  tones.set(src, t); return t;
}
let glow = prefs.get('glow', null); const glowSubs = new Set();
// The living backdrop: the artwork itself, heavily blurred, behind everything.
export function Ambient() {
  const [pair, set] = useState([null, glow]);
  useEffect(() => { const f = () => set(p => p[1] === glow ? p : [p[1], glow]); glowSubs.add(f); return () => glowSubs.delete(f); }, []);
  return <div class="ambient" aria-hidden="true">{pair.map(s => s && <img key={s} src={s} alt="" onError={e => { e.target.style.display = 'none'; }} />)}</div>;
}
export function useRoom(src) {
  useEffect(() => {
    if (!src) return; let on = true;
    glow = src; prefs.set('glow', src); glowSubs.forEach(f => f());
    tone(src).then(t => {
      if (!on) return; const s = document.documentElement.style;
      const cur = parseFloat(s.getPropertyValue('--h')) || 50;
      const h = cur + ((t.h - cur + 540) % 360) - 180; // shortest way around the colour wheel
      s.setProperty('--h', h); s.setProperty('--k', t.k); prefs.set('tone', { h: ((h % 360) + 360) % 360, k: t.k });
    }).catch(() => {});
    return () => { on = false; };
  }, [src]);
}

// --- Text and time ---
export const ticks = 1e7;
export const runtime = t => { const m = Math.round(t / ticks / 60); return !t ? '' : m < 60 ? `${m} min` : `${Math.floor(m / 60)}h ${m % 60 ? `${m % 60}m` : ''}`.trim(); };
export const clock = s => { s = Math.max(0, Math.floor(s || 0)); const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, x = String(s % 60).padStart(2, '0'); return h ? `${h}:${String(m).padStart(2, '0')}:${x}` : `${m}:${x}`; };
export const iso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
export const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const fmt = o => { const f = new Intl.DateTimeFormat('en-GB', o); return d => f.format(d); };
export const dayLong = fmt({ weekday: 'long', day: 'numeric', month: 'long' }), dayShort = fmt({ weekday: 'short' }), monthYear = fmt({ month: 'long', year: 'numeric' }), monthShort = fmt({ month: 'short' }), hm = fmt({ hour: '2-digit', minute: '2-digit' });
export const cap = s => s.charAt(0).toUpperCase() + s.slice(1);
// Local air day. Without a time, the network's own date is all we can rely on.
export const airDay = e => e.hasTime && e.airstamp ? iso(new Date(e.airstamp)) : e.airdate;
export const relDay = key => {
  const [y, m, d] = key.split('-').map(Number), date = new Date(y, m - 1, d), n = new Date(), diff = Math.round((date - new Date(n.getFullYear(), n.getMonth(), n.getDate())) / 864e5);
  return diff === 0 ? 'today' : diff === 1 ? 'tomorrow' : diff === -1 ? 'yesterday' : dayLong(date);
};
export const until = key => { const [y, m, d] = key.split('-').map(Number), n = new Date(), k = Math.round((new Date(y, m - 1, d) - new Date(n.getFullYear(), n.getMonth(), n.getDate())) / 864e5); return k <= 0 ? ['Today', ''] : k === 1 ? ['Tomorrow', ''] : k < 60 ? [k, 'days'] : [Math.round(k / 30), 'months']; };
export const code = (s, n) => n == null ? (s ? `S${s} special` : 'Special') : s ? `S${s} E${n}` : `Special ${n}`;
export const epCode = i => code(i.ParentIndexNumber, i.IndexNumber);
export const progress = i => i.UserData?.PlayedPercentage || 0;
export const left = i => { const r = i.RunTimeTicks - (i.UserData?.PlaybackPositionTicks || 0); return i.UserData?.PlaybackPositionTicks ? `${runtime(r)} left` : runtime(i.RunTimeTicks); };

// --- Icons ---
const P = {
  down: <path d="M12 4v11M6.5 10 12 15.5 17.5 10M5 20h14" />,
  folder: <path d="M3.5 6.5h6l2 2.5h9v10h-17z" />, up: <path d="M12 19V5.5M6 11l6-6 6 6" />,
  lock: <path d="M6 11h12v8.5H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3" />,
  users: <><circle cx="9" cy="8.5" r="3.5" /><path d="M3 19.5c.6-3.6 3-5.5 6-5.5s5.4 1.9 6 5.5M15.5 5.3a3.5 3.5 0 0 1 0 6.4M18 14.6c1.6.9 2.6 2.5 3 4.9" /></>,
  clock: <><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 2" /></>, key: <><circle cx="8" cy="12" r="4" /><path d="M12 12h8.5v3M17 12v2.5" /></>,
  cast: <path d="M3.5 8V5.5h17v13H14M3.5 12a6.5 6.5 0 0 1 6.5 6.5M3.5 15.5a3 3 0 0 1 3 3M3.6 18.5h.01" />,
  more: <path d="M5.5 12h.01M12 12h.01M18.5 12h.01" stroke-width="3.4" />, list: <path d="M4 7h10M4 12h10M4 17h6M16 15.5l2 2 3.5-4" />, info: <><circle cx="12" cy="12" r="8.5" /><path d="M12 11v5M12 8h.01" /></>, undo: <path d="M8.5 5 4 9.5 8.5 14M4.5 9.5H14a5 5 0 0 1 0 10h-3" />,
  star: <path d="m12 4 2.4 5 5.6.7-4.1 3.8 1.1 5.5-5-2.7-5 2.7 1.1-5.5L4 9.7 9.6 9z" fill="currentColor" />,
  play: <path d="M7 4.5v15l12.5-7.5z" fill="currentColor" stroke="none" />, pause: <path d="M7 5h3.6v14H7zM13.4 5H17v14h-3.6z" fill="currentColor" stroke="none" />,
  search: <><circle cx="11" cy="11" r="6.5" /><path d="m16 16 4.5 4.5" /></>, check: <path d="m5 12.5 4.5 4.5L19 7.5" />, plus: <path d="M12 5v14M5 12h14" />, x: <path d="m6 6 12 12M18 6 6 18" />,
  left: <path d="m14.5 5-7 7 7 7" />, right: <path d="m9.5 5 7 7-7 7" />, home: <path d="M4 11 12 4.5 20 11v8.5h-5.5V14h-5v5.5H4z" />,
  film: <path d="M4 5.5h16v13H4zM8 5.5v13M16 5.5v13M4 12h4M16 12h4" />, tv: <path d="M3.5 6.5h17v11h-17zM8.5 20.5h7M9 3.5l3 3 3-3" />, cal: <path d="M4.5 6h15v13.5h-15zM4.5 10h15M8.5 3.5V7M15.5 3.5V7" />,
  heart: <path d="M12 19.5S4 15 4 9.3A4.2 4.2 0 0 1 12 7.6a4.2 4.2 0 0 1 8 1.7C20 15 12 19.5 12 19.5z" />, back10: <><path d="M5 12a7 7 0 1 0 2.2-5.1M7.5 3v4.2H11.7" /><path d="M10 10.2v4.6M13 11.2h2v2.6h-2z" /></>, fwd10: <><path d="M19 12a7 7 0 1 1-2.2-5.1M16.5 3v4.2H12.3" /><path d="M9.6 10.2v4.6M12.4 11.2h2v2.6h-2z" /></>,
  vol: <path d="M4 9.5v5h3.5L12 18.5v-13L7.5 9.5zM15.5 9a4.2 4.2 0 0 1 0 6M18 6.5a7.8 7.8 0 0 1 0 11" />, mute: <path d="M4 9.5v5h3.5L12 18.5v-13L7.5 9.5zM16 9.5l5 5M21 9.5l-5 5" />, subs: <path d="M3.5 6h17v12h-17zM7 11h4M13.5 11H17M7 14.5h6.5M16 14.5h1" />,
  full: <path d="M4.5 9V4.5H9M15 4.5h4.5V9M19.5 15v4.5H15M9 19.5H4.5V15" />, gear: <><circle cx="12" cy="12" r="3" /><path d="M12 3.5v3M12 17.5v3M3.5 12h3M17.5 12h3M6 6l2.1 2.1M15.9 15.9 18 18M18 6l-2.1 2.1M8.1 15.9 6 18" /></>, next: <path d="M6 5v14l10-7zM18.5 5v14" fill="currentColor" />, pip: <path d="M3.5 5.5h17v13h-17zM12 12h6v4.5h-6z" />,
};
export const Icon = ({ n, s = 22 }) => <svg width={s} height={s} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true">{P[n]}</svg>;

// --- Logo: a play button whose light lingers ---
export const Mark = ({ s = 30 }) => <svg class="mark" width={s * 1.23} height={s} viewBox="95 130 310 252" aria-hidden="true"><path d="M165.1 171.5A40.0 40.0 0 0 1 225.2 136.9L370.5 221.4A40.0 40.0 0 0 1 370.5 290.6L225.2 375.1A40.0 40.0 0 0 1 165.1 340.5z" fill="#7d3480"/><path d="M129.1 187.1A34.0 34.0 0 0 1 180.1 157.7L298.7 226.6A34.0 34.0 0 0 1 298.7 285.4L180.1 354.3A34.0 34.0 0 0 1 129.1 324.9z" fill="#ff7a59"/><path d="M95.1 204.7A28.0 28.0 0 0 1 137.1 180.5L225.4 231.8A28.0 28.0 0 0 1 225.4 280.2L137.1 331.5A28.0 28.0 0 0 1 95.1 307.3z" fill="#fff1e2"/></svg>;

// --- Messages ---
let toastSet = () => {}, toastT;
export const toast = (text, undo) => { toastSet({ text, undo }); clearTimeout(toastT); toastT = setTimeout(() => toastSet(null), undo ? 8000 : 4000); };
export function Toasts() { const [m, set] = useState(null); toastSet = set; return <div class="toast" role="status" data-on={!!m?.text}>{m?.text}{m?.undo && <button onClick={() => { set(null); m.undo(); }}>Undo</button>}</div>; }

// --- Context menu: right-click, long press, or the menu key on the keyboard ---
let menuSet = () => {};
const openMenu = (x, y, title, items, from) => menuSet({ x, y, title, items: items.filter(Boolean), from });
export const menuAt = (el, build) => { const r = el.getBoundingClientRect(), m = build(); openMenu(r.right, r.bottom + 6, m.title, m.items, el); };
let press = null, swallow = false;
export const menuOn = build => {
  const open = (x, y, el) => { const m = build(); openMenu(x, y, m.title, m.items, el); }, drop = () => { clearTimeout(press?.t); press = null; };
  return {
    onContextMenu: e => { if (e.shiftKey) return; e.preventDefault(); e.stopPropagation(); drop(); const r = e.currentTarget.getBoundingClientRect(), key = !e.clientX && !e.clientY; open(key ? r.left + 20 : e.clientX, key ? r.top + 20 : e.clientY, e.currentTarget); },
    onPointerDown: e => { swallow = false; if (e.pointerType !== 'touch') return; drop(); const { clientX: x, clientY: y, currentTarget: el } = e; press = { x, y, t: setTimeout(() => { press = null; swallow = true; open(x, y, el); }, 480) }; },
    onPointerMove: e => { if (press && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 10) drop(); }, onPointerUp: drop, onPointerCancel: drop,
    onClickCapture: e => { if (swallow) { swallow = false; e.preventDefault(); e.stopPropagation(); } },
  };
};
export function ContextMenu() {
  const [m, set] = useState(null), ref = useRef(); menuSet = set;
  const close = focus => { set(null); if (focus) m?.from?.focus?.({ preventScroll: true }); };
  useLayoutEffect(() => {
    if (!m) return; const el = ref.current, w = el.offsetWidth, h = el.offsetHeight;
    el.style.left = `${Math.max(10, Math.min(m.x, innerWidth - w - 10))}px`; el.style.top = `${Math.max(10, m.y + h > innerHeight - 10 ? Math.min(m.y - h, innerHeight - h - 10) : m.y)}px`; el.querySelector('button')?.focus({ preventScroll: true });
    const at = performance.now(), out = e => { if (!el.contains(e.target) && performance.now() - at > 60) close(); }, gone = () => performance.now() - at > 250 && close();
    const key = e => { const b = [...el.querySelectorAll('button')], i = b.indexOf(document.activeElement), to = { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: b.length - 1 }[e.key]; if (to !== undefined) { e.preventDefault(); b[(to + b.length) % b.length].focus(); } else if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); e.stopPropagation(); close(true); } };
    addEventListener('pointerdown', out, true); addEventListener('scroll', gone, { passive: true }); addEventListener('resize', gone); addEventListener('popstate', gone); el.addEventListener('keydown', key);
    return () => { removeEventListener('pointerdown', out, true); removeEventListener('scroll', gone); removeEventListener('resize', gone); removeEventListener('popstate', gone); el.removeEventListener('keydown', key); };
  }, [m]);
  return m && <div class="ctx" ref={ref} role="menu" aria-label={m.title} onContextMenu={e => e.preventDefault()}><p>{m.title}</p>
    {m.items.map((x, n) => x === '-' ? <hr key={n} /> : <button key={x.label} role="menuitem" onClick={() => { close(true); x.run(); }}><Icon n={x.icon} s={20} />{x.label}</button>)}</div>;
}
export const Problem = ({ error, retry }) => <div class="notice"><p>{error.message}</p>{retry && <button class="btn" onClick={retry}>Try again</button>}</div>;

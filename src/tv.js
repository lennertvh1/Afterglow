// The TV app shows these same screens in a web view, with a real Android player underneath.
// This file is the link to that app, plus moving around with a remote control.
const app = window.AfterglowTV;
export const isTv = !!app;
const subs = new Set();
// The app reports here: { type: 'time' | 'state' | 'ended' | 'error' | 'key', ... }
window.afterglowTV = e => subs.forEach(f => f(e));
export const onTv = f => { subs.add(f); return () => subs.delete(f); };
export const tv = { caps: () => JSON.parse(app.caps()), play: o => app.play(JSON.stringify(o)), control: (name, value) => app.control(name, String(value ?? '')), stop: () => app.control('stop', ''), server: () => app.server(), keyboard: () => app.keyboard() };

// What this TV can play by itself, in the shape the server expects.
export function tvProfile(max) {
  const c = tv.caps(), ranges = ['SDR', 'DOVIWithSDR', ...(c.hdr.includes('hdr10') ? ['HDR10', 'HDR10Plus', 'DOVIWithHDR10', 'DOVIWithHDR10Plus'] : []), ...(c.hdr.includes('hlg') ? ['HLG', 'DOVIWithHLG'] : []), ...(c.hdr.includes('dv') ? ['DOVI'] : [])].join('|'), v = c.video.join(), wide = [{ Condition: 'LessThanEqual', Property: 'Width', Value: String(c.maxWidth) }];
  return {
    Name: 'Afterglow TV', AnyAudioTrack: true, MaxStreamingBitrate: max,
    DirectPlayProfiles: [{ Type: 'Video', Container: 'mkv,mp4,m4v,mov,webm,ts', VideoCodec: v, AudioCodec: c.audio.join() }],
    TranscodingProfiles: [{ Type: 'Video', Protocol: 'hls', Container: 'mp4', VideoCodec: c.video.filter(x => x === 'h264' || x === 'hevc').join(), AudioCodec: c.audio.filter(x => ['aac', 'ac3', 'eac3'].includes(x)).join(), MaxAudioChannels: '6' }],
    CodecProfiles: [{ Type: 'Video', Codec: 'h264', Conditions: [{ Condition: 'LessThanEqual', Property: 'VideoBitDepth', Value: '8' }, ...wide] }, { Type: 'Video', Codec: 'hevc', Conditions: [{ Condition: 'LessThanEqual', Property: 'VideoBitDepth', Value: c.tenBit ? '10' : '8' }, { Condition: 'EqualsAny', Property: 'VideoRangeType', Value: ranges }, ...wide] }, { Type: 'Video', Codec: 'av1,vp9', Conditions: [{ Condition: 'EqualsAny', Property: 'VideoRangeType', Value: ranges }, ...wide] }],
    SubtitleProfiles: [{ Format: 'vtt', Method: 'External' }],
  };
}

// ---------- Moving with the arrows ----------
const PICK = 'a[href],button,input,select,textarea,[tabindex="0"]', SKIP = '.skip,.arrows,[disabled],[hidden],.bar-top .tv';
const shown = el => { if (el.matches(SKIP) || el.closest('.arrows,[inert]')) return false; const r = el.getBoundingClientRect(); return r.width > 1 && r.height > 1 && getComputedStyle(el).visibility !== 'hidden'; };
const scope = () => document.querySelector('dialog[open]') || document.querySelector('.ctx') || document.querySelector('.player .menu') || document.querySelector('.nextcard') || document.getElementById('app');
const all = () => [...scope().querySelectorAll(PICK)].filter(shown);
const bar = el => !!el.closest('.bar-top');
let held = null, backFn = null;
export const onBack = f => { backFn = f; return () => { if (backFn === f) backFn = null; }; };
export function focusOn(el, smooth) {
  if (!el) return; el.focus({ preventScroll: true });
  if (el.closest('.stage') || bar(el)) { scrollTo({ top: 0, behavior: smooth ? 'smooth' : 'auto' }); if (bar(el) || el.closest('.picker,.acts')) return; }
  el.scrollIntoView({ block: 'center', inline: 'center', behavior: smooth ? 'smooth' : 'auto' });
}
const first = () => { const s = scope(); return s.querySelector('[autofocus]') || [...s.querySelectorAll('.people button,.acts .main,.code input,.ctl .big')].find(shown) || all().find(e => !bar(e)) || all()[0]; };
export function step(dir, fast) {
  const from = document.activeElement, list = all(); if (!from || from === document.body || !list.includes(from)) return focusOn(first());
  const a = from.getBoundingClientRect(), side = dir === 'left' || dir === 'right'; let best = null, score = Infinity;
  for (const el of list) {
    if (el === from || from.contains(el)) continue; const b = el.getBoundingClientRect();
    const gap = { left: a.left - b.right, right: b.left - a.right, up: a.top - b.bottom, down: b.top - a.bottom }[dir], past = { left: a.left > b.left, right: b.right > a.right, up: a.top > b.top, down: b.bottom > a.bottom }[dir];
    if (!past || gap < -Math.min(side ? a.width : a.height, side ? b.width : b.height) * .5) continue;
    const overlap = side ? Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) : Math.min(a.right, b.right) - Math.max(a.left, b.left);
    if (side && overlap <= 0) continue; // left and right stay in the same row
    if (bar(el) !== bar(from) && side) continue;
    const off = side ? 0 : overlap > 0 ? 0 : -overlap, outside = side ? 0 : Math.max(0, -b.right, b.left - innerWidth), n = Math.max(0, gap) * (side ? 1 : 3) + off + outside * 2 + (bar(el) && !bar(from) ? 1e5 : 0); // the menu bar floats, so it comes after everything above
    if (n < score) { score = n; best = el; }
  }
  if (best) focusOn(best, !fast);
}
// Going back returns to the card you came from.
const last = new Map(), mark = el => el.getAttribute('href') || el.getAttribute('aria-label') || el.textContent.slice(0, 60);
let path = null, until = 0;
function settle() {
  if (location.pathname !== path) { path = location.pathname; until = Date.now() + 4000; }
  const el = document.activeElement; if (el && el !== document.body && el !== document.getElementById('content') && scope().contains(el) && shown(el)) return;
  const want = last.get(path), hit = want && Date.now() < until ? all().filter(e => mark(e) === want.m)[Math.max(0, want.n)] : null; if (hit) return focusOn(hit); if (want && Date.now() < until - 2500) return;
  if (document.querySelector('.loading') || document.querySelector('.player')) return; const f = first(); if (f) focusOn(f);
}
export const goBack = () => {
  if (backFn?.()) return true; const d = document.querySelector('dialog[open]'); if (d) { d.close(); return true; }
  if (document.querySelector('.ctx')) { document.querySelector('.ctx button').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); return true; }
  if (location.pathname === '/' || !history.state?.app) { if (location.pathname !== '/' && location.pathname !== '/who') { history.replaceState(null, '', '/'); dispatchEvent(new PopStateEvent('popstate')); return true; } return false; } history.back(); return true;
};
export function startTv() {
  if (!isTv) return; document.documentElement.classList.add('tv'); document.querySelector('meta[name=viewport]').content = 'width=1280'; window.afterglowBack = goBack;
  addEventListener('focusin', e => { if (!e.target.closest('.player,dialog,.ctx')) { const m = mark(e.target); last.set(location.pathname, { m, n: all().filter(x => mark(x) === m).indexOf(e.target) }); } });
  addEventListener('scroll', () => document.documentElement.toggleAttribute('data-deep', scrollY > 90), { passive: true });
  addEventListener('keydown', e => {
    if (e.defaultPrevented || document.querySelector('.player') && !document.querySelector('.player .menu,.nextcard')) return; const t = e.target, dir = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' }[e.key], text = t.matches?.('input:not([type=checkbox]):not([type=range])');
    if (dir) { if (document.querySelector('.ctx') && (dir === 'up' || dir === 'down')) return; if (text && (dir === 'left' || dir === 'right') && t.value) return; if (t.matches?.('input[type=range]') && (dir === 'left' || dir === 'right')) return; e.preventDefault(); return step(dir, e.repeat); }
    if (e.key !== 'Enter') return; if (text) { tv.keyboard(); return; }
    e.preventDefault(); if (e.repeat || held) return; const el = document.activeElement; // hold for the menu, like a right click
    held = { el, t: setTimeout(() => { if (!held) return; held.done = true; el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })); }, 550) };
  });
  addEventListener('keyup', e => { if (e.key !== 'Enter' || !held) return; const h = held; held = null; clearTimeout(h.t); if (!h.done && h.el.isConnected) { if (h.el.matches('select')) h.el.showPicker?.(); else h.el.click(); } });
  setInterval(settle, 150);
}

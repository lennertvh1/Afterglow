import { useEffect, useRef, useState } from 'preact/hooks';
import { api, logout, own, prefs, session } from './api.js';
import { A, toast } from './lib.jsx';
import { LANGUAGES, change, useSettings } from './settings.js';
import { AccountSettings } from './account.jsx';
import { desk, isOffline } from './desk.js';
import { captionStyle } from './player-ui.jsx';

const Row = ({ title, help, children }) => <div class="row"><div><h3>{title}</h3>{help && <p class="sub">{help}</p>}</div>{children}</div>;
const set = (k, v) => change(k, v, e => toast(`Not saved: ${e.message}`));
const Switch = ({ k, title, help }) => { const s = useSettings(); return <label class="row switch"><div><h3>{title}</h3>{help && <p class="sub">{help}</p>}</div><input type="checkbox" role="switch" checked={s[k]} onChange={e => set(k, e.target.checked)} /></label>; };
const Pick = ({ title, help, value, options, onPick }) => <Row title={title} help={help}><div class="seasons" role="group" aria-label={title}>{options.map(([v, n]) => <button key={v} aria-pressed={value === v} onClick={() => onPick(v)}>{n}</button>)}</div></Row>;
const Choose = ({ title, help, value, options, onPick }) => <label class="row"><div><h3>{title}</h3>{help && <p class="sub">{help}</p>}</div><span class="pill"><select value={value} onChange={e => onPick(e.target.value)}>{options.map(([v, n]) => <option key={v} value={v}>{n}</option>)}</select></span></label>;

// The menu next to the settings: made from the headings on the page, so it is always complete.
function SideMenu({ page }) {
  const [list, setList] = useState([]), [cur, setCur] = useState(0), hold = useRef(false), nav = useRef(), all = () => [...page.current.querySelectorAll('.sections > section')];
  useEffect(() => {
    const read = () => setList(l => { const n = all().map(x => x.querySelector('h2').textContent); return n.join('|') === l.join('|') ? l : n; }), o = new MutationObserver(read); read(); o.observe(page.current.querySelector('.sections'), { childList: true });
    const line = () => innerWidth <= 900 ? 190 : 170, spy = () => { if (hold.current) return; const l = all(), end = scrollY > 0 && innerHeight + scrollY >= document.documentElement.scrollHeight - 4; setCur(end ? l.length - 1 : Math.max(0, l.findLastIndex(x => x.getBoundingClientRect().top <= line()))); };
    // After a click the chosen name stays lit, also when the page cannot scroll that far; scrolling yourself takes over again.
    const free = () => { hold.current = false; }; spy(); addEventListener('scroll', spy, { passive: true }); addEventListener('resize', spy); for (const e of ['wheel', 'touchmove', 'keydown']) addEventListener(e, free, { passive: true });
    return () => { o.disconnect(); removeEventListener('scroll', spy); removeEventListener('resize', spy); for (const e of ['wheel', 'touchmove', 'keydown']) removeEventListener(e, free); };
  }, []);
  useEffect(() => { const n = nav.current, b = n?.children[cur]; if (b && n.scrollWidth > n.clientWidth) n.scrollTo({ left: b.offsetLeft - (n.clientWidth - b.offsetWidth) / 2, behavior: 'smooth' }); }, [cur, list]);
  const to = i => { const x = all()[i], h = x.querySelector('h2'); hold.current = true; setCur(i); h.tabIndex = -1; h.focus({ preventScroll: true }); x.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' }); };
  return <nav class="side" aria-label="Settings" ref={nav}>{list.map((n, i) => <button key={n} aria-current={i === cur ? 'true' : undefined} onClick={() => to(i)}>{n}</button>)}</nav>;
}
// New episodes: a notification on phones and browsers (Web Push), or from the app on Windows and Mac.
function Notifications() {
  const st = own.state, [n, setN] = useState(null), [sub, setSub] = useState(null), [busy, setBusy] = useState(false), ios = /iPhone|iPad/.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent)), home = matchMedia('(display-mode: standalone)').matches;
  const can = 'serviceWorker' in navigator && 'PushManager' in window && window.isSecureContext && !desk;
  useEffect(() => { api.news().then(setN).catch(() => {}); if (can) navigator.serviceWorker.getRegistration('/').then(r => r?.pushManager.getSubscription()).then(x => setSub(x || null)).catch(() => {}); }, []);
  const on = async () => { setBusy(true); try { if (await Notification.requestPermission() !== 'granted') throw new Error('Notifications are blocked for this site. Allow them in the settings of your browser.'); await navigator.serviceWorker.register('/sw.js', { scope: '/' }); const r = await navigator.serviceWorker.ready, x = await r.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: n.key }); await api.pushAdd(x.toJSON()); setSub(x); toast('Notifications are on for this device'); } catch (e) { toast(e.message); } setBusy(false); };
  const off = async () => { setBusy(true); try { await api.pushDrop(sub.endpoint); await sub.unsubscribe(); setSub(null); toast('Notifications are off for this device'); } catch (e) { toast(e.message); } setBusy(false); };
  const test = () => api.pushTest().then(r => toast(r.sent ? 'Test sent' : 'No device received it. Turn notifications off and on again.')).catch(e => toast(e.message));
  return <section class="panel"><h2>Notifications</h2>
    <Switch k="notify" title="New episodes" help="When a new episode is added of a show you watch or have in your list." />
    {desk ? <Row title="This computer" help="The Afterglow app shows them while it is open." />
      : can ? <Row title="This device" help={sub ? 'They arrive here, also when Afterglow is closed.' : 'Get them here, also when Afterglow is closed.'}>{sub ? <span class="acts"><button class="btn small" onClick={test}>Send a test</button><button class="btn small" disabled={busy} onClick={off}>Turn off</button></span> : <button class="btn small" disabled={busy || !n} onClick={on}>Turn on</button>}</Row>
      : ios && window.isSecureContext && !home ? <Row title="This device" help="On iPhone and iPad they only work after you add Afterglow to your Home Screen: tap Share, then Add to Home Screen, and open it from there." />
      : <Row title="This device" help={st.address ? `Browsers only allow notifications on a secure address. Open Afterglow at ${st.address.replace('https://', '')} to turn them on.` : 'Browsers only allow notifications when Afterglow has a secure https address.'}>{st.address && <a class="btn small" href={`${st.address}/settings`}>Open</a>}</Row>}</section>;
}
// The app for Windows and Mac keeps itself up to date.
function AppVersion() {
  const [u, setU] = useState(null); useEffect(() => { const read = () => desk.update().then(setU).catch(() => {}); read(); return desk.on(e => e.type === 'update' && read()); }, []);
  if (!u) return null; const say = { ready: `Version ${u.version} is ready.`, downloading: `Downloading version ${u.version}.`, checking: 'Looking for a new version.', none: 'Up to date.', error: u.error, off: 'Updates are installed by hand on this system.' }[u.state] || '';
  return <Row title={`Afterglow app ${u.current}`} help={say}>{u.state === 'ready' ? <button class="btn small main" onClick={() => desk.install().catch(e => toast(e.message))}>Restart and update</button> : u.state !== 'off' && <button class="btn small" disabled={u.state === 'checking' || u.state === 'downloading'} onClick={() => desk.check().then(setU).catch(e => toast(e.message))}>Check now</button>}</Row>;
}
export function Settings() {
  const page = useRef();
  const s = useSettings(), [q, setQ] = useState(() => prefs.get('quality', 200e6)), [qa, setQa] = useState(() => prefs.get('qualityAway', 8e6));
  useEffect(() => { document.title = 'Settings | Afterglow'; }, []);
  return <div class="page settings" ref={page}><header class="head"><h1>Settings</h1></header><SideMenu page={page} /><div class="sections">
    <section class="panel"><h2>Playback</h2>
      <Switch k="autoplay" title="Autoplay next episode" help="Starts the next episode when the countdown runs out." />
      <Pick title="Show the next episode" help="How long before the end, for episodes without known credits." value={s.nextCard} onPick={v => set('nextCard', v)} options={[[15, '15 s'], [30, '30 s'], [45, '45 s'], [60, '60 s']]} />
      <Pick title="Countdown at the credits" help="Used when the start of the credits is known." value={s.countdown} onPick={v => set('countdown', v)} options={[[5, '5 s'], [10, '10 s'], [15, '15 s']]} />
      <Switch k="skipIntro" title="Skip intros automatically" help="Works when the place of the intro is known." />
      <Pick title={own.state?.address ? 'Quality at home' : 'Quality on this device'} help="Lower this if playback stutters." value={q} onPick={v => { prefs.set('quality', v); setQ(v); }} options={[[200e6, 'Original'], [20e6, '20 Mbps'], [8e6, '8'], [4e6, '4'], [1.5e6, '1.5']]} />
      {own.state?.address && <Pick title="Quality away from home" help="Over the internet, the upload speed of your home connection is the limit." value={qa} onPick={v => { prefs.set('qualityAway', v); setQa(v); }} options={[[20e6, '20 Mbps'], [8e6, '8'], [4e6, '4'], [1.5e6, '1.5']]} />}
    </section>
    <section class="panel"><h2>Languages</h2>
      <Choose title="Audio" value={s.audio} onPick={v => set('audio', v)} options={[['', 'Default'], ...LANGUAGES]} />
      <Choose title="Subtitles" help="If a video does not have this language, the default of the file applies." value={s.subs} onPick={v => set('subs', v)} options={[['', 'Default'], ['off', 'Off'], ...LANGUAGES]} />
    </section>
    <section class="panel"><h2>Subtitle style</h2>
      <div class="preview"><div class="caps" data-bg={s.subBg} style={captionStyle(s)}><p><span>You can read this from the couch.</span></p></div></div>
      <Pick title="Size" value={s.subSize} onPick={v => set('subSize', v)} options={[[80, 'Small'], [100, 'Normal'], [125, 'Large'], [150, 'Extra large']]} />
      <Pick title="Height" value={s.subLift} onPick={v => set('subLift', v)} options={[[4, 'Low'], [10, 'Normal'], [16, 'High'], [24, 'Highest']]} />
      <Pick title="Colour" value={s.subColor} onPick={v => set('subColor', v)} options={[['white', 'White'], ['yellow', 'Yellow']]} />
      <Switch k="subBg" title="Background behind subtitles" />
    </section>
    {own.state && !isOffline() && <Notifications />}
    {desk && <section class="panel"><h2>App</h2><AppVersion /></section>}
    {isOffline() ? <section class="panel"><h2>Account</h2><Row title={session.user.name} help="You are offline. Profiles, security and the library are back when you are connected."><button class="btn small" onClick={() => desk.go('online').catch(e => toast(e.message))}>Try to connect</button></Row></section> : own.state ? <AccountSettings /> : <section class="panel"><h2>Account</h2><Row title={session.user.name} help="Settings are saved to your account and follow you to other devices."><span class="acts"><A class="btn small" href="/who">Switch user</A><button class="btn small" onClick={logout}>Sign out</button></span></Row></section>}
  </div></div>;
}

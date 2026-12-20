import { useEffect, useRef, useState } from 'preact/hooks';
import { logout, own, prefs, session } from './api.js';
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
export function Settings() {
  const page = useRef();
  const s = useSettings(), [q, setQ] = useState(() => prefs.get('quality', 200e6));
  useEffect(() => { document.title = 'Settings | Afterglow'; }, []);
  return <div class="page settings" ref={page}><header class="head"><h1>Settings</h1></header><SideMenu page={page} /><div class="sections">
    <section class="panel"><h2>Playback</h2>
      <Switch k="autoplay" title="Autoplay next episode" help="Starts the next episode when the countdown runs out." />
      <Pick title="Show the next episode" help="How long before the end, for episodes without known credits." value={s.nextCard} onPick={v => set('nextCard', v)} options={[[15, '15 s'], [30, '30 s'], [45, '45 s'], [60, '60 s']]} />
      <Pick title="Countdown at the credits" help="Used when the start of the credits is known." value={s.countdown} onPick={v => set('countdown', v)} options={[[5, '5 s'], [10, '10 s'], [15, '15 s']]} />
      <Switch k="skipIntro" title="Skip intros automatically" help="Works when the place of the intro is known." />
      <Pick title="Quality on this device" help="Lower this if playback stutters." value={q} onPick={v => { prefs.set('quality', v); setQ(v); }} options={[[200e6, 'Original'], [20e6, '20 Mbps'], [8e6, '8'], [4e6, '4'], [1.5e6, '1.5']]} />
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
    {isOffline() ? <section class="panel"><h2>Account</h2><Row title={session.user.name} help="You are offline. Profiles, security and the library are back when you are connected."><button class="btn small" onClick={() => desk.go('online').catch(e => toast(e.message))}>Try to connect</button></Row></section> : own.state ? <AccountSettings /> : <section class="panel"><h2>Account</h2><Row title={session.user.name} help="Settings are saved to your account and follow you to other devices."><span class="acts"><A class="btn small" href="/who">Switch user</A><button class="btn small" onClick={logout}>Sign out</button></span></Row></section>}
  </div></div>;
}

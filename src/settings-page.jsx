import { useEffect, useState } from 'preact/hooks';
import { logout, own, prefs, session } from './api.js';
import { A, toast } from './lib.jsx';
import { LANGUAGES, change, useSettings } from './settings.js';
import { AccountSettings } from './account.jsx';
import { captionStyle } from './player-ui.jsx';

const Row = ({ title, help, children }) => <div class="row"><div><h3>{title}</h3>{help && <p class="sub">{help}</p>}</div>{children}</div>;
const set = (k, v) => change(k, v, e => toast(`Not saved: ${e.message}`));
const Switch = ({ k, title, help }) => { const s = useSettings(); return <label class="row switch"><div><h3>{title}</h3>{help && <p class="sub">{help}</p>}</div><input type="checkbox" role="switch" checked={s[k]} onChange={e => set(k, e.target.checked)} /></label>; };
const Pick = ({ title, help, value, options, onPick }) => <Row title={title} help={help}><div class="seasons" role="group" aria-label={title}>{options.map(([v, n]) => <button key={v} aria-pressed={value === v} onClick={() => onPick(v)}>{n}</button>)}</div></Row>;
const Choose = ({ title, help, value, options, onPick }) => <label class="row"><div><h3>{title}</h3>{help && <p class="sub">{help}</p>}</div><span class="pill"><select value={value} onChange={e => onPick(e.target.value)}>{options.map(([v, n]) => <option key={v} value={v}>{n}</option>)}</select></span></label>;

export function Settings() {
  const s = useSettings(), [q, setQ] = useState(() => prefs.get('quality', 200e6));
  useEffect(() => { document.title = 'Settings | Afterglow'; }, []);
  return <div class="page settings"><header class="head"><h1>Settings</h1></header>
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
    {own.state ? <AccountSettings /> : <section class="panel"><h2>Account</h2><Row title={session.user.name} help="Settings are saved to your account and follow you to other devices."><span class="acts"><A class="btn small" href="/who">Switch user</A><button class="btn small" onClick={logout}>Sign out</button></span></Row></section>}
  </div>;
}

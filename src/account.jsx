// Accounts and profiles for Afterglow without Jellyfin.
import { useEffect, useRef, useState } from 'preact/hooks';
import { auth, own, session } from './api.js';
import { Icon, Mark, go, hm, dayLong, menuAt, toast } from './lib.jsx';
import { Face } from './pages.jsx';
import { isTv, tv } from './tv.js';

const HUES = [25, 55, 95, 150, 195, 250, 300, 345];
const Field = ({ label, help, ...p }) => <label class="field"><span>{label}</span><input required {...p} />{help && <small>{help}</small>}</label>;
// One form: shows what went wrong and cannot be sent twice.
function Form({ title, text, action, busyText, onDo, children, extra }) {
  const [err, setErr] = useState(null), [busy, setBusy] = useState(false);
  const submit = async e => { e.preventDefault(); if (busy) return; setBusy(true); setErr(null); try { await onDo(Object.fromEntries(new FormData(e.currentTarget))); } catch (x) { setErr(x.message); } setBusy(false); };
  return <form onSubmit={submit}><h1>{title}</h1>{text && <p class="quiet">{text}</p>}{children}{err && <p class="error" role="alert">{err}</p>}<div class="acts"><button class="btn main" disabled={busy}>{busy ? busyText : action}</button>{extra}</div></form>;
}
const same = f => { if (f.password !== f.again) throw new Error('The two passwords are not the same.'); };
const NewPassword = ({ first = 'Password' }) => <><Field label={first} name="password" type="password" autoComplete="new-password" minLength="12" maxLength="256" help="At least 12 characters. A short sentence works well." /><Field label="Repeat password" name="again" type="password" autoComplete="new-password" /></>;
const enter = () => go('/', true);

async function withPasskey() {
  const { startAuthentication } = await import('@simplewebauthn/browser'), { options, ticket } = await auth('/passkey/ask', 'POST', {});
  let response; try { response = await startAuthentication({ optionsJSON: options }); } catch { throw new Error('No passkey was used. Try again, or use your password.'); }
  await auth('/passkey/signin', 'POST', { response, ticket }); enter();
}

// One box per digit. Underneath is a single normal field, so pasting, backspace and screen readers just work.
function CodeBoxes({ onRight, len: LEN = 8, label = 'Setup code', check: ask = code => auth('/setup/check', 'POST', { code }) }) {
  const ref = useRef(), [v, setV] = useState(''), [state, setState] = useState('idle'), [err, setErr] = useState(null), [wait, setWait] = useState(0), [focus, setFocus] = useState(false);
  useEffect(() => { if (state === 'idle' && !wait) ref.current.focus(); }, [state, wait]);
  useEffect(() => { if (!wait) return; const t = setTimeout(() => { setWait(wait - 1); if (wait === 1) setErr(null); }, 1000); return () => clearTimeout(t); }, [wait]);
  const check = async code => {
    setState('busy'); setErr(null);
    try { const r = await ask(code); setState('right'); setTimeout(() => onRight(code, r), 650); }
    catch (e) { setState('wrong'); setErr(e.message); setTimeout(() => { setV(''); setState('idle'); setWait(e.wait || 0); }, 600); }
  };
  const input = e => { const d = e.currentTarget.value.replace(/\D/g, '').slice(0, LEN); e.currentTarget.value = d; setV(d); if (d) setErr(null); if (d.length === LEN) check(d); };
  const end = e => { const n = e.currentTarget.value.length; if (e.currentTarget.selectionStart !== n) e.currentTarget.setSelectionRange(n, n); }, off = state !== 'idle' || wait > 0;
  return <><div class="code" data-len={LEN} data-state={state} data-off={wait > 0}>
    <input ref={ref} value={v} onInput={input} onSelect={end} onFocus={() => setFocus(true)} onBlur={() => setFocus(false)} readOnly={state !== 'idle'} disabled={wait > 0} inputMode="numeric" autoComplete="off" spellcheck={false} aria-label={`${label}, ${LEN} digits`} aria-invalid={state === 'wrong'} aria-describedby="code-status" />
    <div aria-hidden="true">{[...Array(LEN)].map((_, n) => <i key={n} data-on={focus && !off && n === v.length} data-full={n < v.length}>{v[n]}</i>)}</div></div>
    <p id="code-status" class={err && !wait ? 'error' : 'quiet'} role="status">{state === 'busy' ? 'Checking' : state === 'right' ? 'That’s the one' : wait ? `Too many attempts. Try again in ${wait < 90 ? `${wait} ${wait === 1 ? 'second' : 'seconds'}` : `${Math.ceil(wait / 60)} minutes`}.` : err || 'It is checked when you enter the last digit.'}</p></>;
}
// On a TV: a code and a QR code instead of typing a password with the remote.
function TvSignIn({ onType }) {
  const [c, setC] = useState(null), [qr, setQr] = useState(null), [err, setErr] = useState(null), [round, setRound] = useState(0), here = `${location.host}/link`;
  useEffect(() => {
    let on = true, t; const again = ms => { t = setTimeout(() => on && setRound(n => n + 1), ms); };
    auth('/tv/start', 'POST', {}).then(x => {
      if (!on) return; setC(x.code); setErr(null); import('qrcode-generator').then(m => { const q = (m.default?.default || m.default || m)(0, 'M'); q.addData(`${location.origin}/link#${x.code}`); q.make(); if (on) setQr(q.createSvgTag({ cellSize: 4, margin: 3, scalable: true })); });
      const poll = async () => { try { const r = await auth('/tv/poll', 'POST', { token: x.token }); if (!on) return; if (!r.waiting) return enter(); t = setTimeout(poll, 2000); } catch (e) { if (!on) return; e.status === 410 ? again(0) : (t = setTimeout(poll, 4000)); } }; t = setTimeout(poll, 2000);
    }).catch(e => { if (on) { setErr(e.message); again(6000); } });
    return () => { on = false; clearTimeout(t); };
  }, [round]);
  return <div class="pairing"><div><h1>Sign in with your phone</h1><ol><li>Scan the code, or open <b>{here}</b> on your phone or computer.</li><li>Check that it shows these digits, and approve this TV.</li></ol>
    <p class="digits" aria-label={c ? `Code ${c.split('').join(' ')}` : 'Loading'}>{(c || '      ').split('').map((x, n) => <i key={n}>{x}</i>)}</p>{err && <p class="error" role="alert">{err}</p>}
    <div class="acts"><button class="btn" onClick={onType}>Type a password instead</button><button class="btn" onClick={() => tv.server()}>Other server</button></div></div><div class="qr" aria-hidden="true" dangerouslySetInnerHTML={{ __html: qr || '' }} /></div>;
}
// On the phone: approve the TV that shows this code.
function LinkTv() {
  const [code, setCode] = useState(null), [d, setD] = useState(null), [done, setDone] = useState(false), [err, setErr] = useState(null), from = location.hash.replace(/\D/g, '').slice(0, 6), look = c => auth('/tv/look', 'POST', { code: c });
  useEffect(() => { if (from.length === 6) look(from).then(x => { setD(x); setCode(from); }).catch(e => setErr(e.message)); }, []);
  if (done) return <div class="first"><h1>Your TV is signed in</h1><p class="quiet">Choose a profile on the TV and start watching.</p><div class="acts"><button class="btn main" onClick={enter}>Done</button></div></div>;
  if (code && d) return <Form title="Sign in this TV?" text="Only approve it when your own TV shows this code right now. It gets access to your account." action="Approve" busyText="Approving" onDo={async () => { await sure(() => auth('/tv/approve', 'POST', { code })); setDone(true); }} extra={<button type="button" class="btn" onClick={enter}>Cancel</button>}><p class="digits">{code.split('').map((x, n) => <i key={n}>{x}</i>)}</p><p>{d.device}, {d.ip}</p></Form>;
  return <div class="first"><h1>Sign in a TV</h1><p class="quiet">Enter the 6 digits your TV shows.</p>{err && <p class="error" role="alert">{err}</p>}<CodeBoxes len={6} label="TV code" check={look} onRight={(c, x) => { setD(x); setCode(c); }} /></div>;
}
function Setup() {
  const [code, setCode] = useState(null);
  if (!code) return <div class="first"><h1>Welcome to Afterglow</h1><p class="quiet">Enter the setup code from the log of the Afterglow container. That way only someone with access to the server can set it up.</p><CodeBoxes onRight={setCode} /></div>;
  return <Form title="Create your account" text="You will be the owner: you choose the folders and invite other people." action="Create account" busyText="Creating account" onDo={async f => { same(f); try { await auth('/setup', 'POST', { ...f, code }); } catch (e) { if (e.status === 403) { setCode(null); toast(e.message); return; } throw e; } enter(); }}>
    <Field label="Name" name="name" autoComplete="username" autoCapitalize="none" maxLength="32" autoFocus /><NewPassword /></Form>;
}

export function Gate({ path }) {
  const s = own.state, code = path === '/join' ? location.hash.slice(1) : '', link = path === '/link' && s.account, [typing, setTyping] = useState(false); const [err, setErr] = useState(null);
  useEffect(() => { document.title = s.account ? 'Who’s watching? | Afterglow' : 'Afterglow'; }, [s.account]);
  const inner = s.setup ? <Setup />
    : code ? <Form title="Join Afterglow" text="You have been invited. Choose a name and a password for your own account." action="Create account" busyText="Creating account" onDo={async f => { same(f); await auth('/join', 'POST', { ...f, code }); enter(); }}>
      <Field label="Name" name="name" autoComplete="username" autoCapitalize="none" maxLength="32" autoFocus /><NewPassword /></Form>
    : link ? <LinkTv />
    : !s.account && isTv && !typing ? <TvSignIn onType={() => setTyping(true)} />
    : !s.account ? <Form title="Sign in" action="Sign in" busyText="Signing in" onDo={async f => { await auth('/signin', 'POST', f); if (path === '/link') return; enter(); }} extra={s.passkeys && window.PublicKeyCredential && <button type="button" class="btn" onClick={() => withPasskey().catch(e => setErr(e.message))}><Icon n="key" />Use a passkey</button>}>
      <Field label="Name" name="name" autoComplete="username" autoCapitalize="none" autoFocus /><Field label="Password" name="password" type="password" autoComplete="current-password" />{err && <p class="error" role="alert">{err}</p>}</Form>
    : s.choose && s.profile && path !== '/who' ? <FirstFolders />
    : <Profiles />;
  return <main class="door"><div class="lobby panel" data-form={!s.account || !!code || !!link || (s.choose && !!s.profile && path !== '/who')}><Mark s={64} />{inner}</div></main>;
}

function Profiles() {
  const s = own.state, [edit, setEdit] = useState(null), [manage, setManage] = useState(false), [pin, setPin] = useState(null);
  const pick = async (p, code) => { await auth(`/profiles/${p.id}/pick`, 'POST', { pin: code }); enter(); };
  if (pin) return <Pin p={pin} onPin={code => pick(pin, code)} onBack={() => setPin(null)} />;
  if (edit) return <EditProfile p={edit} done={() => setEdit(null)} />;
  return <><h1>{manage ? 'Edit profiles' : 'Who’s watching?'}</h1><div class="people">
    {s.profiles.map(p => <button key={p.id} onClick={() => manage ? setEdit(p) : p.locked ? setPin(p) : pick(p).catch(e => toast(e.message))}><Face u={p} /><span>{p.locked && <Icon n="lock" s={15} />}{p.name}</span></button>)}
    {s.profiles.length < 8 && <button onClick={() => setEdit({ hue: HUES[s.profiles.length % 8] })}><span class="face add"><Icon n="plus" s={40} /></span><span>New profile</span></button>}</div>
    <div class="acts"><button class="btn" onClick={() => setManage(!manage)}>{manage ? 'Done' : 'Edit profiles'}</button><button class="btn" onClick={() => auth('/signout', 'POST', {}).then(enter).catch(e => toast(e.message))}>Sign out</button></div></>;
}
function Pin({ p, onPin, onBack }) {
  const ref = useRef(), [err, setErr] = useState(null); useEffect(() => ref.current.focus(), []);
  const go_ = async e => { e.preventDefault(); try { await onPin(ref.current.value); } catch (x) { setErr(x.message); ref.current.value = ''; ref.current.focus(); } };
  return <form class="pin" onSubmit={go_}><Face u={p} /><h1>{p.name}</h1><label class="field"><span>PIN</span><input ref={ref} type="password" inputMode="numeric" pattern="[0-9]*" autoComplete="off" maxLength="8" required /></label>{err && <p class="error" role="alert">{err}</p>}<div class="acts"><button class="btn main">Open profile</button><button type="button" class="btn" onClick={onBack}>Back</button></div></form>;
}
function EditProfile({ p, done }) {
  const [hue, setHue] = useState(p.hue), [name, setName] = useState(p.name || ''), made = !p.id, [unlock, setUnlock] = useState(false);
  const save = async f => { const b = { name, hue, ...(unlock ? { pin: null } : f.pin ? { pin: f.pin } : {}) }; await sure(() => auth(made ? '/profiles' : `/profiles/${p.id}`, made ? 'POST' : 'PUT', b)); done(); };
  return <Form title={made ? 'New profile' : 'Edit profile'} text="Every profile has its own history, list and settings." action="Save" busyText="Saving" onDo={save} extra={<><button type="button" class="btn" onClick={done}>Back</button>{!made && own.state.profiles.length > 1 && <button type="button" class="btn" onClick={e => menuAt(e.currentTarget, () => ({ title: `${p.name}’s history and list will be gone`, items: [{ icon: 'x', label: `Delete ${p.name}`, run: () => sure(() => auth(`/profiles/${p.id}`, 'DELETE')).then(done).catch(x => toast(x.message)) }] }))}>Delete</button>}</>}>
    <div class="dress"><Face u={{ name: name || '?', hue }} /><div role="group" aria-label="Colour">{HUES.map(h => <button type="button" key={h} aria-pressed={hue === h} aria-label={`Colour ${HUES.indexOf(h) + 1}`} style={{ '--fh': h }} onClick={() => setHue(h)} />)}</div></div>
    <Field label="Name" value={name} onInput={e => setName(e.target.value)} maxLength="32" autoFocus autoComplete="off" />
    {p.locked && <label class="tick"><input type="checkbox" checked={unlock} onChange={e => setUnlock(e.target.checked)} />Remove the PIN</label>}
    {!unlock && <Field label={p.locked ? 'New PIN (optional)' : 'PIN (optional)'} name="pin" required={false} type="password" inputMode="numeric" pattern="[0-9]{4,8}" title="4 to 8 digits" autoComplete="off" maxLength="8" help="4 to 8 digits, asked when someone opens this profile." />}</Form>;
}

// ---------- Media folders ----------
const KINDS = [['shows', 'Shows', 'tv', 'One folder per show works best, such as Shows / MobLand (2025) / Season 1.'], ['movies', 'Movies', 'film', 'One folder per movie, or loose files. A year in the name helps.']];
function Browse({ kind, start, onPick, onClose }) {
  const ref = useRef(), [d, setD] = useState(null), [err, setErr] = useState(null), name = kind === 'shows' ? 'shows' : 'movies';
  const open = p => auth(`/folders/browse${p ? `?path=${encodeURIComponent(p)}` : ''}`).then(r => { setD(r); setErr(null); }).catch(e => { if (!d && p) open(); else setErr(e.message); });
  useEffect(() => { ref.current.showModal(); open(start); }, []);
  return <dialog class="sheet folders" ref={ref} onClose={onClose} onClick={e => e.target === ref.current && ref.current.close()}><div>
    <header><h2>Where are your {name}?</h2><button type="button" class="ico" onClick={() => ref.current.close()} aria-label="Close"><Icon n="x" /></button></header>
    <p class="path" aria-live="polite">{d?.path || 'All locations'}</p>{err && <p class="error" role="alert">{err}</p>}
    <ul>{(d?.parent || d?.list) && <li><button type="button" onClick={() => open(d.parent)}><Icon n="up" />Up one folder</button></li>}{d?.dirs.map(x => <li key={x.path}><button type="button" onClick={() => open(x.path)}><Icon n="folder" />{x.name}</button></li>)}</ul>
    {d?.path && !d.dirs.length && <p class="quiet">{d.videos ? `${d.videos} ${d.videos === 1 ? 'video' : 'videos'} in this folder.` : 'This folder is empty.'}</p>}
    <div class="acts"><button type="button" class="btn main" disabled={!d?.path} onClick={() => { onPick(d.path); ref.current.close(); }}>Use this folder</button></div></div></dialog>;
}
function FolderLists({ value, onChange }) {
  const [pick, setPick] = useState(null);
  return <>{KINDS.map(([k, title, icon, help]) => <div class="where" key={k}><h3>{title}</h3><p class="sub">{help}</p><ul>{value[k].map(f => <li key={f.path}><Icon n={icon} /><span><b>{f.path}</b>{!f.ok && <small class="error">Cannot be read right now</small>}</span><button type="button" class="ico" onClick={() => onChange({ ...value, [k]: value[k].filter(x => x !== f) })} aria-label={`Remove ${f.path}`}><Icon n="x" /></button></li>)}</ul><button type="button" class="btn small" onClick={() => setPick(k)}><Icon n="plus" s={18} />Add a folder</button></div>)}
    {pick && <Browse kind={pick} start={value[pick].at(-1)?.path.replace(/\/[^/]+$/, '')} onClose={() => setPick(null)} onPick={p => onChange({ ...value, [pick]: value[pick].some(x => x.path === p) ? value[pick] : [...value[pick], { path: p, ok: true }] })} />}</>;
}
const saveFolders = v => sure(() => auth('/folders', 'PUT', { shows: v.shows.map(x => x.path), movies: v.movies.map(x => x.path) }));
function FirstFolders() {
  const [v, setV] = useState(null), [err, setErr] = useState(null); useEffect(() => { auth('/folders').then(setV).catch(e => setErr(e.message)); }, []);
  if (!v) return err ? <p class="error" role="alert">{err}</p> : <p class="quiet">Looking at your folders</p>;
  const n = v.shows.length + v.movies.length;
  return <Form title="Where are your files?" text="Afterglow only reads these folders and never changes your files. You can adjust this later in Settings." action={n ? 'Start' : 'Continue without folders'} busyText="Saving" onDo={async () => { await saveFolders(v); enter(); }}><FolderLists value={v} onChange={setV} /></Form>;
}
function FolderSettings({ onSaved }) {
  const [v, setV] = useState(null), [was, setWas] = useState(''), key = x => JSON.stringify([x.shows.map(f => f.path), x.movies.map(f => f.path)]), [err, setErr] = useState(null), [busy, setBusy] = useState(false);
  const load = () => auth('/folders').then(x => { setV(x); setWas(key(x)); }).catch(e => setErr(e.message)); useEffect(() => { load(); }, []);
  const save = async () => { setBusy(true); setErr(null); try { const r = await saveFolders(v); toast('Folders saved'); await load(); onSaved(r.scan); } catch (e) { setErr(e.message); } setBusy(false); };
  return <div class="drawer wide">{v && <FolderLists value={v} onChange={setV} />}{err && <p class="error" role="alert">{err}</p>}{v && key(v) !== was && <><p class="sub">Titles in a folder you remove leave the library. Your files and what you watched are kept.</p><span class="acts"><button class="btn main small" disabled={busy} onClick={save}>{busy ? 'Saving' : 'Save folders'}</button><button class="btn small" onClick={load}>Undo changes</button></span></>}</div>;
}
// The key goes one way: after saving, only its last four characters come back.
function TmdbRow({ open, toggle, onSaved }) {
  const [d, setD] = useState(null); useEffect(() => { auth('/tmdb').then(setD).catch(() => {}); }, []);
  const save = key => sure(() => auth('/tmdb', 'PUT', { key })).then(r => { setD(r); onSaved(); return r; });
  const now = !d ? '' : d.refused ? 'TMDB no longer accepts the key. Enter a new one.' : { own: `Your own key is in use, ending in ${d.end}.`, environment: 'The key from the Docker settings is in use.', included: 'Works with the key that comes with Afterglow. You can use your own instead.' }[d.source] || 'For movies, and for logos and backgrounds without text. Needs a free key. Shows work without it.';
  return <><Row title="Movies and artwork from TMDB" help={now}><button class="btn small" aria-expanded={open} onClick={toggle}>{d?.source === 'own' ? 'Change key' : d?.source ? 'Use my own key' : 'Add a key'}</button></Row>
    {open && <div class="drawer"><Form title="TMDB key" text={<>Make a free account on TMDB, then copy the API key or the read access token from <a href="https://www.themoviedb.org/settings/api" target="_blank" rel="noreferrer">your TMDB settings</a>.</>} action="Save key" busyText="Checking" onDo={async f => { await save(f.key.trim()); toast('Key saved. Artwork is being looked up.'); toggle(); }} extra={d?.source === 'own' && <button type="button" class="btn" onClick={() => save(null).then(r => { toast(r.source ? 'Your key is removed, the other one is used again' : 'Key removed'); toggle(); }).catch(e => toast(e.message))}>Remove my key</button>}><Field label="Key" name="key" type="password" autoComplete="off" spellcheck={false} /></Form><p class="sub">This product uses the TMDB API but is not endorsed or certified by TMDB.</p></div>}</>;
}
// While the first scan runs, the home page fills up by itself.
export function Filling() {
  const s = own.state.scan; useEffect(() => { const t = setInterval(() => auth('').then(() => dispatchEvent(new Event('afterglow:seen'))).catch(() => {}), 2000); return () => clearInterval(t); }, []);
  return <div class="page"><div class="notice panel"><h1>Filling your library</h1><p role="status">{s.total ? `${s.done} of ${s.total} files looked at. Descriptions and artwork follow right after.` : 'Looking through your folders.'}</p></div></div>;
}

// Sensitive changes ask for the password again when the last time was a while ago.
let askSet = () => {};
export async function sure(run) { try { return await run(); } catch (e) { if (!e.confirm) throw e; await new Promise((ok, no) => askSet({ ok, no })); return run(); } }
export function ConfirmDialog() {
  const [ask, set] = useState(null), ref = useRef(); askSet = set; useEffect(() => { if (ask) ref.current.showModal(); }, [ask]); if (!ask) return null;
  const close = () => { ask.no(new Error('Nothing was changed.')); set(null); };
  return <dialog class="sheet small" ref={ref} onClose={close}><Form title="Is it you?" text="Enter your password to change this." action="Continue" busyText="Checking" onDo={async f => { await auth('/confirm', 'POST', f); ask.ok(); set(null); }} extra={<button type="button" class="btn" onClick={close}>Cancel</button>}><Field label="Password" name="password" type="password" autoComplete="current-password" autoFocus /></Form></dialog>;
}

const Row = ({ title, help, children }) => <div class="row"><div><h3>{title}</h3>{help && <p class="sub">{help}</p>}</div>{children}</div>;
const when = t => t ? `${dayLong(new Date(t))}, ${hm(new Date(t))}` : 'never';
// Daily copies of accounts, progress and settings. Going back restarts Afterglow.
const MB = n => n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1e3))} kB`;
function Backups() {
  const [d, setD] = useState(null), [busy, setBusy] = useState(false), [all, setAll] = useState(false); const load = () => auth('/backups').then(setD).catch(e => toast(e.message)); useEffect(() => { load(); }, []);
  const make = () => { setBusy(true); auth('/backups', 'POST', {}).then(r => { setD(x => ({ ...x, ...r, error: null })); toast('Backup made'); }).catch(e => toast(e.message)).finally(() => setBusy(false)); };
  const back = async () => { for (let n = 0; n < 90; n++) { await new Promise(r => setTimeout(r, 2000)); if (await fetch('/api/health', { cache: 'no-store' }).then(r => r.ok, () => false)) return location.reload(); } toast('Afterglow is not back yet. Check the app on your server.'); };
  const restore = (e, b) => menuAt(e.currentTarget, () => ({ title: `Everything goes back to ${when(b.at)}. What changed since then is lost, but kept as a backup of its own.`, items: [{ icon: 'undo', label: 'Go back to this backup', run: () => sure(() => auth(`/backups/${b.name}/restore`, 'POST', {})).then(() => { toast('Restoring. Afterglow restarts, this takes a moment.'); back(); }).catch(x => toast(x.message)) }] }));
  const list = d?.list || [], shown = all ? list : list.slice(0, 4);
  return <section class="panel"><h2>Backups</h2>
    <Row title="Every day" help={d?.error || `A copy of accounts, profiles, what everyone watched and settings. The last 14 are kept${d ? ` in ${d.dir}` : ''}. Your videos are not part of it.`}><button class="btn small" disabled={busy} onClick={make}>{busy ? 'Making a backup' : 'Back up now'}</button></Row>
    {shown.map(b => <Row key={b.name} title={when(b.at)} help={MB(b.size)}><button class="btn small" aria-haspopup="menu" onClick={e => restore(e, b)}>Restore</button></Row>)}
    {list.length > 4 && <button class="btn small" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${list.length}`}</button>}{d && !list.length && <p class="sub">The first backup is made a few minutes after Afterglow starts.</p>}</section>;
}
export function AccountSettings() {
  const s = own.state, owner = s.account.role === 'owner', [d, setD] = useState(null), [open, setOpen] = useState(null), [invite, setInvite] = useState(null), [scan, setScan] = useState(s.scan), [got, setGot] = useState(null);
  const load = () => auth('/security').then(setD).catch(e => toast(e.message)), act = (f, text) => sure(f).then(r => { if (text) toast(text); load(); return r; }).catch(e => { toast(e.message); });
  useEffect(() => { load(); }, []);
  useEffect(() => { if (!scan?.running && !scan?.prep?.what) return; const t = setTimeout(() => auth('').then(x => setScan(x.scan)).catch(() => {}), scan.running ? 1500 : 4000); return () => clearTimeout(t); }, [scan]);
  const addKey = async () => { const { startRegistration } = await import('@simplewebauthn/browser'), o = await auth('/passkey/options', 'POST', {}); let response; try { response = await startRegistration({ optionsJSON: o }); } catch { throw new Error('No passkey was added.'); } await auth('/passkey', 'POST', { response }); };
  const makeInvite = () => act(async () => { const r = await auth('/invites', 'POST', {}); setInvite(`${location.origin}/join#${r.code}`); });
  return <><section class="panel"><h2>Account</h2>
    <Row title={s.account.name} help={`Watching as ${session.user.name}. Settings belong to this profile.`}><span class="acts"><button class="btn small" onClick={() => go('/who')}>Switch profile</button><button class="btn small" onClick={() => auth('/signout', 'POST', {}).then(enter).catch(e => toast(e.message))}>Sign out</button></span></Row>
    <Row title="Password" help="Changing it signs you out on all other devices."><button class="btn small" aria-expanded={open === 'pw'} onClick={() => setOpen(open === 'pw' ? null : 'pw')}>Change password</button></Row>
    {open === 'pw' && <div class="drawer"><Form title="New password" action="Save password" busyText="Saving" onDo={async f => { same(f); await sure(() => auth('/password', 'PUT', f)); toast('Password changed'); setOpen(null); load(); }}><NewPassword first="New password" /></Form></div>}
    <Row title="Passkeys" help={s.passkeys ? 'Sign in with your fingerprint, face or security key.' : 'Sign in with your fingerprint or face. Browsers only allow this when Afterglow has a secure https address.'}>{s.passkeys && window.PublicKeyCredential && <button class="btn small" onClick={() => act(addKey, 'Passkey added')}>Add a passkey</button>}</Row>
    {d?.passkeys.map(k => <Row key={k.id} title={k.name} help={`Last used: ${when(k.used)}`}><button class="btn small" onClick={() => act(() => auth(`/passkey/${k.id}`, 'DELETE'), 'Passkey removed')}>Remove</button></Row>)}</section>
  <section class="panel"><h2>Signed-in devices</h2>{!isTv && <Row title="TV app" help={`For Android TV and Google TV. Install it from ${location.host}/tv, then approve the code the TV shows.`}><button class="btn small" onClick={() => go('/link')}>Sign in a TV</button></Row>}{d?.devices.map(x => <Row key={x.id} title={x.device || 'Unknown device'} help={`${x.ip}, last used ${when(x.used)}`}>{x.current ? <span class="sub">This device</span> : <button class="btn small" onClick={() => act(() => auth(`/devices/${x.id}`, 'DELETE'), 'Signed out there')}>Sign out</button>}</Row>)}</section>
  {owner && <section class="panel"><h2>People</h2>
    {d?.members?.map(x => <Row key={x.id} title={x.name} help={`${x.role === 'owner' ? 'Owner' : 'Member'}, ${x.profiles} ${x.profiles === 1 ? 'profile' : 'profiles'}`}>{x.role !== 'owner' && <button class="btn small" onClick={e => menuAt(e.currentTarget, () => ({ title: `Everything of ${x.name} will be gone`, items: [{ icon: 'x', label: `Remove ${x.name}`, run: () => act(() => auth(`/members/${x.id}`, 'DELETE'), `${x.name} removed`) }] }))}>Remove</button>}</Row>)}
    <Row title="Invite someone" help="They get an account of their own. A link works once and expires after 7 days."><button class="btn small" onClick={makeInvite}>Create link</button></Row>
    {invite && <div class="drawer"><label class="field"><span>Invitation link</span><input readOnly value={invite} onFocus={e => e.target.select()} /></label>{navigator.clipboard && <button class="btn small" onClick={() => navigator.clipboard.writeText(invite).then(() => toast('Link copied'))}>Copy link</button>}</div>}</section>}
  {owner && <section class="panel"><h2>Library</h2>
    <Row title="Folders" help="Where your shows and movies are. Afterglow only reads them."><button class="btn small" aria-expanded={open === 'dirs'} onClick={() => setOpen(open === 'dirs' ? null : 'dirs')}>Change folders</button></Row>
    {open === 'dirs' && <FolderSettings onSaved={setScan} />}
    <Row title="Files" help={scan?.running ? `Looking at files: ${scan.done} of ${scan.total}` : scan?.error ? scan.error : `New files appear by themselves. Last check: ${when(scan?.at)}`}><button class="btn small" disabled={scan?.running} onClick={() => auth('/scan', 'POST', {}).then(setScan).catch(e => toast(e.message))}>Scan now</button></Row>
    <TmdbRow open={open === 'tmdb'} toggle={() => setOpen(open === 'tmdb' ? null : 'tmdb')} onSaved={() => auth('').then(x => setScan(x.scan)).catch(() => {})} />
    <Row title="Made ready in advance" help={scan?.prep?.what ? `Working on ${scan.prep.what}: ${scan.prep.done} of ${scan.prep.total}. Pauses while someone is watching.` : 'Subtitles, pictures on the timeline, and where intros and credits are.'}>{!scan?.prep?.what && !scan?.running && <span class="sub">Up to date</span>}</Row>
    <Row title="Watch history from Jellyfin" help={got ? `Copied to ${session.user.name}: ${got.watched} watched, ${got.begun} in progress, ${got.listed} in the list.${got.missing ? ` ${got.missing} are not in this library.` : ''}` : `Copies what you watched there to ${session.user.name}. Nothing changes in Jellyfin.`}><button class="btn small" aria-expanded={open === 'jf'} onClick={() => setOpen(open === 'jf' ? null : 'jf')}>Copy history</button></Row>
    {open === 'jf' && <div class="drawer"><Form title="Your Jellyfin account" text="Your password is used once and not kept." action="Copy history" busyText="Copying" onDo={async f => { setGot(await auth('/import', 'POST', f)); setOpen(null); dispatchEvent(new Event('afterglow:seen')); }}><Field label="Address" name="url" type="url" defaultValue={`http://${location.hostname}:8096`} /><Field label="Name" name="name" autoComplete="off" autoCapitalize="none" /><Field label="Password" name="password" type="password" autoComplete="off" required={false} /></Form></div>}</section>}
  {owner && <Backups />}</>;
}

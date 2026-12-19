// Accounts and profiles for Afterglow without Jellyfin.
import { useEffect, useRef, useState } from 'preact/hooks';
import { auth, own, session } from './api.js';
import { Icon, Mark, go, hm, dayLong, menuAt, toast } from './lib.jsx';
import { Face } from './pages.jsx';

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

export function Gate({ path }) {
  const s = own.state, code = path === '/join' ? location.hash.slice(1) : ''; const [err, setErr] = useState(null);
  useEffect(() => { document.title = s.account ? 'Who’s watching? | Afterglow' : 'Afterglow'; }, [s.account]);
  const inner = s.setup ? <Form title="Welcome to Afterglow" text="Create the owner account. The setup code is in the log of the Afterglow container, so only someone with access to the server can do this." action="Create account" busyText="Creating account" onDo={async f => { same(f); await auth('/setup', 'POST', f); enter(); }}>
    <Field label="Setup code" name="code" inputMode="numeric" autoComplete="off" autoFocus /><Field label="Name" name="name" autoComplete="username" autoCapitalize="none" maxLength="32" /><NewPassword /></Form>
    : code ? <Form title="Join Afterglow" text="You have been invited. Choose a name and a password for your own account." action="Create account" busyText="Creating account" onDo={async f => { same(f); await auth('/join', 'POST', { ...f, code }); enter(); }}>
      <Field label="Name" name="name" autoComplete="username" autoCapitalize="none" maxLength="32" autoFocus /><NewPassword /></Form>
    : !s.account ? <Form title="Sign in" action="Sign in" busyText="Signing in" onDo={async f => { await auth('/signin', 'POST', f); enter(); }} extra={s.passkeys && window.PublicKeyCredential && <button type="button" class="btn" onClick={() => withPasskey().catch(e => setErr(e.message))}><Icon n="key" />Use a passkey</button>}>
      <Field label="Name" name="name" autoComplete="username" autoCapitalize="none" autoFocus /><Field label="Password" name="password" type="password" autoComplete="current-password" />{err && <p class="error" role="alert">{err}</p>}</Form>
    : <Profiles />;
  return <main class="door"><div class="lobby panel" data-form={!s.account || !!code}><Mark s={64} />{inner}</div></main>;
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
export function AccountSettings() {
  const s = own.state, owner = s.account.role === 'owner', [d, setD] = useState(null), [open, setOpen] = useState(null), [invite, setInvite] = useState(null), [scan, setScan] = useState(s.scan), [got, setGot] = useState(null);
  const load = () => auth('/security').then(setD).catch(e => toast(e.message)), act = (f, text) => sure(f).then(r => { if (text) toast(text); load(); return r; }).catch(e => { toast(e.message); });
  useEffect(() => { load(); }, []);
  useEffect(() => { if (!scan?.running) return; const t = setTimeout(() => auth('').then(x => setScan(x.scan)).catch(() => {}), 1500); return () => clearTimeout(t); }, [scan]);
  const addKey = async () => { const { startRegistration } = await import('@simplewebauthn/browser'), o = await auth('/passkey/options', 'POST', {}); let response; try { response = await startRegistration({ optionsJSON: o }); } catch { throw new Error('No passkey was added.'); } await auth('/passkey', 'POST', { response }); };
  const makeInvite = () => act(async () => { const r = await auth('/invites', 'POST', {}); setInvite(`${location.origin}/join#${r.code}`); });
  return <><section class="panel"><h2>Account</h2>
    <Row title={s.account.name} help={`Watching as ${session.user.name}. Settings belong to this profile.`}><span class="acts"><button class="btn small" onClick={() => go('/who')}>Switch profile</button><button class="btn small" onClick={() => auth('/signout', 'POST', {}).then(enter).catch(e => toast(e.message))}>Sign out</button></span></Row>
    <Row title="Password" help="Changing it signs you out on all other devices."><button class="btn small" aria-expanded={open === 'pw'} onClick={() => setOpen(open === 'pw' ? null : 'pw')}>Change password</button></Row>
    {open === 'pw' && <div class="drawer"><Form title="New password" action="Save password" busyText="Saving" onDo={async f => { same(f); await sure(() => auth('/password', 'PUT', f)); toast('Password changed'); setOpen(null); load(); }}><NewPassword first="New password" /></Form></div>}
    <Row title="Passkeys" help={s.passkeys ? 'Sign in with your fingerprint, face or security key.' : 'Sign in with your fingerprint or face. Browsers only allow this when Afterglow has a secure https address.'}>{s.passkeys && window.PublicKeyCredential && <button class="btn small" onClick={() => act(addKey, 'Passkey added')}>Add a passkey</button>}</Row>
    {d?.passkeys.map(k => <Row key={k.id} title={k.name} help={`Last used: ${when(k.used)}`}><button class="btn small" onClick={() => act(() => auth(`/passkey/${k.id}`, 'DELETE'), 'Passkey removed')}>Remove</button></Row>)}</section>
  <section class="panel"><h2>Signed-in devices</h2>{d?.devices.map(x => <Row key={x.id} title={x.device || 'Unknown device'} help={`${x.ip}, last used ${when(x.used)}`}>{x.current ? <span class="sub">This device</span> : <button class="btn small" onClick={() => act(() => auth(`/devices/${x.id}`, 'DELETE'), 'Signed out there')}>Sign out</button>}</Row>)}</section>
  {owner && <section class="panel"><h2>People</h2>
    {d?.members?.map(x => <Row key={x.id} title={x.name} help={`${x.role === 'owner' ? 'Owner' : 'Member'}, ${x.profiles} ${x.profiles === 1 ? 'profile' : 'profiles'}`}>{x.role !== 'owner' && <button class="btn small" onClick={e => menuAt(e.currentTarget, () => ({ title: `Everything of ${x.name} will be gone`, items: [{ icon: 'x', label: `Remove ${x.name}`, run: () => act(() => auth(`/members/${x.id}`, 'DELETE'), `${x.name} removed`) }] }))}>Remove</button>}</Row>)}
    <Row title="Invite someone" help="They get an account of their own. A link works once and expires after 7 days."><button class="btn small" onClick={makeInvite}>Create link</button></Row>
    {invite && <div class="drawer"><label class="field"><span>Invitation link</span><input readOnly value={invite} onFocus={e => e.target.select()} /></label>{navigator.clipboard && <button class="btn small" onClick={() => navigator.clipboard.writeText(invite).then(() => toast('Link copied'))}>Copy link</button>}</div>}</section>}
  {owner && <section class="panel"><h2>Library</h2>
    <Row title="Files" help={scan?.running ? `Looking at files: ${scan.done} of ${scan.total}` : scan?.error ? scan.error : `Checked every 15 minutes. Last time: ${when(scan?.at)}`}><button class="btn small" disabled={scan?.running} onClick={() => auth('/scan', 'POST', {}).then(setScan).catch(e => toast(e.message))}>Scan now</button></Row>
    <Row title="Watch history from Jellyfin" help={got ? `Copied to ${session.user.name}: ${got.watched} watched, ${got.begun} in progress, ${got.listed} in the list.${got.missing ? ` ${got.missing} are not in this library.` : ''}` : `Copies what you watched there to ${session.user.name}. Nothing changes in Jellyfin.`}><button class="btn small" aria-expanded={open === 'jf'} onClick={() => setOpen(open === 'jf' ? null : 'jf')}>Copy history</button></Row>
    {open === 'jf' && <div class="drawer"><Form title="Your Jellyfin account" text="Your password is used once and not kept." action="Copy history" busyText="Copying" onDo={async f => { setGot(await auth('/import', 'POST', f)); setOpen(null); dispatchEvent(new Event('afterglow:seen')); }}><Field label="Address" name="url" type="url" defaultValue={`http://${location.hostname}:8096`} /><Field label="Name" name="name" autoComplete="off" autoCapitalize="none" /><Field label="Password" name="password" type="password" autoComplete="off" required={false} /></Form></div>}</section>}</>;
}

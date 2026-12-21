import { render } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import './style.css';
import { isTv, startTv, tv } from './tv.js';
import { auth, boot, logout, own, session } from './api.js';
import { ConfirmDialog, Gate } from './account.jsx';
import { CastBar, CastButton, aimedAt, castTo } from './cast.jsx';
import { A, Ambient, ContextMenu, Icon, Mark, Toasts, back, go, menuAt, toast, useLocation } from './lib.jsx';
import { Calendar, Detail, Door, Face, Home, Library, Loading, Search } from './pages.jsx';
import { ActivityLog } from './activity-page.jsx';
import { DownloadSheet, Downloads } from './downloads-page.jsx';
import { desk, isOffline, useReach } from './desk.js';
import { Settings } from './settings-page.jsx';

const NAV = [['/', 'Home', 'home'], ['/movies', 'Movies', 'film'], ['/shows', 'Shows', 'tv'], ['/calendar', 'Calendar', 'cal'], ['/list', 'My list', 'heart']];
// In the app: says that there is no connection, and offers the way back when it returns.
function Reach() {
  const s = useReach(), away = isOffline(), [busy, setBusy] = useState(false); if (!s || (!away && s.reach)) return null;
  const move = async to => { setBusy(true); try { await desk.go(to); } catch (e) { toast(e.message); } setBusy(false); };
  return <div class="reach" role="status"><span>{!away ? 'The server is not responding' : s.reach ? 'Your server is back' : 'Offline. You see what is on this computer'}</span><button class="btn small" disabled={busy} onClick={() => move(away ? 'online' : 'offline')}>{!away ? 'Watch from this computer' : s.reach ? 'Connect' : busy ? 'Looking' : 'Try again'}</button></div>;
}
// In the app: a new version is ready.
function Update() {
  const [u, setU] = useState(null), [later, setLater] = useState(false); useEffect(() => { const read = () => desk.update().then(setU).catch(() => {}); read(); return desk.on(e => e.type === 'update' && read()); }, []);
  if (later || u?.state !== 'ready') return null;
  return <div class="reach" role="status"><span>Version {u.version} of the app is ready</span><button class="btn small" onClick={() => setLater(true)}>Later</button><button class="btn small main" onClick={() => desk.install().catch(e => toast(e.message))}>Restart</button></div>;
}
function Shell({ path, children }) {
  const off = isOffline();
  return <><a class="skip" href="#content">Skip to content</a><header class="bar-top"><A class="brand" href="/"><Mark s={26} /><span>Afterglow</span></A>
    <nav aria-label="Main menu">{NAV.filter(([h]) => !off || (h !== '/calendar' && h !== '/list')).map(([h, t, i]) => <A key={h} href={h} aria-current={path === h ? 'page' : undefined}><Icon n={i} /><span>{t}</span></A>)}</nav>
    {!isTv && !off && <CastButton />}<A class="ico find" href="/search" aria-label="Search"><Icon n="search" /></A><button class="me" aria-haspopup="menu" aria-label={`Account: ${session.user.name}`} onClick={e => menuAt(e.currentTarget, () => ({ title: session.user.name, items: [!off && { icon: 'clock', label: 'Activity', run: () => go('/activity') }, own.state && !isTv && { icon: 'down', label: 'Downloads', run: () => go('/downloads') }, { icon: 'gear', label: 'Settings', run: () => go('/settings') }, !off && { icon: 'users', label: own.state ? 'Switch profile' : 'Switch user', run: () => go('/who') }, isTv && { icon: 'tv', label: 'Other server', run: tv.server }, desk && { icon: 'tv', label: 'Other server', run: () => desk.go('server') }, !off && '-', !off && { icon: 'x', label: 'Sign out', run: () => own.state ? auth('/signout', 'POST', {}).then(() => go('/', true)) : logout() }] }))}><Face u={session.user} /></button></header><main id="content" tabIndex={-1}>{children}</main>{desk && <Reach />}{desk && !isOffline() && <Update />}{!off && <CastBar />}</>;
}
function Watch({ id }) {
  const [P, setP] = useState(null), [err, setErr] = useState(false);
  // Connected to a TV: pressing play sends the title there.
  const [tv] = useState(aimedAt);
  useEffect(() => { if (tv) castTo(tv, id, new URLSearchParams(location.search).has('restart') ? { at: 0 } : undefined).finally(() => back('/')); }, []);
  useEffect(() => { if (!tv) (isTv ? import('./player-tv.jsx').then(m => m.TvPlayer) : import('./player.jsx').then(m => m.Player)).then(p => setP(() => p)).catch(() => setErr(true)); }, []);
  return err ? <div class="notice"><p>The player could not load. Refresh the page.</p></div> : P ? <P key={id} id={id} /> : <Loading />;
}
function App() {
  const path = useLocation(), [, tick] = useState(0);
  useEffect(() => session.subscribe(() => tick(n => n + 1)), []);
  if (isOffline() && !session.user) return <div class="notice page"><h1>Nothing to show offline</h1><p>Sign in once while you are connected to your server. After that, everything you download plays here without a connection.</p><button class="btn main" onClick={() => desk.go('online').catch(e => toast(e.message))}>Try to connect</button></div>;
  if (own.state && (!session.user || own.state.choose || path === '/who' || path === '/join' || path === '/link')) return <Gate path={path} />;
  if (!session.user) return <Door />;
  if (path === '/who') return <Door switching />;
  const [, a, b] = path.split('/');
  if (a === 'watch' && b) return <Watch id={b} />;
  const page = path === '/' ? <Home /> : a === 'movies' ? <Library type="Movie" title="Movies" /> : a === 'shows' ? <Library type="Series" title="Shows" /> : a === 'list' ? <Library type="Movie,Series" title="My list" fav /> : a === 'calendar' ? <Calendar /> : a === 'search' ? <Search /> : a === 'settings' ? <Settings /> : a === 'activity' ? <ActivityLog /> : a === 'downloads' && own.state ? <Downloads /> : a === 'title' && b ? <Detail id={b} /> : a === 'person' && b ? <Library type="Movie,Series" title="Person" person={b} /> : <div class="notice page"><h1>This page does not exist</h1><A class="btn main" href="/">Go home</A></div>;
  return <Shell path={path}><div key={`${session.user.id}${path}`}>{page}</div></Shell>;
}
startTv();
const start = () => boot().then(() => render(<><Ambient /><App /><ConfirmDialog /><DownloadSheet /><ContextMenu /><Toasts /></>, root), () => { render(<div class="notice"><p>The server is not responding. Trying again.</p></div>, root); setTimeout(start, 3000); }), root = document.getElementById('app');
start();

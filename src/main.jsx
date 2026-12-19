import { render } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import './style.css';
import { logout, session } from './api.js';
import { CastBar, CastButton, aimedAt, castTo } from './cast.jsx';
import { A, Ambient, ContextMenu, Icon, Mark, Toasts, back, go, menuAt, useLocation } from './lib.jsx';
import { Calendar, Detail, Door, Face, Home, Library, Loading, Search } from './pages.jsx';
import { ActivityLog } from './activity-page.jsx';
import { Settings } from './settings-page.jsx';

const NAV = [['/', 'Home', 'home'], ['/movies', 'Movies', 'film'], ['/shows', 'Shows', 'tv'], ['/calendar', 'Calendar', 'cal'], ['/list', 'My list', 'heart']];
function Shell({ path, children }) {
  return <><a class="skip" href="#content">Skip to content</a><header class="bar-top"><A class="brand" href="/"><Mark s={26} /><span>Afterglow</span></A>
    <nav aria-label="Main menu">{NAV.map(([h, t, i]) => <A key={h} href={h} aria-current={path === h ? 'page' : undefined}><Icon n={i} /><span>{t}</span></A>)}</nav>
    <CastButton /><A class="ico find" href="/search" aria-label="Search"><Icon n="search" /></A><button class="me" aria-haspopup="menu" aria-label={`Account: ${session.user.name}`} onClick={e => menuAt(e.currentTarget, () => ({ title: session.user.name, items: [{ icon: 'clock', label: 'Activity', run: () => go('/activity') }, { icon: 'gear', label: 'Settings', run: () => go('/settings') }, { icon: 'users', label: 'Switch user', run: () => go('/who') }, '-', { icon: 'x', label: 'Sign out', run: logout }] }))}><Face u={session.user} /></button></header><main id="content" tabIndex={-1}>{children}</main><CastBar /></>;
}
function Watch({ id }) {
  const [P, setP] = useState(null), [err, setErr] = useState(false);
  // Connected to a TV: pressing play sends the title there.
  const [tv] = useState(aimedAt);
  useEffect(() => { if (tv) castTo(tv, id, new URLSearchParams(location.search).has('restart') ? { at: 0 } : undefined).finally(() => back('/')); }, []);
  useEffect(() => { if (!tv) import('./player.jsx').then(m => setP(() => m.Player)).catch(() => setErr(true)); }, []);
  return err ? <div class="notice"><p>The player could not load. Refresh the page.</p></div> : P ? <P key={id} id={id} /> : <Loading />;
}
function App() {
  const path = useLocation(), [, tick] = useState(0);
  useEffect(() => session.subscribe(() => tick(n => n + 1)), []);
  if (!session.user) return <Door />;
  if (path === '/who') return <Door switching />;
  const [, a, b] = path.split('/');
  if (a === 'watch' && b) return <Watch id={b} />;
  const page = path === '/' ? <Home /> : a === 'movies' ? <Library type="Movie" title="Movies" /> : a === 'shows' ? <Library type="Series" title="Shows" /> : a === 'list' ? <Library type="Movie,Series" title="My list" fav /> : a === 'calendar' ? <Calendar /> : a === 'search' ? <Search /> : a === 'settings' ? <Settings /> : a === 'activity' ? <ActivityLog /> : a === 'title' && b ? <Detail id={b} /> : a === 'person' && b ? <Library type="Movie,Series" title="Person" person={b} /> : <div class="notice page"><h1>This page does not exist</h1><A class="btn main" href="/">Go home</A></div>;
  return <Shell path={path}><div key={`${session.user.id}${path}`}>{page}</div></Shell>;
}
render(<><Ambient /><App /><ContextMenu /><Toasts /></>, document.getElementById('app'));

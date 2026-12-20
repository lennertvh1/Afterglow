import { useEffect, useState } from 'preact/hooks';
import { api, own, session } from './api.js';
import { A, Icon, Problem, cap, code, hm, iso, menuAt, relDay, toast } from './lib.jsx';
import { Face, Loading, Pic } from './pages.jsx';

const span = s => s < 60 ? 'less than a minute' : s < 3600 ? `${Math.round(s / 60)} min` : `${Math.floor(s / 3600)}h ${Math.round(s % 3600 / 60)}m`;
const FILTERS = [['', 'Everything'], ['watching', 'Watching'], ['changes', 'Changes'], ['signins', 'Sign-ins']];
const things = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;

function Row({ e, people }) {
  const name = e.series || e.title, ep = e.series ? `${code(e.season, e.episode)} ${e.title}` : '', to = e.itemId && `/title/${e.seriesId || e.itemId}`, img = e.image || (e.itemId && `/jf/Items/${e.seriesId || e.itemId}/Images/Primary?maxWidth=180&quality=85`);
  const full = e.dur && e.to / e.dur > .9, many = e.count > 1 && things(e.count, 'episode');
  const [icon, head, sub] = {
    play: () => ['play', name, `${[ep, e.live ? (e.paused ? 'paused' : 'watching now') : `${full ? 'finished, ' : ''}watched ${span(e.watched)}`, `${/ on /.test(e.device) ? 'in' : 'on'} ${e.device}${e.offline ? ' without a connection' : ''}`].filter(Boolean).join(', ')}`],
    watched: () => ['check', name, `${cap([many || ep, `marked as ${e.on ? 'watched' : 'unwatched'}`].filter(Boolean).join(' '))}`],
    list: () => ['heart', name, e.on ? 'Added to my list' : 'Removed from my list'],
    follow: () => ['cal', name, e.on ? 'Followed in the calendar' : 'Unfollowed in the calendar'],
    signin: () => ['key', 'Signed in', `${e.device}, ${e.ip}`],
    denied: () => ['key', 'Failed sign-in', `${e.device}, ${e.ip}`],
  }[e.kind]();
  return <li class={e.kind === 'denied' ? 'warn' : ''}><time dateTime={new Date(e.at).toISOString()}>{e.live ? 'Now' : hm(new Date(e.at))}</time>
    <span class="pict">{img ? <Pic src={img} fallback={<Icon n={icon} />} /> : <Icon n={icon} />}</span>
    <div class="what">{to ? <A href={to}>{head}</A> : <b>{head}</b>}<span>{sub}</span>{e.kind === 'play' && e.dur > 0 && <span class="meter" role="img" aria-label={`From ${Math.round(Math.min(e.from, e.to) / e.dur * 100)}% to ${Math.round(e.to / e.dur * 100)}%`}><i style={{ left: `${Math.min(e.from, e.to) / e.dur * 100}%`, width: `${Math.max(2, Math.abs(e.to - e.from) / e.dur * 100)}%` }} /></span>}</div>
    {people && e.user ? <span class="who"><Face u={{ id: e.userId, name: e.user }} /><span>{e.user}</span></span> : <span />}</li>;
}
const byDay = list => { const m = new Map(); for (const e of list) { const k = iso(new Date(e.at ?? e.Date)); m.has(k) ? m.get(k).push(e) : m.set(k, [e]); } return [...m]; };

export function ActivityLog() {
  const [show, setShow] = useState(''), [user, setUser] = useState(''), [d, setD] = useState(null), [err, setErr] = useState(null), [log, setLog] = useState(null), server = show === 'server';
  const load = async () => { try { const r = await api.activity({ show, user }); setD(o => ({ ...r, entries: o?.extra && o.key === show + user ? [...r.entries, ...o.entries.filter(e => e.at < (r.entries.at(-1)?.at ?? 0))] : r.entries, extra: o?.extra && o.key === show + user, key: show + user, more: o?.extra && o.key === show + user ? o.more : r.more })); setErr(null); } catch (e) { setErr(e); } };
  useEffect(() => { document.title = 'Activity | Afterglow'; }, []);
  useEffect(() => { if (server) { api.serverLog(0).then(r => { setLog({ list: r.Items, total: r.TotalRecordCount }); setErr(null); }).catch(setErr); return; } load(); const t = setInterval(() => !document.hidden && load(), 15000); return () => clearInterval(t); }, [show, user]);
  const more = async () => { try { if (server) { const r = await api.serverLog(log.list.length); setLog({ list: [...log.list, ...r.Items], total: r.TotalRecordCount }); } else { const r = await api.activity({ show, user, before: d.entries.at(-1).at }); setD({ ...d, entries: [...d.entries, ...r.entries], more: r.more, extra: true }); } } catch (e) { toast(e.message); } };
  const clear = el => menuAt(el, () => ({ title: 'This cannot be undone', items: [{ icon: 'x', label: 'Clear my activity', run: () => wipe(false) }, d.admin && { icon: 'x', label: 'Clear everyone’s activity', run: () => wipe(true) }] }));
  const wipe = async all => { try { await api.clearActivity(all); toast('Activity cleared'); setD(null); load(); } catch (e) { toast(e.message); } };
  if (!d) return err ? <Problem error={err} retry={load} /> : <Loading />;
  const people = d.admin && !user, w = d.week, live = (show === '' || show === 'watching') && d.live, none = !d.entries.length && !live?.length;
  return <div class="page activity"><header class="head"><h1>Activity</h1>{d.admin && !server && d.people.length > 1 && <label class="pill push"><span>Person</span><select value={user} onChange={e => setUser(e.target.value)}><option value="">Everyone</option>{d.people.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>}</header>
    <div class="genres" role="group" aria-label="Show">{[...FILTERS, ...(d.admin && !own.state ? [['server', 'Jellyfin server']] : [])].map(([k, n]) => <button key={k} aria-pressed={show === k} onClick={() => setShow(k)}>{n}</button>)}</div>
    {err && <p class="error" role="alert">{err.message}</p>}
    {server ? !log ? <Loading /> : <div class="log">{byDay(log.list).map(([k, l]) => <section key={k}><h2>{cap(relDay(k))}</h2><ul class="panel">{l.map(e => <li key={e.Id} class={/Error|Critical|Warn/.test(e.Severity) ? 'warn' : ''}><time dateTime={e.Date}>{hm(new Date(e.Date))}</time><span class="pict"><Icon n={/Playback/.test(e.Type) ? 'play' : /Auth|Session/.test(e.Type) ? 'key' : /Task|Plugin/.test(e.Type) ? 'gear' : 'info'} /></span><div class="what"><b title={e.Name}>{e.Name}</b><span>{e.ShortOverview || ''}</span></div><span /></li>)}</ul></section>)}</div> : <>
      {w.seconds >= 60 && show !== 'signins' && show !== 'changes' && <p class="weekly panel"><span><b>{span(w.seconds)}</b>watched in the last 7 days</span>{w.episodes > 0 && <span><b>{w.episodes}</b>{w.episodes === 1 ? 'episode' : 'episodes'} finished</span>}{w.movies > 0 && <span><b>{w.movies}</b>{w.movies === 1 ? 'movie' : 'movies'} finished</span>}</p>}
      <div class="log">{live?.length > 0 && <section><h2>Watching now</h2><ul class="panel now">{live.map(e => <Row e={e} people={people} key={`${e.userId}${e.itemId}${e.device}`} />)}</ul></section>}
        {byDay(d.entries).map(([k, l]) => <section key={k}><h2>{cap(relDay(k))}</h2><ul class="panel">{l.map(e => <Row e={e} people={people} key={e.id} />)}</ul></section>)}</div>
      {none && <div class="notice"><p>Nothing here yet. What you watch and change in Afterglow from now on will show up here.</p></div>}</>}
    <div class="end">{(server ? log && log.list.length < log.total : d.more) && <button class="btn" onClick={more}>Show older</button>}{!server && !none && <button class="btn" aria-haspopup="menu" onClick={e => clear(e.currentTarget)}>Clear activity</button>}</div></div>;
}

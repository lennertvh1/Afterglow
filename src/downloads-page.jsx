// Downloading to watch without internet: the choice of quality, what is busy, and the history.
import { useEffect, useRef, useState } from 'preact/hooks';
import { api, own } from './api.js';
import { A, Icon, Problem, code, go, hm, iso, menuAt, relDay, toast } from './lib.jsx';
import { Loading, Pic } from './pages.jsx';
import { isTv } from './tv.js';
import { desk, isOffline } from './desk.js';

export const canDownload = () => !!own.state && !isTv && !isOffline();
export const size = n => n >= 1e9 ? `${(n / 1e9).toFixed(n < 1e10 ? 1 : 0)} GB` : `${Math.max(1, Math.round(n / 1e6))} MB`;
let show = () => {}; export const askDownload = i => show(i);
// Downloads asked for in this tab are saved by themselves as soon as they are ready.
const waiting = new Set();
const save = d => { waiting.delete(d.id); const a = document.createElement('a'); a.href = `/jf/Downloads/${d.id}`; a.download = ''; document.body.append(a); a.click(); a.remove(); };
const QUALITY = [['1080', 'For phone or tablet', 'MP4 in 1080p with all subtitles. Plays everywhere.'], ['720', 'Small', 'MP4 in 720p with all subtitles. Takes the least space.'], ['original', 'Original file', '']];
const DESK = [['1080', 'Good quality', '1080p with all subtitles and languages.'], ['720', 'Small', '720p with all subtitles and languages. Takes the least space.']];
const names = { 1080: '1080p', 720: '720p', original: 'Original' };

export function DownloadSheet() {
  const [i, set] = useState(null), ref = useRef(), [eps, setEps] = useState(null), [season, setSeason] = useState(''), [o, setO] = useState(null), [q, setQ] = useState('1080'), [err, setErr] = useState(null), [busy, setBusy] = useState(false); show = set;
  useEffect(() => { if (!i) return; setEps(null); setO(null); setErr(null); setBusy(false); ref.current.showModal(); if (i.Type === 'Series') api.allEpisodes(i.Id).then(l => { setEps(l); const u = l.find(e => !e.UserData?.Played && e.ParentIndexNumber) || l[0]; setSeason(u ? `${u.ParentIndexNumber}` : ''); }).catch(e => setErr(e.message)); }, [i]);
  const ids = !i ? [] : i.Type !== 'Series' ? [i.Id] : (eps || []).filter(e => season === 'new' ? !e.UserData?.Played && e.ParentIndexNumber : String(e.ParentIndexNumber) === season).map(e => e.Id), key = ids.join();
  useEffect(() => { if (!ids.length) return; let on = true; setO(null); api.downloadOptions(ids.slice(0, 100)).then(x => on && setO(x)).catch(e => on && setErr(e.message)); return () => { on = false; }; }, [key]);
  if (!i) return null; const close = () => ref.current.close(), seasons = [...new Set((eps || []).map(e => e.ParentIndexNumber))].sort((a, b) => (a || 1e4) - (b || 1e4)), fresh = (eps || []).filter(e => !e.UserData?.Played && e.ParentIndexNumber).length, many = ids.length;
  const start = async e => {
    e.preventDefault(); setBusy(true); setErr(null);
    if (desk) { try { const n = await desk.get(ids.slice(0, 100), q); close(); toast(n > 1 ? `${n} downloads added` : 'Download added'); if (location.pathname !== '/downloads') go('/downloads'); } catch (x) { setErr(x.message); setBusy(false); } return; }
    try { const r = await api.download(ids.slice(0, 100), q); for (const id of r.ids) waiting.add(id); close(); if (q === 'original' && r.ids.length === 1) { save({ id: r.ids[0] }); toast('Download started'); } else { toast(many > 1 ? `${many} downloads added` : 'Getting your download ready'); if (location.pathname === '/downloads') dispatchEvent(new Event('afterglow:downloads')); else go('/downloads'); } } catch (x) { setErr(x.message); setBusy(false); }
  };
  return <dialog class="sheet small dl" ref={ref} onClose={() => set(null)} onClick={e => e.target === ref.current && close()}><form onSubmit={start}><header><h2>Download</h2><button type="button" class="ico" onClick={close} aria-label="Close"><Icon n="x" /></button></header>
    <p><b>{i.SeriesName || i.Name}</b>{i.Type === 'Episode' && <><br /><span class="sub">{code(i.ParentIndexNumber, i.IndexNumber)} {i.Name}</span></>}</p>
    {i.Type === 'Series' && eps && <label class="pill"><span>Episodes</span><select value={season} onChange={e => setSeason(e.target.value)}>{fresh > 0 && <option value="new">All unwatched ({fresh})</option>}{seasons.map(s => <option key={s} value={`${s}`}>{s ? `Season ${s}` : 'Specials'} ({eps.filter(e => e.ParentIndexNumber === s).length})</option>)}</select></label>}
    <div class="opts" role="radiogroup" aria-label="Quality">{(desk ? DESK : QUALITY).map(([k, n, t]) => <label key={k} data-on={q === k}><input type="radio" name="q" value={k} checked={q === k} onChange={() => setQ(k)} /><span><b>{n}</b><small>{t || `${o?.exts?.join(' and ') || 'The file'} as it is on the server. Phones may need an app such as VLC.`}</small></span><em>{o ? `${k === 'original' ? '' : 'about '}${size(o[k])}` : ''}</em></label>)}</div>
    {many > 100 && <p class="sub">Only the first 100 episodes are added.</p>}{err && <p class="error" role="alert">{err}</p>}
    <div class="acts"><button class="btn main" disabled={busy || !o}>{many > 1 ? `Download ${Math.min(100, many)} episodes` : 'Download'}</button><button type="button" class="btn" onClick={close}>Cancel</button></div></form></dialog>;
}

const when = t => `${relDay(iso(new Date(t)))}, ${hm(new Date(t))}`;
function Row({ d, people, act }) {
  const name = d.show || d.title, sub = d.show ? `${code(d.season, d.episode)} ${d.title}` : '', img = d.item && `/jf/Items/${d.series || d.item}/Images/Primary?maxWidth=180&quality=85`, pct = Math.round((d.done || 0) * 100);
  const state = { waiting: 'Waiting for its turn', preparing: `Getting ready, ${pct}%`, ready: d.saved ? `Downloaded ${when(d.saved)}${d.times > 1 ? `, ${d.times} times` : ''}${d.device ? `, with ${d.device}` : ''}` : 'Ready to save', failed: 'This did not work', stopped: 'Stopped', gone: d.saved ? `Downloaded ${when(d.saved)}${d.device ? `, with ${d.device}` : ''}` : 'Not collected in time' }[d.status];
  const again = d.item && <button class="btn small" onClick={() => act('again', d)}><Icon n="undo" s={17} />Again</button>, mine = !d.person;
  return <li class={d.status === 'failed' ? 'warn' : ''}><span class="pict">{img ? <Pic src={img} fallback={<Icon n="down" />} /> : <Icon n="down" />}</span>
    <div class="what">{d.item ? <A href={`/title/${d.series || d.item}`}>{name}</A> : <b>{name}</b>}<span>{[sub, names[d.quality], d.size && size(d.size)].filter(Boolean).join(', ')}</span><span>{state}</span>{d.status === 'preparing' && <span class="meter" role="progressbar" aria-valuenow={pct}><i style={{ width: `${Math.max(2, pct)}%` }} /></span>}</div>
    <span class="acts">{!mine ? <span class="sub">{d.person}</span> : d.status === 'ready' ? <><button class={`btn small ${d.saved ? '' : 'main'}`} onClick={() => act('save', d)}><Icon n="down" s={17} />{d.saved ? 'Save again' : 'Save'}</button></> : d.status === 'waiting' || d.status === 'preparing' ? <button class="btn small" onClick={() => act('stop', d)}>Stop</button> : again}</span></li>;
}
// In the app: what is on this computer and what is on its way.
function Here({ onChange }) {
  const [d, set] = useState(null); const read = () => desk.list().then(x => { set(x); onChange(x); }).catch(e => toast(e.message));
  useEffect(() => { read(); return desk.on(e => (e.type === 'list' || e.type === 'reach' || e.type === 'synced') && read()); }, []);
  if (!d) return null; const run = p => p.then(read).catch(e => toast(e.message)), groups = new Map(); for (const i of d.items) { const k = i.show || i.item; groups.has(k) ? groups.get(k).push(i) : groups.set(k, [i]); }
  const say = q => q.state === 'failed' ? q.error : q.state === 'saving' ? q.done >= 1 ? 'Almost done' : `Downloading, ${Math.round((q.done || 0) * 100)}%` : !d.reach ? 'Goes on when there is a connection' : q.made >= 1 ? 'Next in line' : q.made ? `Server is getting it ready, ${Math.round(q.made * 100)}%` : 'Waiting for its turn';
  const where = i => i.data.Played ? 'Watched' : i.data.PlaybackPositionTicks ? `${Math.round(i.data.PlayedPercentage || 0)}% watched` : 'Not watched yet', del = i => run(desk.remove(i.item).then(() => toast(`${i.show ? `${i.show} ${code(i.season, i.episode)}` : i.title} removed from this computer`))), seen = d.items.filter(i => i.data.Played);
  return <>{d.queue.length > 0 && <section class="log"><h2>On its way</h2><ul class="panel">{d.queue.map(q => <li key={q.item} class={q.state === 'failed' ? 'warn' : ''}><span class="pict">{!isOffline() ? <Pic src={`/jf/Items/${q.series || q.item}/Images/Primary?maxWidth=180&quality=85`} fallback={<Icon n="down" />} /> : <Icon n="down" />}</span><div class="what"><b>{q.show || q.title || 'New download'}</b><span>{[q.show && `${code(q.season, q.episode)} ${q.title}`, names[q.quality], q.size && size(q.size)].filter(Boolean).join(', ')}</span><span>{say(q)}</span>{q.state === 'saving' && <span class="meter" role="progressbar" aria-valuenow={Math.round((q.done || 0) * 100)}><i style={{ width: `${Math.max(2, (q.done || 0) * 100)}%` }} /></span>}</div><span class="acts">{q.state === 'failed' && d.reach && <button class="btn small" onClick={() => run(desk.retry(q.item))}>Try again</button>}<button class="btn small" onClick={() => run(desk.stop(q.item))}>{q.state === 'failed' ? 'Remove' : 'Stop'}</button></span></li>)}</ul></section>}
    <section class="log"><h2>On this computer{seen.length > 0 && <button class="btn small" onClick={() => run(Promise.all(seen.map(i => desk.remove(i.item))).then(() => toast(seen.length > 1 ? `${seen.length} watched videos removed` : 'Watched video removed')))}>Remove watched</button>}</h2>
      {d.items.length ? <ul class="panel">{[...groups.values()].flatMap(l => l.sort((a, b) => (a.season || 0) - (b.season || 0) || (a.episode || 0) - (b.episode || 0))).map(i => <li key={i.item}><span class="pict"><Pic src={`/jf/Items/${i.series || i.item}/Images/Primary?maxWidth=180&quality=85`} fallback={<Icon n="play" />} /></span><div class="what"><A href={`/title/${i.series || i.item}`}>{i.show || i.title}</A><span>{[i.show && `${code(i.season, i.episode)} ${i.title}`, names[i.quality], size(i.size)].filter(Boolean).join(', ')}</span><span>{where(i)}</span>{i.data.PlaybackPositionTicks > 0 && <span class="meter" role="img" aria-label={where(i)}><i style={{ width: `${Math.max(2, i.data.PlayedPercentage || 0)}%` }} /></span>}</div><span class="acts"><A class="btn small main" href={`/watch/${i.item}`} onClick={e => { if (!d.reach && !isOffline()) { e.preventDefault(); e.stopPropagation(); run(desk.go('offline', i.item)); } }}><Icon n="play" s={17} />{i.data.PlaybackPositionTicks ? 'Resume' : 'Play'}</A><button class="btn small" onClick={() => del(i)}>Remove</button></span></li>)}</ul> : <div class="notice panel"><Icon n="down" s={38} /><p>Nothing on this computer yet. Open a movie or show and choose Download.</p></div>}
      <p class="sub">{[d.used > 0 && `${size(d.used)} in use`, d.free != null && `${size(d.free)} free on this computer`].filter(Boolean).join(', ')}.{d.waiting > 0 && ' What you watched here goes to your server as soon as there is a connection.'}</p></section></>;
}
export function Downloads() {
  const [here, setHere] = useState(null);
  const [d, setD] = useState(null), [all, setAll] = useState(false), [err, setErr] = useState(null), last = useRef();
  const load = async () => { try { const r = await api.downloads(all ? { all: 1 } : {}); setErr(null); for (const x of r.list) if (x.status === 'ready' && waiting.has(x.id) && !x.saved && x.quality !== 'original') save(x); setD(o => { const old = o && o.all === all ? o.list.filter(x => x.at < (r.list.at(-1)?.at ?? 0)) : []; return { ...r, all, list: [...r.list, ...old], more: old.length ? o.more : r.more }; }); } catch (e) { setErr(e); } }; last.current = load;
  useEffect(() => { document.title = 'Downloads | Afterglow'; }, []);
  useEffect(() => { last.current(); const f = () => last.current(); addEventListener('afterglow:downloads', f); return () => removeEventListener('afterglow:downloads', f); }, [all]);
  const busy = d?.list.some(x => x.status === 'waiting' || x.status === 'preparing'), fresh = d?.list.some(x => x.status === 'ready' && !x.saved);
  useEffect(() => { const t = setInterval(() => !document.hidden && last.current(), busy ? 1500 : 10000); return () => clearInterval(t); }, [busy]);
  const act = async (k, x) => { try { if (k === 'save') { save(x); setTimeout(() => last.current(), 2500); } else if (k === 'stop') { await api.dropDownload(x.id); last.current(); } else { const r = await api.download([x.item], x.quality); waiting.add(r.ids[0]); if (x.quality === 'original') save({ id: r.ids[0] }); last.current(); } } catch (e) { toast(e.message); } };
  const clear = e => menuAt(e.currentTarget, () => ({ title: 'This cannot be undone', items: [{ icon: 'x', label: 'Clear my download history', run: () => api.clearDownloads().then(() => { toast('Download history cleared'); setD(null); last.current(); }).catch(x => toast(x.message)) }] }));
  const ready = d?.list.filter(x => x.status === 'ready' && !x.saved && !x.person) || [], saveAll = () => ready.forEach((x, n) => setTimeout(() => save(x), n * 1200));
  if (!d) return err ? <Problem error={err} retry={load} /> : <Loading />;
  const mine = new Set(here?.queue.map(q => q.id)), kept = new Set(here?.items.map(i => i.item)), rows = d.list.filter(x => !mine.has(x.id) && !(desk && x.status === 'ready' && !x.saved && kept.has(x.item)));
  const now = rows.filter(x => ['waiting', 'preparing'].includes(x.status) || (x.status === 'ready' && !x.saved)).reverse(), past = rows.filter(x => !now.includes(x));
  return <div class="page activity downloads"><header class="head"><h1>Downloads</h1>{d.admin && <div class="seasons push" role="group" aria-label="Whose downloads"><button aria-pressed={!all} onClick={() => setAll(false)}>Mine</button><button aria-pressed={all} onClick={() => setAll(true)}>Everyone</button></div>}</header>
    {err && <p class="error" role="alert">{err.message}</p>}
    {desk && <Here onChange={setHere} />}
    {!desk && !d.list.length && <div class="notice panel"><Icon n="down" s={38} /><p>{all ? 'Nobody has downloaded anything yet.' : 'Nothing downloaded yet. Open a movie or show and choose Download to watch it without internet.'}</p></div>}
    {now.length > 0 && <section class="log"><h2>Now{ready.length > 1 && <button class="btn small" onClick={saveAll}>Save all {ready.length}</button>}</h2><ul class="panel">{now.map(x => <Row key={x.id} d={x} act={act} />)}</ul>{fresh && <p class="sub">Files that are made for you stay on the server for a day after saving, and a week when you do not.</p>}</section>}
    {past.length > 0 && <section class="log"><h2>History</h2><ul class="panel">{past.map(x => <Row key={x.id} d={x} act={act} />)}</ul></section>}
    {!desk && own.state && /Windows NT|Macintosh/.test(navigator.userAgent) && !navigator.maxTouchPoints && <p class="sub">To keep your progress when you watch offline, use the app for Windows and Mac. <a class="linked" href="https://github.com/lennertvh1/Afterglow/releases/tag/desktop-beta" target="_blank" rel="noreferrer">Get the app</a></p>}
    <div class="acts">{d.more && <button class="btn" onClick={async () => { try { const r = await api.downloads({ ...(all ? { all: 1 } : {}), before: d.list.at(-1).at }); setD({ ...d, list: [...d.list, ...r.list], more: r.more }); } catch (e) { toast(e.message); } }}>Show more</button>}{!all && past.length > 0 && <button class="btn" onClick={clear}>Clear history</button>}</div></div>;
}

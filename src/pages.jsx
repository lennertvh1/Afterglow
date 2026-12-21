import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { api, avatar, backdrop, face, login, logo, logout, own as alone, peek, poster, put, session, still } from './api.js';
import { askDownload, canDownload } from './downloads-page.jsx';
import { Filling } from './account.jsx';
import { castMenu } from './cast.jsx';
import { isOffline } from './desk.js';
import { isTv } from './tv.js';
import { A, Icon, Mark, Problem, addDays, airDay, back, cap, code, dayLong, dayShort, epCode, go, hm, iso, left, menuAt, menuOn, monthShort, monthYear, progress, relDay, runtime, toast, until, useData, useRoom } from './lib.jsx';

const href = i => i.Type === 'Episode' ? `/title/${i.SeriesId || i.Id}` : `/title/${i.Id}`;
const watch = i => `/watch/${i.Id}`;

export function Pic({ src, alt = '', eager, fallback }) {
  const list = [src].flat().filter(Boolean), id = list.join('|'), [n, setN] = useState(0);
  useEffect(() => setN(0), [id]);
  return list[n] ? <img key={list[n]} src={list[n]} alt={alt} loading={eager ? 'eager' : 'lazy'} decoding="async" onError={() => setN(n + 1)} /> : <span class="nopic">{fallback}</span>;
}
const own = (id, kind, w) => `/jf/Items/${id}/Images/${kind}?maxWidth=${w}&quality=88`;
const showPic = e => e.jellyfinId ? own(e.jellyfinId, 'Primary', 200) : e.showImage || e.image;
const widePic = e => e.jellyfinId ? [own(e.jellyfinId, 'Backdrop/0', 900), own(e.jellyfinId, 'Primary', 600)] : [e.showImageLarge, e.showImage];
const Bar = ({ v }) => v > 0 && v < 100 ? <span class="bar"><i style={{ width: `${v}%` }} /></span> : null;
// Whatever we already know about a title shows instantly on the next page.
const seed = i => { const k = `item:${session.user.id}:${i.Id}`; if ((i.Type === 'Movie' || i.Type === 'Series') && !peek(k)) put(k, i); };

// ---------- Watched state and context menus ----------
const changed = () => dispatchEvent(new Event('afterglow:seen'));
async function setPlayed(ids, on, text) {
  if (!ids.length) return toast(on ? 'Already marked as watched' : 'Nothing to change');
  const run = async to => { try { for (let n = 0; n < ids.length; n += 6) await Promise.all(ids.slice(n, n + 6).map(id => api.played(id, to))); } catch (e) { toast(e.message); return false; } finally { changed(); } return true; };
  if (await run(on)) toast(text, () => run(!on));
}
// Changes only the episodes that need it, so Undo restores exactly those.
const markMany = async (seriesId, on, pick, what) => { try { const ids = (await api.allEpisodes(seriesId)).filter(e => !!e.UserData?.Played !== on && pick(e)).map(e => e.Id); await setPlayed(ids, on, `${what}: ${ids.length} ${ids.length === 1 ? 'episode' : 'episodes'} marked as ${on ? 'watched' : 'unwatched'}`); } catch (e) { toast(e.message); } };
const upTo = e => x => e.ParentIndexNumber === 0 ? x.ParentIndexNumber === 0 && x.IndexNumber <= e.IndexNumber : x.ParentIndexNumber > 0 && (x.ParentIndexNumber < e.ParentIndexNumber || (x.ParentIndexNumber === e.ParentIndexNumber && x.IndexNumber <= e.IndexNumber));
const listItem = i => ({ icon: 'heart', label: i.UserData?.IsFavorite ? 'Remove from my list' : 'Add to my list', run: async () => { const on = !i.UserData?.IsFavorite; try { await api.favorite(i.Id, on); changed(); toast(on ? `${i.Name} added to your list` : `${i.Name} removed from your list`); } catch (e) { toast(e.message); } } });
const menuFor = (i, inShow) => () => {
  const on = !i.UserData?.Played, begun = i.UserData?.PlaybackPositionTicks > 0, ep = i.Type === 'Episode', name = ep ? `${inShow ? '' : `${i.SeriesName} `}${epCode(i)}` : i.Name;
  if (i.Type === 'Series') return { title: i.Name, items: [{ icon: 'info', label: 'Open show', run: () => go(href(i)) }, !isOffline() && listItem(i), canDownload() && { icon: 'down', label: 'Download', run: () => askDownload(i) }, '-', on && { icon: 'check', label: 'Mark whole show as watched', run: () => markMany(i.Id, true, () => true, i.Name) }, { icon: 'undo', label: 'Mark whole show as unwatched', run: () => markMany(i.Id, false, () => true, i.Name) }] };
  const season = i.ParentIndexNumber === 0 ? 'specials' : `season ${i.ParentIndexNumber}`;
  return { title: ep ? `${epCode(i)} ${i.Name}` : i.Name, items: [
    { icon: 'play', label: begun ? 'Resume' : 'Play', run: () => go(watch(i)) }, begun && { icon: 'undo', label: 'Play from the beginning', run: () => go(`${watch(i)}?restart=1`) },
    !isTv && !isOffline() && { icon: 'cast', label: 'Play on TV', run: () => castMenu(document.querySelector('.find'), i.Id) },
    canDownload() && { icon: 'down', label: 'Download', run: () => askDownload(i) },
    !inShow && { icon: 'info', label: ep ? 'Go to show' : 'Details', run: () => go(href(i)) }, !ep && !isOffline() && listItem(i), '-',
    { icon: on ? 'check' : 'undo', label: on ? 'Mark as watched' : 'Mark as unwatched', run: () => setPlayed([i.Id], on, `${name} marked as ${on ? 'watched' : 'unwatched'}`) },
    on && begun && { icon: 'x', label: 'Remove from Continue watching', run: async () => { try { await api.played(i.Id, false); changed(); toast(`${name} removed`); } catch (e) { toast(e.message); } } },
    ep && i.IndexNumber != null && { icon: 'list', label: 'Mark everything up to here as watched', run: () => markMany(i.SeriesId, true, upTo(i), i.SeriesName) },
    ep && '-', ep && { icon: 'check', label: `Mark ${season} as watched`, run: () => markMany(i.SeriesId, true, x => x.ParentIndexNumber === i.ParentIndexNumber, i.SeriesName) },
    ep && { icon: 'undo', label: `Mark ${season} as unwatched`, run: () => markMany(i.SeriesId, false, x => x.ParentIndexNumber === i.ParentIndexNumber, i.SeriesName) },
  ] };
};

export const Poster = ({ i }) => <A class="poster" href={href(i)} grow onClick={() => seed(i)} {...(i.Type === 'Season' ? {} : menuOn(menuFor(i)))}>
  <span class="art"><Pic src={poster(i)} fallback={i.Name} /><Bar v={progress(i)} />{i.UserData?.Played ? <span class="chip seen" title="Watched"><Icon n="check" s={15} /></span> : i.UserData?.UnplayedItemCount ? <span class="chip" title="Episodes left to watch">{i.UserData.UnplayedItemCount} left</span> : null}</span>
  <span class="name">{i.Type === 'Episode' ? i.SeriesName : i.Name}</span>
  <span class="sub">{i.Type === 'Episode' ? epCode(i) : i.ProductionYear || ''}</span>
</A>;

const Still = ({ i }) => <div class="still" {...menuOn(menuFor(i))}><A class="art" href={watch(i)} aria-label={`Play ${i.SeriesName || i.Name}`}><Pic src={still(i)} fallback={i.Name} /><span class="veil" /><span class="cap"><b>{i.SeriesName || i.Name}</b><span>{i.Type === 'Episode' ? `${epCode(i)}, ${left(i)}` : left(i)}</span></span><span class="go"><Icon n="play" s={22} /></span><Bar v={progress(i)} /></A></div>;

function Rail({ title, link, children }) {
  const ref = useRef(), [edge, setEdge] = useState([true, true]);
  const measure = () => { const e = ref.current; if (e) setEdge([e.scrollLeft < 8, e.scrollLeft + e.clientWidth > e.scrollWidth - 8]); };
  useEffect(() => { measure(); const o = new ResizeObserver(measure); o.observe(ref.current); return () => o.disconnect(); }, [children?.length]);
  const move = d => ref.current.scrollBy({ left: d * ref.current.clientWidth * .85, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  return <section class="rail"><header><h2>{link ? <A href={link}>{title}</A> : title}</h2>
    {!(edge[0] && edge[1]) && <span class="arrows"><button class="ico" disabled={edge[0]} onClick={() => move(-1)} aria-label={`${title}: back`}><Icon n="left" /></button><button class="ico" disabled={edge[1]} onClick={() => move(1)} aria-label={`${title}: forward`}><Icon n="right" /></button></span>}</header>
    <div class="track" ref={ref} onScroll={measure}>{children}</div></section>;
}

// A logo only when it is transparent and readable; the server checks that. Otherwise the name in letters.
const Title = ({ i, as: H = 'h1' }) => { const name = i.SeriesName || i.Name, src = alone.state && logo(i), [bad, setBad] = useState(null); return <H class="title">{src && bad !== src ? <img src={src} alt={name} onError={() => setBad(src)} /> : <span class={name.length > 18 ? 'long' : ''}>{name}</span>}</H>; };

// The stage: sharp artwork in a rounded frame, with the same image blurred all around it.
function Stage({ i, children, side, detail }) {
  const src = backdrop(i); useRoom(backdrop(i, 160) || poster(i, 100));
  return <section class={`stage ${detail ? 'detail' : ''}`}>{src ? <img class="beam" src={src} alt="" key={src} /> : <div class="beam none" />}<div class="info" key={i.Id}>{children}</div>{side}</section>;
}
export const Loading = () => <div class="loading" role="status" aria-label="Loading"><i /></div>;

// ---------- Home ----------
export function Home() {
  const k = session.user.id;
  const { data: d, error, reload } = useData(`home:${k}`, async () => {
    const [resume, next, series, films] = await Promise.all([api.resume(), api.nextUp(), api.latest('Series,Season,Episode'), api.latest('Movie')]);
    const seen = new Set(), uniq = series.filter(i => { const s = i.SeriesId || i.Id; return !seen.has(s) && seen.add(s); });
    return { resume, next, series: uniq, films };
  });
  const [pick, setPick] = useState(null);
  useEffect(() => { document.title = 'Afterglow'; }, []);
  if (!d) return error ? <Problem error={error} retry={reload} /> : <Loading />;
  const seenT = new Set(), picks = [...d.resume, ...d.next, ...d.films, ...d.series].filter(i => { const s = i.SeriesId || i.Id; return !seenT.has(s) && seenT.add(s); }).slice(0, 6);
  const top = picks.find(i => i.Id === pick) || picks[0];
  if (!top && alone.state?.scan?.running) return <Filling />;
  if (!top && isOffline()) return <div class="page"><div class="notice panel"><h1>Nothing on this computer yet</h1><p>When you are connected again, open a movie or show and choose Download. It will then play here without a connection.</p></div></div>;
  if (!top) return <div class="page"><div class="notice panel"><h1>Nothing to watch yet</h1><p>Add movies or shows to your media folders and they will appear here. Meanwhile, you can follow shows in the calendar.</p><A class="btn main" href="/calendar">Open the calendar</A></div></div>;
  const started = top.UserData?.PlaybackPositionTicks > 0, playable = top.Type !== 'Series' && top.Type !== 'Season';
  return <div class="home">
    <Stage i={top} side={picks.length > 1 && <div class="picker" role="group" aria-label="Choose what is on stage">{picks.map(i => <button key={i.Id} aria-pressed={i.Id === top.Id} onClick={() => setPick(i.Id)} aria-label={i.SeriesName || i.Name}><Pic eager src={[still(i, 360), poster(i, 300)]} fallback={i.SeriesName || i.Name} /><Bar v={progress(i)} /></button>)}</div>}>
      <Title i={top} />
      <p class="line">{top.Type === 'Episode' ? <span>{epCode(top)} {top.Name}</span> : top.ProductionYear && <span>{top.ProductionYear}</span>}{playable && <span>{left(top)}</span>}</p>
      <p class="blurb">{top.Overview}</p>
      <div class="acts">{playable && <A class="btn main big" href={watch(top)}><Icon n="play" />{started ? 'Resume' : 'Play'}</A>}<A class="btn big" href={href(top)}>Details</A></div>
    </Stage>
    {!isOffline() && <Week />}
    {d.resume.length > 0 && <Rail title="Continue watching">{d.resume.map(i => <Still i={i} key={i.Id} />)}</Rail>}
    {d.next.length > 0 && <Rail title="Next up">{d.next.map(i => <Still i={i} key={i.Id} />)}</Rail>}
    {d.series.length > 0 && <Rail title={isOffline() ? 'Shows on this computer' : 'New shows'} link="/shows">{d.series.map(i => <Poster i={i} key={i.Id} />)}</Rail>}
    {d.films.length > 0 && <Rail title={isOffline() ? 'Movies on this computer' : 'New movies'} link="/movies">{d.films.map(i => <Poster i={i} key={i.Id} />)}</Rail>}
  </div>;
}

// ---------- Calendar ----------
function useCalendar(from, to) {
  const key = `cal:${session.user.id}:${iso(from)}:${iso(to)}`;
  const r = useData(key, () => api.calendar(iso(addDays(from, -1)), iso(addDays(to, 1))));
  const tries = useRef(0);
  useEffect(() => { // New shows are fetched gently in the background; keep checking until they are in.
    if (!r.data?.pending || tries.current > 60) return;
    const t = setTimeout(() => { tries.current++; r.reload(); }, 2500); return () => clearTimeout(t);
  }, [r.data]);
  const days = useMemo(() => { const m = new Map(); for (const e of r.data?.entries || []) { const d = airDay(e); m.has(d) ? m.get(d).push(e) : m.set(d, [e]); } return m; }, [r.data]);
  return { ...r, days };
}
// Several episodes of one show on the same day become one entry.
const bundle = list => { const m = new Map(); for (const e of list || []) { const k = `${e.showId}:${e.season}`; m.has(k) ? m.get(k).push(e) : m.set(k, [e]); } return [...m.values()]; };
function Airing({ group }) {
  const e = group[0], z = group[group.length - 1], have = group.filter(x => x.episodeId), past = e.airstamp && Date.parse(e.airstamp) < Date.now();
  const state = have.length && have.every(x => x.played) ? 'seen' : have.length ? 'ready' : past ? 'aired' : 'soon';
  const first = have.find(x => !x.played) || have[0];
  const num = group.length > 1 ? `${code(e.season, e.number)} to ${z.number}` : code(e.season, e.number);
  const label = { ready: 'Watch now', seen: 'Watched', aired: 'Aired', soon: '' }[state];
  const body = <><Pic src={widePic(e)} /><span class="veil" />{label && <em>{state === 'ready' && <Icon n="play" s={12} />}{state === 'seen' && <Icon n="check" s={12} />}{label}</em>}<span class="cap"><b>{e.title}</b><span>{num}{e.hasTime && `, ${hm(new Date(e.airstamp))}`}</span></span></>;
  const p = { class: `airing ${state}`, title: `${e.title}, ${num}${group.length === 1 && e.name ? `: ${e.name}` : ''}${e.channel ? ` (${e.channel})` : ''}` };
  return first ? <A {...p} href={`/watch/${first.episodeId}`}>{body}</A> : e.jellyfinId ? <A {...p} href={`/title/${e.jellyfinId}`}>{body}</A> : <div {...p}>{body}</div>;
}
// Days with an episode get the room, empty days fold up narrow.
function Week() {
  const start = useMemo(() => new Date(new Date().setHours(0, 0, 0, 0)), []);
  const { data, days, error } = useCalendar(start, addDays(start, 6));
  const list = [...Array(7)].map((_, n) => addDays(start, n)), none = data && !data.pending && !list.some(d => days.get(iso(d)));
  return <section class="week"><header><h2><A href="/calendar">This week on TV</A></h2><A class="btn small" href="/calendar"><Icon n="cal" s={18} />Full month</A></header>
    {error && !data ? <p class="panel quiet">The calendar is unavailable right now. {error.message}</p> : none ? <p class="panel quiet">Nothing new from your shows this week. <A href="/calendar">Follow a show</A></p> :
      <ol>{list.map((d, n) => { const g = bundle(days.get(iso(d))); return <li key={n} data-empty={!g.length} data-today={n === 0}><span class="day"><b>{d.getDate()}</b>{n === 0 ? 'Today' : cap(dayShort(d))}</span>{g.length > 0 && <div class="slots">{g.slice(0, 3).map(x => <Airing group={x} key={x[0].id} />)}</div>}{g.length > 3 && <A class="more" href="/calendar">{g.length - 3} more</A>}</li>; })}</ol>}
  </section>;
}
export function Calendar() {
  const now = new Date(), today = iso(now);
  const [m, setM] = useState(() => peek('cal:month') || new Date(now.getFullYear(), now.getMonth(), 1));
  const move = n => { const x = n === 0 ? new Date(now.getFullYear(), now.getMonth(), 1) : new Date(m.getFullYear(), m.getMonth() + n, 1); put('cal:month', x); setM(x); };
  const lead = (m.getDay() + 6) % 7, first = addDays(m, -lead), size = Math.ceil((lead + new Date(m.getFullYear(), m.getMonth() + 1, 0).getDate()) / 7) * 7;
  const { data, days, error, reload } = useCalendar(first, addDays(first, size - 1));
  const [adding, setAdding] = useState(false);
  useEffect(() => { document.title = 'Calendar | Afterglow'; }, []);
  const unfollow = async s => { try { await api.follow(s.showId, false); toast(`Unfollowed ${s.title}`); reload(); } catch (e) { toast(e.message); } };
  const cells = [...Array(size)].map((_, n) => addDays(first, n));
  const jumped = useRef(false); // On narrow screens the calendar is a list: start at today.
  useEffect(() => { if (jumped.current || !data?.entries.length || !matchMedia('(max-width:900px)').matches) return; jumped.current = true; const el = document.querySelector('.month [data-today=true]'); if (el) scrollTo(0, el.getBoundingClientRect().top + scrollY - 76); }, [data]);
  const any = cells.some(d => d.getMonth() === m.getMonth() && days.get(iso(d)));
  return <div class="page cal">
    <header class="head"><h1 class="months"><span>{cap(monthYear(m))}</span>{[...Array(12)].map((_, n) => <span key={n} aria-hidden="true">{cap(monthYear(new Date(m.getFullYear(), n, 1)))}</span>)}</h1><span class="arrows"><button class="ico" onClick={() => move(-1)} aria-label="Previous month"><Icon n="left" /></button><button class="btn small" onClick={() => move(0)}>Today</button><button class="ico" onClick={() => move(1)} aria-label="Next month"><Icon n="right" /></button></span><button class="btn main push" onClick={() => setAdding(true)}><Icon n="plus" />Follow a show</button></header>
    {error && !data && <Problem error={error} retry={reload} />}
    {data?.pending > 0 && <p class="quiet" role="status">Fetching air dates for {data.pending} {data.pending === 1 ? 'show' : 'shows'}.</p>}
    {data && !data.pending && !any && <p class="quiet only-narrow">No episodes this month.</p>}
    <div class="month"><div class="dow">{cells.slice(0, 7).map(d => <span key={+d}>{cap(dayShort(d))}</span>)}</div>
      <ol>{cells.map(d => { const k = iso(d), g = bundle(days.get(k)); return <li key={k} data-out={d.getMonth() !== m.getMonth()} data-today={k === today} data-past={k < today} data-empty={!g.length}><time dateTime={k}><b>{d.getDate()}</b><span>{cap(relDay(k))}</span></time>{g.map(x => <Airing group={x} key={x[0].id} />)}</li>; })}</ol></div>
    {data?.shows.length > 0 && <section class="follows"><h2>When is the next one?</h2><ul>{[...data.shows].sort((a, b) => (a.next?.airstamp || 'z').localeCompare(b.next?.airstamp || 'z') || a.title.localeCompare(b.title)).map(s => { const [n, unit] = s.next ? until(airDay(s.next)) : []; return <li key={s.showId} class="panel" data-none={!s.next}>
      <span class="thumb"><Pic src={showPic(s)} /></span><span class="what">{s.jellyfinId ? <A href={`/title/${s.jellyfinId}`}>{s.title}</A> : <b>{s.title}</b>}<span>{s.next ? `${code(s.next.season, s.next.number)}, ${relDay(airDay(s.next))}` : s.status === 'Ended' ? 'Ended' : 'No new date yet'}</span>{!s.jellyfinId && <button class="link" onClick={() => unfollow(s)}>Unfollow</button>}</span>
      {s.next && <span class="count" data-word={!unit}><b>{n}</b>{unit}</span>}</li>; })}</ul></section>}
    {data?.unmatched.length > 0 && <p class="quiet">No air dates found for: {data.unmatched.join(', ')}.</p>}
    <p class="credit">Air dates by <a href="https://www.tvmaze.com" target="_blank" rel="noreferrer">TVmaze</a> (CC BY-SA)</p>
    {adding && <Follow close={() => { setAdding(false); reload(); }} />}
  </div>;
}
function Follow({ close }) {
  const ref = useRef(), [q, setQ] = useState(''), [list, setList] = useState(null), [err, setErr] = useState(null);
  useEffect(() => { ref.current.showModal(); }, []);
  useEffect(() => { if (q.trim().length < 2) { setList(null); return; } let on = true; const t = setTimeout(() => api.tvSearch(q.trim()).then(r => { if (on) { setList(r); setErr(null); } }).catch(e => on && setErr(e.message)), 350); return () => { on = false; clearTimeout(t); }; }, [q]);
  const toggle = async s => { try { const r = await api.follow(s.id, !s.followed); setList(l => l.map(x => x.id === s.id ? { ...x, followed: r.followed } : x)); } catch (e) { setErr(e.message); } };
  return <dialog class="sheet" ref={ref} onClose={close} onClick={e => e.target === ref.current && ref.current.close()}><div>
    <header><h2>Follow a show</h2><button class="ico" onClick={() => ref.current.close()} aria-label="Close"><Icon n="x" /></button></header>
    <p class="quiet">Including shows that are not in your library. Your own shows are already in the calendar.</p>
    <label class="field"><span>Show name</span><input autoFocus type="search" value={q} onInput={e => setQ(e.target.value)} /></label>
    {err && <p class="error" role="alert">{err}</p>}
    {list && !list.length && <p class="quiet">No show found with that name. Try the original title.</p>}
    <ul class="results">{(list || []).map(s => <li key={s.id}><span class="thumb"><Pic src={s.image} /></span><span class="what"><b>{s.name}</b><span>{[s.premiered?.slice(0, 4), s.channel, s.status === 'Ended' && 'ended'].filter(Boolean).join(', ')}</span></span><button class={`btn small ${s.followed ? '' : 'main'}`} onClick={() => toggle(s)} aria-label={`${s.followed ? 'Unfollow' : 'Follow'} ${s.name}`}>{s.followed ? 'Unfollow' : 'Follow'}</button></li>)}</ul>
  </div></dialog>;
}

// ---------- Library ----------
const SORT = { added: ['Recently added', 'DateCreated,SortName', 'Descending'], name: ['Name', 'SortName', 'Ascending'], year: ['Year', 'PremiereDate,SortName', 'Descending'], rating: ['Rating', 'CommunityRating,SortName', 'Descending'] };
export function Library({ type, title, fav, person }) {
  const p = new URLSearchParams(location.search), sort = SORT[p.get('sort')] ? p.get('sort') : 'added', genre = p.get('genre') || '', unseen = p.get('unwatched') === '1';
  const set = (k, v) => { const n = new URLSearchParams(location.search); v ? n.set(k, v) : n.delete(k); const s = n.toString(); go(location.pathname + (s ? `?${s}` : ''), true); };
  const key = `lib:${session.user.id}:${type}:${fav}:${person}:${sort}:${genre}:${unseen}`;
  const query = { includeItemTypes: type, sortBy: SORT[sort][1], sortOrder: SORT[sort][2], genres: genre, isFavorite: fav || undefined, personIds: person, isPlayed: unseen ? false : undefined, limit: 60 };
  const { data, error, reload, mutate } = useData(key, async () => { const r = await api.items({ ...query, limit: Math.max(60, peek(key)?.items.length || 0) }); return { items: r.Items, total: r.TotalRecordCount }; });
  const { data: genres } = useData(`genres:${session.user.id}:${type}`, () => api.genres(type));
  const { data: who } = useData(`who:${person}`, () => person ? api.item(person) : null);
  const end = useRef(), busy = useRef(false);
  useEffect(() => { document.title = `${who?.Name || title} | Afterglow`; }, [title, who]);
  useEffect(() => {
    if (!data || data.items.length >= data.total) return;
    const o = new IntersectionObserver(async ([e]) => { if (!e.isIntersecting || busy.current) return; busy.current = true;
      try { const r = await api.items({ ...query, startIndex: data.items.length }); mutate(d => { const have = new Set(d.items.map(i => i.Id)); return { items: [...d.items, ...r.Items.filter(i => !have.has(i.Id))], total: r.Items.length ? r.TotalRecordCount : d.items.length }; }); } catch (e) { toast(e.message); } finally { busy.current = false; } }, { rootMargin: '900px' });
    o.observe(end.current); return () => o.disconnect();
  }, [data, key]);
  return <div class="page"><header class="head"><h1>{who?.Name || title}</h1>{data && <span class="total">{data.total}</span>}
    <div class="filters push"><label class="pill"><span>Sort by</span><select value={sort} onChange={e => set('sort', e.target.value)}>{Object.entries(SORT).map(([k, v]) => <option key={k} value={k}>{v[0]}</option>)}</select></label>
      <label class="pill toggle"><input type="checkbox" checked={unseen} onChange={e => set('unwatched', e.target.checked && '1')} /><span>Unwatched only</span></label></div></header>
    {genres?.length > 1 && <div class="genres" role="group" aria-label="Genre"><button aria-pressed={!genre} onClick={() => set('genre', '')}>All</button>{genres.map(g => <button key={g.Id} aria-pressed={genre === g.Name} onClick={() => set('genre', genre === g.Name ? '' : g.Name)}>{g.Name}</button>)}</div>}
    {error && !data ? <Problem error={error} retry={reload} /> : !data ? <Loading /> : !data.items.length ? <div class="notice"><p>{genre || unseen ? 'Nothing matches these filters.' : fav ? 'Your list is empty. Add movies and shows with the heart on their page.' : 'Nothing here yet. Add files to your media folders and they will appear here.'}</p></div> : <div class="grid">{data.items.map(i => <Poster i={i} key={i.Id} />)}</div>}
    <div ref={end} /></div>;
}

export function Search() {
  const [q, setQ] = useState(() => new URLSearchParams(location.search).get('q') || ''), [r, setR] = useState(null), [err, setErr] = useState(null);
  useEffect(() => { document.title = 'Search | Afterglow'; }, []);
  useEffect(() => { const s = q.trim(); go(s ? `/search?q=${encodeURIComponent(s)}` : '/search', true); if (!s) { setR(null); return; } let on = true;
    const t = setTimeout(() => Promise.all([api.items({ searchTerm: s, includeItemTypes: 'Movie,Series', limit: 40 }), api.items({ searchTerm: s, includeItemTypes: 'Episode', limit: 12 })]).then(([a, b]) => { if (on) { setR({ q: s, titles: a.Items, eps: b.Items }); setErr(null); } }).catch(e => on && setErr(e)), 250);
    return () => { on = false; clearTimeout(t); }; }, [q]);
  return <div class="page"><label class="bigsearch"><Icon n="search" s={34} /><input autoFocus type="search" aria-label="Search for a movie, show or episode" placeholder="Movie, show or episode" value={q} onInput={e => setQ(e.target.value)} /></label>
    {err && <Problem error={err} />}
    {r && !r.titles.length && !r.eps.length && <div class="notice"><p>No results for "{r.q}". You can follow new shows in the calendar.</p></div>}
    {r?.titles.length > 0 && <div class="grid">{r.titles.map(i => <Poster i={i} key={i.Id} />)}</div>}
    {r?.eps.length > 0 && <Rail title="Episodes">{r.eps.map(i => <Still i={i} key={i.Id} />)}</Rail>}</div>;
}

// ---------- Title page ----------
// The owner can choose other artwork when the automatic pick is not nice.
const ARTS = [['backdrop', 'Background'], ['poster', 'Poster']];
function Artwork({ i, close }) {
  const ref = useRef(), [d, setD] = useState(null), [kind, setKind] = useState('backdrop'), [err, setErr] = useState(null), [busy, setBusy] = useState(false);
  useEffect(() => { ref.current.showModal(); api.artwork(i.Id).then(setD).catch(e => setErr(e.message)); }, []);
  const pick = async url => { if (busy) return; setBusy(true); try { await api.setArtwork(i.Id, kind, url); changed(); toast('Artwork changed'); ref.current.close(); } catch (e) { setErr(e.message); setBusy(false); } };
  return <dialog class="sheet wide" ref={ref} onClose={close} onClick={e => e.target === ref.current && ref.current.close()}><div><header><h2>Choose artwork</h2><button class="ico" onClick={() => ref.current.close()} aria-label="Close"><Icon n="x" /></button></header>
    <div class="seasons" role="group" aria-label="Kind">{[...ARTS, ...(d?.logo.length ? [['logo', 'Logo']] : [])].map(([k, n]) => <button key={k} aria-pressed={kind === k} onClick={() => setKind(k)}>{n}</button>)}</div>{err && <p class="error" role="alert">{err}</p>}
    {!d ? !err && <Loading /> : d[kind].length ? <div class="choices" data-kind={kind}>{d[kind].map((x, n) => <button key={x.url} disabled={busy} onClick={() => pick(x.url)} aria-label={`${cap(kind)} ${n + 1}`}><img src={`/jf/Choices/${i.Id}/${kind}/${n}`} alt="" loading="lazy" /></button>)}</div> : <p class="quiet">There is nothing to choose from for this title.</p>}
    <div class="acts"><button class="btn" disabled={busy} onClick={() => pick(null)}>Use the automatic choice</button></div></div></dialog>;
}
// The owner can choose the right title when a show or movie was recognised wrongly.
function Match({ i, close }) {
  const ref = useRef(), [q, setQ] = useState(i.Type === 'Movie' && i.ProductionYear ? `${i.Name} ${i.ProductionYear}` : i.Name), [d, setD] = useState(null), [err, setErr] = useState(null), [busy, setBusy] = useState(false);
  const look = async text => { setErr(null); setD(null); try { setD((await api.matches(i.Id, text)).list); } catch (e) { setErr(e.message); setD([]); } };
  useEffect(() => { ref.current.showModal(); look(q); }, []);
  const pick = async x => { if (busy) return; if (x.current) return ref.current.close(); setBusy(true); try { const r = await api.rematch(i.Id, x.key); changed(); toast(`Now matched with ${r.name}`); ref.current.close(); } catch (e) { setErr(e.message); setBusy(false); } };
  return <dialog class="sheet wide" ref={ref} onClose={close} onClick={e => e.target === ref.current && ref.current.close()}><div><header><h2>Fix match</h2><button class="ico" onClick={() => ref.current.close()} aria-label="Close"><Icon n="x" /></button></header>
    <p class="sub">{i.Type === 'Series' ? 'Shows are looked up on TVmaze.' : 'Movies are looked up on TMDB.'} Choose the right title. Description, {i.Type === 'Series' ? 'episode names, ' : ''}cast and artwork follow.</p>
    <form class="look" onSubmit={e => { e.preventDefault(); if (q.trim()) look(q); }}><input value={q} onInput={e => setQ(e.target.value)} aria-label="Title to look for" autoComplete="off" /><button class="btn" disabled={!d}>Search</button></form>
    {err && <p class="error" role="alert">{err}</p>}{busy && <p class="sub" role="status">Looking up the details</p>}
    {!d ? <Loading /> : d.length ? <ul class="matches">{d.map(x => <li key={x.key}><button disabled={busy} aria-current={x.current || undefined} onClick={() => pick(x)}><span class="pict">{x.poster ? <img src={x.poster} alt="" loading="lazy" /> : <Icon n="film" />}</span><span class="what"><b>{x.name}{x.year ? ` (${x.year})` : ''}</b>{(x.current || x.about) && <small>{[x.current && 'Current match', x.about].filter(Boolean).join(', ')}</small>}{x.overview && <span>{x.overview}</span>}</span></button></li>)}</ul> : !err && <p class="quiet">Nothing found. Try another spelling or fewer words.</p>}</div></dialog>;
}
export function Detail({ id }) {
  const [art, setArt] = useState(false), [fix, setFix] = useState(false);
  const { data: i, error, reload, mutate } = useData(`item:${session.user.id}:${id}`, () => api.item(id));
  const { data: like } = useData(`like:${session.user.id}:${id}`, () => api.similar(id).catch(() => []));
  const { data: next } = useData(`next:${session.user.id}:${id}`, async () => i?.Type === 'Movie' ? null : (await api.nextUp(id).catch(() => []))[0] || null);
  useEffect(() => { if (i) document.title = `${i.Name} | Afterglow`; }, [i]);
  if (!i) return error ? <Problem error={error} retry={reload} /> : <Loading />;
  if (i.Type === 'Episode' && i.SeriesId) { go(`/title/${i.SeriesId}`, true); return <Loading />; }
  const series = i.Type === 'Series', target = series ? next : i, started = target?.UserData?.PlaybackPositionTicks > 0;
  const mark = async (kind, field) => { const on = !i.UserData?.[field]; mutate(x => ({ ...x, UserData: { ...x.UserData, [field]: on } })); try { await api[kind](i.Id, on); if (kind === 'played') changed(); } catch (e) { mutate(x => ({ ...x, UserData: { ...x.UserData, [field]: !on } })); toast(e.message); } };
  const crew = t => (i.People || []).filter(p => p.Type === t).slice(0, 3).map(p => p.Name).join(', '), cast = (i.People || []).filter(p => p.Type === 'Actor' || p.Type === 'GuestStar').slice(0, 18);
  const vid = i.MediaSources?.[0]?.MediaStreams?.find(s => s.Type === 'Video');
  const years = series && i.ProductionYear ? i.Status === 'Ended' ? (y => y && y !== i.ProductionYear ? `${i.ProductionYear} to ${y}` : i.ProductionYear)(i.EndDate && new Date(i.EndDate).getFullYear()) : `Since ${i.ProductionYear}` : i.ProductionYear;
  return <div class="home">
    <Stage i={i} detail>
      <Title i={i} />
      <p class="line">{years && <span>{years}</span>}{!series && i.RunTimeTicks && <span>{runtime(i.RunTimeTicks)}</span>}{i.CommunityRating && <span><Icon n="star" s={15} />{i.CommunityRating.toFixed(1)}</span>}{i.OfficialRating && <span>{i.OfficialRating}</span>}{vid?.Width >= 3800 && <span>4K</span>}{vid?.VideoRange === 'HDR' && <span>HDR</span>}</p>
      <div class="acts">
        {target && <A class="btn main big" href={watch(target)}><Icon n="play" />{started ? 'Resume' : 'Play'}{series && <small>{epCode(target)}</small>}</A>}
        {target && !isTv && !isOffline() && <button class="btn big alt" aria-haspopup="menu" onClick={e => castMenu(e.currentTarget, target.Id)}><Icon n="cast" /><span>Play on TV</span></button>}
        {!isOffline() && <button class="btn big alt" aria-pressed={!!i.UserData?.IsFavorite} onClick={() => mark('favorite', 'IsFavorite')}><Icon n="heart" /><span>{i.UserData?.IsFavorite ? 'In your list' : 'Add to list'}</span></button>}
        <button class="btn big alt" aria-pressed={!!i.UserData?.Played} onClick={() => mark('played', 'Played')}><Icon n="check" /><span>{i.UserData?.Played ? 'Watched' : 'Mark as watched'}</span></button>
        {canDownload() && <button class="btn big alt" onClick={() => askDownload(i)}><Icon n="down" /><span>Download</span></button>}
        {alone.state?.account?.role === 'owner' && !isOffline() && <button class="btn big alt" aria-haspopup="menu" onClick={e => menuAt(e.currentTarget, () => ({ items: [{ icon: 'film', label: 'Choose artwork', run: () => setArt(true) }, { icon: 'search', label: 'Fix match', run: () => setFix(true) }] }))}><Icon n="more" /><span>Edit</span></button>}</div>{art && <Artwork i={i} close={() => setArt(false)} />}{fix && <Match i={i} close={() => setFix(false)} />}
    </Stage>
    <div class="about"><p class="story">{i.Overview || 'No description yet.'}</p>
      <dl class="panel">{[['Director', crew('Director')], ['Writer', crew('Writer')], ['Genre', i.Genres?.join(', ')], ['Studio', i.Studios?.slice(0, 2).map(s => s.Name).join(', ')]].filter(x => x[1]).map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl></div>
    {series && <Episodes series={i} next={next} />}
    {cast.length > 0 && <Rail title="Cast">{cast.map(p => <A class="person" key={p.Id + p.Role} href={`/person/${p.Id}`}><span class="art"><Pic src={face(p)} fallback={p.Name.split(' ').map(w => w[0]).slice(0, 2).join('')} /></span><span class="name">{p.Name}</span><span class="sub">{p.Role}</span></A>)}</Rail>}
    {like?.length > 0 && <Rail title="More like this">{like.map(x => <Poster i={x} key={x.Id} />)}</Rail>}
  </div>;
}
function Episodes({ series, next }) {
  const u = session.user.id, { data: seasons } = useData(`seasons:${u}:${series.Id}`, () => api.seasons(series.Id));
  const [pick, setPick] = useState(null), cur = pick || (seasons?.some(s => s.Id === next?.SeasonId) ? next.SeasonId : (seasons?.find(s => s.IndexNumber > 0) || seasons?.[0])?.Id);
  const { data: eps, error, reload } = useData(`eps:${u}:${cur}`, () => cur ? api.episodes(series.Id, cur) : null);
  const t = iso(new Date()), { data: cal } = useData(`soon:${u}:${t}`, () => api.calendar(t, t)), soon = cal?.shows.find(s => s.jellyfinId === series.Id)?.next;
  return <section class="eps"><header><h2>Episodes</h2>{seasons?.length > 1 && <div class="seasons" role="group" aria-label="Season">{seasons.map(s => <button key={s.Id} aria-pressed={s.Id === cur} onClick={() => setPick(s.Id)}>{s.IndexNumber === 0 ? 'Specials' : s.IndexNumber ?? s.Name}</button>)}</div>}
    {soon && <A class="fresh" href="/calendar"><Icon n="cal" s={18} />New: {code(soon.season, soon.number)}, {relDay(airDay(soon))}{soon.hasTime && ` at ${hm(new Date(soon.airstamp))}`}</A>}</header>
    {error && !eps ? <Problem error={error} retry={reload} /> : !eps ? <Loading /> : <ol>{eps.map(e => <li key={e.Id} data-seen={!!e.UserData?.Played} data-next={e.Id === next?.Id} {...menuOn(menuFor(e, true))}>
      <A class="art" href={watch(e)} aria-label={`Play ${epCode(e)} ${e.Name}`}><Pic src={still(e, 640)} fallback={epCode(e)} /><span class="veil" /><span class="num">{e.IndexNumber}</span>{e.UserData?.Played && <span class="chip seen" title="Watched"><Icon n="check" s={15} /></span>}<span class="go"><Icon n="play" s={22} /></span><Bar v={progress(e)} /></A>
      <div><h3>{e.Name}</h3><p class="sub">{left(e)}</p><p class="ov">{e.Overview}</p></div>
      <button class="ico" aria-haspopup="menu" aria-label={`Options for ${epCode(e)} ${e.Name}`} onClick={x => menuAt(x.currentTarget, menuFor(e, true))}><Icon n="more" /></button></li>)}</ol>}
  </section>;
}

// ---------- Who is watching ----------
export const Face = ({ u }) => <span class="face" style={{ '--fh': u.hue ?? [...u.name].reduce((n, c) => n * 31 + c.charCodeAt(0) >>> 0, 7) % 360 }}>{u.tag ? <Pic src={avatar(u)} fallback={u.name[0]} /> : u.name[0]?.toUpperCase()}</span>;
export function Door({ switching }) {
  const acc = session.accounts, [form, setForm] = useState(!acc.length), [name, setName] = useState(''), [pw, setPw] = useState(''), [err, setErr] = useState(null), [busy, setBusy] = useState(false);
  useEffect(() => { document.title = 'Who’s watching? | Afterglow'; }, []);
  const pick = a => { session.use(a.id); go('/', true); };
  const submit = async e => { e.preventDefault(); setBusy(true); setErr(null); try { await login(name.trim(), pw); go('/', true); } catch (x) { setErr(x.message); setBusy(false); } };
  return <main class="door"><div class="lobby panel" data-form={form}><Mark s={64} />
    {!form ? <><h1>Who’s watching?</h1><div class="people">{acc.map(a => <button key={a.id} onClick={() => pick(a)}><Face u={a} /><span>{a.name}</span></button>)}<button onClick={() => setForm(true)}><span class="face add"><Icon n="plus" s={40} /></span><span>Someone else</span></button></div>{switching && session.user && <button class="btn" onClick={async () => { await logout(); }}>Sign {session.user.name} out on this device</button>}</> :
      <form onSubmit={submit}><h1>{acc.length ? 'Add someone' : 'Welcome to Afterglow'}</h1><p class="quiet">Sign in with your Jellyfin account.</p>
        <label class="field"><span>Name</span><input required autoFocus autoComplete="username" autoCapitalize="none" value={name} onInput={e => setName(e.target.value)} /></label>
        <label class="field"><span>Password</span><input type="password" autoComplete="current-password" value={pw} onInput={e => setPw(e.target.value)} /></label>
        {err && <p class="error" role="alert">{err}</p>}
        <div class="acts"><button class="btn main" disabled={busy}>{busy ? 'Signing in' : 'Sign in'}</button>{acc.length > 0 && <button type="button" class="btn" onClick={() => setForm(false)}>Back</button>}</div></form>}
  </div></main>;
}

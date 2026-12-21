// Personal settings: stored per user on the server, with a local copy so they apply instantly.
import { useEffect, useState } from 'preact/hooks';
import { own, prefs, server, session } from './api.js';

export const DEFAULTS = { autoplay: true, countdown: 10, nextCard: 30, skipIntro: false, audio: '', subs: '', subSize: 100, subLift: 10, subBg: false, subColor: 'white', notify: true };
let cur = DEFAULTS, owner = null, timer, pending = {};
const subs = new Set(), emit = () => subs.forEach(f => f());
export const settings = () => cur;
// Over the internet the upload of your home connection is the limit, so away from home has its own quality.
export const away = () => !!own.state?.away;
const qualityKey = () => away() ? 'qualityAway' : 'quality';
export const quality = () => prefs.get(qualityKey(), away() ? 8e6 : 200e6);
export const setQuality = v => prefs.set(qualityKey(), v);

async function load() {
  const id = session.user?.id || null;
  if (id === owner) return;
  clearTimeout(timer); pending = {}; owner = id;
  cur = { ...DEFAULTS, ...(id ? prefs.get(`settings.${id}`, {}) : {}) }; emit();
  if (!id) return;
  try { const saved = await server('/settings'); if (owner !== id) return; cur = { ...DEFAULTS, ...saved, ...pending }; prefs.set(`settings.${id}`, cur); emit(); } catch { /* the local copy stays in use */ }
}
session.subscribe(load); load();

export function change(key, value, onError) {
  cur = { ...cur, [key]: value }; pending = { ...pending, [key]: value }; prefs.set(`settings.${owner}`, cur); emit();
  clearTimeout(timer);
  timer = setTimeout(async () => { const body = pending; pending = {}; try { await server('/settings', null, { method: 'PUT', body }); } catch (e) { onError?.(e); } }, 300);
}
export function useSettings() {
  const [, set] = useState(0);
  useEffect(() => { const f = () => set(n => n + 1); subs.add(f); return () => subs.delete(f); }, []);
  return cur;
}

const ALIKE = { eng: ['eng', 'en'], dut: ['dut', 'nld', 'nl'], fre: ['fre', 'fra', 'fr'], ger: ['ger', 'deu', 'de'], spa: ['spa', 'es'] };
export const LANGUAGES = [['eng', 'English'], ['dut', 'Dutch'], ['fre', 'French'], ['ger', 'German'], ['spa', 'Spanish']];
const speaks = (s, lang) => (ALIKE[lang] || [lang]).includes((s.Language || '').toLowerCase());
// What you pick in the player carries over to the next episode until you reload the app.
let carry = {};
export const remember = (kind, stream) => { carry = { ...carry, [kind]: stream ? stream.Language || '' : 'off' }; };
export function pickStreams(source) {
  const list = source?.MediaStreams || [], audio = carry.audio ?? cur.audio, sub = carry.subs ?? cur.subs;
  const a = audio && list.find(s => s.Type === 'Audio' && speaks(s, audio));
  const match = sub && sub !== 'off' ? list.filter(s => s.Type === 'Subtitle' && speaks(s, sub)).sort((x, y) => (x.IsForced ? 2 : 0) + (x.IsTextSubtitleStream === false ? 1 : 0) - (y.IsForced ? 2 : 0) - (y.IsTextSubtitleStream === false ? 1 : 0)) : [];
  return { audio: a ? a.Index : null, sub: sub === 'off' ? -1 : match[0]?.Index ?? null };
}

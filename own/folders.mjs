// Which folders hold the movies and shows. Chosen at the first start, changeable in Settings.
// Only folders inside the media roots can be seen or chosen, also through links.
import { readdir, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { Refused } from './auth.mjs';

const KINDS = ['shows', 'movies'], VIDEO = /\.(mkv|mp4|m4v|webm|avi|mov|ts|m2ts|wmv|mpg|mpeg)$/i;
const inside = (p, root) => p === root || p.startsWith(root === '/' ? '/' : `${root}/`);

export class Folders {
  // roots: what can be browsed. first: folders to suggest until someone has chosen.
  constructor(db, { roots, first, preset }) { Object.assign(this, { db, roots: roots.map(r => path.resolve(r)), first, preset }); }
  get saved() { try { return JSON.parse(this.db.get("SELECT value FROM meta WHERE key='folders'")?.value); } catch { return null; } }
  get chosen() { return !!this.saved; }
  get active() { return this.saved || (this.preset ? this.first : { shows: [], movies: [] }); }
  async real(p) {
    if (typeof p !== 'string' || !path.isAbsolute(p) || p.includes('\0') || p.length > 1000) throw new Refused(400, 'That is not a folder.');
    const want = path.resolve(p); if (!this.roots.some(r => inside(want, r))) throw new Refused(403, 'Afterglow has no access to that folder.');
    const real = await realpath(want).catch(() => null); if (!real || !(await stat(real)).isDirectory()) throw new Refused(404, `The folder ${want} does not exist.`);
    const tops = await Promise.all(this.roots.map(r => realpath(r).catch(() => r))); if (!tops.some(r => inside(real, r))) throw new Refused(403, 'Afterglow has no access to that folder.'); return want;
  }
  async browse(p) {
    if (!p) { if (this.roots.length > 1) return { path: null, parent: null, dirs: this.roots.map(r => ({ name: r, path: r })), videos: 0 }; p = this.roots[0]; }
    const at = await this.real(p), list = await readdir(at, { withFileTypes: true }).catch(() => { throw new Refused(403, 'Afterglow is not allowed to read that folder.'); }), dirs = [];
    for (const d of list) { if (/^[.@#]|^lost\+found$/.test(d.name)) continue; const full = path.join(at, d.name); if (d.isDirectory() || (d.isSymbolicLink() && await this.real(full).catch(() => null))) dirs.push({ name: d.name, path: full }); }
    const top = this.roots.includes(at); return { path: at, parent: top ? null : path.dirname(at), list: top && this.roots.length > 1, dirs: dirs.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })).slice(0, 2000), videos: list.filter(d => d.isFile() && VIDEO.test(d.name)).length };
  }
  async view() {
    const ok = async p => ({ path: p, ok: !!await readdir(p).catch(() => null) }), now = this.saved || this.first, out = { chosen: this.chosen, roots: this.roots };
    for (const k of KINDS) { out[k] = await Promise.all(now[k].map(ok)); if (!this.chosen) out[k] = out[k].filter(x => x.ok); } return out;
  }
  async save(b) {
    const next = {}, had = new Set(KINDS.flatMap(k => this.active[k]));
    for (const k of KINDS) { if (!Array.isArray(b[k]) || b[k].length > 20) throw new Refused(400, 'Invalid data.'); next[k] = []; for (const p of b[k]) next[k].push(had.has(p) ? p : await this.real(p)); }
    const all = KINDS.flatMap(k => next[k]); all.forEach((a, i) => all.forEach((c, j) => { if (i < j && (inside(a, c) || inside(c, a))) throw new Refused(400, a === c ? `${a} is in the list twice.` : `${a} and ${c} overlap. Choose folders that are not inside each other.`); }));
    this.db.run("INSERT INTO meta VALUES('folders',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", JSON.stringify(next)); return next;
  }
}

// A copy of everything that is not on your media drives: accounts, profiles, progress, settings and activity.
// Made once a day; the newest 14 are kept. Restoring happens at the next start, before anything is opened.
import { copyFile, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Refused } from './auth.mjs';

const NAME = /^\d{4}-\d{2}-\d{2}T\d{6}$/, DAY = 864e5;
const stamp = t => new Date(t).toISOString().slice(0, 19).replace(/:/g, '');
export class Backups {
  // files: other files in the data folder that belong to it (settings, activity).
  constructor({ db, data, dir, files = [], keep = 14, now = Date.now, log = console.log }) { Object.assign(this, { db, data, dir, files, keep, now, log }); this.state = { error: null }; }
  async list() {
    const out = []; for (const n of await readdir(this.dir).catch(() => [])) { if (!NAME.test(n)) continue; let size = 0; for (const f of await readdir(path.join(this.dir, n)).catch(() => [])) size += (await stat(path.join(this.dir, n, f)).catch(() => null))?.size || 0; out.push({ name: n, at: Date.parse(`${n.slice(0, 13)}:${n.slice(13, 15)}:${n.slice(15)}Z`), size }); }
    return out.sort((a, b) => b.at - a.at);
  }
  make() { return this.making ??= this.makeNow().finally(() => { this.making = null; }); }
  async makeNow() {
    const name = stamp(this.now()), part = path.join(this.dir, `.${name}`), done = path.join(this.dir, name);
    try {
      await rm(part, { recursive: true, force: true }); await mkdir(part, { recursive: true });
      // A consistent copy while the server keeps running.
      this.db.exec(`VACUUM INTO '${path.join(part, 'afterglow.db').replace(/'/g, "''")}'`);
      // Which files belong to it, also the ones that did not exist yet: those are removed again when going back.
      await writeFile(path.join(part, 'backup.json'), JSON.stringify({ files: ['afterglow.db', ...this.files] }));
      for (const f of this.files) await copyFile(path.join(this.data, f), path.join(part, f)).catch(e => { if (e.code !== 'ENOENT') throw e; });
      await rm(done, { recursive: true, force: true }); await rename(part, done); this.state.error = null;
      const all = await this.list(); for (const b of all.slice(this.keep)) await rm(path.join(this.dir, b.name), { recursive: true, force: true });
      return all[0];
    } catch (e) { await rm(part, { recursive: true, force: true }).catch(() => {}); this.state.error = `The backup failed: ${e.code || e.message}`; this.log(this.state.error); throw new Refused(500, this.state.error); }
  }
  // Once a day, also right after a start when the last one is too old.
  start() { const check = async () => { const last = (await this.list())[0]; if (!last || this.now() - last.at > DAY - 30 * 60e3) await this.make().catch(() => {}); }; this.first = setTimeout(check, 2 * 60e3); this.timer = setInterval(check, 60 * 60e3); this.first.unref(); this.timer.unref(); }
  stop() { clearTimeout(this.first); clearInterval(this.timer); }
  async restore(name) { if (!NAME.test(name) || !(await this.list()).some(b => b.name === name)) throw new Refused(404, 'That backup does not exist.'); await writeFile(path.join(this.data, 'restore.json'), JSON.stringify({ name, dir: this.dir })); }
}

// Called at the start, before the database or any settings are opened.
export async function restoreIfAsked(data, log = console.log) {
  const marker = path.join(data, 'restore.json'); let r; try { r = JSON.parse(await readFile(marker, 'utf8')); } catch { return null; }
  const from = path.join(r.dir, r.name); await rm(marker, { force: true }); if (!NAME.test(r.name || '') || !(await stat(path.join(from, 'afterglow.db')).catch(() => null))) { log(`Restore skipped: backup ${r.name} was not found.`); return null; }
  // What is there now is kept as a backup of its own, so a restore can be undone.
  const keep = path.join(r.dir, stamp(Date.now())); await mkdir(keep, { recursive: true });
  const there = new Set(await readdir(from)), names = await readFile(path.join(from, 'backup.json'), 'utf8').then(t => JSON.parse(t).files.filter(n => /^[\w.-]+$/.test(n)), () => [...there].filter(n => n !== 'backup.json'));
  for (const f of names) await rename(path.join(data, f), path.join(keep, f)).catch(() => {}); await writeFile(path.join(keep, 'backup.json'), JSON.stringify({ files: names }));
  for (const x of ['-wal', '-shm']) await rm(path.join(data, `afterglow.db${x}`), { force: true });
  for (const f of names) if (there.has(f)) await copyFile(path.join(from, f), path.join(data, f));
  log(`Restored the backup of ${r.name}. What was there before is in backup ${path.basename(keep)}.`); return r.name;
}

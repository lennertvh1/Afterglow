// Keeps the app up to date from its own GitHub release. What is downloaded must match the fingerprint
// that the same release lists; only then is it installed, after a restart that you choose yourself.
import { spawn, execFile } from 'node:child_process';
import crypto from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { access, constants, mkdir, readdir, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export const FEED = 'https://github.com/lennertvh1/Afterglow/releases/download/desktop-beta';
export const newer = (a, b) => { const x = String(a).split('.').map(Number), y = String(b).split('.').map(Number); for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); return false; };
const run = (cmd, args) => new Promise((ok, no) => execFile(cmd, args, { timeout: 120000 }, e => e ? no(e) : ok()));

export class Updater {
  constructor({ dir, version, feed, fetch, changed = () => {}, quit, exe, packaged, platform = process.platform, arch = process.arch }) {
    Object.assign(this, { dir, version, feed: feed || FEED, fetch, changed, quit, exe, packaged, platform, arch }); this.kind = platform === 'win32' ? 'win' : platform === 'darwin' ? `mac-${arch}` : null; this.s = { state: this.kind && packaged ? 'none' : 'off' };
  }
  view() { return { ...this.s, file: undefined, current: this.version }; }
  set(s) { this.s = s; this.changed(); }
  start() { if (this.s.state === 'off') return; this.first = setTimeout(() => this.check().catch(() => {}), 15000); this.timer = setInterval(() => this.check().catch(() => {}), 6 * 3600e3); }
  check(shout) { return this.checking ??= this.checkNow(shout).finally(() => { this.checking = null; }); }
  async checkNow(shout) {
    if (this.s.state === 'off' || this.s.state === 'ready' || this.s.state === 'installing') return; this.set({ state: 'checking' });
    try {
      const r = await this.fetch(`${this.feed}/version.json`, { cache: 'no-store' }); if (!r.ok) throw new Error(`The update server answered ${r.status}.`); const v = await r.json(), f = v.files?.[this.kind];
      if (!f || !newer(v.version, this.version)) { await rm(this.dir, { recursive: true, force: true }); return this.set({ state: 'none', at: Date.now() }); }
      if (!/^[\w.-]{1,80}$/.test(f.name) || !/^[0-9a-f]{64}$/.test(f.sha256) || !(f.size > 1e6 && f.size < 1e9)) throw new Error('The update information is not valid.');
      await mkdir(this.dir, { recursive: true }); const file = path.join(this.dir, `${v.version}-${f.name}`);
      if (!(await stat(file).catch(() => null))) {
        this.set({ state: 'downloading', version: v.version }); for (const n of await readdir(this.dir)) await rm(path.join(this.dir, n), { recursive: true, force: true });
        const d = await this.fetch(`${this.feed}/${f.name}`, { cache: 'no-store' }); if (!d.ok) throw new Error(`The download answered ${d.status}.`); const hash = crypto.createHash('sha256'), part = `${file}.part`, src = Readable.fromWeb(d.body); src.on('data', c => hash.update(c));
        await pipeline(src, createWriteStream(part)); if (hash.digest('hex') !== f.sha256 || (await stat(part)).size !== f.size) { await rm(part, { force: true }); throw new Error('The downloaded update was not complete or not genuine, so it was thrown away.'); } await rename(part, file);
      }
      this.set({ state: 'ready', version: v.version, file });
    } catch (e) { this.set({ state: 'error', error: shout ? e.message : 'Could not look for a new version. Trying again later.' }); if (shout) throw e; }
  }
  async install() {
    if (this.s.state !== 'ready') throw new Error('There is no update ready.'); const { file } = this.s;
    if (this.kind === 'win') { this.set({ ...this.s, state: 'installing' }); spawn(file, ['--updated', '/S', '--force-run'], { detached: true, stdio: 'ignore' }).unref(); return this.quit(); }
    // On a Mac the new app is put in place of the old one once this one has closed, and then opened.
    const bundle = path.resolve(this.exe, '../../..'), fresh = path.join(this.dir, 'new'); if (!bundle.endsWith('.app')) throw new Error('Afterglow is not in an app folder.');
    try { await access(path.dirname(bundle), constants.W_OK); } catch { throw new Error(`Afterglow cannot replace itself in ${path.dirname(bundle)}. Download the new version from GitHub.`); }
    this.set({ ...this.s, state: 'installing' }); try { await rm(fresh, { recursive: true, force: true }); await run('/usr/bin/ditto', ['-x', '-k', file, fresh]); await stat(path.join(fresh, 'Afterglow.app/Contents/MacOS/Afterglow')); } catch { await rm(file, { force: true }); this.set({ state: 'error', error: 'The update could not be unpacked.' }); throw new Error('The update could not be unpacked.'); }
    const script = 'while kill -0 "$3" 2>/dev/null; do sleep 0.3; done; rm -rf "$1.old"; mv "$1" "$1.old" && mv "$2" "$1" && rm -rf "$1.old"; /usr/bin/xattr -dr com.apple.quarantine "$1" 2>/dev/null; /usr/bin/open "$1"';
    spawn('/bin/sh', ['-c', script, 'sh', bundle, path.join(fresh, 'Afterglow.app'), String(process.pid)], { detached: true, stdio: 'ignore' }).unref(); this.quit();
  }
}

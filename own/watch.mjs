// Notices new, changed and removed files right away. Folders on another computer may not report changes;
// for those the regular check every 15 minutes remains.
import { watch } from 'node:fs';

export class Watcher {
  constructor(tell, { wait = 8000, most = 60000 } = {}) { Object.assign(this, { tell, wait, most }); this.on = new Map(); }
  set(dirs) {
    const want = new Set([...dirs].slice(0, 20000)); for (const [d, w] of this.on) if (!want.has(d)) { w.close(); this.on.delete(d); }
    for (const d of want) if (!this.on.has(d)) try { const w = watch(d, { persistent: false }, (_, name) => { if (name && /^\.|\.(part|tmp|!qb|crdownload)$/i.test(name)) return; this.soon(); }); w.on('error', () => { w.close(); this.on.delete(d); }); this.on.set(d, w); } catch { /* the regular check still covers it */ }
    if (!want.size) clearTimeout(this.timer);
  }
  // Waits until it is quiet for a moment, but never longer than a minute.
  soon() { const t = Date.now(); this.first ??= t; clearTimeout(this.timer); this.timer = setTimeout(() => { this.first = null; this.tell(); }, Math.min(this.wait, Math.max(0, this.first + this.most - t))); this.timer.unref?.(); }
}

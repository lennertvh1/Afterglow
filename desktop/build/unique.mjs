// Every Electron app comes from the same ready-made program, with the same build UUID inside. macOS uses that UUID to
// remember who may use the local network (Apple TN3178), so apps get mixed up and stay blocked although they are allowed.
// This gives our programs a UUID of their own, before they are signed.
import crypto from 'node:crypto';
import { readFile, readdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

const LC_UUID = 0x1b;
export function renew(buf, seed) {
  const out = []; const thin = at => {
    const magic = buf.readUInt32LE(at); if (magic !== 0xfeedfacf) return; const cpu = buf.readUInt32LE(at + 4), n = buf.readUInt32LE(at + 16); let p = at + 32;
    for (let k = 0; k < n; k++) { const cmd = buf.readUInt32LE(p), size = buf.readUInt32LE(p + 4); if (cmd === LC_UUID) { const h = crypto.createHash('sha256').update(`${seed}:${cpu}`).digest().subarray(0, 16); h[6] = (h[6] & 0x0f) | 0x50; h[8] = (h[8] & 0x3f) | 0x80; h.copy(buf, p + 8); out.push(h.toString('hex')); } p += size; }
  };
  if (buf.length > 32 && buf.readUInt32BE(0) === 0xcafebabe) for (let k = 0, n = buf.readUInt32BE(4); k < n; k++) thin(buf.readUInt32BE(8 + k * 20 + 8)); else if (buf.length > 32) thin(0); return out;
}
export default async function ({ appOutDir, electronPlatformName, packager }) {
  if (electronPlatformName !== 'darwin') return; let count = 0;
  const walk = async dir => { for (const e of await readdir(dir, { withFileTypes: true })) { const f = path.join(dir, e.name); if (e.isDirectory()) await walk(f); else if (e.isFile() && path.basename(dir) === 'MacOS') { const b = await readFile(f), u = renew(b, `${packager.appInfo.id}:${packager.appInfo.version}:${e.name}`); if (u.length) { await writeFile(f, b, { mode: (await stat(f)).mode }); console.log(`  • own UUID  ${e.name} ${u.join()}`); count++; } } } };
  await walk(appOutDir); if (!count) throw new Error('No program with a UUID was found.');
}

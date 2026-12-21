// Lets the installed app find a newer version, check its fingerprint, install it and start again.
import { chromium } from 'playwright-core';
import { execSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { mkdtemp, readFile, stat } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const [exe, kind, file] = process.argv.slice(2), data = await readFile(file), name = path.basename(file), sleep = ms => new Promise(r => setTimeout(r, ms)), check = (ok, what) => { console.log(ok ? 'ok  ' : 'FAIL', what); if (!ok) throw new Error(what); };
const win = process.platform === 'win32', running = () => { try { return win ? execSync('tasklist /FI "IMAGENAME eq Afterglow.exe" /NH').toString().match(/Afterglow\.exe\s+(\d+)/g)?.map(x => +x.split(/\s+/)[1]) || [] : execSync(`pgrep -f "${exe}"`).toString().trim().split('\n').map(Number); } catch { return []; } };
http.createServer((q, r) => { if (q.url === '/version.json') return r.end(JSON.stringify({ version: '9.0.0', files: { [kind]: { name, sha256: crypto.createHash('sha256').update(data).digest('hex'), size: data.length } } })); if (q.url === `/${name}`) return r.writeHead(200, { 'content-length': data.length }).end(data); r.writeHead(404).end(); }).listen(9556);
const before = (await stat(exe)).mtimeMs, app = spawn(exe, ['--remote-debugging-port=9334'], { env: { ...process.env, AFTERGLOW_HOME: await mkdtemp(path.join(os.tmpdir(), 'agu-')), AFTERGLOW_UPDATE_URL: 'http://127.0.0.1:9556' } }); let log = ''; for (const s of [app.stdout, app.stderr]) s.on('data', d => { log += d; });
try {
  let page; for (let n = 0; n < 100 && !page; n++) { page = (await chromium.connectOverCDP('http://127.0.0.1:9334').catch(() => null))?.contexts()[0]?.pages()[0]; if (!page) await sleep(500); }
  await page.waitForFunction(() => window.AfterglowDesktop, null, { timeout: 30000 }); const u = await page.evaluate(() => AfterglowDesktop.check()); check(u.state === 'ready' && u.version === '9.0.0', `finds and checks the new version (${JSON.stringify(u)})`);
  const old = new Set(running()), gone = new Promise(r => app.on('exit', r)); page.evaluate(() => AfterglowDesktop.install()).catch(() => {}); await Promise.race([gone, sleep(30000)]); check(app.exitCode !== null || app.signalCode !== null, 'closes itself');
  let back = []; for (let n = 0; n < 120 && !back.length; n++) { await sleep(1000); back = running().filter(p => !old.has(p)); } check(back.length > 0, 'starts again after installing'); check((await stat(exe)).mtimeMs !== before || win, 'the app was replaced');
  for (const p of back) try { process.kill(p); } catch { /* already gone */ } console.log('All good'); process.exit(0);
} catch (e) { console.log(e.message); console.log(log.slice(-2000)); app.kill(); for (const p of running()) try { process.kill(p); } catch { /* gone */ } process.exit(1); }

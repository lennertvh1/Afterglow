import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Updater, newer } from '../desktop/update.mjs';

test('versions', () => { assert.ok(newer('0.1.12', '0.1.9')); assert.ok(!newer('0.1.9', '0.1.12')); assert.ok(!newer('0.1.9', '0.1.9')); assert.ok(newer('1.0.0', '0.9.99')); });
test('only an update that matches its fingerprint is kept', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'agu-')); t.after(() => rm(dir, { recursive: true, force: true }));
  const good = crypto.randomBytes(2e6), bad = Buffer.from(good); bad[5] ^= 1; let serve = bad, version = '0.1.50', ran = [];
  const fetch = async u => u.endsWith('version.json') ? new Response(JSON.stringify({ version, files: { win: { name: 'Afterglow-Setup.exe', sha256: crypto.createHash('sha256').update(good).digest('hex'), size: good.length } } })) : new Response(serve);
  const u = new Updater({ dir, version: '0.1.40', feed: 'https://x', fetch, quit: () => ran.push('quit'), exe: 'x', packaged: true, platform: 'win32' });
  await assert.rejects(u.check(true), /not genuine/); assert.equal(u.view().state, 'error'); assert.deepEqual(await readdir(dir), []);
  serve = good; await u.check(true); assert.equal(u.view().state, 'ready'); assert.equal(u.view().version, '0.1.50'); assert.equal(u.view().file, undefined, 'the page does not see paths');
  version = '0.1.40'; const v = new Updater({ dir, version: '0.1.40', feed: 'https://x', fetch, quit() {}, exe: 'x', packaged: true, platform: 'win32' }); await v.check(true); assert.equal(v.view().state, 'none'); await assert.rejects(v.install(), /no update/);
  assert.equal(new Updater({ dir, version: '1', fetch, packaged: true, platform: 'linux' }).view().state, 'off');
});

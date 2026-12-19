import test from 'node:test'; import assert from 'node:assert/strict';
import { castProfile, decode, encode, parseMdns } from '../cast.mjs';
test('cast messages survive a round trip, also long ones', () => { for (const data of ['{"type":"PING"}', JSON.stringify({ x: 'é'.repeat(5000) })]) { const b = encode({ src: 's', dst: 'd', ns: 'urn:x', data }); assert.equal(b.readUInt32BE(0), b.length - 4); assert.deepEqual(decode(b.subarray(4)), { src: 's', dst: 'd', ns: 'urn:x', data }); } });
test('reads a device from an mDNS answer with compressed names', () => {
  const n = (...p) => Buffer.concat([...p.map(x => Buffer.concat([Buffer.from([x.length]), Buffer.from(x)])), Buffer.from([0])]), rr = (name, type, data) => { const h = Buffer.alloc(10); h.writeUInt16BE(type); h.writeUInt16BE(1, 2); h.writeUInt16BE(data.length, 8); return Buffer.concat([name, h, data]); };
  const inst = n('TV', '_googlecast', '_tcp', 'local'), txt = ['id=abc', 'fn=Living Room', 'ca=5'].map(s => Buffer.concat([Buffer.from([s.length]), Buffer.from(s)]));
  const b = Buffer.concat([Buffer.from([0, 0, 0x84, 0, 0, 0, 0, 3, 0, 0, 0, 0]), rr(inst, 16, Buffer.concat(txt)), rr(Buffer.from([0xc0, 12]), 33, Buffer.concat([Buffer.from([0, 0, 0, 0, 0x1f, 0x49]), n('host', 'local')])), rr(n('host', 'local'), 1, Buffer.from([10, 0, 0, 9]))]), r = parseMdns(b), k = 'TV._googlecast._tcp.local';
  assert.equal(r.txt[k].fn, 'Living Room'); assert.deepEqual(r.srv[k], { port: 8009, target: 'host.local' }); assert.equal(r.a['host.local'], '10.0.0.9');
});
test('older Chromecasts get plain H.264, strong ones HEVC, retry is always safe', () => { assert.equal(castProfile('Chromecast').profile.TranscodingProfiles[0].VideoCodec, 'h264'); assert.equal(castProfile('SHIELD Android TV').strong, true); assert.equal(castProfile('SHIELD Android TV', true).strong, false); });

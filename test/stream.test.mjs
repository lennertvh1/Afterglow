import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Streams, Subtitles, plan, target } from '../own/stream.mjs';
import { keyframes } from '../own/mediaindex.mjs';

const FF = process.env.FFMPEG || 'ffmpeg', none = spawnSync(FF, ['-version']).status !== 0 && 'ffmpeg is not installed';
const source = (v = {}, a = {}) => ({ Container: 'mkv', Bitrate: 15e6, RunTimeTicks: 30e7, DefaultAudioStreamIndex: 1, MediaStreams: [{ Type: 'Video', Index: 0, Codec: 'hevc', Width: 3840, Height: 1600, BitDepth: 10, VideoRangeType: 'DOVIWithHDR10', ...v }, { Type: 'Audio', Index: 1, Codec: 'eac3', Channels: 6, ...a }, { Type: 'Subtitle', Index: 2, IsTextSubtitleStream: false }] });
const device = (VideoCodec, AudioCodec = 'aac', MaxAudioChannels = '6') => ({ DirectPlayProfiles: [{ Type: 'Video', Container: 'mp4', VideoCodec, AudioCodec }], TranscodingProfiles: [{ Type: 'Video', Protocol: 'hls', VideoCodec, AudioCodec, MaxAudioChannels }], CodecProfiles: [{ Type: 'Video', Codec: 'hevc', Conditions: [{ Condition: 'EqualsAny', Property: 'VideoRangeType', Value: 'SDR|HDR10|DOVIWithHDR10' }] }] });

test('the picture stays untouched unless it really cannot', () => {
  const go = (p, b = {}, s = source()) => { const r = plan(s, { DeviceProfile: p, MaxStreamingBitrate: 200e6, ...b }); return r.direct ? 'direct' : `${r.copyVideo ? 'copy' : 'convert'}/${r.copyAudio ? 'copy' : 'convert'}`; };
  assert.equal(go(device('h264,hevc')), 'copy/convert'); assert.equal(go(device('h264,hevc', 'aac,eac3')), 'copy/copy'); assert.equal(go(device('h264')), 'convert/convert');
  assert.equal(go(device('h264,hevc'), { MaxStreamingBitrate: 8e6 }), 'convert/convert'); assert.equal(go(device('h264,hevc'), {}, source({ VideoRangeType: 'DOVI' })), 'convert/convert'); assert.equal(go(device('h264,hevc'), { SubtitleStreamIndex: 2 }), 'convert/convert'); assert.equal(go(device('h264,hevc'), { AllowVideoStreamCopy: false }), 'convert/convert');
  const mp4 = { ...source({ Codec: 'h264', BitDepth: 8, VideoRangeType: 'SDR' }, { Codec: 'aac', Channels: 2 }), Container: 'mp4' }; assert.equal(go(device('h264'), {}, mp4), 'direct'); assert.equal(go(device('h264'), { EnableDirectPlay: false }, mp4), 'copy/copy');
  assert.deepEqual(target({ Width: 3832, Height: 1600 }, 8e6, 26e6, 3840, true), { w: 1920, h: 802, rate: 8e6 }); assert.equal(target({ Width: 3840, Height: 2160 }, 200e6, 26e6, 3840, true).w, 3840); assert.equal(target({ Width: 3840, Height: 2160 }, 200e6, 26e6, 3840, false).w, 1920); assert.equal(target({ Width: 1280, Height: 720 }, 200e6, 3e6, 3840, true).w, 1280);
});

for (const [kind, ext, vcodec, subs] of [['copied', 'mkv', 'h264,hevc', 'srt'], ['copied', 'mp4', 'h264', 'mov_text'], ['converted', 'mkv', 'vp9', 'srt']]) test(`a ${ext} file is ${kind} into parts that fit together, also after jumping`, { skip: none, timeout: 120000 }, async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ags-')), f = path.join(dir, `in.${ext}`), st = new Streams({ dir: path.join(dir, 'p'), log: () => {} });
  try {
    await writeFile(path.join(dir, 'a.srt'), '1\n00:00:02,000 --> 00:00:04,000\nHello\n'); execFileSync(FF, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=24000/1001:d=30', '-f', 'lavfi', '-i', 'sine=d=30', '-i', path.join(dir, 'a.srt'), '-map', '0', '-map', '1', '-map', '2', '-c:v', 'libx264', '-preset', 'ultrafast', '-bf', '2', '-g', '40', '-sc_threshold', '0', '-c:a', 'ac3', '-c:s', subs, f]);
    const keys = await keyframes(f); assert.equal(keys.length, 18); assert.ok(Math.abs(keys[3] - 120 * 1001 / 24000) < .002);
    const src = { ...source({ Codec: 'h264', BitDepth: 8, VideoRangeType: 'SDR', Width: 320, Height: 180 }, { Codec: 'ac3', Channels: 1 }), RunTimeTicks: 30e7, Bitrate: 1e6 }, p = plan(src, { DeviceProfile: device(vcodec) }); assert.equal(p.copyVideo, kind === 'copied');
    const s = await st.open(f, src, p, 'me'); assert.throws(() => st.get(s.id, 'someone else'), /no longer playing/); assert.match(await s.master('?k=1'), /CODECS="avc1\.[0-9a-f]{6},mp4a\.40\.2"[^]*main\.m3u8\?k=1/i);
    const times = async list => { const b = [await s.header()]; for (const n of list) b.push(await readFile(await s.segment(n))); const o = path.join(dir, 'o.mp4'); await writeFile(o, Buffer.concat(b)); const r = spawnSync(FF, ['-v', 'error', '-copyts', '-i', o, '-map', '0:v', '-f', 'framehash', '-']); assert.equal(String(r.stderr), ''); const tb = /#tb 0: (\d+)\/(\d+)/.exec(r.stdout); return String(r.stdout).split('\n').filter(l => l && l[0] !== '#').map(l => Number(l.split(',')[2]) * tb[1] / tb[2] - 10); };
    const steady = l => l.slice(1).every((x, i) => x - l[i] < .06), at = s.at;
    for (const list of [[0, 1], [3, 4], [1, 2], [at.length - 1]]) { const l = await times(list); assert.ok(steady(l), 'no gaps'); assert.ok(Math.abs(l[0] - at[list[0]]) < .06, `starts at ${at[list[0]]}, got ${l[0]}`); assert.ok(Math.abs(l.at(-1) - (at[list.at(-1) + 1] ?? 30)) < .1, `ends right, got ${l.at(-1)}`); }
    s.close(); assert.ok((await times([3])).length > 50, 'continues after a long pause');
    const sub = new Subtitles({ dir: path.join(dir, 's'), log: () => {} }), i = { id: 'a', mtime: 1, path: f, media: { streams: [{ Type: 'Subtitle', Index: 2, IsTextSubtitleStream: true }] } }; assert.match(await readFile(await sub.file(i, 2), 'utf8'), /^WEBVTT[^]*00:02\.000 --> 00:04\.000\nHello/); await assert.rejects(sub.file(i, 9));
  } finally { clearInterval(st.sweep); await st.end(); await rm(dir, { recursive: true }); }
});

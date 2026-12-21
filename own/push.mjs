// Notifications on phones and computers through Web Push (RFC 8030, 8291 and 8292), without outside packages.
import crypto from 'node:crypto';

const enc = s => Buffer.from(s), b64 = b => Buffer.from(b).toString('base64url');
// Only the push services of the browsers themselves: the server never sends to an address a page made up.
export const SERVICES = /^https:\/\/(fcm\.googleapis\.com|android\.googleapis\.com|updates\.push\.services\.mozilla\.com|[a-z0-9-]+(\.[a-z0-9-]+)*\.push\.apple\.com|[a-z0-9-]+(\.[a-z0-9-]+)*\.notify\.windows\.com)\//;

// The message, readable only by the browser that subscribed (RFC 8291, aes128gcm).
export function encrypt(text, { p256dh, auth }, { salt = crypto.randomBytes(16), key = null } = {}) {
  const ua = Buffer.from(p256dh, 'base64url'), secret = Buffer.from(auth, 'base64url'); if (ua.length !== 65 || ua[0] !== 4 || secret.length !== 16) throw new Error('Invalid subscription keys.');
  const ecdh = crypto.createECDH('prime256v1'); if (key) ecdh.setPrivateKey(key); else ecdh.generateKeys(); const as = ecdh.getPublicKey(), shared = ecdh.computeSecret(ua);
  const ikm = Buffer.from(crypto.hkdfSync('sha256', shared, secret, Buffer.concat([enc('WebPush: info\0'), ua, as]), 32));
  const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, enc('Content-Encoding: aes128gcm\0'), 16)), nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, enc('Content-Encoding: nonce\0'), 12));
  const c = crypto.createCipheriv('aes-128-gcm', cek, nonce), body = Buffer.concat([c.update(Buffer.concat([enc(text), Buffer.from([2])])), c.final(), c.getAuthTag()]);
  const head = Buffer.alloc(21); salt.copy(head); head.writeUInt32BE(4096, 16); head[20] = as.length; return Buffer.concat([head, as, body]);
}

export class Push {
  constructor(db, { fetchFn = fetch, subject = () => 'mailto:afterglow@example.invalid', log = console.log }) {
    Object.assign(this, { db, fetchFn, subject, log }); db.run('CREATE TABLE IF NOT EXISTS push(endpoint TEXT PRIMARY KEY, profile TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE, p256dh TEXT NOT NULL, auth TEXT NOT NULL, device TEXT, created INTEGER NOT NULL) STRICT');
    let k = db.get("SELECT value FROM meta WHERE key='vapid'")?.value; if (!k) { const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' }); k = JSON.stringify(privateKey.export({ format: 'jwk' })); db.run("INSERT INTO meta VALUES('vapid',?)", k); }
    const jwk = JSON.parse(k); this.key = crypto.createPrivateKey({ key: jwk, format: 'jwk' }); this.public = b64(Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')]));
  }
  // Proof for the push service that the messages come from this server (RFC 8292).
  token(endpoint) {
    const head = b64(JSON.stringify({ typ: 'JWT', alg: 'ES256' })), claim = b64(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: this.subject() })), data = `${head}.${claim}`;
    return `${data}.${b64(crypto.sign('sha256', enc(data), { key: this.key, dsaEncoding: 'ieee-p1363' }))}`;
  }
  add(profile, s, device) {
    const endpoint = String(s?.endpoint || ''), p256dh = String(s?.keys?.p256dh || ''), auth = String(s?.keys?.auth || '');
    if (endpoint.length > 1000 || !SERVICES.test(endpoint) || !/^[\w-]{80,100}$/.test(p256dh) || !/^[\w-]{20,30}$/.test(auth)) throw Object.assign(new Error('This browser gave an address for notifications that Afterglow does not know.'), { status: 400 });
    if (this.db.get('SELECT count(*) AS n FROM push WHERE profile=?', profile).n >= 20) this.db.run('DELETE FROM push WHERE endpoint=(SELECT endpoint FROM push WHERE profile=? ORDER BY created LIMIT 1)', profile);
    this.db.run('INSERT INTO push VALUES(?,?,?,?,?,?) ON CONFLICT(endpoint) DO UPDATE SET profile=excluded.profile,p256dh=excluded.p256dh,auth=excluded.auth,device=excluded.device', endpoint, profile, p256dh, auth, device || null, Date.now());
  }
  drop(profile, endpoint) { this.db.run('DELETE FROM push WHERE profile=? AND endpoint=?', profile, String(endpoint || '')); }
  count(profile) { return this.db.get('SELECT count(*) AS n FROM push WHERE profile=?', profile).n; }
  // msg: { title, body, url, tag }. Returns how many devices accepted it.
  async send(profile, msg) {
    let ok = 0; for (const s of this.db.all('SELECT * FROM push WHERE profile=?', profile)) {
      try {
        const r = await this.fetchFn(s.endpoint, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000), headers: { ttl: '86400', urgency: 'normal', topic: (msg.tag || 'afterglow').slice(0, 32), 'content-type': 'application/octet-stream', 'content-encoding': 'aes128gcm', authorization: `vapid t=${this.token(s.endpoint)}, k=${this.public}` }, body: encrypt(JSON.stringify(msg).slice(0, 3000), s) });
        if (r.status === 404 || r.status === 410) this.db.run('DELETE FROM push WHERE endpoint=?', s.endpoint); else if (r.ok) ok++; else this.log(`Notification refused by ${new URL(s.endpoint).host}: ${r.status}`);
      } catch (e) { this.log(`Notification not sent: ${e.message}`); }
    }
    return ok;
  }
}

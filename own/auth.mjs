// Accounts: passkeys where the browser allows them, Argon2id passwords everywhere.
// Sessions live in an HttpOnly cookie; the database only holds a hash of them.
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { SESSION_DAYS } from '../guard.mjs';

const DAY = 864e5, argon2 = promisify(crypto.argon2), COST = { parallelism: 1, tagLength: 32, memory: 65536, passes: 3 };
export class Refused extends Error { constructor(status, msg, extra) { super(msg); this.status = status; Object.assign(this, extra); } }
const sha = s => crypto.createHash('sha256').update(s).digest('hex'), secret = (n = 32) => crypto.randomBytes(n).toString('base64url'), newId = () => crypto.randomBytes(16).toString('hex');

// Each hash takes 64 MB, so only two run at a time and a flood cannot exhaust the memory.
let busy = 0; const line = [];
async function hashing(f) { if (busy >= 2) { if (line.length > 40) throw new Refused(503, 'Too busy right now. Try again in a moment.'); await new Promise(r => line.push(r)); } busy++; try { return await f(); } finally { busy--; line.shift()?.(); } }
export async function hashPassword(text) { const nonce = crypto.randomBytes(16), h = await hashing(() => argon2('argon2id', { message: text.normalize('NFKC'), nonce, ...COST })); return `$argon2id$v=19$m=${COST.memory},t=${COST.passes},p=${COST.parallelism}$${nonce.toString('base64url')}$${h.toString('base64url')}`; }
export async function checkPassword(text, stored) {
  const m = /^\$argon2id\$v=19\$m=(\d+),t=(\d+),p=(\d+)\$([\w-]+)\$([\w-]+)$/.exec(stored || ''); if (!m) return false;
  const want = Buffer.from(m[5], 'base64url'), h = await hashing(() => argon2('argon2id', { message: text.normalize('NFKC'), nonce: Buffer.from(m[4], 'base64url'), memory: +m[1], passes: +m[2], parallelism: +m[3], tagLength: want.length }));
  return crypto.timingSafeEqual(h, want);
}

const COMMON = new Set('password1234 123456789012 qwertyuiopas passwordpassword 1234567890123 administrator qwerty123456 iloveyou1234 welcome12345 afterglow1234 letmein12345 wachtwoord12 wachtwoord123'.split(' '));
export function weakness(pw, name) {
  if (typeof pw !== 'string' || pw.length < 12) return 'Use at least 12 characters. A short sentence works well.';
  if (pw.length > 256) return 'That password is too long.';
  const low = pw.toLowerCase(); if (COMMON.has(low) || new Set(low).size < 5) return 'That password is too easy to guess.';
  if (name && name.length > 3 && low.replaceAll(name.toLowerCase(), '').length < 8) return 'Do not build the password around your name.';
  return null;
}

// Five free attempts per name and per address, then a wait that doubles each time, up to 15 minutes.
// Count an attempt before checking it, so many guesses at the same moment do not slip through together.
export class Attempts {
  constructor(now = Date.now) { this.now = now; this.tries = new Map(); }
  guard(...keys) { const t = this.now(); for (const k of keys) { const r = this.tries.get(k); if (r && r.until > t) { const s = Math.ceil((r.until - t) / 1000); throw new Refused(429, `Too many attempts. Try again in ${s < 90 ? `${s} seconds` : `${Math.ceil(s / 60)} minutes`}.`, { wait: s }); } } }
  miss(...keys) { const t = this.now(); if (this.tries.size > 5000) for (const [k, r] of this.tries) if (t - r.at > 36e5) this.tries.delete(k); for (const k of keys) { const r = this.tries.get(k) || { n: 0 }; if (t - r.at > 36e5) r.n = 0; r.n++; r.at = t; r.until = r.n >= 5 ? t + Math.min(9e5, 2 ** (r.n - 5) * 5000) : 0; this.tries.set(k, r); } }
  clear(...keys) { for (const k of keys) this.tries.delete(k); }
}

export class Auth {
  constructor(db, { webauthn, now = Date.now, log = console.log } = {}) { Object.assign(this, { db, webauthn, now }); this.attempts = new Attempts(now); this.challenges = new Map(); this.dummy = hashPassword(secret()); db.run('UPDATE sessions SET expires=used+? WHERE expires>used+?', SESSION_DAYS * DAY, SESSION_DAYS * DAY); if (this.needsSetup) { this.setupCode = String(crypto.randomInt(0, 1e8)).padStart(8, '0'); log(`\n  First start. Open Afterglow and enter this setup code: ${this.setupCode.slice(0, 4)} ${this.setupCode.slice(4)}\n`); } }
  get needsSetup() { return !this.db.get('SELECT 1 FROM accounts LIMIT 1'); }

  guard(...keys) { this.attempts.guard(...keys); }
  miss(...keys) { this.attempts.miss(...keys); }
  clearMisses(...keys) { this.attempts.clear(...keys); }

  name(v) { const s = String(v ?? '').normalize('NFKC').trim().replace(/\s+/g, ' '); if (s.length < 2 || s.length > 32 || /[\p{C}<>]/u.test(s)) throw new Refused(400, 'Use a name of 2 to 32 characters.'); return s; }
  account(id) { return this.db.get('SELECT * FROM accounts WHERE id=?', id); }
  profiles(account) { return this.db.all('SELECT id,name,hue,pin IS NOT NULL AS locked FROM profiles WHERE account=? ORDER BY created', account).map(p => ({ ...p, locked: !!p.locked })); }

  async create({ name, password, role }) {
    const n = this.name(name), weak = weakness(password, n); if (weak) throw new Refused(400, weak);
    const hash = await hashPassword(password), id = newId(), t = this.now();
    return this.db.tx(() => {
      if (role === 'owner' && !this.needsSetup) throw new Refused(409, 'Afterglow is already set up.');
      if (this.db.get('SELECT 1 FROM accounts WHERE name_key=?', n.toLowerCase())) throw new Refused(409, 'That name is taken.');
      this.db.run('INSERT INTO accounts VALUES(?,?,?,?,?,?)', id, n, n.toLowerCase(), hash, role, t);
      this.db.run('INSERT INTO profiles VALUES(?,?,?,?,NULL,?)', newId(), id, n, crypto.randomInt(360), t); return id;
    });
  }
  // Checking early is only a convenience: it counts as a guess like any other, and setup() checks again.
  checkSetup(code) {
    if (!this.needsSetup) throw new Refused(409, 'Afterglow is already set up.'); this.guard('setup');
    const a = Buffer.from(sha(String(code ?? '').replace(/\D/g, ''))), b = Buffer.from(sha(this.setupCode));
    if (!crypto.timingSafeEqual(a, b)) { this.miss('setup'); throw new Refused(403, 'That code is not right. You can find it in the log of the Afterglow container.'); }
  }
  async setup({ code, name, password }, ctx) {
    this.checkSetup(code); const id = await this.create({ name, password, role: 'owner' }); this.setupCode = null; return this.open(id, ctx);
  }
  async signIn({ name, password }, ctx) {
    const key = String(name ?? '').normalize('NFKC').trim().toLowerCase().slice(0, 64), keys = [`name:${key}`, `ip:${ctx.ip}`]; this.guard(...keys); this.miss(...keys);
    const a = this.db.get('SELECT * FROM accounts WHERE name_key=?', key);
    // Unknown names cost the same time, so nobody can find out which names exist.
    const ok = await checkPassword(String(password ?? '').slice(0, 256), a?.password || await this.dummy);
    if (!a || !a.password || !ok) throw new Refused(401, 'Incorrect name or password.');
    this.clearMisses(...keys); return this.open(a.id, ctx);
  }

  open(account, ctx) {
    const token = secret(), t = this.now(), list = this.profiles(account);
    this.db.run('DELETE FROM sessions WHERE expires<?', t);
    this.db.run('INSERT INTO sessions VALUES(?,?,?,?,?,?,?,?,?)', sha(token), account, list.length === 1 && !list[0].locked ? list[0].id : null, ctx.device || null, ctx.ip || null, t, t, t + SESSION_DAYS * DAY, t);
    return { token, session: this.session(token) };
  }
  session(token) {
    if (!token || !/^[\w-]{43}$/.test(token)) return null; const hash = sha(token), t = this.now(), s = this.db.get('SELECT * FROM sessions WHERE hash=? AND expires>?', hash, t); if (!s) return null;
    if (t - s.used > 36e5) this.db.run('UPDATE sessions SET used=?, expires=? WHERE hash=?', t, t + SESSION_DAYS * DAY, hash);
    const a = this.account(s.account), p = s.profile && this.db.get('SELECT id,name,hue FROM profiles WHERE id=?', s.profile);
    return { hash, account: { id: a.id, name: a.name, role: a.role, hasPassword: !!a.password }, profile: p || null, proof: s.proof };
  }
  close(hash) { this.db.run('DELETE FROM sessions WHERE hash=?', hash); }
  // Sensitive changes need a fresh sign-in, at most ten minutes old.
  fresh(s) { if (this.now() - s.proof > 6e5) throw new Refused(403, 'Confirm that it is you first.', { confirm: true }); }
  async confirm(s, password, ctx) { const k = [`confirm:${s.account.id}`, `ip:${ctx.ip}`]; this.guard(...k); this.miss(...k); if (!await checkPassword(String(password ?? '').slice(0, 256), this.account(s.account.id).password)) throw new Refused(403, 'Incorrect password.'); this.clearMisses(...k); this.db.run('UPDATE sessions SET proof=? WHERE hash=?', this.now(), s.hash); }
  async changePassword(s, password) {
    this.fresh(s); const weak = weakness(password, s.account.name); if (weak) throw new Refused(400, weak); const h = await hashPassword(password);
    this.db.tx(() => { this.db.run('UPDATE accounts SET password=? WHERE id=?', h, s.account.id); this.db.run('DELETE FROM sessions WHERE account=? AND hash<>?', s.account.id, s.hash); });
  }
  devices(s) { return this.db.all('SELECT hash,device,ip,created,used FROM sessions WHERE account=? ORDER BY used DESC', s.account.id).map(d => ({ id: d.hash.slice(0, 24), device: d.device, ip: d.ip, created: d.created, used: d.used, current: d.hash === s.hash })); }
  closeDevice(s, id) { if (!/^[0-9a-f]{24}$/.test(id)) throw new Refused(400, 'Invalid data.'); this.db.run('DELETE FROM sessions WHERE account=? AND substr(hash,1,24)=?', s.account.id, id); }

  // ---------- Profiles ----------
  mine(s, id) { const p = this.db.get('SELECT * FROM profiles WHERE id=? AND account=?', String(id), s.account.id); if (!p) throw new Refused(404, 'That profile does not exist.'); return p; }
  async pinHash(pin) { if (pin == null || pin === '') return null; if (!/^\d{4,8}$/.test(pin)) throw new Refused(400, 'A PIN has 4 to 8 digits.'); return hashPassword(pin); }
  async pick(s, id, pin) {
    const p = this.mine(s, id);
    if (p.pin) { const k = `pin:${p.id}`; this.guard(k); if (!pin) throw new Refused(403, 'Enter the PIN.', { pin: true }); this.miss(k); if (!await checkPassword(String(pin), p.pin)) throw new Refused(403, 'Incorrect PIN.', { pin: true }); this.clearMisses(k); }
    this.db.run('UPDATE sessions SET profile=? WHERE hash=?', p.id, s.hash);
  }
  hue(v) { return Number.isInteger(v) && v >= 0 && v < 360 ? v : crypto.randomInt(360); }
  async addProfile(s, { name, hue, pin }) { const n = this.name(name), h = await this.pinHash(pin); if (this.profiles(s.account.id).length >= 8) throw new Refused(409, 'An account can have up to 8 profiles.'); const id = newId(); this.db.run('INSERT INTO profiles VALUES(?,?,?,?,?,?)', id, s.account.id, n, this.hue(hue), h, this.now()); return id; }
  async editProfile(s, id, { name, hue, pin }) {
    const p = this.mine(s, id); if (p.pin) this.fresh(s);
    const h = pin === undefined ? p.pin : await this.pinHash(pin); this.db.run('UPDATE profiles SET name=?, hue=?, pin=? WHERE id=?', name === undefined ? p.name : this.name(name), hue === undefined ? p.hue : this.hue(hue), h, p.id);
  }
  dropProfile(s, id) { const p = this.mine(s, id); this.fresh(s); if (this.profiles(s.account.id).length < 2) throw new Refused(409, 'An account needs at least one profile.'); this.db.run('DELETE FROM profiles WHERE id=?', p.id); return p.id; }

  // ---------- Signing in a TV: it shows a code, someone who is signed in approves it ----------
  get pairs() { const t = this.now(), m = this.pairing ??= new Map(); for (const [k, p] of m) if (p.until < t) m.delete(k); return m; }
  tvStart(ctx) {
    this.guard(`ip:${ctx.ip}`); const m = this.pairs, mine = [...m].filter(([, p]) => p.ip === ctx.ip); if (mine.length > 5) m.delete(mine[0][0]); if (m.size > 200) throw new Refused(503, 'Too busy right now. Try again in a moment.');
    let code; do code = String(crypto.randomInt(0, 1e6)).padStart(6, '0'); while ([...m.values()].some(p => p.code === code)); const token = secret(); m.set(sha(token), { code, ip: ctx.ip, device: ctx.device, until: this.now() + 6e5, account: null }); return { token, code, expires: 600 };
  }
  tvFind(s, code, ctx) { const k = [`tv:${s.account.id}`, `ip:${ctx.ip}`]; this.guard(...k); const c = String(code ?? '').replace(/\D/g, ''), hit = [...this.pairs.values()].find(p => p.code === c && !p.account); if (!hit) { this.miss(...k); throw new Refused(404, 'No TV is showing that code. Check the digits, or ask for a new code on the TV.'); } return hit; }
  tvLook(s, code, ctx) { const p = this.tvFind(s, code, ctx); return { device: p.device, ip: p.ip }; }
  tvApprove(s, code, ctx) { this.fresh(s); this.tvFind(s, code, ctx).account = s.account.id; }
  // The code on screen gives no access: only the TV that asked for it knows the long key.
  tvPoll(token, ctx) { const k = sha(String(token ?? '')), p = this.pairs.get(k); if (!p) throw new Refused(410, 'This code has expired.'); if (!p.account) return null; this.pairs.delete(k); if (!this.account(p.account)) throw new Refused(410, 'This code has expired.'); return this.open(p.account, ctx); }

  // ---------- Household ----------
  owner(s) { if (s.account.role !== 'owner') throw new Refused(403, 'Only the owner can do this.'); }
  invite(s) { this.owner(s); this.fresh(s); const code = secret(24), t = this.now(); this.db.run('DELETE FROM invites WHERE expires<?', t); this.db.run('INSERT INTO invites VALUES(?,?,?,?)', sha(code), s.account.id, t, t + 7 * DAY); return { code, expires: t + 7 * DAY }; }
  inviteValid(code) { return !!this.db.get('SELECT 1 FROM invites WHERE hash=? AND expires>?', sha(String(code ?? '')), this.now()); }
  async join({ code, name, password }, ctx) {
    this.guard(`ip:${ctx.ip}`); if (!this.inviteValid(code)) { this.miss(`ip:${ctx.ip}`); throw new Refused(403, 'This invitation has expired or was already used.'); }
    const id = await this.create({ name, password, role: 'member' });
    if (!this.db.run('DELETE FROM invites WHERE hash=?', sha(code)).changes) { this.db.run('DELETE FROM accounts WHERE id=?', id); throw new Refused(403, 'This invitation was already used.'); }
    return this.open(id, ctx);
  }
  members(s) { this.owner(s); return this.db.all('SELECT id,name,role,created,(SELECT count(*) FROM profiles p WHERE p.account=a.id) AS profiles,(SELECT max(used) FROM sessions x WHERE x.account=a.id) AS used FROM accounts a ORDER BY created'); }
  removeMember(s, id) { this.owner(s); this.fresh(s); const a = this.account(String(id)); if (!a || a.role === 'owner') throw new Refused(400, 'That account cannot be removed.'); const ids = this.profiles(a.id).map(p => p.id); this.db.run('DELETE FROM accounts WHERE id=?', a.id); return ids; }
  async resetPassword(name, password) { const a = this.db.get('SELECT * FROM accounts WHERE name_key=?', String(name).toLowerCase()); if (!a) throw new Refused(404, 'No account with that name.'); const weak = weakness(password, a.name); if (weak) throw new Refused(400, weak); const h = await hashPassword(password); this.db.tx(() => { this.db.run('UPDATE accounts SET password=? WHERE id=?', h, a.id); this.db.run('DELETE FROM sessions WHERE account=?', a.id); }); }

  // ---------- Passkeys (need https) ----------
  passkeys(s) { return this.db.all('SELECT id,name,created,used FROM passkeys WHERE account=? ORDER BY created', s.account.id); }
  remember(key, value) { const t = this.now(); for (const [k, v] of this.challenges) if (v.until < t) this.challenges.delete(k); if (this.challenges.size > 2000) throw new Refused(503, 'Too busy right now. Try again in a moment.'); this.challenges.set(key, { value, until: t + 3e5 }); }
  recall(key) { const c = this.challenges.get(key); this.challenges.delete(key); if (!c || c.until < this.now()) throw new Refused(400, 'That took too long. Try again.'); return c.value; }
  site(ctx) { if (!ctx.secure) throw new Refused(400, 'Passkeys need a secure https address.'); return { rpID: new URL(ctx.origin).hostname, origin: ctx.origin }; }
  async passkeyOptions(s, ctx) {
    this.fresh(s); const { rpID } = this.site(ctx), w = await this.webauthn();
    const o = await w.generateRegistrationOptions({ rpName: 'Afterglow', rpID, userName: s.account.name, userID: new Uint8Array(Buffer.from(s.account.id, 'hex')), attestationType: 'none', excludeCredentials: this.passkeys(s).map(p => ({ id: p.id })), authenticatorSelection: { residentKey: 'required', userVerification: 'required' } });
    this.remember(`add:${s.hash}`, o.challenge); return o;
  }
  async passkeyAdd(s, { response, name }, ctx) {
    this.fresh(s); const { rpID, origin } = this.site(ctx), w = await this.webauthn(), expectedChallenge = this.recall(`add:${s.hash}`); let v;
    try { v = await w.verifyRegistrationResponse({ response, expectedChallenge, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true }); } catch { v = null; }
    if (!v?.verified) throw new Refused(400, 'The passkey could not be verified.'); const c = v.registrationInfo.credential;
    this.db.run('INSERT INTO passkeys VALUES(?,?,?,?,?,?,?,NULL)', c.id, s.account.id, Buffer.from(c.publicKey), c.counter, JSON.stringify(c.transports || []), String(name || ctx.device || 'Passkey').slice(0, 60), this.now());
  }
  passkeyDrop(s, id) { this.fresh(s); this.db.run('DELETE FROM passkeys WHERE id=? AND account=?', String(id), s.account.id); }
  async passkeyAsk(ctx) { this.guard(`ip:${ctx.ip}`); const { rpID } = this.site(ctx), w = await this.webauthn(), o = await w.generateAuthenticationOptions({ rpID, userVerification: 'required' }), ticket = secret(16); this.remember(`in:${ticket}`, o.challenge); return { options: o, ticket }; }
  async passkeySignIn({ response, ticket }, ctx) {
    this.guard(`ip:${ctx.ip}`); const { rpID, origin } = this.site(ctx), w = await this.webauthn(), expectedChallenge = this.recall(`in:${ticket}`), k = this.db.get('SELECT * FROM passkeys WHERE id=?', String(response?.id ?? '')); let v;
    if (k) try { v = await w.verifyAuthenticationResponse({ response, expectedChallenge, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true, credential: { id: k.id, publicKey: new Uint8Array(k.public_key), counter: k.counter, transports: JSON.parse(k.transports || '[]') } }); } catch { v = null; }
    if (!v?.verified) { this.miss(`ip:${ctx.ip}`); throw new Refused(401, 'This passkey was not accepted.'); }
    this.db.run('UPDATE passkeys SET counter=?, used=? WHERE id=?', v.authenticationInfo.newCounter, this.now(), k.id); return this.open(k.account, ctx);
  }

  // ---------- Links for a TV, which has no cookie ----------
  get key() { let k = this.db.get("SELECT value FROM meta WHERE key='ticket'")?.value; if (!k) this.db.run("INSERT INTO meta VALUES('ticket',?)", k = secret()); return k; }
  ticket(profile, hours = 12) { const body = `${profile}.${Math.floor(this.now() / 1000) + hours * 3600}`; return `${body}.${crypto.createHmac('sha256', this.key).update(body).digest('base64url')}`; }
  readTicket(t) { const m = /^([0-9a-f]{32})\.(\d{10})\.([\w-]{43})$/.exec(t || ''); if (!m || +m[2] * 1000 < this.now()) return null; const want = crypto.createHmac('sha256', this.key).update(`${m[1]}.${m[2]}`).digest(); if (!crypto.timingSafeEqual(want, Buffer.from(m[3], 'base64url'))) return null; return this.db.get('SELECT id,name FROM profiles WHERE id=?', m[1]) || null; }
}

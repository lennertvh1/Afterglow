// One SQLite file holds accounts, library and progress. SQLite is part of Node itself.
import { DatabaseSync } from 'node:sqlite';

export function openDb(file) {
  const db = new DatabaseSync(file);
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=4000; PRAGMA secure_delete=ON;
  CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT) STRICT;
  CREATE TABLE IF NOT EXISTS accounts(id TEXT PRIMARY KEY, name TEXT NOT NULL, name_key TEXT NOT NULL UNIQUE, password TEXT, role TEXT NOT NULL CHECK(role IN('owner','member')), created INTEGER NOT NULL) STRICT;
  CREATE TABLE IF NOT EXISTS passkeys(id TEXT PRIMARY KEY, account TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, public_key BLOB NOT NULL, counter INTEGER NOT NULL, transports TEXT, name TEXT NOT NULL, created INTEGER NOT NULL, used INTEGER) STRICT;
  CREATE TABLE IF NOT EXISTS profiles(id TEXT PRIMARY KEY, account TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, name TEXT NOT NULL, hue INTEGER NOT NULL, pin TEXT, created INTEGER NOT NULL) STRICT;
  CREATE TABLE IF NOT EXISTS sessions(hash TEXT PRIMARY KEY, account TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, profile TEXT REFERENCES profiles(id) ON DELETE SET NULL, device TEXT, ip TEXT, created INTEGER NOT NULL, used INTEGER NOT NULL, expires INTEGER NOT NULL, proof INTEGER NOT NULL) STRICT;
  CREATE TABLE IF NOT EXISTS invites(hash TEXT PRIMARY KEY, by_account TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, created INTEGER NOT NULL, expires INTEGER NOT NULL) STRICT;
  CREATE TABLE IF NOT EXISTS items(id TEXT PRIMARY KEY, type TEXT NOT NULL, series TEXT, path TEXT UNIQUE, size INTEGER, mtime INTEGER, added INTEGER NOT NULL, data TEXT NOT NULL) STRICT;
  CREATE TABLE IF NOT EXISTS progress(profile TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE, item TEXT NOT NULL, played INTEGER NOT NULL DEFAULT 0, pos INTEGER NOT NULL DEFAULT 0, count INTEGER NOT NULL DEFAULT 0, fav INTEGER NOT NULL DEFAULT 0, last INTEGER, PRIMARY KEY(profile, item)) STRICT, WITHOUT ROWID;`);
  const cache = new Map(), q = sql => cache.get(sql) || (cache.set(sql, db.prepare(sql)), cache.get(sql));
  return {
    exec: sql => db.exec(sql), all: (sql, ...a) => q(sql).all(...a), get: (sql, ...a) => q(sql).get(...a), run: (sql, ...a) => q(sql).run(...a),
    tx(f) { db.exec('BEGIN IMMEDIATE'); try { const r = f(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; } },
    close() { db.close(); },
  };
}

import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { config } from './config.js';

export const db = new DatabaseSync(config.cloud ? ':memory:' : path.join(config.dataDir, 'whatsapp.db'));
db.exec(`
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA temp_store = MEMORY;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;

CREATE TABLE IF NOT EXISTS settings(k TEXT PRIMARY KEY, v TEXT);
CREATE TABLE IF NOT EXISTS push_subs(endpoint TEXT PRIMARY KEY, keys TEXT NOT NULL);
-- O WhatsApp identifica a mesma pessoa pelo número (pn) e por um código interno (lid).
CREATE TABLE IF NOT EXISTS people(
  id INTEGER PRIMARY KEY AUTOINCREMENT, pn TEXT UNIQUE, lid TEXT UNIQUE,
  contact_name TEXT, name TEXT NOT NULL DEFAULT '', about TEXT NOT NULL DEFAULT '',
  avatar TEXT, checked_at INTEGER NOT NULL DEFAULT 0, blocked INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS chats(
  id INTEGER PRIMARY KEY AUTOINCREMENT, type TEXT NOT NULL, jid TEXT UNIQUE NOT NULL, peer INTEGER UNIQUE,
  name TEXT, description TEXT NOT NULL DEFAULT '', avatar TEXT, checked_at INTEGER NOT NULL DEFAULT 0,
  created_by INTEGER, created_at INTEGER NOT NULL DEFAULT 0, lid_mode INTEGER NOT NULL DEFAULT 0,
  disappear INTEGER NOT NULL DEFAULT 0, admins_send INTEGER NOT NULL DEFAULT 0, admins_edit INTEGER NOT NULL DEFAULT 0,
  pinned INTEGER NOT NULL DEFAULT 0, archived INTEGER NOT NULL DEFAULT 0, muted_until INTEGER NOT NULL DEFAULT 0,
  marked_unread INTEGER NOT NULL DEFAULT 0, unread INTEGER NOT NULL DEFAULT 0, gone INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS members(
  chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE, user_id INTEGER NOT NULL,
  role TEXT NOT NULL DEFAULT 'member', PRIMARY KEY(chat_id, user_id)) WITHOUT ROWID;
-- id = segundo do envio * 1000 + ordem: o histórico chega fora de ordem e ainda assim fica ordenado.
CREATE TABLE IF NOT EXISTS messages(
  id INTEGER PRIMARY KEY, wid TEXT NOT NULL, chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  remote_jid TEXT NOT NULL, participant TEXT, sender_id INTEGER NOT NULL, from_me INTEGER NOT NULL, client_id TEXT UNIQUE,
  type TEXT NOT NULL, text TEXT NOT NULL DEFAULT '', meta TEXT NOT NULL DEFAULT '{}', media TEXT, reply TEXT,
  forwarded INTEGER NOT NULL DEFAULT 0, view_once INTEGER NOT NULL DEFAULT 0, status INTEGER NOT NULL DEFAULT 0,
  pinned INTEGER NOT NULL DEFAULT 0, starred INTEGER NOT NULL DEFAULT 0, edited INTEGER NOT NULL DEFAULT 0,
  deleted INTEGER NOT NULL DEFAULT 0, expires_at INTEGER, created_at INTEGER NOT NULL, raw BLOB, UNIQUE(chat_id, wid));
CREATE INDEX IF NOT EXISTS messages_chat ON messages(chat_id, id);
CREATE INDEX IF NOT EXISTS messages_wid ON messages(wid);
CREATE INDEX IF NOT EXISTS messages_expires ON messages(expires_at) WHERE expires_at IS NOT NULL;
CREATE TABLE IF NOT EXISTS reactions(
  msg_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE, user_id INTEGER NOT NULL, emoji TEXT NOT NULL,
  PRIMARY KEY(msg_id, user_id)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS votes(
  msg_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE, user_id INTEGER NOT NULL, opt INTEGER NOT NULL,
  PRIMARY KEY(msg_id, user_id, opt)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS receipts(
  wid TEXT NOT NULL, user_id INTEGER NOT NULL, delivered_at INTEGER, read_at INTEGER, PRIMARY KEY(wid, user_id)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS statuses(
  id INTEGER PRIMARY KEY, wid TEXT UNIQUE NOT NULL, user_id INTEGER NOT NULL, participant TEXT, type TEXT NOT NULL, text TEXT NOT NULL DEFAULT '',
  bg TEXT, media TEXT, raw BLOB, seen INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS files(id TEXT PRIMARY KEY, mime TEXT NOT NULL, size INTEGER NOT NULL, name TEXT NOT NULL, sticker INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
-- Som de uma figurinha guardada (id da figurinha) e o que a conta informa sobre as salvas e recentes.
CREATE TABLE IF NOT EXISTS sounds(id TEXT PRIMARY KEY, mime TEXT NOT NULL) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS wa_stickers(k TEXT PRIMARY KEY, info TEXT NOT NULL, kind INTEGER NOT NULL, file TEXT, tries INTEGER NOT NULL DEFAULT 0, at INTEGER NOT NULL);
`);

const cache = new Map();
const prep = (sql) => {
  let s = cache.get(sql);
  if (!s) cache.set(sql, (s = db.prepare(sql)));
  return s;
};
export const get = (sql, ...p) => prep(sql).get(...p);
export const all = (sql, ...p) => prep(sql).all(...p);
export const run = (sql, ...p) => prep(sql).run(...p);

export const setting = (k) => get('SELECT v FROM settings WHERE k=?', k)?.v ?? null;
export const setSetting = (k, v) => run('INSERT OR REPLACE INTO settings VALUES(?,?)', k, v);

let depth = 0;
export function tx(fn) {
  if (depth) return fn();
  db.exec('BEGIN IMMEDIATE');
  depth++;
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  } finally {
    depth--;
  }
}

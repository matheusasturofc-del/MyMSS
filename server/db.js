import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { config } from './config.js';

export const db = new DatabaseSync(path.join(config.dataDir, 'mymss.db'));
db.exec(`
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;

CREATE TABLE IF NOT EXISTS users(
  id INTEGER PRIMARY KEY AUTOINCREMENT, phone TEXT UNIQUE, name TEXT NOT NULL DEFAULT '',
  about TEXT NOT NULL DEFAULT 'Olá! Estou usando o MyMSS.', avatar TEXT,
  last_seen INTEGER, created_at INTEGER NOT NULL, pin_hash TEXT,
  privacy TEXT NOT NULL DEFAULT '{}', deleted INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS sessions(
  id INTEGER PRIMARY KEY AUTOINCREMENT, token_hash TEXT UNIQUE NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device TEXT NOT NULL, created_at INTEGER NOT NULL, used_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS otps(
  phone TEXT PRIMARY KEY, code_hash TEXT NOT NULL, expires_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0, sent_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS contacts(
  owner INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, phone TEXT NOT NULL, name TEXT NOT NULL,
  PRIMARY KEY(owner, phone));
CREATE INDEX IF NOT EXISTS contacts_phone ON contacts(phone);
CREATE TABLE IF NOT EXISTS blocks(user_id INTEGER NOT NULL, blocked INTEGER NOT NULL, PRIMARY KEY(user_id, blocked));
CREATE TABLE IF NOT EXISTS files(
  id TEXT PRIMARY KEY, owner INTEGER NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL,
  name TEXT NOT NULL, avatar INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS chats(
  id INTEGER PRIMARY KEY AUTOINCREMENT, type TEXT NOT NULL, direct_key TEXT UNIQUE,
  name TEXT, description TEXT NOT NULL DEFAULT '', avatar TEXT, created_by INTEGER, created_at INTEGER NOT NULL,
  invite TEXT UNIQUE, disappear INTEGER NOT NULL DEFAULT 0,
  admins_send INTEGER NOT NULL DEFAULT 0, admins_edit INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS members(
  chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE, user_id INTEGER NOT NULL,
  role TEXT NOT NULL DEFAULT 'member', joined_at INTEGER NOT NULL, left INTEGER NOT NULL DEFAULT 0,
  gone INTEGER NOT NULL DEFAULT 0, pinned INTEGER NOT NULL DEFAULT 0, archived INTEGER NOT NULL DEFAULT 0,
  muted_until INTEGER NOT NULL DEFAULT 0, marked_unread INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(chat_id, user_id));
CREATE INDEX IF NOT EXISTS members_user ON members(user_id);
CREATE TABLE IF NOT EXISTS messages(
  id INTEGER PRIMARY KEY AUTOINCREMENT, client_id TEXT, chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  sender_id INTEGER NOT NULL, type TEXT NOT NULL, text TEXT NOT NULL DEFAULT '', meta TEXT NOT NULL DEFAULT '{}',
  media TEXT, reply_to INTEGER, forwarded INTEGER NOT NULL DEFAULT 0, view_once INTEGER NOT NULL DEFAULT 0,
  pinned INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, edited_at INTEGER, deleted INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER, UNIQUE(sender_id, client_id));
CREATE INDEX IF NOT EXISTS messages_chat ON messages(chat_id, id);
CREATE INDEX IF NOT EXISTS messages_media ON messages(media);
CREATE INDEX IF NOT EXISTS messages_expires ON messages(expires_at) WHERE expires_at IS NOT NULL;
-- Uma linha por pessoa que recebeu a mensagem: define quem pode vê-la e guarda entrega/leitura.
CREATE TABLE IF NOT EXISTS inbox(
  user_id INTEGER NOT NULL, chat_id INTEGER NOT NULL, msg_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  delivered_at INTEGER, read_at INTEGER, read_public INTEGER NOT NULL DEFAULT 0, viewed_at INTEGER,
  starred INTEGER NOT NULL DEFAULT 0, hidden INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(user_id, chat_id, msg_id)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS inbox_msg ON inbox(msg_id);
CREATE INDEX IF NOT EXISTS inbox_unread ON inbox(user_id, chat_id) WHERE read_at IS NULL;
CREATE INDEX IF NOT EXISTS inbox_undelivered ON inbox(user_id) WHERE delivered_at IS NULL;
CREATE TABLE IF NOT EXISTS reactions(
  msg_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE, user_id INTEGER NOT NULL, emoji TEXT NOT NULL,
  PRIMARY KEY(msg_id, user_id));
CREATE TABLE IF NOT EXISTS votes(
  msg_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE, user_id INTEGER NOT NULL, opt INTEGER NOT NULL,
  PRIMARY KEY(msg_id, user_id, opt));
CREATE TABLE IF NOT EXISTS statuses(
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, type TEXT NOT NULL, text TEXT NOT NULL DEFAULT '',
  bg TEXT, media TEXT, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS status_views(
  status_id INTEGER NOT NULL REFERENCES statuses(id) ON DELETE CASCADE, user_id INTEGER NOT NULL, at INTEGER NOT NULL,
  PRIMARY KEY(status_id, user_id));
CREATE TABLE IF NOT EXISTS stickers(
  user_id INTEGER NOT NULL, file TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY(user_id, file));
CREATE TABLE IF NOT EXISTS push_subs(
  endpoint TEXT PRIMARY KEY, session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL, keys TEXT NOT NULL);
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

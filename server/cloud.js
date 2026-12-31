// Modo Drive: as conversas vivem na memória e são guardadas só no Google Drive da pessoa.
// No aparelho ficam apenas as chaves de acesso e uma pasta temporária, que se esvazia sozinha.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import zlib from 'node:zlib';
import { config } from './config.js';
import { all, db, get, run, tx } from './db.js';
import { hub } from './hub.js';
import { fail, need, token } from './util.js';

const gzip = promisify(zlib.gzip), gunzip = promisify(zlib.gunzip);
const on = config.cloud;
const API = 'https://www.googleapis.com/drive/v3/files';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files';
const FOLDER = 'application/vnd.google-apps.folder';
const authFile = path.join(config.dataDir, 'drive.json');
const readAuth = () => { try { return JSON.parse(fs.readFileSync(authFile, 'utf8')); } catch { return {}; } };
let auth = on ? readAuth() : {};
const saveAuth = (x) => { auth = x; fs.writeFileSync(authFile, JSON.stringify(x), { mode: 0o600 }); };

/* ---------- vincular a conta Google ---------- */
export class Unlinked extends Error {}
export const linked = () => !!auth.refresh;
export const clientId = () => auth.clientId ?? '';
const back = (port) => `http://localhost:${port}/drive`;
let asking = null;
export function authUrl({ clientId: id, secret }, port) {
  id = String(id ?? '').trim(); secret = String(secret ?? '').trim();
  if (!secret && id === auth.clientId) secret = auth.secret;
  need(/^[\w-]+\.apps\.googleusercontent\.com$/.test(id), 400, 'O ID do cliente termina com .apps.googleusercontent.com');
  need(/^[\w-]{10,}$/.test(secret ?? ''), 400, 'Cole também a chave secreta do cliente');
  asking = { id, secret, state: token(18), verifier: token(48) };
  return 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
    client_id: id, redirect_uri: back(port), response_type: 'code', access_type: 'offline', prompt: 'consent', state: asking.state,
    scope: 'https://www.googleapis.com/auth/drive.file', // só os arquivos que o MyMSS criar
    code_challenge: crypto.createHash('sha256').update(asking.verifier).digest('base64url'), code_challenge_method: 'S256',
  });
}
export async function finishAuth({ code, state }, port) {
  const a = asking;
  need(a && code && state === a.state, 400, 'Este pedido venceu. Volte ao MyMSS e tente de novo.');
  asking = null;
  const r = await grant({ client_id: a.id, client_secret: a.secret, code, code_verifier: a.verifier, grant_type: 'authorization_code', redirect_uri: back(port) });
  need(r.refresh_token && String(r.scope).includes('drive.file'), 400, 'O Google não liberou o acesso ao Drive. Tente de novo e marque a permissão.');
  saveAuth({ clientId: a.id, secret: a.secret, refresh: r.refresh_token });
  access = { token: r.access_token, until: Date.now() + (r.expires_in - 120) * 1000 };
}
let access = null;
async function grant(body) {
  const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', body: new URLSearchParams(body), signal: AbortSignal.timeout(30_000) });
  const j = await r.json().catch(() => ({}));
  if (r.ok) return j;
  if (j.error === 'invalid_grant' && body.grant_type === 'refresh_token') { saveAuth({ clientId: auth.clientId, secret: auth.secret }); throw new Unlinked('O Google pediu para vincular o Drive de novo.'); }
  return fail(400, `O Google recusou: ${j.error_description || j.error || r.status}`);
}
async function bearer() {
  if (!linked()) throw new Unlinked('Vincule seu Google Drive.');
  if (!access || access.until < Date.now()) {
    const r = await grant({ client_id: auth.clientId, client_secret: auth.secret, refresh_token: auth.refresh, grant_type: 'refresh_token' });
    access = { token: r.access_token, until: Date.now() + (r.expires_in - 120) * 1000 };
  }
  return access.token;
}

/* ---------- arquivos no Drive ---------- */
async function call(url, { headers, ms = 60_000, ...o } = {}) {
  for (let i = 0; ; i++) {
    const r = await fetch(url, { ...o, headers: { ...headers, authorization: 'Bearer ' + (await bearer()) }, signal: AbortSignal.timeout(ms) });
    if (r.ok) return r;
    const text = await r.text().catch(() => '');
    if (r.status === 401) access = null;
    if (i < 3 && (r.status === 401 || r.status === 429 || r.status >= 500 || /rateLimit/i.test(text))) { await new Promise((ok) => setTimeout(ok, 500 * 2 ** i)); continue; }
    throw Object.assign(new Error(/storageQuota/i.test(text) ? 'Seu Google Drive está cheio.' : /accessNotConfigured|SERVICE_DISABLED/.test(text) ? 'Falta ativar o Google Drive API (passo 2).' : `Drive ${r.status}`), { status: r.status });
  }
}
const json = async (...a) => (await call(...a)).json();
async function list(q) {
  const out = [];
  let pageToken = '';
  do {
    const r = await json(`${API}?` + new URLSearchParams({ q: q + ' and trashed=false', pageSize: 1000, orderBy: 'createdTime', fields: 'nextPageToken,files(id,name)', ...(pageToken && { pageToken }) }));
    out.push(...r.files);
    pageToken = r.nextPageToken;
  } while (pageToken);
  return out;
}
async function folder(name, parent) {
  const [f] = await list(`name='${name}' and mimeType='${FOLDER}'${parent ? ` and '${parent}' in parents` : ''}`);
  return f?.id ?? (await json(API, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, mimeType: FOLDER, ...(parent && { parents: [parent] }) }) })).id;
}
/** `where` guarda nome -> id do Drive, para trocar o conteúdo em vez de criar outro arquivo igual. */
async function write(where, parent, name, blob) {
  const id = where.get(name);
  const start = await call(`${UPLOAD}${id ? '/' + id : ''}?uploadType=resumable&fields=id`, { method: id ? 'PATCH' : 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(id ? {} : { name, parents: [parent] }) });
  const r = await json(start.headers.get('location'), { method: 'PUT', body: blob, ms: 600_000 });
  where.set(name, r.id);
}
const read = async (id) => Buffer.from(await (await call(`${API}/${id}?alt=media`, { ms: 600_000 })).arrayBuffer());
/** Vai para a lixeira do Drive: dá para recuperar por 30 dias. */
const trash = (id) => call(`${API}/${id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: '{"trashed":true}' }).catch((e) => { if (e.status !== 404) throw e; });

/* ---------- conversas ---------- */
const BASE = ['settings', 'people', 'chats', 'members', 'reactions', 'votes', 'receipts', 'statuses', 'files', 'sounds', 'wa_stickers', 'push_subs'];
const MONTH = 30 * 86400 * 1000; // o id da mensagem é o segundo * 1000
const texts = new Map(), media = new Map();
let dirs = null, loaded = false, baseHash = '', seen = -1;
if (on) {
  db.exec(`CREATE TABLE dirty(b INTEGER PRIMARY KEY);
    CREATE TRIGGER d1 AFTER INSERT ON messages BEGIN INSERT OR IGNORE INTO dirty VALUES(new.id/${MONTH}); END;
    CREATE TRIGGER d2 AFTER UPDATE ON messages BEGIN INSERT OR IGNORE INTO dirty VALUES(new.id/${MONTH}); END;
    CREATE TRIGGER d3 AFTER DELETE ON messages BEGIN INSERT OR IGNORE INTO dirty VALUES(old.id/${MONTH}); END;`);
}
const pack = (o) => gzip(JSON.stringify(o, (_, v) => (v instanceof Uint8Array ? { $b: Buffer.from(v).toString('base64') } : v)));
const unpack = async (id) => JSON.parse(await gunzip(await read(id)), (_, v) => (v && typeof v === 'object' && '$b' in v ? Buffer.from(v.$b, 'base64') : v));
function insert(table, rows) {
  const known = new Set(all(`SELECT name FROM pragma_table_info('${table}')`).map((c) => c.name));
  for (const r of rows) {
    const cols = Object.keys(r).filter((c) => known.has(c));
    run(`INSERT OR REPLACE INTO ${table}(${cols}) VALUES(${cols.map(() => '?')})`, ...cols.map((c) => r[c]));
  }
}
/** Traz tudo do Drive. Se falhar, nada começa: assim uma cópia vazia nunca substitui a boa. */
export async function load() {
  const root = await folder('MyMSS');
  dirs = { text: await folder('Conversas', root), media: await folder('Mídias', root) };
  const files = await list(`'${dirs.text}' in parents`);
  for (const f of await list(`'${dirs.media}' in parents`)) media.set(f.name, f.id);
  for (const f of files) texts.set(f.name, f.id);
  if (texts.has('base.json.gz')) {
    const base = await unpack(texts.get('base.json.gz'));
    const parts = [];
    for (const [name, id] of texts) if (/^mensagens-\d+\.json\.gz$/.test(name)) parts.push(await unpack(id));
    db.exec('PRAGMA foreign_keys = OFF');
    try {
      tx(() => {
        for (const t of BASE) insert(t, base[t] ?? []);
        for (const p of parts) insert('messages', p);
        run('DELETE FROM dirty');
      });
    } finally { db.exec('PRAGMA foreign_keys = ON'); }
  }
  loaded = true;
}
const changes = () => get('SELECT total_changes() n').n;
let failed = null;
// Filas separadas: ao fechar, as conversas não esperam as fotos que ainda estão subindo.
const queue = () => { let last = Promise.resolve(); return (fn) => (last = last.then(fn, fn)); };
const line = queue(), textLine = queue();
const report = (e) => {
  const now = e ? (e instanceof Unlinked || /cheio/.test(e.message) ? e.message : 'Sem acesso ao Google Drive. Tentando de novo…') : null;
  if (now !== failed) hub.send('drive', { problem: (failed = now) });
};
export const problem = () => failed;
/** Só envia o que mudou: um arquivo por mês de mensagens e um com o resto. */
export const save = () => textLine(async () => {
  if (!loaded || (changes() === seen && !failed)) return;
  const mark = changes();
  const months = all('SELECT b FROM dirty').map((d) => d.b);
  run('DELETE FROM dirty');
  try {
    // Primeiro as conversas e pessoas, depois as mensagens que apontam para elas.
    const base = Object.fromEntries(BASE.map((t) => [t, all(`SELECT * FROM ${t}`)]));
    const parts = months.map((b) => [`mensagens-${b}.json.gz`, all('SELECT * FROM messages WHERE id>=? AND id<?', b * MONTH, (b + 1) * MONTH)]);
    const hash = crypto.createHash('sha256').update(JSON.stringify(base)).digest('hex');
    if (hash !== baseHash) { await write(texts, dirs.text, 'base.json.gz', new Blob([await pack(base)])); baseHash = hash; }
    for (const [name, rows] of parts) {
      if (rows.length) await write(texts, dirs.text, name, new Blob([await pack(rows)]));
      else if (texts.has(name)) { await trash(texts.get(name)); texts.delete(name); }
    }
    seen = mark + months.length;
    report(null);
  } catch (e) {
    for (const b of months) run('INSERT OR IGNORE INTO dirty VALUES(?)', b);
    seen = -1;
    report(e);
  }
});

/* ---------- mídias ---------- */
export const place = (name) => path.join(config.filesRoot, name.startsWith('fig-') ? 'files' : 'media', name);
const waiting = new Set(), used = new Map(), getting = new Map();
/** Manda uma mídia que acabou de chegar para o Drive. */
export function put(name) {
  if (!on) return;
  used.set(name, Date.now());
  waiting.add(name);
  line(() => send(name));
}
async function send(name) {
  if (!waiting.has(name) || !loaded) return;
  if (!fs.existsSync(place(name))) return void waiting.delete(name);
  try {
    await write(media, dirs.media, name, await fs.openAsBlob(place(name)));
    waiting.delete(name);
  } catch (e) { report(e); seen = -1; }
}
/** Garante que a mídia está na pasta temporária; false se o Drive não tem. */
export async function ensure(name) {
  if (on) used.set(name, Date.now());
  if (fs.existsSync(place(name))) return true;
  if (!on || !media.has(name)) return false;
  if (!getting.has(name)) getting.set(name, (async () => {
    const tmp = `${place(name)}.${token(6)}.tmp`;
    await fs.promises.writeFile(tmp, await read(media.get(name)));
    await fs.promises.rename(tmp, place(name));
  })().finally(() => getting.delete(name)));
  return getting.get(name).then(() => true, () => false);
}
export const has = (name) => media.has(name) || waiting.has(name);
export const backlog = () => waiting.size;
/** Guardada por precaução, sem ninguém olhando: sai do aparelho assim que chegar ao Drive. */
export const fade = (name) => used.set(name, 0);
export function drop(name) {
  fs.rmSync(place(name), { force: true });
  if (!on) return;
  waiting.delete(name);
  used.delete(name);
  line(async () => {
    const id = media.get(name);
    media.delete(name);
    if (id) await trash(id).catch(report);
  });
}
/** Outra conta ou saída: tudo o que estava no Drive vai para a lixeira dele. */
export function clear() {
  if (!on) return;
  waiting.clear();
  const empty = (where) => async () => {
    const ids = [...where.values()];
    where.clear();
    for (const id of ids) await trash(id).catch(report);
  };
  textLine(() => { baseHash = ''; seen = -1; });
  textLine(empty(texts));
  line(empty(media));
}

/* ---------- rotina ---------- */
const emptyTemp = () => { for (const d of ['files', 'media']) for (const f of fs.readdirSync(path.join(config.filesRoot, d))) fs.rmSync(path.join(config.filesRoot, d, f), { force: true }); };
/** Tira do aparelho o que já está no Drive e não é visto há 10 minutos. */
export function tidy(age = 10 * 60_000) {
  for (const [name, t] of used) if (Date.now() - t > age && !waiting.has(name)) { fs.rmSync(place(name), { force: true }); used.delete(name); }
}
let timer = null;
export function begin() {
  emptyTemp();
  timer = setInterval(() => { for (const n of waiting) line(() => send(n)); save(); tidy(); }, 60_000);
}
export async function end() {
  clearInterval(timer);
  await save();
  emptyTemp();
}

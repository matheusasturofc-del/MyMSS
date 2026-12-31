// Figurinhas salvas e recentes do WhatsApp: a lista vem da sincronização da conta e o arquivo, do servidor deles.
import crypto from 'node:crypto';
import fs from 'node:fs';
import zlib from 'node:zlib';
import { downloadContentFromMessage, proto, toNumber } from 'baileys';
import * as cloud from './cloud.js';
import { all, get, run, setSetting, setting } from './db.js';
import { hub } from './hub.js';
import { filePath } from './store.js';

const SAVED = 1, RECENT = 2; // files.sticker
export const LOTTIE = 'application/was';
const MAX = 5e6;
const B64 = (v) => (v?.length ? Buffer.from(v).toString('base64') : undefined);
const idOf = (sha) => 'fig-' + sha.toString('hex').slice(0, 32); // o nome vem do conteúdo: a mesma nunca entra duas vezes
export const idFor = (data) => idOf(crypto.createHash('sha256').update(data).digest());
export const soundOf = (id) => id + '-som';

let sock = () => null;
export const use = (fn) => { sock = fn; };
let timer;
const changed = () => { clearTimeout(timer); timer = setTimeout(() => hub.send('stickers'), 400); };

/** Guarda uma figurinha. `sound`: {data, mime}. */
export function keep(data, { mime = 'image/webp', kind = SAVED, at = Date.now(), sound } = {}) {
  const id = idFor(data);
  if (!get('SELECT 1 FROM files WHERE id=?', id)) {
    fs.writeFileSync(filePath(id), data);
    cloud.put(id);
    run('INSERT INTO files(id,mime,size,name,sticker,created_at) VALUES(?,?,?,?,?,?)', id, mime, data.length, mime === LOTTIE ? 'figurinha.was' : 'figurinha.webp', kind, at);
  } else if (kind === SAVED) run('UPDATE files SET sticker=1 WHERE id=? AND sticker<>1', id);
  if (sound && !get('SELECT 1 FROM sounds WHERE id=?', id)) {
    fs.writeFileSync(filePath(soundOf(id)), sound.data);
    cloud.put(soundOf(id));
    run('INSERT INTO sounds VALUES(?,?)', id, sound.mime);
  }
  changed();
  return id;
}
export function forget(id) {
  run('DELETE FROM files WHERE id=? AND sticker>0', id);
  cloud.drop(id);
  if (run('DELETE FROM sounds WHERE id=?', id).changes) cloud.drop(soundOf(id));
  changed();
}
export const list = () => all('SELECT f.id, f.mime, f.sticker=1 AS saved, s.id IS NOT NULL AS sound FROM files f LEFT JOIN sounds s ON s.id=f.id WHERE f.sticker>0 ORDER BY f.created_at DESC, f.id')
  .map((x) => ({ ...x, saved: !!x.saved, sound: !!x.sound }));

/* ---------- o que a conta informa ---------- */
const part = (x) => ({ url: x.url || undefined, directPath: x.directPath || undefined, mediaKey: B64(x.mediaKey), mime: x.mimetype || undefined });
function want(key, x, kind, at) {
  const old = get('SELECT * FROM wa_stickers WHERE k=?', key);
  if (old?.file) { if (kind === SAVED) run('UPDATE files SET sticker=1 WHERE id=? AND sticker<>1', old.file); changed(); return; }
  const info = { ...part(x), lottie: !!x.isLottie || undefined, sound: x.audio?.directPath || x.audio?.url ? part(x.audio) : undefined };
  run('INSERT OR REPLACE INTO wa_stickers(k,info,kind,file,tries,at) VALUES(?,?,?,NULL,0,?)', key, JSON.stringify(info), old?.kind === SAVED ? SAVED : kind, at);
}
/** Favorita marcada ou desmarcada em qualquer aparelho da conta. */
export function onSyncAction({ syncAction, index, operation }) {
  const a = syncAction?.value?.stickerAction;
  if (!a) return;
  setSetting('figurinhas', '1');
  const key = String(index?.[1] ?? B64(a.fileEncSha256) ?? '');
  if (!key) return;
  if (operation === proto.SyncdMutation.SyncdOperation.REMOVE || !a.isFavorite) {
    const old = get('SELECT * FROM wa_stickers WHERE k=?', key);
    run('DELETE FROM wa_stickers WHERE k=?', key);
    if (old?.file) forget(old.file);
    return;
  }
  want(key, a, SAVED, toNumber(syncAction.value.timestamp ?? 0) || Date.now());
  pull();
}
function onRecent(items) {
  for (const x of items.slice(0, 60)) {
    const key = B64(x.fileSha256) ?? B64(x.fileEncSha256);
    if (key) want(key, x, RECENT, (toNumber(x.lastStickerSentTs ?? 0) || Date.now() / 1000) * (toNumber(x.lastStickerSentTs ?? 0) > 1e12 ? 1 : 1000));
  }
  pull();
}
// A biblioteca abre o histórico mas descarta as figurinhas recentes; aqui elas são aproveitadas.
const decode = proto.HistorySync.decode;
proto.HistorySync.decode = function (...a) {
  const h = decode.apply(this, a);
  if (h.recentStickers?.length) setImmediate(() => { try { onRecent(h.recentStickers); } catch (e) { console.error('[figurinhas]', e.message); } });
  return h;
};
/** O link venceu: o celular manda a figurinha de novo e responde por aqui. */
export function onPeerResponse(message) {
  const r = message?.protocolMessage?.peerDataOperationRequestResponseMessage;
  for (const { stickerMessage: s } of r?.peerDataOperationResult ?? []) {
    const key = s && B64(s.fileSha256);
    const row = key && get('SELECT * FROM wa_stickers WHERE k=? AND file IS NULL', key);
    if (!row) continue;
    const info = JSON.parse(row.info);
    run('UPDATE wa_stickers SET info=?, tries=1 WHERE k=?', JSON.stringify({ ...info, ...part(s), sound: s.audioMessage ? part(s.audioMessage) : info.sound }), key);
    pull();
  }
}

/* ---------- baixar, uma por vez e com calma ---------- */
async function fetchPart(p, type) {
  const stream = await downloadContentFromMessage({ url: p.url, directPath: p.directPath, mediaKey: Buffer.from(p.mediaKey, 'base64') }, type);
  const out = [];
  let size = 0;
  for await (const b of stream) { if ((size += b.length) > MAX) throw bad(); out.push(b); }
  return Buffer.concat(out);
}
const isWebp = (b) => b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP';
const bad = () => Object.assign(new Error('figurinha inválida'), { bad: true });
const give = (k) => run('UPDATE wa_stickers SET tries=9 WHERE k=?', k);
let busy = false;
export const again = () => { run('UPDATE wa_stickers SET tries=0 WHERE file IS NULL AND tries<5'); return pull(); };
export async function pull() {
  if (busy) return;
  busy = true;
  try {
    for (let row; sock() && (row = get('SELECT * FROM wa_stickers WHERE file IS NULL AND tries<2 ORDER BY kind, at DESC LIMIT 1'));) {
      const info = JSON.parse(row.info);
      run('UPDATE wa_stickers SET tries=tries+1 WHERE k=?', row.k);
      try {
        const data = await fetchPart(info, 'sticker');
        const lottie = info.lottie || info.mime === LOTTIE;
        if (lottie ? !animation(data) : !isWebp(data)) throw bad();
        const sound = info.sound && (await fetchPart(info.sound, 'audio').then((d) => ({ data: d, mime: info.sound.mime || 'audio/ogg' }), () => null));
        const now = get('SELECT kind FROM wa_stickers WHERE k=?', row.k);
        if (now) run('UPDATE wa_stickers SET file=? WHERE k=?', keep(data, { mime: lottie ? LOTTIE : 'image/webp', kind: now.kind, at: row.at, sound }), row.k);
      } catch (e) {
        // Link vencido: pede ao celular, uma vez. Outra falha: mais uma tentativa agora e outras na próxima conexão.
        if ([403, 404, 410].includes(e?.output?.statusCode)) { if (row.tries === 0) await askPhone(row.k); else give(row.k); } else if (e.bad) give(row.k);
      }
      await new Promise((r) => setTimeout(r, 150));
    }
  } finally { busy = false; }
}
async function askPhone(key) {
  run('UPDATE wa_stickers SET tries=5 WHERE k=?', key);
  await sock()?.sendPeerDataOperationMessage?.({
    peerDataOperationRequestType: proto.Message.PeerDataOperationRequestType.UPLOAD_STICKER,
    requestStickerReupload: [{ fileSha256: key }],
  }).catch(() => {});
}
/** Pede de novo a lista inteira da conta: serve para quem conectou antes de o MyMSS saber ler figurinhas. */
export async function resync(auth) {
  const s = sock();
  if (!s?.resyncAppState) return;
  run('UPDATE wa_stickers SET tries=0 WHERE file IS NULL');
  await auth.state.keys.set({ 'app-state-sync-version': { regular_low: null } });
  await s.resyncAppState(['regular_low'], true);
  setSetting('figurinhas', '1');
  pull();
}
export const known = () => !!setting('figurinhas');

/* ---------- animações Lottie: um zip com um JSON dentro ---------- */
export function animation(zip) {
  try {
    let end = zip.length - 22;
    while (end >= 0 && zip.readUInt32LE(end) !== 0x06054b50) end--;
    let at = zip.readUInt32LE(end + 16);
    for (let n = zip.readUInt16LE(end + 10); n > 0; n--) {
      const [method, size, full, nameLen, extra, note] = [zip.readUInt16LE(at + 10), zip.readUInt32LE(at + 20), zip.readUInt32LE(at + 24), zip.readUInt16LE(at + 28), zip.readUInt16LE(at + 30), zip.readUInt16LE(at + 32)];
      const name = zip.toString('utf8', at + 46, at + 46 + nameLen);
      if (/(^|\/)animation\.json$/.test(name) && full < 2e7) {
        const local = zip.readUInt32LE(at + 42);
        const from = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
        const raw = zip.subarray(from, from + size);
        const json = JSON.parse(method === 8 ? zlib.inflateRawSync(raw, { maxOutputLength: 2e7 }) : raw);
        return Array.isArray(json.layers) ? json : null;
      }
      at += 46 + nameLen + extra + note;
    }
  } catch { /* arquivo estragado */ }
  return null;
}

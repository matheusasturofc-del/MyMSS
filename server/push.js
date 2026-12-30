// Avisa das mensagens mesmo com o navegador fechado. O conteúdo vai cifrado até o seu navegador.
import fs from 'node:fs';
import path from 'node:path';
import * as webpush from 'web-push';
import { config } from './config.js';
import { all, get, run } from './db.js';
import { hub, toApp } from './hub.js';
import * as st from './store.js';
import { need } from './util.js';

const file = path.join(config.dataDir, 'vapid.json');
if (!fs.existsSync(file)) fs.writeFileSync(file, JSON.stringify(webpush.generateVAPIDKeys()), { mode: 0o600 });
const keys = JSON.parse(fs.readFileSync(file, 'utf8'));
webpush.setVapidDetails('mailto:mymss@example.org', keys.publicKey, keys.privateKey);
export const publicKey = keys.publicKey;
export const sender = { send: (...a) => webpush.sendNotification(...a) }; // trocado nos testes

// Só os serviços de aviso dos navegadores conhecidos.
const HOSTS = /(^|\.)(fcm\.googleapis\.com|push\.services\.mozilla\.com|notify\.windows\.com|push\.apple\.com)$/;
export function subscribe(sub) {
  const url = URL.canParse(sub?.endpoint) ? new URL(sub.endpoint) : null;
  need(url?.protocol === 'https:' && !url.port && HOSTS.test(url.hostname) && sub.keys?.p256dh && sub.keys?.auth, 400, 'Este navegador não aceita avisos');
  run('INSERT OR REPLACE INTO push_subs VALUES(?,?)', url.href, JSON.stringify({ p256dh: String(sub.keys.p256dh), auth: String(sub.keys.auth) }));
}

function push(payload, ttl) {
  if (hub.active()) return; // você já está olhando
  toApp({ t: 'notify', ...payload });
  for (const s of all('SELECT * FROM push_subs')) {
    sender.send({ endpoint: s.endpoint, keys: JSON.parse(s.keys) }, JSON.stringify(payload), { TTL: ttl, urgency: 'high', timeout: 15_000 }).catch((e) => {
      if (e.statusCode === 404 || e.statusCode === 410) run('DELETE FROM push_subs WHERE endpoint=?', s.endpoint);
      else console.error('[aviso]', e.statusCode || e.message);
    });
  }
}
const nameOf = (id) => { const u = st.userView(id); return u?.contactName || u?.name || u?.phone || 'Alguém'; };
const LABEL = { image: '📷 Foto', video: '🎥 Vídeo', audio: '🎵 Áudio', voice: '🎤 Áudio', document: '📄 Documento', sticker: 'Figurinha', location: '📍 Localização', contact: '👤 Contato', poll: '📊 Enquete', gif: 'GIF' };
export function pushMessage(m) {
  if (m.senderId === st.myId() || m.deleted || ['system', 'call'].includes(m.type)) return;
  const c = st.getChat(m.chatId);
  if (c.muted_until > Date.now() && !m.meta.mentions?.includes(st.myId())) return;
  const text = (m.text ?? '').replace(/@\[(\d+)\]/g, (_, id) => '@' + nameOf(Number(id)));
  const what = m.viewOnce ? 'Visualização única: abra no WhatsApp' : [LABEL[m.type], text].filter(Boolean).join(' ') || 'Nova mensagem';
  const who = nameOf(m.senderId);
  push({ title: c.type === 'group' ? c.name || 'Grupo' : who, body: (c.type === 'group' ? who + ': ' : '') + what.slice(0, 300), tag: `chat-${c.id}`, chatId: c.id }, 86400);
}
export const pushCall = (userId, video) => push({ title: userId ? nameOf(userId) : 'Ligação', body: `Chamada ${video ? 'de vídeo' : 'de voz'}. Atenda no WhatsApp.`, tag: 'call' }, 45);
export const ready = () => !!get('SELECT 1 FROM push_subs LIMIT 1');

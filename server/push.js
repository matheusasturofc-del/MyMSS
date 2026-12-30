import fs from 'node:fs';
import path from 'node:path';
import * as webpush from 'web-push';
import { config } from './config.js';
import { all, run } from './db.js';
import { need } from './util.js';

const file = path.join(config.dataDir, 'vapid.json');
if (!fs.existsSync(file)) fs.writeFileSync(file, JSON.stringify(webpush.generateVAPIDKeys()), { mode: 0o600 });
const keys = JSON.parse(fs.readFileSync(file, 'utf8'));
webpush.setVapidDetails(config.vapidSubject, keys.publicKey, keys.privateKey);
export const vapidPublicKey = keys.publicKey;

// O endpoint vem do cliente: só aceita os serviços de push conhecidos, para o servidor não virar proxy.
const HOSTS = /(^|\.)(fcm\.googleapis\.com|push\.services\.mozilla\.com|notify\.windows\.com|push\.apple\.com)$/;

export function subscribe(session, sub) {
  const url = URL.canParse(sub?.endpoint) ? new URL(sub.endpoint) : null;
  need(url?.protocol === 'https:' && !url.port && HOSTS.test(url.hostname) && sub.keys?.p256dh && sub.keys?.auth, 400, 'Inscrição de push inválida');
  run('INSERT OR REPLACE INTO push_subs VALUES(?,?,?,?)', url.href, session.id, session.user_id,
    JSON.stringify({ p256dh: String(sub.keys.p256dh), auth: String(sub.keys.auth) }));
}

export function push(userId, payload, urgent = false) {
  for (const s of all('SELECT * FROM push_subs WHERE user_id=?', userId)) {
    webpush
      .sendNotification({ endpoint: s.endpoint, keys: JSON.parse(s.keys) }, JSON.stringify(payload), {
        TTL: urgent ? 45 : 86400 * 3, urgency: urgent ? 'high' : 'normal', timeout: 10_000,
      })
      .catch((e) => {
        if (e.statusCode === 404 || e.statusCode === 410) run('DELETE FROM push_subs WHERE endpoint=?', s.endpoint);
        else console.error('[push]', e.statusCode || e.message);
      });
  }
}

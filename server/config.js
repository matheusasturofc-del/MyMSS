import fs from 'node:fs';
import path from 'node:path';

if (fs.existsSync('.env')) process.loadEnvFile('.env');
const env = process.env;
const production = env.NODE_ENV === 'production';

export const config = {
  production,
  port: Number(env.PORT ?? 3000),
  dataDir: path.resolve(env.DATA_DIR || 'data'),
  publicUrl: env.PUBLIC_URL || '',
  trustProxy: env.TRUST_PROXY ? Number(env.TRUST_PROXY) || env.TRUST_PROXY : false,
  // screen: mostra o código na tela (só para testes) | console: log do servidor | twilio: SMS de verdade
  sms: env.SMS_PROVIDER || (production ? '' : 'screen'),
  twilio: { sid: env.TWILIO_ACCOUNT_SID, token: env.TWILIO_AUTH_TOKEN, from: env.TWILIO_FROM },
  vapidSubject: env.VAPID_SUBJECT || env.PUBLIC_URL || 'https://example.com',
  maxUpload: Number(env.MAX_UPLOAD_MB || 100) * 1024 * 1024,
  iceServers: [
    { urls: (env.STUN_URLS || 'stun:stun.l.google.com:19302').split(',') },
    ...(env.TURN_URLS
      ? [{ urls: env.TURN_URLS.split(','), username: env.TURN_USERNAME, credential: env.TURN_PASSWORD }]
      : []),
  ],
};

if (!['screen', 'console', 'twilio'].includes(config.sms)) {
  throw new Error('Defina SMS_PROVIDER (twilio, console ou screen) para rodar em produção. Veja o README.');
}
if (config.sms === 'twilio' && !(config.twilio.sid && config.twilio.token && config.twilio.from)) {
  throw new Error('SMS_PROVIDER=twilio exige TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN e TWILIO_FROM.');
}
fs.mkdirSync(path.join(config.dataDir, 'files'), { recursive: true });

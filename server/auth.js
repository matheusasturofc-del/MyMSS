import crypto from 'node:crypto';
import { config } from './config.js';
import { get, run, tx } from './db.js';
import { ApiError, checkPin, fail, limit, need, resetLimit, sha, token } from './util.js';

const OTP_TTL = 10 * 60_000;
const RESEND = 60_000;
const SESSION_TTL = 180 * 86400_000;
const otpHash = (phone, code) => sha(`${phone}:${code}`);

async function sendSms(phone, code) {
  const text = `${code} é o seu código do MyMSS. Não compartilhe com ninguém.`;
  if (config.sms !== 'twilio') {
    if (config.sms === 'console') console.log(`[sms] ${phone}: ${text}`);
    return;
  }
  const { sid, token: secret, from } = config.twilio;
  const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
    method: 'POST',
    headers: { Authorization: 'Basic ' + Buffer.from(`${sid}:${secret}`).toString('base64') },
    body: new URLSearchParams({ To: phone, Body: text, ...(from.startsWith('MG') ? { MessagingServiceSid: from } : { From: from }) }),
    signal: AbortSignal.timeout(15_000),
  }).catch((e) => ({ ok: false, status: e.message, text: async () => '' }));
  if (!res.ok) {
    console.error('[sms] falha no Twilio', res.status, await res.text());
    throw new ApiError(502, 'Não foi possível enviar o SMS agora. Tente de novo em instantes.');
  }
}

export async function requestCode(phone, ip) {
  const now = Date.now();
  const prev = get('SELECT * FROM otps WHERE phone=?', phone);
  if (prev && now - prev.sent_at < RESEND) {
    fail(429, 'Aguarde para pedir outro código.', { retryIn: Math.ceil((RESEND - now + prev.sent_at) / 1000) });
  }
  limit(`otp:${phone}`, 5, 3600_000, 'Muitos códigos pedidos para este número. Tente em uma hora.');
  limit(`otpip:${ip}`, 30, 3600_000);
  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
  run(
    `INSERT INTO otps VALUES(?,?,?,0,?) ON CONFLICT(phone) DO UPDATE SET
     code_hash=excluded.code_hash, expires_at=excluded.expires_at, attempts=0, sent_at=excluded.sent_at`,
    phone, otpHash(phone, code), now + OTP_TTL, now,
  );
  try {
    await sendSms(phone, code);
  } catch (e) {
    run('DELETE FROM otps WHERE phone=?', phone);
    throw e;
  }
  return { resendIn: RESEND / 1000, ...(config.sms === 'screen' ? { devCode: code } : {}) };
}

export function verifyCode(phone, code) {
  const o = get('SELECT * FROM otps WHERE phone=?', phone);
  need(o && o.expires_at > Date.now(), 400, 'Código expirado. Peça um novo.');
  need(o.attempts < 5, 429, 'Muitas tentativas erradas. Peça um novo código.');
  if (otpHash(phone, String(code ?? '')) !== o.code_hash) {
    run('UPDATE otps SET attempts=attempts+1 WHERE phone=?', phone);
    fail(400, 'Código incorreto.');
  }
}

/** Confere código (e PIN, se houver), cria a conta no primeiro acesso e devolve o token da sessão. */
export function login({ phone, code, pin, device }) {
  verifyCode(phone, code);
  let user = get('SELECT * FROM users WHERE phone=?', phone);
  if (user?.pin_hash) {
    if (!pin) return { needPin: true };
    limit(`pin:${user.id}`, 5, 3600_000, 'Muitos PINs errados. Tente em uma hora.');
    need(checkPin(pin, user.pin_hash), 400, 'PIN incorreto.');
    resetLimit(`pin:${user.id}`);
  }
  const t = token(32);
  const now = Date.now();
  tx(() => {
    run('DELETE FROM otps WHERE phone=?', phone);
    if (!user) {
      const { lastInsertRowid } = run('INSERT INTO users(phone, created_at, last_seen) VALUES(?,?,?)', phone, now, now);
      user = { id: Number(lastInsertRowid) };
    }
    run('INSERT INTO sessions(token_hash,user_id,device,created_at,used_at) VALUES(?,?,?,?,?)', sha(t), user.id, device, now, now);
  });
  return { token: t, userId: user.id };
}

export function sessionFrom(cookieHeader) {
  const t = /(?:^|;\s*)mss=([\w-]+)/.exec(cookieHeader || '')?.[1];
  if (!t) return null;
  const s = get('SELECT * FROM sessions WHERE token_hash=?', sha(t));
  const now = Date.now();
  if (!s || now - s.used_at > SESSION_TTL) return null;
  if (now - s.used_at > 60_000) run('UPDATE sessions SET used_at=? WHERE id=?', now, s.id);
  return s;
}

export const cookieOptions = (req) => ({
  httpOnly: true,
  sameSite: 'strict',
  secure: req.secure || config.publicUrl.startsWith('https:'),
  maxAge: SESSION_TTL,
  path: '/',
});

export function deviceName(ua = '') {
  const os = /iPhone|iPad/.exec(ua)?.[0] || (/Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows' : /Mac OS/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : 'Aparelho');
  const br = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Navegador';
  return `${br} · ${os}`;
}

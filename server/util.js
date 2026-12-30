import crypto from 'node:crypto';
import { parsePhoneNumberFromString } from 'libphonenumber-js/max';

export class ApiError extends Error {
  constructor(status, message, extra) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}
export const fail = (status, message, extra) => {
  throw new ApiError(status, message, extra);
};
export const need = (cond, status, message) => cond || fail(status, message);

export const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
export const token = (n = 24) => crypto.randomBytes(n).toString('base64url');

/** Aceita só número completo em formato internacional e devolve em E.164. */
export function parsePhone(input) {
  const raw = String(input ?? '').trim();
  const p = raw.startsWith('+') && raw.length < 40 ? parsePhoneNumberFromString(raw) : null;
  if (!p?.isValid()) fail(400, 'Número inválido. Informe o número completo, com código do país e DDD.');
  return p.number;
}

export function str(v, max, { required = false, name = 'Campo' } = {}) {
  if (v != null && typeof v !== 'string') fail(400, `${name} inválido`);
  const s = (v ?? '').trim();
  if (required && !s) fail(400, `${name} é obrigatório`);
  if (s.length > max) fail(400, `${name} passa do limite de ${max} caracteres`);
  return s;
}

export function hashPin(pin) {
  const salt = crypto.randomBytes(16);
  return salt.toString('hex') + ':' + crypto.scryptSync(pin, salt, 32).toString('hex');
}
export function checkPin(pin, stored) {
  const [salt, hash] = stored.split(':');
  return crypto.timingSafeEqual(crypto.scryptSync(String(pin), Buffer.from(salt, 'hex'), 32), Buffer.from(hash, 'hex'));
}

const buckets = new Map();
/** Limite simples por janela de tempo, em memória. */
export function limit(key, max, windowMs, message = 'Muitas tentativas. Aguarde um pouco.') {
  const now = Date.now();
  let b = buckets.get(key);
  if (!b || b.until < now) buckets.set(key, (b = { n: 0, until: now + windowMs }));
  if (++b.n > max) fail(429, message, { retryIn: Math.ceil((b.until - now) / 1000) });
}
export const resetLimit = (key) => buckets.delete(key);
setInterval(() => {
  const now = Date.now();
  for (const [k, b] of buckets) if (b.until < now) buckets.delete(k);
}, 60_000).unref();

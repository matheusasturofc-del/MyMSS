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

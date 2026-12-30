import { state, emit } from './store.js';

export async function req(method, path, body) {
  let r;
  try {
    r = await fetch('/api' + path, { method, headers: { 'x-mss': '1', ...(body ? { 'content-type': 'application/json' } : {}) }, body: body && JSON.stringify(body) });
  } catch {
    throw Object.assign(new Error('Sem conexão. Verifique sua internet.'), { offline: true });
  }
  const data = await r.json().catch(() => ({}));
  if (r.status === 401 && state.me) { location.reload(); }
  if (!r.ok) throw Object.assign(new Error(data.error || 'Algo deu errado'), { status: r.status, offline: r.status >= 500, ...data });
  return data;
}
export const api = {
  get: (p) => req('GET', p),
  post: (p, b = {}) => req('POST', p, b),
  put: (p, b = {}) => req('PUT', p, b),
  patch: (p, b = {}) => req('PATCH', p, b),
  del: (p, b) => req('DELETE', p, b),
};

/** Envia um arquivo com progresso (0 a 1). */
export function upload(blob, name = 'arquivo', onprogress) {
  if (blob.size > state.maxUpload) return Promise.reject(new Error(`Arquivo grande demais (limite de ${Math.round(state.maxUpload / 1048576)} MB)`));
  return new Promise((ok, no) => {
    const x = new XMLHttpRequest();
    x.open('POST', '/api/files?name=' + encodeURIComponent(blob.name || name));
    x.setRequestHeader('x-mss', '1');
    x.setRequestHeader('content-type', blob.type || 'application/octet-stream');
    x.responseType = 'json';
    x.upload.onprogress = (e) => e.lengthComputable && onprogress?.(e.loaded / e.total);
    x.onload = () => (x.status === 200 ? ok(x.response) : no(new Error(x.response?.error || 'Falha no envio')));
    x.onerror = () => no(Object.assign(new Error('Sem conexão. Verifique sua internet.'), { offline: true }));
    x.send(blob);
  });
}

let sock, rid = 0, retry = 0, timer;
const waiting = new Map();
export function connect() {
  clearTimeout(timer);
  if (sock && sock.readyState < 2) return;
  const s = (sock = new WebSocket(location.origin.replace(/^http/, 'ws') + '/ws'));
  s.onopen = () => {
    retry = 0;
    send('active', { on: document.visibilityState === 'visible' });
    emit('connected');
  };
  s.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.t === 'reply') {
      const w = waiting.get(m.rid);
      waiting.delete(m.rid);
      return m.error ? w?.no(new Error(m.error)) : w?.ok(m.data);
    }
    emit('ws:' + m.t, m);
  };
  s.onclose = (e) => {
    if (sock !== s) return;
    for (const w of waiting.values()) w.no(new Error('A conexão caiu'));
    waiting.clear();
    if (e.code === 4001) return location.reload();
    emit('disconnected');
    timer = setTimeout(connect, Math.min(15000, 500 * 2 ** retry++) * (0.7 + Math.random() * 0.6));
  };
}
export const send = (t, data) => sock?.readyState === 1 && sock.send(JSON.stringify({ t, ...data }));
export const rpc = (t, data) =>
  new Promise((ok, no) => {
    if (sock?.readyState !== 1) return no(new Error('Sem conexão. Verifique sua internet.'));
    waiting.set(++rid, { ok, no });
    sock.send(JSON.stringify({ t, rid, ...data }));
  });
addEventListener('online', connect);
document.addEventListener('visibilitychange', () => {
  if (!state.me) return;
  if (document.visibilityState === 'visible') connect();
  send('active', { on: document.visibilityState === 'visible' });
});

import { WebSocketServer } from 'ws';
import { conns } from './hub.js';
import * as st from './store.js';
import * as W from './wa.js';

const PRESENCE = { text: 'composing', voice: 'recording' };
const handlers = {
  active(conn, { on }) {
    conn.active = !!on;
    W.updatePresence();
  },
  typing(conn, { chatId, kind }) {
    const c = st.getChat(Number(chatId) || 0);
    if (c && W.online()) W.wa().sendPresenceUpdate(PRESENCE[kind] ?? 'paused', st.sendJid(c)).catch(() => {});
  },
};

export function attachWs(server, allowed) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => {});
    // Só a própria tela do MyMSS pode abrir esta conexão.
    if (req.url !== '/ws' || !allowed(req.headers.host) || req.headers.origin !== `http://${req.headers.host}`) return socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
    wss.handleUpgrade(req, socket, head, (ws) => {
      const conn = { ws, active: false };
      conns.add(conn);
      ws.on('error', () => {});
      ws.on('message', (raw) => {
        try {
          const m = JSON.parse(raw);
          if (m && Object.hasOwn(handlers, m.t)) handlers[m.t](conn, m);
        } catch (e) { console.error('[ws]', e.message); }
      });
      ws.on('close', () => { conns.delete(conn); W.updatePresence(); });
    });
  });
  const beat = setInterval(() => { for (const ws of wss.clients) ws.ping(); }, 25_000);
  server.on('close', () => clearInterval(beat));
  return wss;
}

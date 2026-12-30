import { config } from './config.js';

/** Recado para o aplicativo Android. */
export const toApp = (x) => config.app && process.stdout.write('@@MSS ' + JSON.stringify(x) + '\n');
// Janelas do MyMSS abertas neste aparelho.
export const conns = new Set();
export const hub = {
  send(t, data = {}) {
    if (t === 'read' && !data.unread) toApp({ t: 'cancel', tag: `chat-${data.chatId}` });
    if (t === 'call:end') toApp({ t: 'cancel', tag: 'call' });
    const s = JSON.stringify({ t, ...data });
    for (const c of conns) if (c.ws.readyState === 1) c.ws.send(s);
  },
  active: () => [...conns].some((c) => c.active),
};

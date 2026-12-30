// Janelas do MyMSS abertas neste computador.
export const conns = new Set();
export const hub = {
  send(t, data = {}) {
    const s = JSON.stringify({ t, ...data });
    for (const c of conns) if (c.ws.readyState === 1) c.ws.send(s);
  },
  active: () => [...conns].some((c) => c.active),
};

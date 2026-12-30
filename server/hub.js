// Conexões ativas por usuário. Não conhece regras de negócio.
const conns = new Map();

export const hub = {
  add(c) {
    if (!conns.has(c.userId)) conns.set(c.userId, new Set());
    conns.get(c.userId).add(c);
  },
  remove(c) {
    const set = conns.get(c.userId);
    set?.delete(c);
    if (!set?.size) conns.delete(c.userId);
  },
  of: (userId) => [...(conns.get(userId) ?? [])],
  online: (userId) => hub.of(userId).some((c) => c.active),
  send(userId, t, data = {}, except) {
    const s = JSON.stringify({ t, ...data });
    for (const c of hub.of(userId)) if (c !== except && c.ws.readyState === 1) c.ws.send(s);
  },
  each: (fn) => conns.forEach((set) => set.forEach(fn)),
  closeSession(sessionId) {
    for (const set of conns.values()) for (const c of set) if (c.sessionId === sessionId) c.ws.close(4001, 'sessão encerrada');
  },
};

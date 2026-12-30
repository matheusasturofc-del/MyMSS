import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { config } from './config.js';
import { db } from './db.js';
import { api } from './routes.js';
import { attachWs } from './ws.js';
import { sweep } from './store.js';
import * as W from './wa.js';

/** Liga o servidor. `makeSocket` só é trocado nos testes, para simular o WhatsApp. */
export async function startApp({ port = config.port, makeSocket } = {}) {
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
  const app = express();
  let real = port;
  // Só endereços deste computador: impede que um site malicioso se passe pelo MyMSS (DNS rebinding).
  const allowed = (host) => [`localhost:${real}`, `127.0.0.1:${real}`].includes(host);
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    if (!allowed(req.headers.host)) return res.status(403).send('Abra o MyMSS por http://localhost:' + real);
    res.set({
      'Content-Security-Policy': "default-src 'self'; img-src 'self' blob: data:; media-src 'self' blob:; connect-src 'self' ws:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Permissions-Policy': 'camera=(self), microphone=(self), geolocation=(self)',
    });
    next();
  });
  app.use('/api', api);
  app.get('/vendor/phone.js', (req, res) => res.sendFile('node_modules/libphonenumber-js/bundle/libphonenumber-max.js', { root }));
  app.use('/vendor/figtree', express.static(path.join(root, 'node_modules/@fontsource-variable/figtree/files'), { maxAge: '30d' }));
  app.use(express.static(path.join(root, 'public'), { setHeaders: (res) => res.set('Cache-Control', 'no-cache') }));
  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    const status = err.status || 500;
    if (status === 500) console.error(err);
    res.status(status).json({ error: status === 500 ? 'Erro interno. Tente de novo.' : err.type ? 'Requisição inválida' : err.message, ...err.extra });
  });

  const server = http.createServer(app);
  server.requestTimeout = 0; // envios grandes
  const wss = attachWs(server, allowed);
  // 127.0.0.1: ninguém de fora deste computador alcança suas conversas, nem na mesma rede Wi-Fi.
  await new Promise((ok, no) => server.once('error', no).listen(port, '127.0.0.1', ok));
  real = server.address().port;
  sweep();
  const timer = setInterval(sweep, 10_000);
  await W.start(makeSocket);
  return {
    url: `http://localhost:${real}`,
    async stop() {
      clearInterval(timer);
      await W.stop();
      for (const ws of wss.clients) ws.close(1001);
      server.close();
      server.closeAllConnections();
      db.close();
    },
  };
}

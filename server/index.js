import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { config } from './config.js';
import { db } from './db.js';
import { api, sweepFiles } from './routes.js';
import { attachWs } from './ws.js';
import { sweep } from './core.js';
import { closeStaleCalls } from './calls.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const app = express();
app.disable('x-powered-by');
app.set('trust proxy', config.trustProxy);
app.use((req, res, next) => {
  res.set({
    'Content-Security-Policy': "default-src 'self'; img-src 'self' blob: data:; media-src 'self' blob:; connect-src 'self' ws: wss:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'camera=(self), microphone=(self), geolocation=(self), display-capture=(self)',
  });
  next();
});
app.use('/api', api);
app.get('/health', (req, res) => res.json({ ok: true }));
app.get('/vendor/phone.js', (req, res) => res.sendFile('node_modules/libphonenumber-js/bundle/libphonenumber-max.js', { root }));
app.use('/vendor/figtree', express.static(path.join(root, 'node_modules/@fontsource-variable/figtree/files'), { maxAge: '30d' }));
app.use(express.static(path.join(root, 'public'), { setHeaders: (res) => res.set('Cache-Control', 'no-cache') }));
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  const status = err.status || 500;
  if (status >= 500 && !err.extra && status !== 502) console.error(err);
  res.status(status).json({ error: status === 500 ? 'Erro interno. Tente de novo.' : err.type ? 'Requisição inválida' : err.message, ...err.extra });
});

closeStaleCalls();
sweep();
setInterval(sweep, 10_000).unref();
setInterval(() => sweepFiles(), 3600_000).unref();

const server = http.createServer(app);
server.requestTimeout = 0; // envios grandes em conexões lentas
const wss = attachWs(server);
server.listen(config.port, () => {
  console.log(`MyMSS em http://localhost:${server.address().port}`);
  if (config.sms === 'screen') console.warn('⚠️  SMS_PROVIDER=screen: o código aparece na tela e qualquer um entra com qualquer número. Use só para testes.');
});
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    for (const ws of wss.clients) ws.close(1001);
    server.close();
    db.close();
    process.exit(0);
  });
}

import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import * as cloud from './cloud.js';
import { config } from './config.js';
import { db } from './db.js';
import { api } from './routes.js';
import { attachWs } from './ws.js';
import { sweep } from './store.js';
import * as W from './wa.js';

const hasKey = (req) => (req.headers.cookie ?? '').split('; ').includes('mss=' + config.key);

const page = (title, text) => `<!doctype html><html lang="pt-BR"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>MyMSS</title><h1>${title}</h1><p>${text}</p></html>`;

/** Liga o servidor. `makeSocket` só é trocado nos testes, para simular o WhatsApp. */
export async function startApp({ port = config.port, makeSocket } = {}) {
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
  const app = express();
  let real = port;
  // Só endereços deste aparelho: impede que um site malicioso se passe pelo MyMSS (DNS rebinding).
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
  app.get('/', (req, res, next) => {
    if (req.query.k === config.key) return res.cookie('mss', config.key, { httpOnly: true, sameSite: 'lax', maxAge: 400 * 864e5 }).redirect('/');
    if (hasKey(req)) return next();
    res.status(403).type('html').send(page('Abra o MyMSS pelo atalho', 'No Android, abra pelo aplicativo ou digite mymss no Termux. No computador, dê dois cliques no arquivo de iniciar.'));
  });
  // O Google devolve a pessoa para cá depois de ela autorizar o Drive.
  app.get('/drive', async (req, res) => {
    // No aplicativo, o Google abre no navegador, que não tem a chave: quem protege aqui é o `state` secreto do pedido.
    if (!config.cloud) return res.redirect('/');
    let done = true;
    try { await cloud.finishAuth(req.query, real); boot(); } catch (e) { done = false; if (hasKey(req) || req.query.error) W.link.notice = req.query.error ? 'Você não autorizou o Google Drive.' : e.message; }
    if (hasKey(req)) return res.redirect('/');
    res.type('html').send(page(done ? 'Drive vinculado!' : 'Não deu certo', done ? 'Pode voltar para o aplicativo MyMSS.' : 'Volte para o aplicativo MyMSS e tente de novo.'));
  });
  app.use('/api', (req, res, next) => (hasKey(req) ? next() : res.status(403).json({ error: 'Abra o MyMSS pelo Termux (digite mymss) ou pelo arquivo de iniciar.' })), api);
  app.get('/vendor/lottie.js', (req, res) => res.sendFile('node_modules/lottie-web/build/player/lottie_light.min.js', { root }));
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
  const wss = attachWs(server, (req) => allowed(req.headers.host) && hasKey(req));
  // 127.0.0.1: ninguém de fora deste aparelho alcança suas conversas, nem na mesma rede Wi-Fi.
  await new Promise((ok, no) => server.once('error', no).listen(port, '127.0.0.1', ok));
  real = server.address().port;
  sweep();
  const timer = setInterval(sweep, 10_000);
  let stopped = false;
  /** Com o Drive, o WhatsApp só conecta depois que as conversas guardadas chegaram. */
  async function boot() {
    if (!config.cloud) return W.start(makeSocket);
    while (!stopped) {
      if (!cloud.linked()) return W.setLink({ status: 'drive' });
      W.setLink({ status: 'drive-load' });
      try {
        await cloud.load();
        W.link.notice = null;
        cloud.begin();
        return await W.start(makeSocket);
      } catch (e) {
        W.link.notice = e.message.startsWith('Drive ') || e.name !== 'Error' ? 'Não consegui abrir o Google Drive. Tentando de novo…' : e.message;
        if (!(e instanceof cloud.Unlinked)) await new Promise((r) => setTimeout(r, 5000));
      }
    }
  }
  if (config.cloud) boot(); else await boot();
  return {
    url: `http://localhost:${real}`,
    entry: `http://localhost:${real}/?k=${config.key}`,
    async stop() {
      clearInterval(timer);
      stopped = true;
      await W.stop();
      if (config.cloud) await cloud.end();
      for (const ws of wss.clients) ws.close(1001);
      server.close();
      server.closeAllConnections();
      db.close();
    },
  };
}

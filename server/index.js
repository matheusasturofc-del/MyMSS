import { spawn } from 'node:child_process';
import { startApp } from './app.js';
import { config } from './config.js';
import { toApp } from './hub.js';

const url = `http://localhost:${config.port}/?k=${config.key}`;
const openBrowser = () => {
  if (!process.argv.includes('--abrir')) return;
  const [cmd, ...args] = { win32: ['cmd', '/c', 'start', '', url], darwin: ['open', url], android: ['termux-open-url', url] }[process.platform] ?? ['xdg-open', url];
  spawn(cmd, args, { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
};

let app;
try {
  app = await startApp();
} catch (e) {
  if (e.code !== 'EADDRINUSE') throw e;
  console.log(`O MyMSS já está aberto (ou outro programa usa a porta ${config.port}).`);
  openBrowser();
  setTimeout(() => process.exit(3), 500);
}
if (app) {
  console.log(`\n  MyMSS aberto em ${app.url}\n  Deixe esta janela aberta (pode ir para outro aplicativo). Para fechar: Ctrl+C\n`);
  openBrowser();
  toApp({ t: 'ready' });
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(sig, async () => {
    if (config.cloud) console.log('Guardando no Google Drive…');
    await Promise.race([app.stop(), new Promise((r) => setTimeout(r, config.cloud ? 30_000 : 3000))]);
    process.exit(0);
  });
}

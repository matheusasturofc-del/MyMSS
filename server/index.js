import { spawn } from 'node:child_process';
import { startApp } from './app.js';
import { config } from './config.js';

const url = `http://localhost:${config.port}`;
const openBrowser = () => {
  if (!process.argv.includes('--abrir')) return;
  const [cmd, ...args] = { win32: ['cmd', '/c', 'start', '', url], darwin: ['open', url] }[process.platform] ?? ['xdg-open', url];
  spawn(cmd, args, { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
};

let app;
try {
  app = await startApp();
} catch (e) {
  if (e.code !== 'EADDRINUSE') throw e;
  console.log(`O MyMSS já está aberto (ou outro programa usa a porta ${config.port}). Acesse ${url}`);
  openBrowser();
  process.exit(0);
}
console.log(`\n  MyMSS aberto em ${app.url}\n  Deixe esta janela aberta enquanto usa. Para fechar: Ctrl+C\n`);
openBrowser();
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(sig, async () => { await Promise.race([app.stop(), new Promise((r) => setTimeout(r, 3000))]); process.exit(0); });

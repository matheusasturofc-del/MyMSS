// Teste no navegador: três pessoas de verdade conversando. Exige Playwright com Chromium.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const { chromium, devices } = createRequire(import.meta.url)('playwright');

const PORT = 4100 + Math.floor(Math.random() * 90);
const url = `http://localhost:${PORT}`;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mymss-e2e-'));
const shots = process.env.SHOTS;
const srv = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server/index.js'], { env: { ...process.env, PORT, DATA_DIR: dir, SMS_PROVIDER: 'screen', NODE_ENV: '', STUN_URLS: 'stun:127.0.0.1:9' }, stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise((r) => srv.stdout.on('data', (d) => String(d).includes('MyMSS') && r()));
const browser = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
const errors = [];
const step = async (name, fn) => { await fn(); console.log('ok  ', name); };
const shot = (p, name) => shots && p.screenshot({ path: path.join(shots, name + '.png') });

async function person(name, ddd, num, opts = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: 'pt-BR', permissions: ['camera', 'microphone', 'geolocation', 'clipboard-read', 'clipboard-write'], geolocation: { latitude: -23.55, longitude: -46.63 }, ...opts });
  const p = await ctx.newPage();
  p.setDefaultTimeout(8000);
  p.on('pageerror', (e) => errors.push(`${name}: ${e.stack}`));
  p.on('console', (m) => m.type() === 'error' && !/401|Failed to load resource/.test(m.text()) && errors.push(`${name}: ${m.text()}`));
  await p.goto(url);
  await p.getByLabel('Número com DDD').pressSequentially(ddd + num);
  await p.getByText(`Número completo: +55 ${ddd}`).waitFor();
  if (num === '912345671') await shot(p, 'login');
  await p.getByRole('button', { name: 'Receber código' }).click();
  const code = await p.locator('.dev b').innerText();
  await p.getByLabel('Código de 6 números').fill(code);
  await p.getByLabel('Nome').fill(name);
  await p.getByRole('button', { name: 'Começar' }).click();
  await p.getByRole('heading', { name: 'Conversas', exact: true }).waitFor();
  return p;
}
const say = async (p, text) => { await p.getByRole('textbox', { name: 'Mensagem', exact: true }).fill(text); await p.getByRole('button', { name: 'Enviar', exact: true }).click(); };
const msg = (p, text) => p.locator('.msg', { hasText: text }).last();
const act = async (p, text, action) => { await msg(p, text).locator('.bubble').click({ button: 'right', position: { x: 6, y: 6 } }); await p.getByRole('menuitem', { name: action, exact: true }).click(); };

const { deviceScaleFactor, ...phone } = devices['Pixel 7'];
async function newDirect(p, number, text) {
  await p.getByRole('button', { name: 'Nova conversa' }).first().click();
  await p.locator('dialog').getByLabel('Número com DDD').pressSequentially(number);
  await p.getByRole('button', { name: 'Conversar com este número' }).click();
  await p.locator('.banner:visible, .chat-head', { hasText: number.slice(-4) }).first().waitFor();
  await say(p, text);
}
async function saveSender(p, name) {
  await p.locator('.chat-row').first().click();
  await p.getByRole('button', { name: 'Adicionar' }).click();
  await p.locator('dialog').getByRole('button', { name: 'Salvar' }).click();
  await p.locator('.chat-head', { hasText: name }).waitFor();
}

// Cenários independentes, com pessoas próprias: rodam ao mesmo tempo. `node test/e2e.mjs grupo` roda só um.
const scenarios = {
  async conversa() {
    const ana = await person('Ana', '11', '912345671');
    const bia = await person('Bia', '21', '987654321');
    await step('conversa por número completo, com confirmação de leitura', async () => {
      await ana.getByRole('button', { name: 'Nova conversa' }).first().click();
      await ana.locator('dialog').getByLabel('Número com DDD').pressSequentially('21987654321');
      await ana.getByRole('button', { name: 'Conversar com este número' }).click();
      await say(ana, 'Oi, Bia! *Tudo bem?* https://exemplo.com');
      await bia.locator('.chat-row', { hasText: '+55 11 91234 5671' }).click().catch(async (e) => { console.log(await bia.locator('.pane').innerText()); throw e; });
      await msg(bia, 'Tudo bem?').locator('b').waitFor();
      await msg(ana, 'Tudo bem?').locator('.tick.read').waitFor();
      await bia.getByRole('button', { name: 'Adicionar' }).click();
      await bia.locator('dialog').getByRole('button', { name: 'Salvar' }).click();
      await bia.locator('.chat-head', { hasText: 'Ana' }).waitFor();
    });
    await step('digitando, responder, reagir, editar, apagar', async () => {
      await bia.getByRole('textbox', { name: 'Mensagem', exact: true }).pressSequentially('Tu');
      await ana.locator('.chat-head .live', { hasText: 'digitando' }).waitFor();
      await act(bia, 'Tudo bem?', 'Responder');
      await say(bia, 'Tudo ótimo!');
      await msg(ana, 'Tudo ótimo!').locator('.quote').waitFor();
      await msg(ana, 'Tudo ótimo!').locator('.bubble').click({ button: 'right' });
      await ana.locator('.menu .quick button', { hasText: '❤️' }).click();
      await msg(bia, 'Tudo ótimo!').locator('.reacts').waitFor();
      await say(ana, 'mensagem errda');
      await act(ana, 'errda', 'Editar');
      await ana.getByRole('textbox', { name: 'Mensagem', exact: true }).fill('mensagem certa');
      await ana.getByRole('button', { name: 'Salvar edição' }).click();
      await msg(bia, 'mensagem certa').getByText('editada').waitFor();
      await act(ana, 'mensagem certa', 'Apagar');
      await ana.getByRole('button', { name: 'Apagar para todos' }).click();
      await bia.getByText('Mensagem apagada').first().waitFor();
    });
    await step('foto com legenda, documento, áudio e localização', async () => {
      const pick = async (p, item, file) => { await p.getByRole('button', { name: 'Anexar' }).click(); const [fc] = await Promise.all([p.waitForEvent('filechooser'), p.getByRole('menuitem', { name: item }).click()]); await fc.setFiles(file); };
      await pick(ana, 'Fotos e vídeos', 'public/icon-512.png');
      await ana.getByLabel('Legenda').fill('olha isso');
      await ana.locator('dialog').getByRole('button', { name: 'Enviar', exact: true }).click();
      const img = msg(bia, 'olha isso').locator('.media img');
      await img.waitFor();
      await bia.waitForFunction((i) => i.naturalWidth > 0, await img.elementHandle());
      await img.click();
      await bia.locator('dialog.viewer').getByRole('button', { name: 'Fechar' }).click();
      await pick(ana, 'Documento', 'package.json');
      await ana.locator('dialog').getByRole('button', { name: 'Enviar', exact: true }).click();
      await bia.locator('.doc', { hasText: 'package.json' }).waitFor();
      await bia.getByRole('textbox', { name: 'Mensagem', exact: true }).fill('');
      await bia.getByRole('button', { name: 'Gravar áudio' }).click();
      await bia.waitForTimeout(1600);
      await bia.getByRole('button', { name: 'Enviar áudio' }).click();
      const audio = ana.locator('.msg .audio').last();
      await audio.getByRole('button', { name: 'Tocar' }).click();
      await audio.getByRole('button', { name: 'Pausar' }).waitFor();
      await ana.getByRole('button', { name: 'Anexar' }).click();
      await ana.getByRole('menuitem', { name: 'Localização atual' }).click();
      await bia.locator('.location').waitFor();
      await shot(ana, 'conversa');
    });
    await step('visualização única', async () => {
      await ana.getByRole('button', { name: 'Anexar' }).click();
      const [fc] = await Promise.all([ana.waitForEvent('filechooser'), ana.getByRole('menuitem', { name: 'Fotos e vídeos' }).click()]);
      await fc.setFiles('public/icon-192.png');
      await ana.getByLabel('Visualização única').check();
      await ana.locator('dialog').getByRole('button', { name: 'Enviar', exact: true }).click();
      await bia.locator('.once', { hasText: 'Foto' }).click();
      await bia.locator('dialog.viewer img').waitFor();
      await bia.locator('dialog.viewer').getByRole('button', { name: 'Fechar' }).click();
      await bia.locator('.once.seen').waitFor();
      await ana.locator('.once', { hasText: 'Aberta' }).waitFor();
    });
    await step('sem internet: mensagem fica na fila e sai depois', async () => {
      await ana.context().setOffline(true);
      await say(ana, 'enviada offline');
      await msg(ana, 'enviada offline').locator('.tick.pending').waitFor();
      await ana.context().setOffline(false);
      await ana.evaluate(() => dispatchEvent(new Event('online')));
      await msg(bia, 'enviada offline').waitFor({ timeout: 20000 });
      assert.equal(await ana.locator('.msg', { hasText: 'enviada offline' }).count(), 1);
    });
  },
  async chamadas() {
    const ana = await person('Ana', '11', '912345673');
    const bia = await person('Bia', '21', '987654323');
    const caio = await person('Caio', '31', '991112223', phone);
    await newDirect(ana, '21987654323', 'Oi, Bia!');
    await saveSender(bia, 'Ana');
    await step('chamada de vídeo com áudio e imagem passando', async () => {
      await ana.getByRole('button', { name: 'Chamada de vídeo' }).click();
      await bia.getByRole('button', { name: 'Atender' }).click();
      for (const p of [ana, bia]) {
        await p.locator('.tile.has-video:not(.connecting)').waitFor({ timeout: 15000 });
        await p.waitForFunction(() => { const v = document.querySelector('.tile video'); return v.videoWidth > 0 && v.currentTime > 0.5 && v.srcObject.getAudioTracks().length === 1; });
      }
      await ana.waitForTimeout(1200);
      await shot(ana, 'chamada');
      await ana.getByRole('button', { name: 'Desligar câmera' }).click();
      await bia.locator('.tile:not(.has-video)').waitFor();
      await ana.getByRole('button', { name: 'Desligar', exact: true }).click();
      await bia.locator('.call').waitFor({ state: 'detached' });
      await ana.locator('.call-msg').waitFor();
    });
    await newDirect(ana, '31991112223', 'Oi, Caio!');
    await ana.getByRole('button', { name: 'Nova conversa' }).first().click();
    await ana.getByRole('button', { name: 'Novo grupo' }).click();
    for (const i of [0, 1]) await ana.locator('dialog').getByRole('checkbox').nth(i).click();
    await ana.getByRole('button', { name: 'Avançar' }).click();
    await ana.getByLabel('Nome do grupo').fill('Viagem');
    await ana.getByRole('button', { name: 'Criar grupo' }).click();
    await ana.locator('.chat-head', { hasText: 'Viagem' }).waitFor();
    await step('chamada em grupo com três pessoas', async () => {
      await ana.getByRole('button', { name: 'Chamada de voz' }).click();
      await bia.getByRole('button', { name: 'Atender' }).click();
      await caio.getByRole('button', { name: 'Atender' }).click();
      for (const p of [ana, bia, caio]) await p.waitForFunction(() => document.querySelectorAll('.tile:not(.connecting)').length === 2, null, { timeout: 15000 });
      await ana.getByRole('button', { name: 'Desligar', exact: true }).click();
      await bia.waitForFunction(() => document.querySelectorAll('.tile').length === 1);
      await bia.getByRole('button', { name: 'Desligar', exact: true }).click();
      await caio.locator('.call').waitFor({ state: 'detached' });
    });
  },
  async grupo() {
    const ana = await person('Ana', '11', '912345672');
    const bia = await person('Bia', '21', '987654322');
    const caio = await person('Caio', '31', '991112222', phone);
    await newDirect(ana, '21987654322', 'Oi, Bia!');
    await saveSender(bia, 'Ana');
    await step('grupo: criar, convite no celular, menção, enquete', async () => {
      await ana.getByRole('button', { name: 'Nova conversa' }).first().click();
      await ana.getByRole('button', { name: 'Novo grupo' }).click();
      await ana.locator('dialog').getByRole('checkbox').first().click();
      await ana.getByRole('button', { name: 'Avançar' }).click();
      await ana.getByLabel('Nome do grupo').fill('Viagem');
      await ana.getByRole('button', { name: 'Criar grupo' }).click();
      await ana.locator('.chat-id', { hasText: 'Viagem' }).click();
      await ana.getByRole('button', { name: 'Copiar link de convite' }).click();
      const invite = await ana.evaluate(() => navigator.clipboard.readText());
      await caio.goto(invite);
      await caio.getByRole('button', { name: 'Entrar no grupo' }).click();
      await caio.locator('.chat-head', { hasText: 'Viagem' }).waitFor();
      await ana.locator('.info').getByText('3 participantes').first().waitFor();
      await shot(ana, 'grupo');
      await ana.locator('.info').getByRole('button', { name: 'Fechar' }).click();
      const box = ana.getByRole('textbox', { name: 'Mensagem', exact: true });
      await box.pressSequentially('Bora @Cai');
      await ana.locator('.suggest .row').click();
      await ana.getByRole('button', { name: 'Enviar', exact: true }).click();
      await msg(caio, 'Bora').locator('.mention', { hasText: 'Caio' }).waitFor();
      await msg(ana, 'Bora').locator('.tick:not(.sent):not(.pending)').waitFor();
      await ana.getByRole('button', { name: 'Anexar' }).click();
      await ana.getByRole('menuitem', { name: 'Enquete' }).click();
      await ana.getByLabel('Pergunta').fill('Praia ou serra?');
      await ana.getByLabel('Opção 1').fill('Praia');
      await ana.getByLabel('Opção 2').fill('Serra');
      await ana.locator('dialog').getByRole('button', { name: 'Enviar' }).click();
      await caio.getByRole('radio', { name: /Praia/ }).tap();
      await ana.locator('.poll-opt', { hasText: 'Praia' }).getByText('1').waitFor();
      await caio.waitForTimeout(300);
      await shot(caio, 'celular');
    });
    await step('voltar no celular, status, busca, tema e recarregar', async () => {
      await caio.getByRole('button', { name: 'Voltar' }).click();
      await caio.locator('.chat-row', { hasText: 'Viagem' }).waitFor();
      await shot(caio, 'celular-lista');
      await ana.getByRole('button', { name: 'Nova conversa' }).first().click();
      await ana.getByRole('button', { name: 'Novo contato' }).click();
      await ana.getByLabel('Nome').fill('Bia Souza');
      await ana.locator('dialog').getByLabel('Número com DDD').pressSequentially('21987654322');
      await ana.locator('dialog').getByRole('button', { name: 'Salvar' }).click();
      await ana.getByRole('navigation').getByRole('button', { name: 'Status' }).click();
      await ana.getByRole('button', { name: 'Status de texto' }).click();
      await ana.getByLabel('Texto do status').fill('Partiu viagem!');
      await ana.getByRole('button', { name: 'Publicar', exact: true }).click();
      await bia.getByRole('navigation').getByRole('button', { name: 'Status' }).click();
      await bia.locator('.pane .row', { hasText: 'Ana' }).last().click();
      await bia.locator('.st-text', { hasText: 'Partiu viagem!' }).waitFor();
      await bia.getByLabel('Responder ao status').fill('Boa viagem!');
      await bia.locator('.st-foot').getByRole('button', { name: 'Enviar' }).click();
      await bia.locator('dialog').getByRole('button', { name: 'Fechar' }).click();
      for (const t of ['Ligações', 'Ajustes', 'Conversas']) { await ana.getByRole('navigation').getByRole('button', { name: t }).click(); await ana.waitForTimeout(250); if (t === 'Ajustes') await shot(ana, 'ajustes'); }
      await ana.getByLabel('Buscar', { exact: true }).fill('oi, b');
      await ana.locator('.pane .row', { hasText: 'Oi, Bia!' }).click();
      await msg(ana, 'Oi, Bia!').waitFor();
      await ana.evaluate(() => { localStorage.theme = 'dark'; });
      await ana.reload();
      await ana.locator('.chat-row', { hasText: 'Bia Souza' }).click();
      await msg(ana, 'Boa viagem!').locator('.quote', { hasText: 'Partiu' }).waitFor();
      await ana.waitForTimeout(400);
      await shot(ana, 'escuro');
    });
  },
};

const chosen = process.argv[2] ? [process.argv[2]] : Object.keys(scenarios);
const results = await Promise.allSettled(chosen.map((n) => scenarios[n]()));
for (const [i, r] of results.entries()) if (r.status === 'rejected') { console.error(`FALHOU ${chosen[i]}:`, r.reason); process.exitCode = 1; }
if (errors.length) { console.error('Erros no navegador:', errors.slice(0, 10)); process.exitCode = 1; }
if (process.exitCode && shots) for (const [i, c] of browser.contexts().entries()) await c.pages()[0]?.screenshot({ path: path.join(shots, `falha-${i}.png`) }).catch(() => {});
if (!process.exitCode) console.log('Tudo certo.');
await browser.close();
srv.kill();
fs.rmSync(dir, { recursive: true, force: true });

// Teste da tela no navegador, com um WhatsApp de mentira. Exige Playwright com Chromium.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { ANA, BIA, GROUP, fake, favorite, history, makeSocket, receive } from './fake.js';
const { chromium, devices } = createRequire(import.meta.url)('playwright');

const dir = (process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'mymss-e2e-')));
const shots = process.env.SHOTS;
const { startApp } = await import('../server/app.js');
const app = await startApp({ port: 0, makeSocket });
const browser = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
const errors = [];
const step = async (name, fn) => { await fn(); console.log('ok  ', name); };
const shot = (p, name) => shots && p.screenshot({ path: path.join(shots, name + '.png') });
const until = async (fn) => { for (let i = 0; i < 200; i++) { const v = await fn(); if (v) return v; await new Promise((r) => setTimeout(r, 25)); } throw new Error('não aconteceu: ' + fn); };
const called = (name) => until(() => fake.calls.findLast((c) => c[0] === name));
async function open(opts) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: 'pt-BR', permissions: ['microphone', 'clipboard-read', 'clipboard-write'], ...opts });
  const p = await ctx.newPage();
  p.setDefaultTimeout(8000);
  p.on('pageerror', (e) => errors.push(e.stack));
  p.on('console', (m) => m.type() === 'error' && !/status of (401|503)/.test(m.text()) && errors.push(m.text()));
  await p.goto(app.entry);
  return p;
}
const say = async (p, text) => { await p.getByRole('textbox', { name: 'Mensagem', exact: true }).fill(text); await p.getByRole('button', { name: 'Enviar', exact: true }).click(); };
const row = (p, title) => p.locator('.chat-row').filter({ has: p.locator('.line:first-child b', { hasText: title }) });
const msg = (p, text) => p.locator('.msg', { hasText: text }).last();
const act = async (p, text, action) => { await msg(p, text).locator('.bubble').click({ button: 'right', position: { x: 6, y: 6 } }); await p.getByRole('menuitem', { name: action, exact: true }).click(); };
const photo = Buffer.from(await sharp({ create: { width: 640, height: 480, channels: 3, background: '#2f7d6b' } }).jpeg().toBuffer());

/** Uma bola que pula, no formato das figurinhas animadas do WhatsApp. */
function lottieZip() {
  const k = (t, y) => ({ t, s: [256, y], i: { x: [0.5], y: [1] }, o: { x: [0.5], y: [0] } });
  const data = Buffer.from(JSON.stringify({ v: '5.7.0', fr: 30, ip: 0, op: 30, w: 512, h: 512, assets: [], layers: [{ ty: 4, ind: 1, ip: 0, op: 30, st: 0, bm: 0, ks: { o: { a: 0, k: 100 }, r: { a: 0, k: 0 }, p: { a: 1, k: [k(0, 150), k(15, 360), { t: 30, s: [256, 150] }] }, a: { a: 0, k: [0, 0] }, s: { a: 0, k: [100, 100] } }, shapes: [{ ty: 'gr', it: [{ ty: 'el', p: { a: 0, k: [0, 0] }, s: { a: 0, k: [220, 220] } }, { ty: 'fl', c: { a: 0, k: [1, 0.4, 0.3, 1] }, o: { a: 0, k: 100 } }, { ty: 'tr', p: { a: 0, k: [0, 0] }, a: { a: 0, k: [0, 0] }, s: { a: 0, k: [100, 100] }, r: { a: 0, k: 0 }, o: { a: 0, k: 100 } }] }] }] }));
  const n = Buffer.from('animation/animation.json'), local = Buffer.alloc(30), head = Buffer.alloc(46), end = Buffer.alloc(22);
  local.writeUInt32LE(0x04034b50); local.writeUInt16LE(n.length, 26);
  head.writeUInt32LE(0x02014b50); head.writeUInt32LE(data.length, 20); head.writeUInt32LE(data.length, 24); head.writeUInt16LE(n.length, 28);
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(1, 10); end.writeUInt32LE(30 + n.length + data.length, 16);
  return Buffer.concat([local, n, data, head, n, end]);
}
try {
  const p = await open();
  await step('QR code, conexão e histórico', async () => {
    await p.getByAltText('QR code para conectar o WhatsApp').waitFor();
    await shot(p, '1-qr');
    fake.sock.drop(408);
    await p.getByRole('button', { name: 'Gerar novo código' }).click();
    await p.getByAltText('QR code para conectar o WhatsApp').waitFor();
    fake.sock.pair();
    await p.getByRole('heading', { name: 'Conversas', exact: true }).waitFor();
    await history();
    await row(p, 'Ana Souza').locator('.badge', { hasText: '2' }).waitFor();
    await row(p, 'Família').waitFor();
  });
  await step('ler, rolar para cima, buscar mais no celular', async () => {
    await row(p, 'Ana Souza').click();
    await msg(p, 'Mensagem antiga 69').waitFor();
    await called('readMessages');
    await until(async () => { await p.locator('.messages').evaluate((e) => { e.scrollTop = 0; }); return p.getByText('Mensagem antiga 0', { exact: true }).isVisible(); });
    await p.getByRole('button', { name: 'Buscar mensagens mais antigas no celular' }).click();
    await called('fetchMessageHistory');
    await p.getByRole('button', { name: 'Ir para o fim' }).click();
  });
  await step('enviar, ✓✓, receber, digitando, responder, reagir, editar, apagar', async () => {
    await say(p, 'Oi, *Ana*!');
    await msg(p, 'Oi, Ana!').locator('.tick.sent').waitFor();
    const { key } = fake.sent.at(-1);
    fake.sock.emit('messages.update', [{ key, update: { status: 4 } }]);
    await msg(p, 'Oi, Ana!').locator('.tick.read').waitFor();
    fake.sock.emit('presence.update', { id: ANA, presences: { [ANA]: { lastKnownPresence: 'composing' } } });
    await p.locator('.chat-head .live', { hasText: 'digitando' }).waitFor();
    await receive(ANA, { text: 'Oi! Vai na festa?' }, { quoted: fake.sent.at(-1) });
    await msg(p, 'Vai na festa?').locator('.quote').waitFor();
    await act(p, 'Vai na festa?', 'Responder');
    await say(p, 'Claro que vou');
    await msg(p, 'Claro que vou').locator('.quote').waitFor();
    await act(p, 'Claro que vou', 'Editar');
    await p.getByRole('textbox', { name: 'Mensagem', exact: true }).fill('Claro que vou sim');
    await p.getByRole('button', { name: 'Salvar edição' }).click();
    await msg(p, 'Claro que vou sim').getByText('editada').waitFor();
    await msg(p, 'Vai na festa?').locator('.bubble').click({ button: 'right', position: { x: 6, y: 6 } });
    await p.locator('.quick button', { hasText: '❤️' }).click();
    await msg(p, 'Vai na festa?').locator('.reacts', { hasText: '❤️' }).waitFor();
    await say(p, 'mandei errado');
    await act(p, 'mandei errado', 'Apagar');
    await p.getByRole('button', { name: 'Apagar para todos' }).click();
    await p.getByText('Você apagou esta mensagem').waitFor();
  });
  await step('foto, voz e enquete', async () => {
    await receive(ANA, { image: photo, caption: 'Olha o lugar' });
    await until(() => msg(p, 'Olha o lugar').locator('img').evaluate((i) => i.naturalWidth === 640));
    const chooser = p.waitForEvent('filechooser');
    await p.getByRole('button', { name: 'Anexar' }).click();
    await p.getByRole('menuitem', { name: 'Fotos e vídeos' }).click();
    await (await chooser).setFiles({ name: 'praia.jpg', mimeType: 'image/jpeg', buffer: photo });
    await p.getByLabel('Legenda').fill('Minha foto');
    await p.locator('dialog').getByRole('button', { name: 'Enviar', exact: true }).click();
    await msg(p, 'Minha foto').locator('.tick.sent').waitFor();
    await p.getByRole('button', { name: 'Gravar áudio' }).click();
    await p.waitForTimeout(1300);
    await p.getByRole('button', { name: 'Enviar áudio' }).click();
    await p.locator('.msg.mine .audio').last().waitFor();
    // O áudio gravado no navegador precisa chegar como voz de verdade (Ogg/Opus) e tocar.
    const a = await until(() => fake.sent.findLast((m) => m.message.audioMessage)?.message.audioMessage);
    assert.equal(a.mimetype, 'audio/ogg; codecs=opus');
    assert.equal(a.ptt, true);
    assert.equal(a.waveform.length, 64);
    await p.locator('.msg.mine .tick.sent').last().waitFor();
    const secs = await p.locator('.msg.mine .audio').last().evaluate((el) => new Promise((r) => { const x = new Audio('/api/files/' + el.dataset.file); x.onloadedmetadata = () => r(x.duration); x.onerror = () => r(-1); }));
    assert.ok(secs > 0.8 && secs < 3, `duração do áudio: ${secs}`);
    await p.getByRole('button', { name: 'Anexar' }).click();
    await p.getByRole('menuitem', { name: 'Enquete' }).click();
    await p.getByPlaceholder('Faça uma pergunta').fill('Que horas?');
    await p.getByLabel('Opção 1').fill('20h');
    await p.getByLabel('Opção 2').fill('21h');
    await p.locator('dialog').getByRole('button', { name: 'Enviar', exact: true }).click();
    await msg(p, 'Que horas?').getByRole('radio', { name: '21h' }).click();
    await msg(p, 'Que horas?').locator('.poll-opt.on', { hasText: '21h' }).waitFor();
    await shot(p, '2-conversa');
  });
  await step('grupo, menção, convite, dados', async () => {
    await row(p, 'Família').click();
    await p.locator('.chat-head', { hasText: 'Família' }).waitFor();
    const box = p.getByRole('textbox', { name: 'Mensagem', exact: true });
    await box.pressSequentially('@Bi');
    await p.locator('.suggest .row', { hasText: 'Bia' }).click();
    await box.pressSequentially('chega cedo');
    await p.getByRole('button', { name: 'Enviar', exact: true }).click();
    await msg(p, 'chega cedo').locator('.mention', { hasText: '@Bia' }).waitFor();
    await receive(BIA, { text: 'Combinado! https://chat.whatsapp.com/ConviteDeTeste1234' }, { chat: GROUP, name: 'Bia' });
    await msg(p, 'Combinado!').waitFor();
    await p.locator('.chat-id').click();
    await p.getByText('3 participantes').first().waitFor();
    await p.getByRole('button', { name: 'Copiar link de convite' }).click();
    await until(async () => (await p.evaluate(() => navigator.clipboard.readText())) === 'https://chat.whatsapp.com/ConviteDeTeste1234');
    await shot(p, '3-grupo');
  });
  await step('número novo, número sem WhatsApp', async () => {
    const dial = async (n) => { await p.getByRole('button', { name: 'Nova conversa' }).first().click(); await p.locator('dialog').getByLabel('Número com DDD').pressSequentially(n); await p.getByRole('button', { name: 'Conversar com este número' }).click(); };
    await dial('11900000000');
    await p.getByRole('heading', { name: 'Número sem WhatsApp' }).waitFor();
    await p.getByRole('button', { name: 'Entendi' }).click();
    await dial('31988887777');
    await p.locator('.chat-head', { hasText: '98888 7777' }).waitFor();
    await say(p, 'Olá!');
    await row(p, '98888 7777').waitFor();
  });
  await step('ligação, status e ajustes', async () => {
    const call = { id: 'C9', from: ANA, chatId: ANA, date: new Date(), isVideo: false, offline: false };
    fake.sock.emit('call', [{ ...call, status: 'offer' }]);
    await p.getByText('Atenda no WhatsApp.').waitFor();
    await shot(p, '4-ligacao');
    fake.sock.emit('call', [{ ...call, status: 'terminate' }]);
    await p.getByText('Atenda no WhatsApp.').waitFor({ state: 'detached' });
    await p.getByRole('button', { name: 'Status', exact: true }).click();
    await receive(ANA, { text: 'Bom dia!' }, { chat: 'status@broadcast', backgroundColor: '#8a3ffc', font: 0 });
    await p.locator('.row', { hasText: 'Ana Souza' }).click();
    await p.locator('.st-text', { hasText: 'Bom dia!' }).waitFor();
    await p.getByRole('button', { name: 'Fechar' }).click();
    await p.getByRole('button', { name: 'Ajustes' }).click();
    await p.getByRole('button', { name: /Desconectar o MyMSS/ }).waitFor();
    await shot(p, '5-ajustes');
  });
  await step('sem internet: a mensagem espera e sai sozinha', async () => {
    await p.getByRole('button', { name: 'Conversas', exact: true }).click();
    await row(p, 'Ana Souza').click();
    fake.sock.drop(428);
    await p.getByText('Sem conexão com o WhatsApp').waitFor();
    await say(p, 'escrita na queda');
    await msg(p, 'escrita na queda').locator('.tick.pending').waitFor();
    fake.sock.open();
    await msg(p, 'escrita na queda').locator('.tick.sent').waitFor();
    assert.equal(fake.sent.filter((m) => JSON.stringify(m.message).includes('escrita na queda')).length, 1);
  });
  await step('conectar por número no próprio celular', async () => {
    fake.sock.drop(401);
    const { deviceScaleFactor, ...phone } = devices['Pixel 7'];
    const m = await open(phone);
    await m.getByLabel('Número com DDD').pressSequentially('11900000001');
    await m.waitForTimeout(1500); // a consulta periódica não pode apagar o que foi digitado
    await m.getByRole('button', { name: 'Receber código' }).click();
    await m.getByRole('button', { name: 'ABCD-1234' }).waitFor();
    await shot(m, '7-codigo');
    fake.sock.pair();
    await m.locator('.nav').waitFor();
    await m.close();
  });
  await step('tela de celular e tema escuro', async () => {
    const { deviceScaleFactor, ...phone } = devices['Pixel 7'];
    const m = await open({ ...phone, colorScheme: 'dark' });
    await row(m, 'Ana Souza').click();
    await msg(m, 'escrita na queda').waitFor();
    await shot(m, '6-celular');
  });
  await step('figurinhas do WhatsApp e animação ao abrir a conversa', async () => {
    const { deviceScaleFactor, ...phone } = devices['Pixel 7'];
    const m = await open(phone);
    // `row` e as conversas: a entrada desliza e termina no lugar.
    const moves = () => m.evaluate(() => document.getAnimations().map((a) => a.animationName));
    await row(m, 'Ana Souza').click();
    assert.ok((await moves()).includes('from-right'));
    await until(async () => !(await moves()).includes('from-right'));
    assert.equal(await m.locator('.main').evaluate((e) => e.getBoundingClientRect().x), 0);
    const art = (c) => sharp(Buffer.from(`<svg width="256" height="256"><circle cx="128" cy="128" r="110" fill="${c}"/><circle cx="90" cy="100" r="14"/><circle cx="166" cy="100" r="14"/><path d="M80 150q48 50 96 0" stroke="#000" stroke-width="10" fill="none"/></svg>`)).webp().toBuffer();
    await favorite(Buffer.from(await art('#ffcc33')));
    await favorite(Buffer.from(await art('#66ccff')));
    await favorite(lottieZip(), { lottie: true });
    await m.getByRole('button', { name: /emoji/i }).first().click();
    await m.getByRole('button', { name: 'Figurinhas', exact: true }).click();
    await m.locator('.stickers .lottie svg').first().waitFor();
    await until(async () => (await m.locator('.stickers img').count()) >= 2);
    await shot(m, '7-figurinhas');
    await m.locator('.stickers button', { has: m.locator('.lottie') }).click();
    await m.locator('.msg.mine .lottie svg').waitFor();
    await m.waitForTimeout(400);
    await shot(m, '8-animada');
    await m.goBack();
    assert.ok((await moves()).includes('from-left'));
    await until(async () => !(await moves()).length);
    await shot(m, '9-lista');
  });
  assert.deepEqual(errors, []);
  console.log('\nTudo certo.');
} catch (e) {
  console.error('\nFALHOU:', e, errors);
  process.exitCode = 1;
} finally {
  await browser.close();
  await app.stop();
  fs.rmSync(dir, { recursive: true, force: true });
}
process.exit();

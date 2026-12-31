// Modo Drive: nada das conversas fica no aparelho, e uma falha nunca apaga a cópia boa.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import sharp from 'sharp';
import { ANA, fake, history, makeSocket, receive } from './fake.js';

const dir = (process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'mymss-drive-')));
process.env.MYMSS_DRIVE = '1';
/* Google Drive de mentira */
const drive = { files: new Map(), down: false, revoked: false, n: 0 };
const next = globalThis.fetch;
const J = (o, status = 200, headers) => new Response(JSON.stringify(o), { status, headers });
globalThis.fetch = async (url, o = {}) => {
  const u = new URL(String(url));
  if (!/googleapis\.com$/.test(u.hostname)) return next(url, o);
  if (drive.down) throw new TypeError('fetch failed');
  if (u.hostname === 'oauth2.googleapis.com') return drive.revoked ? J({ error: 'invalid_grant' }, 400) : J({ access_token: 'T', expires_in: 3600, refresh_token: 'R', scope: 'https://www.googleapis.com/auth/drive.file' });
  assert.equal(o.headers.authorization, 'Bearer T');
  const id = /files\/([^/]+)$/.exec(u.pathname)?.[1];
  const make = (m) => { const x = { id: 'd' + ++drive.n, parents: [], trashed: false, ...m }; drive.files.set(x.id, x); return x; };
  if (u.searchParams.has('uploadType')) return J({}, 200, { location: `https://www.googleapis.com/put?x=${id ?? make(JSON.parse(o.body)).id}` });
  if (u.pathname === '/put') { const f = drive.files.get(u.searchParams.get('x')); f.data = Buffer.from(await o.body.arrayBuffer()); return J({ id: f.id }); }
  if (id && o.method === 'PATCH') { Object.assign(drive.files.get(id), JSON.parse(o.body)); return J({}); }
  if (id) return new Response(drive.files.get(id).data);
  if (o.method === 'POST') return J({ id: make(JSON.parse(o.body)).id });
  const q = u.searchParams.get('q');
  const name = /name='([^']+)'/.exec(q)?.[1], parent = /'([^']+)' in parents/.exec(q)?.[1];
  return J({ files: [...drive.files.values()].filter((f) => !f.trashed && (!name || f.name === name) && (!parent || f.parents.includes(parent))) });
};
const live = (re) => [...drive.files.values()].filter((f) => !f.trashed && re.test(f.name));
const { startApp } = await import('../server/app.js');
const { config } = await import('../server/config.js');
const { db } = await import('../server/db.js');
const cloud = await import('../server/cloud.js');
const app = await startApp({ port: 0, makeSocket });
const headers = { 'x-mss': '1', cookie: 'mss=' + config.key, 'content-type': 'application/json' };
const api = async (p, method = 'GET', body) => { const r = await next(app.url + '/api' + p, { method, headers, body: body && JSON.stringify(body) }); return { status: r.status, headers: r.headers, body: (r.headers.get('content-type') ?? '').includes('json') ? await r.json() : Buffer.from(await r.arrayBuffer()) }; };
const until = async (fn) => { for (let i = 0; i < 200; i++) { const v = await fn(); if (v) return v; await new Promise((r) => setTimeout(r, 20)); } throw new Error('não aconteceu: ' + fn); };
const status = async () => (await api('/link')).body.status;
const onDisk = () => fs.readdirSync(dir, { recursive: true }).filter((f) => fs.statSync(path.join(dir, f)).isFile()).sort();
const wipeRam = () => { db.exec('PRAGMA foreign_keys=OFF'); for (const t of ['messages', 'chats', 'people', 'members', 'settings', 'reactions', 'files']) db.exec('DELETE FROM ' + t); };
let stopped = false;
after(async () => { if (!stopped) await app.stop(); fs.rmSync(dir, { recursive: true, force: true }); });

test('só conecta ao WhatsApp depois de vincular o Drive', async () => {
  assert.equal(await until(status), 'drive');
  assert.equal(fake.sock, null);
  assert.equal((await api('/drive', 'POST', { clientId: 'x', secret: 'y' })).status, 400);
  const { url } = (await api('/drive', 'POST', { clientId: '1-a.apps.googleusercontent.com', secret: 'GOCSPX-abcdefgh' })).body;
  const q = new URL(url).searchParams;
  assert.equal(q.get('scope'), 'https://www.googleapis.com/auth/drive.file');
  const back = (state) => next(`${app.url}/drive?code=C&state=${state}`, { headers: { cookie: headers.cookie }, redirect: 'manual' });
  // No aplicativo, a volta do Google chega por um navegador sem a chave: só o pedido certo vale.
  assert.match(await (await next(`${app.url}/drive?code=C&state=errado`)).text(), /Não deu certo/);
  await back('errado');
  assert.equal(await status(), 'drive');
  await api('/drive', 'POST', { clientId: '1-a.apps.googleusercontent.com', secret: 'GOCSPX-abcdefgh' });
  const again = new URL((await api('/drive', 'POST', { clientId: '1-a.apps.googleusercontent.com', secret: 'GOCSPX-abcdefgh' })).body.url).searchParams.get('state');
  assert.match(await (await next(`${app.url}/drive?code=C&state=${again}`)).text(), /Drive vinculado/);
  await until(async () => (await status()) === 'qr');
  fake.sock.pair();
  await until(async () => (await status()) === 'open');
  await history();
});

test('mensagens e fotos vão para o Drive e nada delas fica no aparelho', async () => {
  const jpg = Buffer.from(await sharp({ create: { width: 40, height: 30, channels: 3, background: '#0a0' } }).jpeg().toBuffer());
  await receive(ANA, { image: jpg, caption: 'segredo no aparelho?' });
  await cloud.save();
  assert.equal(live(/^base/).length, 1);
  assert.ok(live(/^mensagens-/).length >= 1);
  const c = (await api('/bootstrap')).body.chats.find((x) => x.type === 'direct');
  const m = (await api(`/chats/${c.id}/messages`)).body.messages.at(-1);
  const got = await api('/files/' + m.media.id);
  assert.deepEqual(got.body, jpg);
  assert.equal(got.headers.get('cache-control'), 'no-store');
  await until(() => live(/^m\d+$/)[0]?.data);
  await cloud.save();
  cloud.tidy(-1);
  assert.deepEqual(onDisk().filter((f) => !/^login\.db/.test(f)), ['chave', 'drive.json', 'vapid.json']);
  for (const f of onDisk()) assert.ok(!fs.readFileSync(path.join(dir, f)).includes('segredo no aparelho?'), f);
  assert.equal(fs.statSync(path.join(dir, 'drive.json')).mode & 0o777, 0o600);
  // Volta do Drive quando a tela pede de novo.
  assert.deepEqual((await api('/files/' + m.media.id)).body, jpg);
});

test('mídia nova vai para o Drive mesmo sem ser aberta, e sai do aparelho', async () => {
  const n = live(/^m\d+$/).length;
  await receive(ANA, { image: await sharp({ create: { width: 30, height: 30, channels: 3, background: '#00a' } }).jpeg().toBuffer() });
  await until(() => live(/^m\d+$/).filter((f) => f.data).length === n + 1);
  await cloud.save();
  cloud.tidy();
  await until(() => { cloud.tidy(); return onDisk().filter((f) => /tmp\/media\/m/.test(f)).length <= 1; });
});

test('reabrir traz tudo do Drive; falha no Drive não perde nem apaga', async () => {
  const before = (await api('/bootstrap')).body;
  await cloud.save();
  wipeRam();
  await cloud.load();
  const now = (await api('/bootstrap')).body;
  assert.deepEqual(now.chats, before.chats);
  assert.deepEqual(now.contacts, before.contacts);

  drive.down = true;
  await receive(ANA, { text: 'chegou sem drive' });
  await cloud.save();
  assert.match((await api('/bootstrap')).body.drive, /Google Drive/);
  await assert.rejects(cloud.load());
  drive.down = false;
  await cloud.save();
  assert.equal((await api('/bootstrap')).body.drive, null);
  wipeRam();
  await cloud.load();
  assert.ok((await api('/bootstrap')).body.chats.some((c) => c.last?.text === 'chegou sem drive'));
  assert.equal(live(/^base/).length, 1, 'atualiza o mesmo arquivo');
});

test('fechar guarda o que faltava; sair manda para a lixeira', async () => {
  const old = live(/^(base|mensagens|m\d)/).length;
  assert.ok(old > 2);
  await api('/link/logout', 'POST');
  await cloud.save();
  assert.equal(live(/^m(ensagens-|\d)/).length, 0);
  await until(async () => (await status()) === 'qr');
  fake.sock.pair();
  await until(async () => (await status()) === 'open');
  await receive(ANA, { text: 'última antes de fechar' });
  await app.stop();
  stopped = true;
  assert.ok(live(/^mensagens-/)[0].data.length);
});

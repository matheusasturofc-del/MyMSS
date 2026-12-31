import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import sharp from 'sharp';
import WebSocket from 'ws';
import { ANA, ANA_LID, BIA, GROUP, fake, favorite, history, makeSocket, receive, stub } from './fake.js';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'mymss-'));
const { startApp } = await import('../server/app.js');
const { config } = await import('../server/config.js');
const { sender } = await import('../server/push.js');
const cookie = 'mss=' + config.key;
let app, ws, boot;
const events = [];
const req = async (method, p, body, headers = {}) => {
  const raw = Buffer.isBuffer(body);
  const r = await fetch(app.url + '/api' + p, { method, headers: { 'x-mss': '1', cookie, ...(body && !raw ? { 'content-type': 'application/json' } : {}), ...headers }, body: raw ? body : body && JSON.stringify(body) });
  const type = r.headers.get('content-type') ?? '';
  return { status: r.status, headers: r.headers, body: type.includes('json') ? await r.json() : Buffer.from(await r.arrayBuffer()) };
};
const ok = async (...a) => { const r = await req(...a); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };
const until = async (fn, what = String(fn)) => { for (let i = 0; i < 150; i++) { const v = await fn(); if (v) return v; await new Promise((r) => setTimeout(r, 20)); } throw new Error('não aconteceu: ' + what); };
const uid = () => crypto.randomUUID();
const chatOf = (phone) => { const u = boot.users.find((x) => x.phone === phone); return boot.chats.find((c) => c.peerId === u?.id); };
const send = (chat, b) => ok('POST', `/chats/${chat.id}/messages`, { clientId: uid(), ...b });
const page = async (c) => (await ok('GET', `/chats/${c.id}/messages`)).messages;
const reload = async () => (boot = await ok('GET', '/bootstrap'));
const lastCall = (name) => fake.calls.findLast((c) => c[0] === name);

before(async () => { app = await startApp({ port: 0, makeSocket }); });
after(async () => { ws?.close(); await app.stop(); fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true }); });

test('mostra o QR code e só libera as conversas depois de conectar', async () => {
  const l = await until(async () => { const r = (await req('GET', '/link')).body; return r.status === 'qr' && r; });
  assert.match(l.qr, /^data:image\/png/);
  assert.equal((await req('GET', '/bootstrap')).status, 401);
  // Pelo número: o código aparece, mas nada é liberado antes de o celular confirmar.
  const { code } = await ok('POST', '/link/code', { phone: '+5511900000001' });
  assert.equal(code, 'ABCD1234');
  assert.deepEqual(lastCall('requestPairingCode'), ['requestPairingCode', '5511900000001']);
  const waiting = (await req('GET', '/link')).body;
  assert.equal(waiting.code, code);
  assert.equal(waiting.paired, false);
  assert.equal((await req('GET', '/bootstrap')).status, 401);
  fake.sock.drop(408);
  assert.equal((await req('GET', '/link')).body.status, 'expired');
  assert.equal((await req('GET', '/link')).body.code, null);
  assert.equal((await ok('POST', '/link/code', { phone: '+5511900000001' })).code, code);
  fake.sock.pair();
  await until(async () => (await req('GET', '/link')).body.status === 'open');
  await history();
  await reload();
  assert.equal(boot.me.phone, '+5511900000001');
  assert.equal(boot.me.name, 'Pessoa Teste');
});

test('só aceita a própria tela, neste computador', async () => {
  const host = (h, p = '/api/link') => new Promise((r) => http.get(app.url + p, { headers: { host: h } }, (x) => { x.resume(); r(x.statusCode); }));
  assert.equal(await host('evil.com'), 403);
  assert.equal((await req('GET', '/bootstrap', null, { 'sec-fetch-site': 'cross-site' })).status, 403);
  assert.equal((await fetch(app.url + '/api/link/logout', { method: 'POST', headers: { cookie } })).status, 403);
  // Outro programa do mesmo aparelho, sem a chave.
  assert.equal((await fetch(app.url + '/api/link', { headers: { 'x-mss': '1' } })).status, 403);
  assert.equal((await fetch(app.url + '/')).status, 403);
  const enter = await fetch(app.entry, { redirect: 'manual' });
  assert.match(enter.headers.get('set-cookie'), /^mss=.+HttpOnly/);
  const spy = new WebSocket(app.url.replace('http', 'ws') + '/ws', { headers: { origin: app.url } });
  assert.match(String(await new Promise((r) => spy.on('error', r))), /403/);
  const bad = new WebSocket(app.url.replace('http', 'ws') + '/ws', { headers: { origin: 'http://evil.com', cookie } });
  assert.match(String(await new Promise((r) => bad.on('error', r))), /403/);
  ws = new WebSocket(app.url.replace('http', 'ws') + '/ws', { headers: { origin: app.url, cookie } });
  ws.on('message', (d) => events.push(JSON.parse(d)));
  await new Promise((r) => ws.on('open', r));
});

test('histórico: ordem, páginas, nomes e não lidas', async () => {
  const c = chatOf('+5511912345671');
  assert.equal(c.unread, 2);
  assert.equal(c.last.text, 'Mensagem antiga 69');
  assert.equal(boot.users.find((u) => u.id === c.peerId).contactName, 'Ana Souza');
  const r = await ok('GET', `/chats/${c.id}/messages`);
  assert.equal(r.messages.length, 50);
  assert.equal(r.more, true);
  const older = await ok('GET', `/chats/${c.id}/messages?before=${r.messages[0].id}`);
  assert.deepEqual(older.messages.map((m) => m.text), Array.from({ length: 20 }, (_, i) => `Mensagem antiga ${i}`));
  const g = boot.chats.find((x) => x.type === 'group');
  assert.equal(g.name, 'Família');
  assert.equal(g.members.length, 3);
  assert.equal(g.role, 'admin');
});

test('texto: envio, ✓✓, repetição sem duplicar, resposta, edição e exclusão', async () => {
  const c = chatOf('+5511912345671');
  const clientId = uid();
  const [a, b] = await Promise.all([0, 0].map(() => ok('POST', `/chats/${c.id}/messages`, { type: 'text', text: 'Oi *Ana*', clientId })));
  assert.equal(a.id, b.id);
  assert.equal((await ok('POST', `/chats/${c.id}/messages`, { type: 'text', text: 'Oi *Ana*', clientId })).id, a.id);
  assert.equal(fake.calls.filter((x) => x[0] === 'sendMessage' && x[2].text === 'Oi *Ana*').length, 1);
  assert.equal(lastCall('sendMessage')[1], ANA);
  const key = fake.sent.at(-1).key;
  await until(() => events.some((e) => e.t === 'ticks' && e.ticks[a.id] === 'sent'));
  fake.sock.emit('messages.update', [{ key, update: { status: 3 } }]);
  fake.sock.emit('messages.update', [{ key, update: { status: 4 } }]);
  fake.sock.emit('messages.update', [{ key, update: { status: 3 } }]);
  assert.equal((await page(c)).at(-1).tick, 'read');

  const quoted = fake.sent.at(-1);
  const m = await receive(ANA, { text: 'Tudo bem?' }, { quoted, name: 'Aninha' });
  let last = (await page(c)).at(-1);
  assert.equal(last.reply.id, a.id);
  const back = await send(c, { type: 'text', text: 'Tudo!', replyTo: last.id });
  assert.equal(back.reply.text, 'Tudo bem?');
  assert.equal(fake.sent.at(-1).message.extendedTextMessage.contextInfo.stanzaId, m.key.id);

  await ok('PATCH', `/messages/${back.id}`, { text: 'Tudo ótimo!' });
  assert.equal((await page(c)).at(-1).text, 'Tudo ótimo!');
  fake.sock.emit('messages.update', [{ key: m.key, update: { message: { editedMessage: { message: { conversation: 'Tudo bem com você?' } } } } }]);
  last = (await page(c)).find((x) => x.text === 'Tudo bem com você?');
  assert.ok(last.editedAt);
  fake.sock.emit('messages.update', [{ key: { ...m.key, fromMe: false }, update: { message: null, messageStubType: 1 } }]);
  assert.equal((await page(c)).find((x) => x.id === last.id).deleted, true);
  await ok('POST', '/messages/delete', { ids: [back.id], forAll: true });
  assert.ok(lastCall('sendMessage')[2].delete);
  assert.equal((await page(c)).at(-1).deleted, true);
});

test('não lidas: conta, marca como lida aqui e em outro aparelho', async () => {
  const c = chatOf('+5511912345671');
  await ok('POST', `/chats/${c.id}/read`);
  const msgs = [];
  for (const t of ['a1', 'a2', 'a3']) msgs.push(await receive(ANA, { text: t }));
  await until(() => events.findLast((e) => e.t === 'message').unread === 3);
  fake.sock.emit('messages.update', [{ key: msgs[1].key, update: { status: 4 } }]);
  await until(() => events.findLast((e) => e.t === 'read').unread === 1);
  await ok('POST', `/chats/${c.id}/read`);
  assert.deepEqual(lastCall('readMessages')[1].map((k) => k.id), [msgs[2].key.id]);
  assert.equal((await ok('GET', `/chats/${c.id}`)).chat.unread, 0);
});

test('avisos: só com a tela fechada, sem repetir silenciada, só para serviços conhecidos', async () => {
  const sent = [];
  const real = sender.send;
  sender.send = async (sub, body) => { sent.push(JSON.parse(body)); };
  const sub = { endpoint: 'https://fcm.googleapis.com/fcm/send/x', keys: { p256dh: 'a', auth: 'b' } };
  assert.equal((await req('POST', '/push', { ...sub, endpoint: 'https://evil.com/x' })).status, 400);
  await ok('POST', '/push', sub);
  const c = chatOf('+5511912345671');
  await receive(ANA, { text: 'olha o aviso' });
  assert.deepEqual([sent[0].title, sent[0].body, sent[0].chatId], ['Ana Souza', 'olha o aviso', c.id]);
  ws.send(JSON.stringify({ t: 'active', on: true }));
  await until(() => fake.calls.some((x) => x[0] === 'sendPresenceUpdate' && x[1] === 'available'));
  await receive(ANA, { text: 'já estou vendo' });
  ws.send(JSON.stringify({ t: 'active', on: false }));
  await until(() => lastCall('sendPresenceUpdate')[1] === 'unavailable');
  await ok('PATCH', `/chats/${c.id}/mine`, { mutedUntil: Date.now() + 1e6 });
  await receive(ANA, { text: 'silenciada' });
  assert.equal(sent.length, 1);
  await ok('PATCH', `/chats/${c.id}/mine`, { mutedUntil: 0 });
  await ok('POST', `/chats/${c.id}/read`);
  sender.send = real;
  assert.equal(fs.statSync(path.join(process.env.DATA_DIR, 'chave')).mode & 0o777, 0o600);
});

test('a mesma pessoa pelo número e pelo código interno é uma conversa só', async () => {
  const c = chatOf('+5511912345671');
  await receive(ANA_LID, { text: 'vim pelo lid' });
  assert.equal((await page(c)).at(-1).text, 'vim pelo lid');
  // Pessoa que só depois se descobre ser alguém conhecido.
  await receive('100000000000003@lid', { text: 'quem sou eu?' });
  await receive(BIA, { text: 'sou a Bia' });
  fake.sock.emit('lid-mapping.update', { lid: '100000000000003@lid', pn: BIA });
  await reload();
  const bia = chatOf('+5521987654321');
  assert.deepEqual((await page(bia)).map((m) => m.text), ['quem sou eu?', 'sou a Bia']);
  assert.equal(bia.unread, 2);
});

test('reação, favorita, fixada, enquete e temporárias', async () => {
  const c = chatOf('+5511912345671');
  const m = await receive(ANA, { text: 'reaja' });
  const { id } = (await page(c)).at(-1);
  await ok('PUT', `/messages/${id}/reaction`, { emoji: '👍' });
  fake.sock.emit('messages.reaction', [{ key: m.key, reaction: { text: '❤️', key: { remoteJid: ANA, fromMe: false, id: 'x' } } }]);
  let v = (await page(c)).at(-1);
  assert.deepEqual(v.reactions.map((r) => r.emoji).sort(), ['❤️', '👍'].sort());
  await ok('PUT', `/messages/${id}/star`, { on: true });
  assert.equal((await ok('GET', '/starred')).messages.length, 1);
  await ok('PUT', `/messages/${id}/pin`, { secs: 86400 });
  assert.equal((await ok('GET', `/chats/${c.id}`)).chat.pins.length, 1);

  const poll = await send(c, { type: 'poll', text: 'Pizza?', meta: { options: ['Sim', 'Não'], multi: false } });
  const key = fake.sent.at(-1).key;
  await ok('PUT', `/messages/${poll.id}/vote`, { options: [1] });
  assert.deepEqual(lastCall('sendMessage')[2].pollVote.selectedOptions, ['Não']);
  fake.sock.emit('messages.update', [{ key, update: { pollUpdates: [{ pollUpdateMessageKey: { remoteJid: ANA, fromMe: false, id: 'v' }, vote: { selectedOptions: [crypto.createHash('sha256').update('Sim').digest()] } }] } }]);
  v = (await page(c)).at(-1);
  assert.deepEqual(v.votes.map((x) => x.opt).sort(), [0, 1]);

  await ok('PATCH', `/chats/${c.id}`, { disappear: 86400 });
  const t = await send(c, { type: 'text', text: 'some logo' });
  assert.equal(t.expiresAt, t.createdAt + 864e5);
  await ok('PATCH', `/chats/${c.id}`, { disappear: 0 });
});

test('mídia: recebe, baixa só quando pedida, envia e não executa HTML', async () => {
  const c = chatOf('+5511912345671');
  const jpg = Buffer.from(await sharp({ create: { width: 40, height: 30, channels: 3, background: '#0a0' } }).jpeg().toBuffer());
  await receive(ANA, { image: jpg, caption: 'olha' });
  const m = (await page(c)).at(-1);
  assert.equal(m.type, 'image');
  const got = await req('GET', `/files/${m.media.id}`);
  assert.equal(got.headers.get('content-type'), 'image/jpeg');
  assert.deepEqual(got.body, jpg);

  const png = Buffer.from(await sharp({ create: { width: 300, height: 200, channels: 4, background: '#00f' } }).png().toBuffer());
  const up = await ok('POST', '/files?name=a.png', png, { 'content-type': 'image/png' });
  const s = await send(c, { type: 'image', media: up.id, text: 'eu' });
  assert.equal(s.meta.w, 300);
  assert.equal((await req('GET', `/files/${s.media.id}`)).body.length, png.length);
  const st = await send(c, { type: 'sticker', media: up.id });
  assert.equal(st.type, 'sticker');
  assert.equal((await sharp((await req('GET', `/files/${st.media.id}`)).body).metadata()).format, 'webp');
  await ok('PUT', `/stickers/${st.media.id}`, { on: true });
  await ok('PUT', `/stickers/${st.media.id}`, { on: true });
  assert.equal((await ok('GET', '/stickers')).length, 1);

  await receive(ANA, { document: Buffer.from('<script>alert(1)</script>'), mimetype: 'text/html', fileName: 'x.html' });
  const d = (await page(c)).at(-1);
  const file = await req('GET', `/files/${d.media.id}`);
  assert.equal(file.headers.get('content-type'), 'application/octet-stream');
  assert.match(file.headers.get('content-disposition'), /^attachment/);

  await receive(ANA, { image: jpg, viewOnce: true });
  const o = (await page(c)).at(-1);
  assert.equal(o.viewOnce, true);
  assert.equal(o.media, null);
  assert.equal((await req('GET', `/files/m${o.id}`)).status, 404);
  assert.equal((await req('GET', '/files/..%2f..%2flogin.db')).status, 404);
});

test('grupo: menção, avisos, membros, convite e ✓✓ só com todos', async () => {
  await reload();
  const g = boot.chats.find((c) => c.type === 'group');
  const bia = boot.users.find((u) => u.phone === '+5521987654321');
  const m = await send(g, { type: 'text', text: `Oi @[${bia.id}]`, meta: { mentions: [bia.id] } });
  assert.equal(lastCall('sendMessage')[2].text, 'Oi @5521987654321');
  assert.deepEqual(lastCall('sendMessage')[2].mentions, [BIA]);
  assert.equal(m.text, `Oi @[${bia.id}]`);
  const { key } = fake.sent.at(-1);
  const t = Math.floor(Date.now() / 1000);
  fake.sock.emit('message-receipt.update', [{ key, receipt: { userJid: ANA, readTimestamp: t } }]);
  assert.notEqual((await page(g)).at(-1).tick, 'read');
  fake.sock.emit('message-receipt.update', [{ key, receipt: { userJid: BIA, readTimestamp: t } }]);
  assert.equal((await page(g)).at(-1).tick, 'read');
  assert.equal((await ok('GET', `/messages/${m.id}/info`)).rows.filter((r) => r.readAt).length, 2);

  fake.sock.emit('messages.upsert', { type: 'notify', messages: [stub(GROUP, ANA, 'GROUP_CHANGE_SUBJECT', ['Família 2'])] });
  assert.equal((await page(g)).at(-1).meta.event, 'renamed');
  await ok('PATCH', `/chats/${g.id}/members/${bia.id}`, { role: 'admin' });
  assert.equal((await ok('GET', `/chats/${g.id}`)).chat.members.find((x) => x.id === bia.id).role, 'admin');
  assert.equal((await ok('GET', `/chats/${g.id}/invite`)).link, 'https://chat.whatsapp.com/ConviteDeTeste1234');
  const n = await ok('POST', '/chats/group', { name: 'Novo', members: [bia.id] });
  assert.equal(n.chat.members.length, 2);
  await ok('DELETE', `/chats/${n.chat.id}/members/${boot.me.id}`);
  assert.equal((await ok('GET', `/chats/${n.chat.id}`)).chat.left, true);
});

test('status, contatos, bloqueio, privacidade e chamada', async () => {
  await receive(ANA, { text: 'meu status' }, { chat: 'status@broadcast', backgroundColor: '#ff0000', font: 0 });
  let s = (await reload()).statuses[0];
  assert.equal(s.text, 'meu status');
  assert.equal(s.seen, false);
  await ok('POST', `/statuses/${s.id}/view`);
  assert.equal(lastCall('readMessages')[1][0].remoteJid, 'status@broadcast');
  const mine = await ok('POST', '/statuses', { type: 'text', text: 'oi mundo', bg: '#112233' });
  assert.equal(mine.bg, '#112233');
  assert.ok(lastCall('sendMessage')[3].statusJidList.includes(ANA));
  fake.sock.emit('message-receipt.update', [{ key: { remoteJid: 'status@broadcast', id: fake.sent.at(-1).key.id, fromMe: true }, receipt: { userJid: ANA, readTimestamp: 1800000000 } }]);
  s = (await reload()).statuses.find((x) => x.id === mine.id);
  assert.equal(s.views.length, 1);
  const c = chatOf('+5511912345671');
  await ok('POST', `/chats/${c.id}/messages`, { text: 'amei', statusId: boot.statuses[0].id, clientId: uid() });
  assert.equal((await page(c)).at(-1).meta.status.text, 'meu status');

  assert.equal((await ok('GET', '/lookup?phone=' + encodeURIComponent('+5511900000000'))).user, null);
  await ok('POST', '/contacts', { name: 'Caio', phone: '+5531988887777' });
  assert.equal((await reload()).contacts.some((x) => x.name === 'Caio'), true);
  assert.equal((await req('POST', '/contacts', { name: 'X', phone: '988887777' })).status, 400);
  await ok('PUT', `/blocks/${c.peerId}`, { on: true });
  assert.deepEqual(lastCall('updateBlockStatus').slice(1), [ANA, 'block']);
  await ok('PUT', `/blocks/${c.peerId}`, { on: false });
  await ok('PATCH', '/me', { privacy: { lastSeen: 'none', readReceipts: false } });
  assert.equal((await reload()).me.privacy.lastSeen, 'none');

  const call = { id: 'C1', from: ANA_LID, chatId: ANA, date: new Date(), isVideo: true, offline: false };
  fake.sock.emit('call', [{ ...call, status: 'offer' }]);
  assert.equal((await until(() => events.find((e) => e.t === 'call'))).userId, c.peerId);
  await ok('POST', '/calls/C1/reject');
  assert.deepEqual(lastCall('rejectCall').slice(1), ['C1', ANA_LID]);
  fake.sock.emit('messages.upsert', { type: 'notify', messages: [stub(ANA, null, 'CALL_MISSED_VIDEO')] });
  assert.equal((await ok('GET', '/calls')).messages.length, 1);
});

test('queda: avisa para tentar de novo com o mesmo id; recusa do WhatsApp não fica repetindo', async () => {
  const c = chatOf('+5511912345671');
  const clientId = uid();
  const body = { type: 'text', text: 'na queda', clientId };
  fake.fail = Object.assign(new Error('Connection Closed'), { output: { statusCode: 428 } });
  assert.equal((await req('POST', `/chats/${c.id}/messages`, body)).status, 503);
  const id1 = lastCall('sendMessage')[3].messageId;
  fake.fail = null;
  await ok('POST', `/chats/${c.id}/messages`, body);
  assert.equal(lastCall('sendMessage')[3].messageId, id1);
  fake.fail = Object.assign(new Error('not-allowed'), { output: { statusCode: 403 } });
  assert.equal((await req('POST', `/chats/${c.id}/messages`, { ...body, clientId: uid() })).status, 400);
  fake.fail = null;
  fake.sock.drop(428);
  assert.equal((await req('POST', `/chats/${c.id}/messages`, { ...body, clientId: uid() })).status, 503);
  assert.equal((await ok('GET', '/bootstrap')).link, 'offline');
  fake.sock.open();
});

test('desconectar pelo celular pede outro QR; sair apaga tudo daqui', async () => {
  fake.sock.drop(401);
  const l = await until(async () => { const r = (await req('GET', '/link')).body; return r.status === 'qr' && r; });
  assert.match(l.notice, /desconectado/);
  assert.equal((await req('GET', '/bootstrap')).status, 401);
  fake.sock.pair();
  await until(async () => (await req('GET', '/link')).body.status === 'open');
  assert.ok((await reload()).chats.length > 1, 'a mesma conta reaproveita o que já estava aqui');
  await ok('POST', '/link/logout');
  await until(async () => (await req('GET', '/link')).body.status === 'qr');
  fake.sock.pair();
  await until(async () => (await req('GET', '/link')).body.status === 'open');
  boot = await ok('GET', '/bootstrap');
  assert.equal(boot.chats.filter((c) => c.type === 'direct').length, 0);
  assert.equal(fs.readdirSync(path.join(process.env.DATA_DIR, 'media')).length, 0);
  });

/** Zip mínimo, sem compressão, com um arquivo só. */
function zip(name, data) {
  const n = Buffer.from(name), local = Buffer.alloc(30), dir = Buffer.alloc(46), end = Buffer.alloc(22);
  local.writeUInt32LE(0x04034b50); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(n.length, 26);
  dir.writeUInt32LE(0x02014b50); dir.writeUInt32LE(data.length, 20); dir.writeUInt32LE(data.length, 24); dir.writeUInt16LE(n.length, 28);
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10); end.writeUInt32LE(46 + n.length, 12); end.writeUInt32LE(30 + n.length + data.length, 16);
  return Buffer.concat([local, n, data, dir, n, end]);
}
/** Meio segundo de silêncio em M4A não cabe aqui; um Ogg Opus com 25 pacotes de 20 ms serve. */
async function ogg() {
  const { crc32 } = await import('node:zlib');
  assert.ok(crc32);
  const page = (seq, type, gran, packets) => {
    const segs = packets.flatMap((p) => [...Array(Math.floor(p.length / 255)).fill(255), p.length % 255]);
    const h = Buffer.alloc(27 + segs.length);
    h.write('OggS'); h[5] = type; h.writeBigUInt64LE(BigInt(gran), 6); h.writeUInt32LE(7, 14); h.writeUInt32LE(seq, 18); h[26] = segs.length; Buffer.from(segs).copy(h, 27);
    const b = Buffer.concat([h, ...packets]);
    let c = 0;
    for (const x of b) { c ^= x << 24; for (let i = 0; i < 8; i++) c = c & 0x80000000 ? (c << 1) ^ 0x04c11db7 : c << 1; }
    b.writeUInt32LE(c >>> 0, 22);
    return b;
  };
  const head = Buffer.from('4f707573486561640101000080bb0000000000', 'hex');
  const tags = Buffer.concat([Buffer.from('OpusTags'), Buffer.from([1, 0, 0, 0, 120, 0, 0, 0, 0])]);
  return Buffer.concat([page(0, 2, 0, [head]), page(1, 0, 0, [tags]), page(2, 4, 24000, Array(25).fill(Buffer.from([0xf8, 0xff, 0xfe])))]);
}
const animated = async (hue) => sharp(Buffer.from([...Array(64 * 128)].flatMap((_, i) => (i < 64 * 64 ? [hue, 20, 20, 255] : [20, hue, 20, 255]))), { raw: { width: 64, height: 128, channels: 4, pageHeight: 64 } }).webp({ loop: 0, delay: [100, 100] }).toBuffer();

test('figurinhas salvas no WhatsApp: animadas, com som, Lottie, vencidas e desmarcadas', async () => {
  const before = (await ok('GET', '/stickers')).length;
  const [a, b, c] = [await animated(200), await animated(120), await animated(60)];
  const sound = await ogg();
  const was = zip('animation/animation.json', Buffer.from(JSON.stringify({ v: '5.7', fr: 30, ip: 0, op: 30, w: 512, h: 512, layers: [] })));
  await favorite(a, { at: 1e12 });
  await favorite(b, { sound, at: 2e12 });
  await favorite(was, { lottie: true, at: 3e12 });
  const list = await until(async () => { const l = await ok('GET', '/stickers'); return l.length === before + 3 && l; }, 'três favoritas');
  assert.deepEqual(list.slice(0, 2).map((s) => [s.mime, s.sound, s.saved]), [['application/was', false, true], ['image/webp', true, true]]);
  assert.deepEqual((await req('GET', `/files/${list[1].id}`)).body, b);
  const snd = await req('GET', `/files/${list[1].id}?sound`);
  assert.equal(snd.headers.get('content-type'), 'audio/ogg');
  assert.deepEqual(snd.body, sound);
  assert.equal((await ok('GET', `/files/${list[0].id}?lottie`)).w, 512);
  assert.equal((await req('GET', `/files/${list[1].id}?lottie`)).status, 404);

  await receive(ANA, { text: 'oi de novo' });
  await reload();
  // Enviar: animada com som e Lottie saem no formato que o WhatsApp usa.
  const chat = chatOf('+5511912345671');
  const m = await send(chat, { type: 'sticker', media: list[1].id });
  assert.equal(m.meta.sound, true);
  assert.equal(fake.sent.at(-1).message.audioStickerMessage.message.stickerMessage.isAnimated, true);
  assert.deepEqual((await req('GET', `/files/${m.media.id}?sound`)).body, sound);
  const l = await send(chat, { type: 'sticker', media: list[0].id });
  assert.deepEqual([l.type, l.meta.lottie, l.media.mime], ['sticker', true, 'application/was']);
  const wire = fake.sock.config.patchMessageBeforeSending(fake.sent.at(-1).message);
  assert.ok(wire.lottieStickerMessage.message.stickerMessage.isLottie && !wire.stickerMessage);

  // Receber uma Lottie embrulhada e guardar.
  await receive(ANA, { sticker: was, mimetype: 'application/was', isLottie: true });
  const raw = (await page(chat)).at(-1);
  assert.equal(raw.meta.lottie, true);
  assert.equal((await ok('GET', `/files/${raw.media.id}?lottie`)).h, 512);

  // Link vencido: pede ao celular uma vez e usa a resposta.
  const { k } = await favorite(c, { dead: true });
  const ask = await until(() => lastCall('sendPeerDataOperationMessage'));
  assert.deepEqual(ask[1].requestStickerReupload, [{ fileSha256: k }]);
  const { x } = await favorite(c, { on: true });
  fake.sock.emit('messages.upsert', { type: 'append', messages: [{ key: { remoteJid: ANA, fromMe: true, id: 'PDO1' }, message: { protocolMessage: { peerDataOperationRequestResponseMessage: { peerDataOperationResult: [{ stickerMessage: x }] } } } }] });
  await until(async () => (await ok('GET', '/stickers')).length === before + 4);
  await favorite(c, { on: false });
  await until(async () => (await ok('GET', '/stickers')).length === before + 3);
});
test('figurinhas recentes que chegam no histórico', async () => {
  const { proto } = await import('baileys');
  const d = await animated(33);
  const { x } = await favorite(d, { on: false });
  proto.HistorySync.decode(proto.HistorySync.encode(proto.HistorySync.fromObject({ syncType: 5, recentStickers: [{ ...x, lastStickerSentTs: 1 }] })).finish());
  const got = await until(async () => (await ok('GET', '/stickers')).find((s) => !s.saved));
  assert.deepEqual((await req('GET', `/files/${got.id}`)).body, d);
  assert.ok(fake.calls.some((c) => c[0] === 'profilePictureUrl' && c[1] === GROUP), 'pede as fotos depois do histórico');
});

test('aparência: guarda, traz de volta e apaga a foto de fundo que não é mais usada', async () => {
  const png = Buffer.from(await sharp({ create: { width: 60, height: 90, channels: 3, background: '#234' } }).png().toBuffer());
  const photo = async () => (await ok('POST', '/look/photo', { file: (await ok('POST', '/files?name=f.png', png, { 'content-type': 'image/png' })).id })).id;
  const [a, b] = [await photo(), await photo()];
  await ok('PUT', '/look', { wall: 'foto', photo: a, chats: { 1: { wall: 'foto', photo: b } } });
  assert.equal((await ok('GET', '/bootstrap')).look.photo, a);
  assert.equal((await sharp((await req('GET', `/files/${a}`)).body).metadata()).format, 'jpeg');
  await ok('PUT', '/look', { wall: null, photo: null, chats: { 1: { wall: 'foto', photo: b } } });
  assert.equal((await req('GET', `/files/${a}`)).status, 404);
  assert.equal((await req('GET', `/files/${b}`)).status, 200);
  assert.equal((await req('PUT', '/look', [1])).status, 400);
});

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import WebSocket from 'ws';

const PORT = 3900 + Math.floor(Math.random() * 90);
const base = `http://localhost:${PORT}`;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mymss-'));
let proc;

before(async () => {
  proc = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server/index.js'], {
    env: { ...process.env, PORT, DATA_DIR: dir, SMS_PROVIDER: 'screen', NODE_ENV: '' }, stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise((r) => proc.stdout.on('data', (d) => String(d).includes('MyMSS') && r()));
});
after(() => {
  proc.kill();
  fs.rmSync(dir, { recursive: true, force: true });
});

class User {
  async req(method, url, body, headers = {}) {
    const raw = body instanceof Buffer;
    const r = await fetch(base + '/api' + url, {
      method, body: raw ? body : body && JSON.stringify(body),
      headers: { 'x-mss': '1', ...(raw ? {} : { 'content-type': 'application/json' }), cookie: this.cookie ?? '', ...headers },
    });
    const type = r.headers.get('content-type') || '';
    return { status: r.status, headers: r.headers, cookie: r.headers.get('set-cookie'), body: type.includes('json') ? await r.json() : Buffer.from(await r.arrayBuffer()) };
  }
  async ok(...a) {
    const r = await this.req(...a);
    assert.equal(r.status, 200, `${a[0]} ${a[1]}: ${JSON.stringify(r.body)}`);
    return r.body;
  }
  async no(status, ...a) {
    const r = await this.req(...a);
    assert.equal(r.status, status, `${a[0]} ${a[1]}: ${JSON.stringify(r.body)}`);
    return r.body;
  }
  async login(phone, name) {
    const { devCode } = await this.ok('POST', '/auth/code', { phone });
    const r = await this.req('POST', '/auth/login', { phone, code: devCode });
    assert.equal(r.status, 200);
    this.cookie = r.cookie.split(';')[0];
    this.phone = phone;
    this.id = (await this.ok('PATCH', '/me', { name })).id;
    return this;
  }
  async ws() {
    this.events = [];
    this.waiters = [];
    this.sock = new WebSocket(base.replace('http', 'ws') + '/ws', { headers: { cookie: this.cookie, origin: base } });
    this.sock.on('message', (m) => {
      this.events.push(JSON.parse(m));
      this.waiters.forEach((w) => w());
    });
    await new Promise((r, j) => this.sock.once('open', r).once('error', j));
    this.sock.send('{"t":"active","on":true}');
  }
  /** Consome o próximo evento que combine. */
  async ev(t, pred = () => true) {
    for (const end = Date.now() + 3000; Date.now() < end; ) {
      const i = this.events.findIndex((e) => e.t === t && pred(e));
      if (i >= 0) return this.events.splice(i, 1)[0];
      await new Promise((r) => {
        this.waiters = [r];
        setTimeout(r, 200);
      });
    }
    assert.fail(`evento ${t} não chegou`);
  }
  rid = 0;
  async rpc(t, data) {
    const rid = ++this.rid;
    this.sock.send(JSON.stringify({ t, rid, ...data }));
    return this.ev('reply', (e) => e.rid === rid);
  }
  text = (chat, text, extra) => this.ok('POST', `/chats/${chat}/messages`, { text, ...extra });
}
let ana, bia, caio, dm;

test('login exige número completo e código certo', async () => {
  const x = new User();
  for (const phone of ['11912345678', '+55912345678', '+5511', 'abc', '', null]) await x.no(400, 'POST', '/auth/code', { phone });
  const { devCode } = await x.ok('POST', '/auth/code', { phone: '+55 (11) 91234-0000' });
  await x.no(429, 'POST', '/auth/code', { phone: '+5511912340000' });
  await x.no(400, 'POST', '/auth/login', { phone: '+5511912340000', code: devCode === '000000' ? '111111' : '000000' });
  await x.no(401, 'GET', '/bootstrap');
  const r = await fetch(base + '/api/auth/code', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  assert.equal(r.status, 403);
  ana = await new User().login('+5511912345678', 'Ana');
  bia = await new User().login('+5521987654321', 'Bia');
  caio = await new User().login('+351912345678', 'Caio');
});

test('contato, mensagem, entregue e lida', async () => {
  await ana.ok('POST', '/contacts', { phone: bia.phone, name: 'Bia Trabalho' });
  const r = await ana.ok('POST', '/chats/direct', { phone: bia.phone });
  dm = r.chat.id;
  assert.equal(r.users.find((u) => u.id === bia.id).contactName, 'Bia Trabalho');
  assert.equal((await bia.ok('GET', '/bootstrap')).chats.length, 0);
  await ana.ws();
  const m = await ana.text(dm, 'oi', { clientId: 'c1' });
  assert.equal(m.tick, 'sent');
  assert.equal((await ana.text(dm, 'oi', { clientId: 'c1' })).id, m.id);
  await bia.ws();
  assert.equal((await ana.ev('ticks')).ticks[m.id], 'delivered');
  const b = await bia.ok('GET', '/bootstrap');
  assert.equal(b.chats[0].unread, 1);
  assert.equal(b.users.find((u) => u.id === ana.id).phone, '+5511912345678');
  await bia.ok('POST', `/chats/${dm}/read`);
  assert.equal((await ana.ev('ticks')).ticks[m.id], 'read');
  await caio.no(404, 'GET', `/chats/${dm}/messages`);
  await caio.no(404, 'PATCH', `/messages/${m.id}`, { text: 'x' });
});

test('editar, reagir, responder, favoritar, fixar, apagar', async () => {
  const m = await ana.text(dm, 'original');
  await bia.ev('message', (e) => e.message.id === m.id);
  await bia.no(403, 'PATCH', `/messages/${m.id}`, { text: 'hack' });
  await ana.ok('PATCH', `/messages/${m.id}`, { text: 'editada' });
  const up = await bia.ev('message:update', (e) => e.message.id === m.id && e.message.editedAt);
  assert.equal(up.message.text, 'editada');
  await bia.no(400, 'PUT', `/messages/${m.id}/reaction`, { emoji: '<b>' });
  await bia.ok('PUT', `/messages/${m.id}/reaction`, { emoji: '❤️' });
  await ana.ev('message:update', (e) => e.message.reactions[0]?.emoji === '❤️');
  const rep = await bia.text(dm, 'resposta', { replyTo: m.id });
  assert.equal(rep.reply.text, 'editada');
  await ana.ok('PUT', `/messages/${m.id}/star`, { on: true });
  assert.equal((await ana.ok('GET', '/starred')).messages.length, 1);
  assert.equal((await bia.ok('GET', '/starred')).messages.length, 0);
  await ana.ok('PUT', `/messages/${m.id}/pin`, { secs: 86400 });
  assert.equal((await bia.ok('GET', `/chats/${dm}`)).chat.pins[0].id, m.id);
  assert.equal((await bia.ok('GET', '/search?q=EDIT')).messages.length, 1);
  await bia.no(403, 'POST', '/messages/delete', { ids: [m.id], forAll: true });
  await ana.ok('POST', '/messages/delete', { ids: [m.id], forAll: true });
  const list = (await bia.ok('GET', `/chats/${dm}/messages`)).messages;
  assert.equal(list.find((x) => x.id === m.id).deleted, true);
  assert.equal(list.find((x) => x.id === rep.id).reply.deleted, true);
  await bia.ok('POST', '/messages/delete', { ids: [rep.id] });
  assert.ok(!(await bia.ok('GET', `/chats/${dm}/messages`)).messages.some((x) => x.id === rep.id));
  assert.ok((await ana.ok('GET', `/chats/${dm}/messages`)).messages.some((x) => x.id === rep.id));
});

test('arquivos: acesso, tipos perigosos e visualização única', async () => {
  const f = await ana.ok('POST', '/files?name=foto.png', Buffer.from('fake'), { 'content-type': 'image/png' });
  await bia.no(404, 'GET', `/files/${f.id}`);
  await bia.no(400, 'POST', `/chats/${dm}/messages`, { type: 'image', media: f.id });
  await ana.ok('POST', `/chats/${dm}/messages`, { type: 'image', media: f.id, text: 'legenda' });
  const got = await bia.req('GET', `/files/${f.id}`);
  assert.equal(got.body.toString(), 'fake');
  await caio.no(404, 'GET', `/files/${f.id}`);
  const h = await ana.ok('POST', '/files?name=x.html', Buffer.from('<script>'), { 'content-type': 'text/html' });
  const hr = await ana.req('GET', `/files/${h.id}`);
  assert.equal(hr.headers.get('content-type'), 'application/octet-stream');
  assert.match(hr.headers.get('content-disposition'), /^attachment/);
  const o = await ana.ok('POST', '/files?name=o.png', Buffer.from('once'), { 'content-type': 'image/png' });
  const m = await ana.ok('POST', `/chats/${dm}/messages`, { type: 'image', media: o.id, viewOnce: true });
  assert.equal((await bia.ok('GET', `/chats/${dm}/messages`)).messages.at(-1).media, null);
  await bia.no(404, 'GET', `/files/${o.id}`);
  assert.equal((await bia.ok('POST', `/messages/${m.id}/open`)).id, o.id);
  assert.equal((await bia.req('GET', `/files/${o.id}`)).status, 200);
  await bia.no(410, 'POST', `/messages/${m.id}/open`);
  await bia.no(400, 'POST', '/forward', { ids: [m.id], chatIds: [dm] });
});

test('bloqueio e privacidade', async () => {
  await bia.ok('PUT', `/blocks/${ana.id}`, { on: true });
  bia.events.length = 0;
  const m = await ana.text(dm, 'você me lê?');
  assert.equal(m.tick, 'sent');
  assert.ok(!(await bia.ok('GET', `/chats/${dm}/messages`)).messages.some((x) => x.id === m.id));
  await bia.no(403, 'POST', `/chats/${dm}/messages`, { text: 'oi' });
  await bia.ok('PUT', `/blocks/${ana.id}`, { on: false });
  await bia.ok('PATCH', '/me', { privacy: { about: 'none', lastSeen: 'contacts', readReceipts: false } });
  const v = (await ana.ok('GET', `/lookup?phone=${encodeURIComponent(bia.phone)}`)).user;
  assert.equal(v.about, '');
  assert.equal(v.lastSeen, null);
  const n = await ana.text(dm, 'sem confirmação');
  await bia.ok('POST', `/chats/${dm}/read`);
  const info = (await ana.ok('GET', `/messages/${n.id}/info`)).rows[0];
  assert.ok(info.deliveredAt);
  assert.equal(info.readAt, null);
  await bia.ok('PATCH', '/me', { privacy: { readReceipts: true, lastSeen: 'all' } });
});

test('grupos: papéis, convite, enquete, menção, saída', async () => {
  const { chat } = await ana.ok('POST', '/chats/group', { name: 'Família', members: [bia.id] });
  const g = chat.id;
  await bia.no(403, 'POST', `/chats/${g}/members`, { ids: [caio.id] });
  await bia.no(403, 'PATCH', `/chats/${g}`, { adminsSend: true });
  assert.equal((await caio.ok('GET', `/invite/${chat.invite}`)).count, 2);
  await caio.ok('POST', `/invite/${chat.invite}`);
  await ana.ok('PATCH', `/chats/${g}`, { adminsSend: true });
  await caio.no(403, 'POST', `/chats/${g}/messages`, { text: 'oi' });
  await ana.ok('PATCH', `/chats/${g}`, { adminsSend: false, resetInvite: true });
  await caio.no(404, 'GET', `/invite/${chat.invite}`);
  const p = await ana.ok('POST', `/chats/${g}/messages`, { type: 'poll', text: 'Pizza?', meta: { options: ['Sim', 'Não', 'Sim'] } });
  assert.deepEqual(p.meta.options, ['Sim', 'Não']);
  await bia.ok('PUT', `/messages/${p.id}/vote`, { options: [0] });
  await bia.no(400, 'PUT', `/messages/${p.id}/vote`, { options: [0, 1] });
  await bia.no(400, 'PUT', `/messages/${p.id}/vote`, { options: [7] });
  assert.deepEqual((await ana.ok('GET', `/chats/${g}/messages`)).messages.at(-1).votes, [{ userId: bia.id, opt: 0 }]);
  const mm = await caio.ok('POST', `/chats/${g}/messages`, { text: `oi @[${ana.id}]`, meta: { mentions: [ana.id, 999] } });
  assert.deepEqual(mm.meta.mentions, [ana.id]);
  await ana.ok('DELETE', `/chats/${g}/members/${caio.id}`);
  await caio.no(403, 'POST', `/chats/${g}/messages`, { text: 'ei' });
  await ana.text(g, 'segredo');
  assert.ok(!(await caio.ok('GET', `/chats/${g}/messages`)).messages.some((x) => x.text === 'segredo'));
  await ana.ok('DELETE', `/chats/${g}/members/${ana.id}`);
  assert.equal((await bia.ok('GET', `/chats/${g}`)).chat.role, 'admin');
});

test('encaminhar e mensagens temporárias', async () => {
  const self = (await ana.ok('POST', '/chats/direct', { userId: ana.id })).chat;
  assert.equal(self.peerId, ana.id);
  const n = await ana.text(self.id, 'nota');
  assert.equal(n.tick, 'read');
  await caio.no(404, 'POST', '/forward', { ids: [n.id], chatIds: [dm] });
  assert.equal((await ana.ok('POST', '/forward', { ids: [n.id], chatIds: [dm] })).sent, 1);
  assert.equal((await bia.ok('GET', `/chats/${dm}/messages`)).messages.at(-1).forwarded, true);
  await ana.ok('PATCH', `/chats/${dm}`, { disappear: 86400 });
  assert.ok((await ana.text(dm, 'some')).expiresAt > Date.now());
  await ana.ok('PATCH', `/chats/${dm}`, { disappear: 0 });
});

test('status só para contatos mútuos', async () => {
  const s = await ana.ok('POST', '/statuses', { type: 'text', text: 'Bom dia', bg: '#aa3300' });
  assert.equal((await bia.ok('GET', '/bootstrap')).statuses.length, 0);
  await bia.no(404, 'POST', `/statuses/${s.id}/view`);
  await bia.ok('POST', '/contacts', { phone: ana.phone, name: 'Aninha' });
  assert.equal((await bia.ok('GET', '/bootstrap')).statuses.length, 1);
  await bia.ok('POST', `/statuses/${s.id}/view`);
  assert.equal((await ana.ok('GET', '/bootstrap')).statuses[0].views[0].userId, bia.id);
  const r = await bia.ok('POST', `/chats/${dm}/messages`, { text: 'bom dia!', statusId: s.id });
  assert.equal(r.meta.status.text, 'Bom dia');
});

test('chamadas: tocar, atender, sinalizar, recusar', async () => {
  const start = (await ana.rpc('call:start', { chatId: dm, kind: 'video' })).data;
  const ring = await bia.ev('call:ring');
  assert.equal(ring.call.id, start.call.id);
  const j = (await bia.rpc('call:join', { callId: ring.call.id })).data;
  assert.deepEqual(j.peers, [ana.id]);
  await ana.ev('call:joined');
  bia.sock.send(JSON.stringify({ t: 'call:signal', callId: ring.call.id, to: ana.id, data: { x: 1 } }));
  assert.deepEqual((await ana.ev('call:signal')).data, { x: 1 });
  bia.sock.send(JSON.stringify({ t: 'call:leave', callId: ring.call.id }));
  await ana.ev('call:end');
  assert.equal((await ana.ok('GET', '/calls')).messages[0].meta.state, 'ended');
  const again = (await ana.rpc('call:start', { chatId: dm, kind: 'audio' })).data;
  await bia.rpc('call:decline', { callId: again.call.id });
  assert.equal((await ana.ev('call:end')).reason, 'declined');
});

test('websocket recusa outra origem', async () => {
  const ws = new WebSocket(base.replace('http', 'ws') + '/ws', { headers: { cookie: ana.cookie, origin: 'https://evil.example' } });
  await new Promise((r) => ws.once('error', r));
});

test('PIN, troca de número, sessões e exclusão da conta', async () => {
  await caio.ok('PUT', '/me/pin', { pin: '123456' });
  const { devCode } = await caio.ok('POST', '/auth/code', { phone: '+351961234567' });
  await caio.ok('POST', '/me/phone', { phone: '+351961234567', code: devCode });
  const again = new User();
  const c2 = (await again.ok('POST', '/auth/code', { phone: '+351961234567' })).devCode;
  assert.equal((await again.ok('POST', '/auth/login', { phone: '+351961234567', code: c2 })).needPin, true);
  await again.no(400, 'POST', '/auth/login', { phone: '+351961234567', code: c2, pin: '000000' });
  const r = await again.req('POST', '/auth/login', { phone: '+351961234567', code: c2, pin: '123456' });
  again.cookie = r.cookie.split(';')[0];
  const s = await again.ok('GET', '/sessions');
  assert.equal(s.length, 2);
  await again.ok('DELETE', `/sessions/${s.find((x) => !x.current).id}`);
  await caio.no(401, 'GET', '/bootstrap');
  await again.no(400, 'DELETE', '/me', { phone: '+5511912345678' });
  await again.ok('DELETE', '/me', { phone: '+351961234567' });
  await again.no(401, 'GET', '/bootstrap');
  ana.sock.close();
  bia.sock.close();
});

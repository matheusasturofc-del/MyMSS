import { attempt, clock, h, icon, iconBtn, sounds, toast } from './util.js';
import { rpc, send } from './api.js';
import { chatAvatar, chatTitle, nameOf, on, state, userAvatar } from './store.js';
import { fetchChat } from './sync.js';
import { stopAudio } from './bubble.js';

let call = null; // chamada em que estou
let ring = null; // chamada tocando para mim

async function media(kind, facing = 'user') {
  if (!navigator.mediaDevices) throw new Error('Chamadas precisam de HTTPS e de um navegador atual');
  const audio = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
  const video = { facingMode: facing, width: { ideal: 1280 }, height: { ideal: 720 } };
  try {
    return await navigator.mediaDevices.getUserMedia({ audio, video: kind === 'video' && video });
  } catch {
    if (kind === 'video') {
      const s = await navigator.mediaDevices.getUserMedia({ audio }).catch(() => null);
      if (s) { toast('Câmera indisponível. Entrando só com áudio.'); return s; }
    }
    throw new Error('Permita o uso do microfone para fazer chamadas');
  }
}
const sig = (to, data) => send('call:signal', { callId: call.id, to, data });

export const startCall = (chatId, kind) => attempt(() => enter(kind, () => rpc('call:start', { chatId, kind }), chatId));

async function enter(kind, connect, chatId) {
  if (call) { call.show(); if (call.chatId !== chatId) throw new Error('Você já está em uma chamada'); return; }
  stopAudio();
  call = { chatId, kind, peers: new Map(), mic: true, facing: 'user', starting: true, show() {} };
  const c = call;
  try {
    c.local = await media(kind);
    c.cam = !!c.local.getVideoTracks()[0];
    const r = await connect();
    c.id = r.call.id;
    c.kind = r.call.kind;
    c.answeredAt = r.answeredAt;
    buildUi(c, state.chats.get(chatId) ?? (await fetchChat(chatId)));
    for (const u of r.peers) offer(peer(u));
    if (!r.peers.length) c.stopRing = sounds.ring(true);
    c.wake = await navigator.wakeLock?.request('screen').catch(() => null);
    // Pode ter terminado enquanto a tela era montada.
    if (call !== c) c.wake?.release();
  } catch (e) {
    c.local?.getTracks().forEach((t) => t.stop());
    if (call === c) call = null;
    throw e;
  }
}

/* ---------- conexões ponto a ponto ---------- */
function peer(id) {
  const c = call;
  const old = c.peers.get(id);
  if (old) return old;
  const pc = new RTCPeerConnection({ iceServers: state.iceServers });
  const p = { id, pc, stream: new MediaStream(), ice: [], queue: Promise.resolve(), mic: true, cam: false, el: null };
  c.peers.set(id, p);
  pc.onicecandidate = (e) => e.candidate && call === c && sig(id, { ice: e.candidate });
  pc.ontrack = (e) => { p.stream.addTrack(e.track); p.video.srcObject = p.stream; p.video.play().catch(() => {}); };
  pc.onconnectionstatechange = () => {
    p.el.classList.toggle('connecting', pc.connectionState !== 'connected');
    if (pc.connectionState === 'connected') { tell(id); clearTimeout(p.restart); }
    if (pc.connectionState === 'failed' && p.offerer) offer(p, true);
  };
  p.video = h('video', { autoplay: true, playsInline: true });
  p.name = h('span', nameOf(id));
  p.el = h('div.tile.connecting', p.video, h('div.tile-ava', userAvatar(id, 96)), h('div.tile-name', p.name, h('span.tile-mic', icon('mic-off', 16))));
  c.grid?.append(p.el);
  layout();
  c.stopRing?.();
  c.answeredAt ??= Date.now();
  return p;
}
const videoTrack = () => call.screen ?? call.local.getVideoTracks()[0] ?? null;

async function offer(p, restart = false) {
  p.offerer = true;
  if (!p.pc.getTransceivers().length) {
    p.pc.addTransceiver(call.local.getAudioTracks()[0], { direction: 'sendrecv' });
    p.pc.addTransceiver(videoTrack() ?? 'video', { direction: 'sendrecv' });
  }
  await p.pc.setLocalDescription(await p.pc.createOffer({ iceRestart: restart }));
  sig(p.id, { sdp: p.pc.localDescription });
}
async function handle(p, d) {
  if (d.sdp) {
    await p.pc.setRemoteDescription(d.sdp);
    for (const i of p.ice.splice(0)) await p.pc.addIceCandidate(i).catch(() => {});
    if (d.sdp.type === 'offer') {
      const [a, v] = p.pc.getTransceivers();
      a.direction = v.direction = 'sendrecv';
      await a.sender.replaceTrack(call.local.getAudioTracks()[0]);
      await v.sender.replaceTrack(videoTrack());
      await p.pc.setLocalDescription(await p.pc.createAnswer());
      sig(p.id, { sdp: p.pc.localDescription });
    }
  } else if (d.ice) {
    if (p.pc.remoteDescription) await p.pc.addIceCandidate(d.ice).catch(() => {}); else p.ice.push(d.ice);
  } else if (d.state) {
    Object.assign(p, { mic: !!d.state.mic, cam: !!d.state.cam, screen: !!d.state.screen });
    p.el.classList.toggle('has-video', p.cam || p.screen);
    p.el.classList.toggle('is-screen', p.screen);
    p.el.classList.toggle('muted', !p.mic);
  }
}
on('ws:call:signal', ({ callId, from, data }) => {
  if (!call || call.id !== callId) return;
  const p = peer(from);
  p.queue = p.queue.then(() => (call?.id === callId ? handle(p, data) : null)).catch((e) => console.error('[chamada]', e));
});
function tell(only) {
  const s = { state: { mic: call.mic, cam: call.cam, screen: !!call.screen } };
  for (const id of only ? [only] : call.peers.keys()) sig(id, s);
}
const swapVideo = () => Promise.all([...call.peers.values()].map((p) => p.pc.getTransceivers()[1]?.sender.replaceTrack(videoTrack())));

on('ws:call:joined', ({ callId, userId }) => { if (call?.id === callId) peer(userId); });
on('ws:call:left', ({ callId, userId }) => { if (call?.id === callId) dropPeer(userId); });
function dropPeer(id) {
  const p = call.peers.get(id);
  if (!p) return;
  p.pc.close();
  p.el.remove();
  call.peers.delete(id);
  layout();
}
on('ws:call:end', ({ callId, reason }) => {
  if (ring?.id === callId) stopRing();
  if (call?.id === callId) { if (reason === 'declined') toast('Chamada recusada'); else if (!call.answeredAt) toast('Ninguém atendeu'); end(); }
});
on('connected', async () => {
  if (!call?.id) return;
  const c = call;
  try {
    const { peers } = await rpc('call:rejoin', { callId: c.id });
    if (call !== c) return;
    for (const id of [...c.peers.keys()]) if (!peers.includes(id)) dropPeer(id);
    for (const id of peers) if (!c.peers.has(id)) offer(peer(id));
  } catch { if (call === c) end(); }
});

function end() {
  const c = call;
  if (!c) return;
  call = null;
  c.stopRing?.();
  clearInterval(c.timer);
  c.local?.getTracks().forEach((t) => t.stop());
  c.screen?.stop();
  for (const p of c.peers.values()) p.pc.close();
  c.wake?.release();
  c.ui?.remove();
  c.pill?.remove();
  sounds.end();
}
export function hangup() {
  if (call?.id) send('call:leave', { callId: call.id });
  end();
}
addEventListener('pagehide', () => call?.id && send('call:leave', { callId: call.id }));

/* ---------- tela da chamada ---------- */
function layout() {
  if (!call?.grid) return;
  call.grid.dataset.n = call.peers.size;
  call.wait.hidden = call.peers.size > 0;
}
function buildUi(c, chat) {
  document.querySelectorAll('dialog[open]').forEach((d) => d.close());
  const self = h('video', { autoplay: true, playsInline: true, muted: true });
  self.srcObject = c.local;
  const selfBox = h('div.self', self, h('span', 'Você'));
  c.grid = h('div.tiles');
  c.wait = h('div.call-wait', chatAvatar(chat, 128), h('h2', chatTitle(chat)), h('p', 'Chamando…'));
  const status = h('small');
  const paint = () => {
    selfBox.classList.toggle('off', !c.cam && !c.screen);
    selfBox.classList.toggle('mirror', !c.screen && c.facing === 'user');
    for (const [b, on_, a, z, la, lz] of [[mic, c.mic, 'mic', 'mic-off', 'Desligar microfone', 'Ligar microfone'], [cam, c.cam, 'video', 'video-off', 'Desligar câmera', 'Ligar câmera']]) {
      b.replaceChildren(icon(on_ ? a : z));
      b.classList.toggle('off', !on_);
      b.title = on_ ? la : lz;
      b.setAttribute('aria-label', b.title);
    }
    share.classList.toggle('active', !!c.screen);
    flip.hidden = !c.cam || !matchMedia('(pointer: coarse)').matches;
  };
  const mic = iconBtn('mic', '', () => { c.mic = !c.mic; c.local.getAudioTracks().forEach((t) => (t.enabled = c.mic)); paint(); tell(); });
  const cam = iconBtn('video', '', () => attempt(async () => {
    const t = c.local.getVideoTracks()[0];
    if (t) { t.stop(); c.local.removeTrack(t); c.cam = false; }
    else {
      const s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: c.facing } }).catch(() => { throw new Error('Permita o uso da câmera'); });
      if (call !== c) return s.getTracks().forEach((x) => x.stop());
      c.local.addTrack(s.getVideoTracks()[0]);
      c.cam = true;
    }
    if (!c.screen) await swapVideo();
    paint(); tell();
  }));
  const flip = iconBtn('switch-camera', 'Virar câmera', () => attempt(async () => {
    const t = c.local.getVideoTracks()[0];
    if (!t) return;
    t.stop();
    c.local.removeTrack(t);
    c.facing = c.facing === 'user' ? 'environment' : 'user';
    const s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: c.facing } });
    c.local.addTrack(s.getVideoTracks()[0]);
    await swapVideo();
    paint();
  }));
  const share = iconBtn('monitor-up', 'Compartilhar tela', () => attempt(async () => {
    const stop = async () => { c.screen?.stop(); c.screen = null; if (call !== c) return; self.srcObject = c.local; await swapVideo(); paint(); tell(); };
    if (c.screen) return stop();
    const s = await navigator.mediaDevices.getDisplayMedia({ video: true }).catch((e) => { if (e.name === 'NotAllowedError') throw Object.assign(new Error(), { name: 'AbortError' }); throw e; });
    if (call !== c) return s.getTracks().forEach((t) => t.stop());
    c.screen = s.getVideoTracks()[0];
    c.screen.onended = stop;
    self.srcObject = s;
    await swapVideo();
    paint(); tell();
  }), { hidden: !navigator.mediaDevices.getDisplayMedia });
  c.ui = h('div.call', { role: 'dialog', 'aria-label': 'Chamada' }, h('header', iconBtn('minimize-2', 'Minimizar', () => { c.ui.hidden = true; c.pill.hidden = false; }), h('div', h('b', chatTitle(chat)), status)), c.grid, c.wait, selfBox, h('footer', mic, cam, flip, share, iconBtn('phone-off', 'Desligar', hangup, { class: 'hang' })));
  const pillTime = h('span');
  c.pill = h('button.call-pill', { type: 'button', hidden: true, onclick: () => c.show() }, icon('phone', 18), h('span', 'Voltar para a chamada'), pillTime);
  c.show = () => { c.ui.hidden = false; c.pill.hidden = true; };
  c.timer = setInterval(() => { status.textContent = pillTime.textContent = c.answeredAt && c.peers.size ? clock((Date.now() - c.answeredAt) / 1000) : 'Chamando…'; }, 500);
  document.body.append(c.ui, c.pill);
  paint();
  layout();
}

/* ---------- recebendo ---------- */
function stopRing() {
  ring?.stop();
  ring?.el.remove();
  ring = null;
}
on('ws:call:stop-ring', ({ callId }) => ring?.id === callId && stopRing());
on('ws:call:ring', async ({ call: r }) => {
  if (ring?.id === r.id || call?.id === r.id) return;
  if (call || ring) return send('call:decline', { callId: r.id });
  const mine = (ring = { id: r.id, stop() {}, el: h('div') });
  const chat = state.chats.get(r.chatId) ?? (await fetchChat(r.chatId).catch(() => null));
  if (ring !== mine) return;
  if (!chat) { ring = null; return; }
  const accept = (kind) => { const id = r.id; stopRing(); attempt(() => enter(kind, () => rpc('call:join', { callId: id }), r.chatId)); };
  ring.el = h('div.ring', { role: 'alertdialog', 'aria-label': 'Chamada recebida', popover: 'manual' }, chatAvatar(chat, 64),
    h('div.ring-t', h('b', chatTitle(chat)), h('span', `${r.kind === 'video' ? 'Chamada de vídeo' : 'Chamada de voz'}${chat.type === 'group' ? ' de ' + nameOf(r.callerId) : ''}`)),
    h('div.ring-acts', h('button.btn.danger', { type: 'button', onclick: () => { send('call:decline', { callId: r.id }); stopRing(); } }, icon('phone-off', 18), 'Recusar'),
      r.kind === 'video' && h('button.btn', { type: 'button', onclick: () => accept('audio') }, icon('phone', 18), 'Só áudio'),
      h('button.btn.answer', { type: 'button', onclick: () => accept(r.kind) }, icon(r.kind === 'video' ? 'video' : 'phone', 18), 'Atender')));
  document.body.append(ring.el);
  ring.el.showPopover?.();
  ring.stop = sounds.ring(false);
  navigator.vibrate?.([400, 200, 400, 200, 400]);
});

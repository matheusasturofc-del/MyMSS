// O WhatsApp só deixa atender e ligar pelo celular: aqui mostramos quem está chamando.
import { attempt, dialog, h, icon, sounds, toast } from './util.js';
import { api } from './api.js';
import { nameOf, on, putUsers, userAvatar } from './store.js';

export const callOnPhone = () => toast('Para ligar, use o WhatsApp do celular');

let ring = null;
function hush() {
  ring?.stop();
  ring?.box.close();
  ring = null;
}
on('ws:call', ({ callId, video, group, userId, users }) => {
  putUsers(users);
  hush();
  const stop = sounds.ring();
  const who = userId ? nameOf(userId) : 'Alguém';
  const box = dialog(null, h('div.center.ringing', userId && userAvatar(userId, 96), h('h2', who), h('p', icon(video ? 'video' : 'phone', 18), ` Chamada ${video ? 'de vídeo' : 'de voz'}${group ? ' em grupo' : ''}`), h('p.muted', 'Atenda no celular.')), {
    cls: 'small',
    actions: [{ label: 'Silenciar' }, { label: 'Recusar', kind: 'danger', run: () => { attempt(() => api.post(`/calls/${callId}/reject`)); } }],
    onclose: () => { stop(); if (ring?.callId === callId) ring = null; },
  });
  ring = { callId, stop, box };
  if (document.visibilityState === 'hidden' && window.Notification?.permission === 'granted') new Notification(who, { body: 'Está ligando. Atenda no celular.', icon: '/icon-192.png', tag: 'call' });
});
on('ws:call:end', ({ callId }) => { if (ring?.callId === callId) hush(); });
on('disconnected', hush);

// O WhatsApp só deixa atender e ligar pelo aplicativo dele: aqui mostramos quem está chamando.
import { attempt, dialog, h, icon, sounds } from './util.js';
import { api } from './api.js';
import { nameOf, on, putUsers, userAvatar } from './store.js';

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
  const box = dialog(null, h('div.center.ringing', userId && userAvatar(userId, 96), h('h2', who), h('p', icon(video ? 'video' : 'phone', 18), ` Chamada ${video ? 'de vídeo' : 'de voz'}${group ? ' em grupo' : ''}`), h('p.muted', 'Atenda no WhatsApp.')), {
    cls: 'small',
    actions: [{ label: 'Silenciar' }, { label: 'Recusar', kind: 'danger', run: () => { attempt(() => api.post(`/calls/${callId}/reject`)); } }],
    onclose: () => { stop(); if (ring?.callId === callId) ring = null; },
  });
  ring = { callId, stop, box };
});
on('ws:call:end', ({ callId }) => { if (ring?.callId === callId) hush(); });
on('disconnected', hush);

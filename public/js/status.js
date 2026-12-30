import { attempt, dialog, fileUrl, h, icon, iconBtn, pickFiles, plural, relTime, resizeImage, toast, uid } from './util.js';
import { api, upload } from './api.js';
import { nameOf, state, userAvatar } from './store.js';
import { openDirect } from './sync.js';
import { rich, stopAudio } from './bubble.js';
import { mediaSize } from './composer.js';

const BG = ['#1b2040', '#8a3ffc', '#b3261e', '#0f6b5c', '#a34a00', '#1d5fbf', '#9c1f63', '#3d4a2a'];

export function statusGroups() {
  const by = new Map();
  for (const s of state.statuses) by.set(s.userId, [...(by.get(s.userId) ?? []), s]);
  const mine = by.get(state.me.id) ?? [];
  by.delete(state.me.id);
  const others = [...by].map(([id, list]) => ({ id, list, fresh: list.some((s) => !s.seen) })).sort((a, b) => b.fresh - a.fresh || b.list.at(-1).id - a.list.at(-1).id);
  return { mine, others };
}
const ringed = (id, list, size = 48) => {
  const n = list.length;
  const seen = list.filter((s) => s.seen).length;
  const gap = n > 1 ? 6 : 0;
  const stops = list.map((s, i) => `${i < seen && id !== state.me.id ? 'var(--line-2)' : 'var(--accent)'} ${(i * 360) / n + gap}deg ${((i + 1) * 360) / n}deg, transparent ${((i + 1) * 360) / n}deg ${((i + 1) * 360) / n + gap}deg`);
  return h('span.ringed', { style: `background:conic-gradient(${gap ? `transparent 0 ${gap}deg,` : ''}${stops.join(',')})` }, userAvatar(id, size));
};

export function statusPane() {
  const { mine, others } = statusGroups();
  const row = ({ id, list }) => h('button.row', { type: 'button', onclick: () => play(id) }, ringed(id, list), h('span.row-main', h('b', nameOf(id)), h('small', relTime(list.at(-1).createdAt))));
  const fresh = others.filter((o) => o.fresh);
  const seen = others.filter((o) => !o.fresh);
  return [
    h('div.my-status', h('button.row', { type: 'button', onclick: () => (mine.length ? play(state.me.id) : textStatus()) }, mine.length ? ringed(state.me.id, mine) : userAvatar(state.me.id, 52), h('span.row-main', h('b', 'Meu status'), h('small', mine.length ? `${plural(mine.length, 'publicação', 'publicações')} · ${plural(new Set(mine.flatMap((s) => s.views.map((v) => v.userId))).size, 'visualização', 'visualizações')}` : 'Toque para publicar'))),
      iconBtn('pencil', 'Status de texto', textStatus), iconBtn('camera', 'Foto ou vídeo', mediaStatus)),
    fresh.length > 0 && [h('h3.sec', 'Recentes'), fresh.map(row)],
    seen.length > 0 && [h('h3.sec', 'Vistos'), seen.map(row)],
    !others.length && h('p.muted.pad', 'Os status dos seus contatos aparecem aqui por 24 horas, a partir do momento em que você conectou.'),
  ];
}
const AUDIENCE = () => h('p.muted', 'Vai para todos os seus contatos salvos. Se você esconde seus status de alguém no celular, publique por lá: esta tela não conhece essa lista.');
export function textStatus() {
  let bg = BG[0];
  const t = h('textarea', { maxLength: 700, placeholder: 'Escreva seu status', 'aria-label': 'Texto do status', rows: 5 });
  const card = h('div.status-edit', { style: `background:${bg}` }, t);
  dialog('Novo status', [card, h('div.swatches', BG.map((c, i) => h('button', { type: 'button', 'aria-label': `Cor ${i + 1}`, style: `background:${c}`, onclick: () => { bg = c; card.style.background = c; } }))), AUDIENCE()], { cls: 'small', actions: [{ label: 'Publicar', kind: 'primary', run: async () => {
    if (!t.value.trim()) return toast('Escreva alguma coisa', 'bad'), false;
    return !!(await attempt(() => api.post('/statuses', { type: 'text', text: t.value, bg }), 'Status publicado'));
  } }] });
  t.focus();
}
export async function mediaStatus() {
  const [f] = await pickFiles({ accept: 'image/*,video/*' });
  if (!f) return;
  const type = f.type.startsWith('video/') ? 'video' : 'image';
  const url = URL.createObjectURL(f);
  const cap = h('input', { maxLength: 700, placeholder: 'Legenda (opcional)', 'aria-label': 'Legenda' });
  dialog('Novo status', [h('div.previews.one', type === 'video' ? h('video', { src: url, controls: true }) : h('img', { src: url, alt: 'Prévia' })), h('div.field', cap), AUDIENCE()], { cls: 'small', onclose: () => URL.revokeObjectURL(url), actions: [{ label: 'Publicar', kind: 'primary', run: async () => !!(await attempt(async () => {
    const blob = type === 'image' ? (await resizeImage(f)).blob : f;
    const up = await upload(blob, f.name);
    await api.post('/statuses', { type, media: up.id, text: cap.value, meta: type === 'video' ? await mediaSize(url, 'video') : {} });
  }, 'Status publicado')) }] });
}

function play(userId) {
  let list = state.statuses.filter((s) => s.userId === userId);
  if (!list.length) return;
  const mine = userId === state.me.id;
  let i = Math.max(0, mine ? 0 : list.findIndex((s) => !s.seen));
  let raf, start, dur, paused = false, held = 0;
  const bars = h('div.st-bars');
  const stage = h('div.st-stage');
  const when = h('small');
  const foot = h('div.st-foot');
  stopAudio();
  const d = dialog(null, [bars, h('div.st-head', userAvatar(userId, 38), h('span', h('b', mine ? 'Meu status' : nameOf(userId)), when), mine && iconBtn('trash-2', 'Apagar este status', async () => {
    if (await attempt(() => api.del(`/statuses/${list[i].id}`), 'Status apagado')) { list = list.filter((_, k) => k !== i); list.length ? show(Math.min(i, list.length - 1)) : d.close(); }
  }), iconBtn('x', 'Fechar', () => d.close())), stage, foot], { cls: 'viewer status', onclose: () => cancelAnimationFrame(raf) });
  const pause = (v) => { if (v === paused) return; paused = v; const vid = stage.querySelector('video'); if (v) { held = performance.now(); vid?.pause(); } else { start += performance.now() - held; vid?.play(); } };
  const next = () => {
    if (i + 1 < list.length) return show(i + 1);
    const o = statusGroups().others;
    const k = o.findIndex((x) => x.id === userId);
    d.close();
    if (!mine && o[k + 1]?.fresh) play(o[k + 1].id);
  };
  function show(n) {
    if (n < 0) return;
    i = n;
    const s = list[i];
    paused = false;
    cancelAnimationFrame(raf);
    bars.replaceChildren(...list.map((_, k) => h('span', h('i', { style: `width:${k < i ? 100 : 0}%` }))));
    when.textContent = relTime(s.createdAt);
    start = null;
    dur = s.type === 'text' ? 4000 + s.text.length * 40 : 5000;
    const go = () => { start = performance.now(); };
    const el = s.type === 'text' ? h('div.st-text', { style: `background:${s.bg || BG[0]}` }, h('p', rich(s.text)))
      : s.type === 'image' ? h('img', { src: fileUrl(s.media), alt: s.text || 'Status', onload: go })
        : h('video', { src: fileUrl(s.media), autoplay: true, playsInline: true, onloadedmetadata: (e) => { dur = Math.min(e.target.duration * 1000 || 5000, 90000); go(); } });
    if (s.type === 'text') go();
    stage.replaceChildren(el, ...(s.type !== 'text' && s.text ? [h('p.viewer-cap', rich(s.text))] : []), h('button.st-prev', { type: 'button', 'aria-label': 'Anterior', onclick: () => show(i - 1) }), h('button.st-next', { type: 'button', 'aria-label': 'Próximo', onclick: next }));
    if (!s.seen) { s.seen = true; api.post(`/statuses/${s.id}/view`).catch(() => {}); }
    if (mine) foot.replaceChildren(h('button.btn', { type: 'button', onclick: () => { pause(true); const cur = state.statuses.find((x) => x.id === s.id) ?? s; dialog('Visto por', cur.views.length ? cur.views.map((v) => h('div.row.static', userAvatar(v.userId, 38), h('span.row-main', h('b', nameOf(v.userId)), h('small', relTime(v.at))))) : h('p.muted', 'Ninguém viu ainda.'), { cls: 'small', onclose: () => pause(false) }); } }, icon('eye', 18), String((state.statuses.find((x) => x.id === s.id) ?? s).views.length)));
    else {
      const reply = h('input', { placeholder: 'Responder…', 'aria-label': 'Responder ao status', onfocus: () => pause(true), onblur: () => pause(false) });
      const sendIt = (text) => attempt(async () => { const c = await openDirect({ userId }); await api.post(`/chats/${c.id}/messages`, { text, statusId: s.id, clientId: uid() }); reply.value = ''; reply.blur(); }, 'Resposta enviada');
      foot.replaceChildren(h('form', { onsubmit: (e) => { e.preventDefault(); if (reply.value.trim()) sendIt(reply.value); } }, reply, iconBtn('send', 'Enviar', null, { type: 'submit' })), h('div.quick', ['❤️', '😂', '😮', '👏', '🔥'].map((e) => h('button', { type: 'button', onclick: () => sendIt(e) }, e))));
    }
    const loop = () => {
      if (start && !paused) {
        const k = (performance.now() - start) / dur;
        bars.children[i].firstChild.style.width = Math.min(100, k * 100) + '%';
        if (k >= 1) return next();
      }
      raf = requestAnimationFrame(loop);
    };
    loop();
  }
  stage.addEventListener('pointerdown', () => pause(true));
  stage.addEventListener('pointerup', () => pause(false));
  stage.addEventListener('pointerleave', () => pause(false));
  d.el.addEventListener('keydown', (e) => { if (e.target.tagName === 'INPUT') return; if (e.key === 'ArrowRight') next(); if (e.key === 'ArrowLeft') show(i - 1); });
  show(i);
}

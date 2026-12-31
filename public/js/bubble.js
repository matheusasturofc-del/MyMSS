import { playSticker, stickerArt } from './sticker.js';
import { bytes, clock, dateTime, fileUrl, fmtPhone, h, icon, time, attempt, dialog, iconBtn, toast } from './util.js';
import { api } from './api.js';
import { callText, colorOf, nameOf, pushName, snippet, state, systemText, tickIcon, user, userAvatar } from './store.js';

/* ---------- texto formatado ---------- */
const RULES = [
  [/```([\s\S]+?)```/, (m) => h('code.block', m[1])],
  [/`([^`\n]+)`/, (m) => h('code', m[1])],
  [/https?:\/\/[^\s<>"]+[^\s<>".,;:!?)\]'*_~]/, (m) => link(m[0], m[0])],
  [/(?<![\w@./-])(?:www\.)[^\s<>"]+\.[a-z]{2,}(?:\/[^\s<>"]*)?/i, (m) => link('https://' + m[0], m[0])],
  [/[\w.+-]+@[\w-]+\.[\w.-]*\w/, (m) => link('mailto:' + m[0], m[0])],
  [/@\[(\d+)\]/, (m) => h('button.mention', { type: 'button', onclick: (e) => { e.stopPropagation(); document.dispatchEvent(new CustomEvent('open-user', { detail: Number(m[1]) })); } }, '@' + (Number(m[1]) === state.me.id ? state.me.name : user(Number(m[1])).contactName || user(Number(m[1])).name || nameOf(Number(m[1]))))],
  [/(?<![\w*])\*(?=\S)([^*\n]*[^\s*])\*(?![\w*])/, (m) => h('b', rich(m[1]))],
  [/(?<![\w_])_(?=\S)([^_\n]*[^\s_])_(?![\w_])/, (m) => h('i', rich(m[1]))],
  [/(?<![\w~])~(?=\S)([^~\n]*[^\s~])~(?![\w~])/, (m) => h('s', rich(m[1]))],
];
function link(href, text) {
  const invite = /^https:\/\/chat\.whatsapp\.com\/(?:invite\/)?([\w-]{10,40})/.exec(href)?.[1];
  return h('a', { href, target: '_blank', rel: 'noopener noreferrer', onclick: invite && ((e) => { e.preventDefault(); document.dispatchEvent(new CustomEvent('join-group', { detail: invite })); }) }, text);
}
export function rich(text) {
  const out = [];
  while (text) {
    let best;
    for (const [re, fn] of RULES) {
      const m = re.exec(text);
      if (m && (!best || m.index < best.m.index)) best = { m, fn };
    }
    if (!best) { out.push(text); break; }
    if (best.m.index) out.push(text.slice(0, best.m.index));
    out.push(best.fn(best.m));
    text = text.slice(best.m.index + best.m[0].length);
  }
  return out;
}
const EMOJI_ONLY = /^(?:\p{Extended_Pictographic}|\p{Emoji_Component}|\s)+$/u;
const emojiCount = (t) => (EMOJI_ONLY.test(t) && /\p{Extended_Pictographic}|\p{RI}/u.test(t) ? [...new Intl.Segmenter().segment(t.replace(/\s/g, ''))].length : 0);

/* ---------- áudio: um tocador só, que sobrevive à atualização das bolhas ---------- */
const player = new Audio();
let playing = null;
let rate = 1;
const paint = () => document.querySelectorAll('.audio').forEach((el) => el.paint());
for (const e of ['timeupdate', 'play', 'pause', 'ended', 'ratechange']) player.addEventListener(e, paint);
player.addEventListener('ended', () => {
  // Emenda o próximo áudio de voz da conversa.
  const all = [...document.querySelectorAll('.msg .audio')];
  const next = all[all.findIndex((a) => a.dataset.file === playing) + 1];
  const msg = next?.closest('.msg');
  const cur = all.find((a) => a.dataset.file === playing)?.closest('.msg');
  playing = null;
  if (next && cur?.nextElementSibling === msg) next.toggle();
  paint();
});
player.addEventListener('error', () => { if (playing) { playing = null; toast('Este aparelho não consegue tocar este áudio', 'bad'); paint(); } });
export const stopAudio = () => player.pause();

export function audioView(file, meta, src = fileUrl(file)) {
  const key = typeof file === 'string' ? file : file.id;
  const wave = meta.wave?.length ? meta.wave : Array.from({ length: 40 }, (_, i) => 25 + ((i * 37) % 50));
  const total = () => (playing === key && Number.isFinite(player.duration) && player.duration) || meta.duration || 0;
  const bars = h('div.wave', { role: 'slider', 'aria-label': 'Posição do áudio', tabIndex: 0, onclick: (e) => { const r = bars.getBoundingClientRect(); seek((e.clientX - r.left) / r.width); }, onkeydown: (e) => { const d = { ArrowRight: 5, ArrowLeft: -5 }[e.key]; if (d && playing === key) player.currentTime += d; } }, wave.map((v) => h('i', { style: `height:${Math.max(10, v)}%` })));
  const btn = h('button.play', { type: 'button', 'aria-label': 'Tocar', onclick: () => el.toggle() }, icon('play'));
  const t = h('span.audio-time');
  const speed = h('button.speed', { type: 'button', title: 'Velocidade', onclick: () => { rate = rate === 1 ? 1.5 : rate === 1.5 ? 2 : 1; player.playbackRate = rate; paint(); } });
  const el = h('div.audio', { data: { file: key } }, btn, h('div.audio-main', bars, h('div.audio-foot', t, speed)));
  function seek(k) {
    if (playing !== key) return;
    const d = total();
    if (d) player.currentTime = Math.min(d, Math.max(0, k * d));
  }
  el.toggle = () => {
    if (playing === key) return player.paused ? player.play() : player.pause();
    playing = key;
    player.src = src;
    player.playbackRate = rate;
    player.play().catch(() => {});
  };
  el.paint = () => {
    const mine = playing === key;
    const on = mine && !player.paused;
    btn.replaceChildren(icon(on ? 'pause' : 'play'));
    btn.setAttribute('aria-label', on ? 'Pausar' : 'Tocar');
    const k = mine && total() ? player.currentTime / total() : 0;
    [...bars.children].forEach((b, i) => b.classList.toggle('on', i / bars.children.length < k));
    t.textContent = clock(mine ? player.currentTime : total());
    speed.textContent = String(rate).replace('.', ',') + '×';
    speed.hidden = !mine;
  };
  el.paint();
  return el;
}

/* ---------- visualizador de mídia ---------- */
export function viewer(m, list = [m]) {
  let i = Math.max(0, list.findIndex((x) => x.id === m.id));
  const stage = h('div.viewer-stage');
  const head = h('div.viewer-info');
  const cap = h('p.viewer-cap');
  const dl = h('a.icon-btn', { title: 'Baixar', 'aria-label': 'Baixar', download: '' }, icon('download'));
  const d = dialog(null, [h('div.viewer-top', head, dl, iconBtn('x', 'Fechar', () => d.close())), stage, cap], { cls: 'viewer' });
  const show = (n) => {
    if (!list[n]) return;
    i = n;
    const x = list[i];
    head.replaceChildren(h('b', nameOf(x.senderId)), h('span', dateTime(x.createdAt)));
    cap.replaceChildren(...rich(x.text || ''));
    dl.href = fileUrl(x.media, true);
    dl.hidden = !!x.viewOnce;
    stage.replaceChildren(
      ...(list[i - 1] ? [iconBtn('arrow-left', 'Anterior', () => show(i - 1), { class: 'prev' })] : []),
      x.type === 'video' ? h('video', { src: fileUrl(x.media), controls: true, autoplay: true, playsInline: true }) : h('img', { src: fileUrl(x.media), alt: x.text || 'Foto', onclick: (e) => e.currentTarget.classList.toggle('zoom') }),
      ...(list[i + 1] ? [iconBtn('chevron-right', 'Próxima', () => show(i + 1), { class: 'next' })] : []),
    );
  };
  d.el.addEventListener('keydown', (e) => { if (e.key === 'ArrowLeft') show(i - 1); if (e.key === 'ArrowRight') show(i + 1); });
  stopAudio();
  show(i);
}

/* ---------- conteúdo por tipo ---------- */
function mediaBox(m, inner) {
  const { w = 4, h: hh = 3 } = m.meta;
  const width = Math.min(320, Math.max(180, w >= hh ? 320 : (320 * w) / hh));
  return h('button.media', { type: 'button', 'aria-label': m.type === 'video' ? 'Abrir vídeo' : 'Abrir foto', style: `width:${width}px;aspect-ratio:${Math.min(2.2, Math.max(0.65, w / hh))}`, onclick: () => !m.pending && document.dispatchEvent(new CustomEvent('open-media', { detail: m })) }, inner);
}
/** Miniatura que veio junto com o vídeo; o vídeo inteiro só é baixado ao abrir. */
export const videoThumb = (m) => (m.localUrl ? h('video', { src: m.localUrl + '#t=0.1', preload: 'metadata', muted: true, playsInline: true }) : m.meta.thumb ? h('img', { src: fileUrl(m.media) + '?thumb', alt: 'Vídeo', loading: 'lazy' }) : h('span.no-thumb'));
const BODY = {
  image: (m) => mediaBox(m, h('img', { src: m.localUrl || fileUrl(m.media), alt: m.text || 'Foto', loading: 'lazy' })),
  video: (m) => mediaBox(m, [videoThumb(m), h('span.play-over', icon('play', 28)), m.meta.duration && h('span.dur', clock(m.meta.duration))]),
  sticker: (m) => h('div.sticker-box',
    h('button.sticker-img', { type: 'button', 'aria-label': 'Figurinha', onclick: () => stickerDialog(m) }, stickerArt({ file: m.media, url: m.localUrl, lottie: m.meta.lottie })),
    m.meta.sound && h('button.sticker-snd', { type: 'button', 'aria-label': 'Tocar o som', onclick: () => playSticker(m.media) }, icon('volume-2', 16))),
  audio: (m) => h('div.audio-row', m.meta.voice && userAvatar(m.senderId, 40), audioView(m.media || m.clientId, m.meta, m.localUrl)),
  document: (m) => h('a.doc', { href: m.media ? fileUrl(m.media, true) : '#', download: m.media?.name ?? '' }, h('span.doc-ic', icon('file-text')), h('span', h('b', m.media?.name ?? m.localName ?? 'Documento'), h('small', [ext(m.media?.name ?? m.localName), m.media && bytes(m.media.size)].filter(Boolean).join(' · '))), icon('download', 18)),
  location: (m) => h('a.location', { href: `https://www.openstreetmap.org/?mlat=${m.meta.lat}&mlon=${m.meta.lng}#map=16/${m.meta.lat}/${m.meta.lng}`, target: '_blank', rel: 'noopener noreferrer' }, h('span.map', icon('map-pin', 34)), h('b', m.meta.live ? 'Localização em tempo real' : 'Localização'), h('small', `${(m.meta.lat ?? 0).toFixed(5)}, ${(m.meta.lng ?? 0).toFixed(5)} · abrir no mapa`)),
  contact: (m) => h('div.contact-card', h('div.contact-top', h('span.avatar', { style: `--s:42px;--c:${colorOf(m.meta.name.length)}` }, m.meta.name[0].toUpperCase()), h('span', h('b', m.meta.name), h('small', fmtPhone(m.meta.phone)))), h('div.contact-acts',
    h('button', { type: 'button', disabled: !m.meta.phone, onclick: () => document.dispatchEvent(new CustomEvent('open-phone', { detail: m.meta.phone })) }, 'Conversar'),
    h('button', { type: 'button', disabled: !m.meta.phone, onclick: () => document.dispatchEvent(new CustomEvent('save-contact', { detail: m.meta })) }, 'Salvar contato'))),
  poll: pollView,
};
const ext = (n = '') => (n.includes('.') ? n.split('.').pop().toUpperCase().slice(0, 6) : '');

function stickerDialog(m) {
  if (m.pending) return;
  const hush = m.meta.sound && playSticker(m.media);
  const d = dialog('Figurinha', stickerArt({ file: m.media, lottie: m.meta.lottie }, 'sticker-big'), {
    cls: 'small',
    actions: [
      { label: 'Remover das minhas', run: () => attempt(() => api.put(`/stickers/${m.media.id}`, { on: false }), 'Removida') },
      { label: 'Salvar figurinha', kind: 'primary', run: () => attempt(() => api.put(`/stickers/${m.media.id}`, { on: true }), 'Figurinha salva') },
    ],
  });
  if (hush) d.el.addEventListener('close', hush);
  return d;
}
function pollView(m) {
  const votes = m.votes ?? [];
  const mine = votes.filter((v) => v.userId === state.me.id).map((v) => v.opt);
  const people = new Set(votes.map((v) => v.userId)).size;
  return h('div.poll', h('b.poll-q', rich(m.text)), h('small', m.meta.multi ? 'Escolha uma ou mais opções' : 'Escolha uma opção'),
    m.meta.options.map((o, i) => {
      const n = votes.filter((v) => v.opt === i);
      const on = mine.includes(i);
      return h('button.poll-opt', {
        type: 'button', role: m.meta.multi ? 'checkbox' : 'radio', 'aria-checked': String(on), class: on ? 'on' : '', disabled: !!m.pending,
        onclick: () => attempt(() => api.put(`/messages/${m.id}/vote`, { options: on ? mine.filter((x) => x !== i) : m.meta.multi ? [...mine, i] : [i] })),
      }, h('span.poll-line', h('span.dot', on && icon('check', 14)), h('span.poll-label', o), h('span.poll-n', n.length)), h('span.bar', h('i', { style: `width:${people ? (n.length / people) * 100 : 0}%` })));
    }),
    h('button.poll-votes', { type: 'button', disabled: !votes.length, onclick: () => dialog('Votos', m.meta.options.map((o, i) => h('section.votes', h('h3', o), votes.filter((v) => v.opt === i).map((v) => h('div.row.static', userAvatar(v.userId, 34), h('span', nameOf(v.userId)))), !votes.some((v) => v.opt === i) && h('p.muted', 'Nenhum voto')))) }, votes.length ? 'Ver votos' : 'Ainda sem votos'));
}
function onceView(m) {
  const mine = m.senderId === state.me.id;
  const label = `${{ video: 'Vídeo', audio: 'Áudio' }[m.type] ?? 'Foto'} de visualização única`;
  return h('button.once', { type: 'button', disabled: true }, h('span.once-ic', '1'), label, !mine && h('small', 'Abra no celular para ver'));
}

export function quote(r, onclick) {
  if (!r) return null;
  if (r.deleted) return h('div.quote', h('span.muted', 'Mensagem indisponível'));
  return h('button.quote', { type: 'button', style: `--c:${colorOf(r.senderId)}`, onclick }, h('span', h('b', nameOf(r.senderId)), h('span.quote-t', snippet(r))), ['image', 'sticker'].includes(r.type) && r.media && h('img', { src: fileUrl(r.media), alt: '' }));
}

/** Monta a bolha inteira. `cb` traz as ações da conversa. */
export function bubble(m, { group, cont, cb }) {
  if (m.type === 'system') return h('div.msg.system', { data: { id: m.id } }, h('span', systemText(m)));
  const mine = m.senderId === state.me.id;
  const el = h('div.msg', { class: [mine ? 'mine' : 'theirs', cont ? 'cont' : '', 't-' + m.type].join(' '), data: { id: m.id ?? '', client: m.clientId ?? '' } });
  const foot = h('span.foot', m.starred && icon('star', 12), m.pinned && icon('pin', 12), m.expiresAt && icon('timer', 12), m.editedAt && 'editada', time(m.createdAt), mine && m.type !== 'call' && !m.deleted && tickIcon(m.failed ? 'failed' : m.pending ? 'pending' : m.tick));
  const b = h('div.bubble');
  const big = m.type === 'text' && !m.reply && !m.deleted && !m.meta.status ? emojiCount(m.text) : 0;
  if (big && big <= 3) el.classList.add('jumbo');
  if (group && !mine && !cont) b.append(h('button.sender', { type: 'button', style: `--c:${colorOf(m.senderId)}`, onclick: () => cb.openUser(m.senderId) }, nameOf(m.senderId), h('small', pushName(m.senderId))));
  if (m.deleted) b.append(h('span.gone', icon('ban', 16), mine ? 'Você apagou esta mensagem' : 'Mensagem apagada'));
  else if (m.type === 'call') {
    const c = callText(m);
    b.append(h('div.call-msg', { class: c.missed ? 'missed' : '' }, h('span.call-ic', icon(c.icon)), h('span', h('b', c.text), h('small', c.live ? `${c.sub} — atenda no celular` : c.sub || (m.meta.duration != null ? clock(m.meta.duration) : 'Retorne pelo celular')))));
  } else {
    if (m.forwarded) b.append(h('span.fwd', icon('forward', 14), 'Encaminhada'));
    if (m.meta.status) b.append(h('div.quote', { style: `--c:${colorOf(m.meta.status.userId)}` }, h('span', h('b', `${nameOf(m.meta.status.userId)} · Status`), h('span.quote-t', m.meta.status.text || { image: 'Foto', video: 'Vídeo' }[m.meta.status.type]))));
    if (m.reply) b.append(quote(m.reply, () => m.reply.id && cb.jump(m.reply.id)));
    if (m.viewOnce) b.append(onceView(m));
    else if (BODY[m.type]) b.append(BODY[m.type](m));
    if (m.text && m.type !== 'poll') {
      const long = m.text.length > 1200;
      const t = h('div.text', { dir: 'auto' }, rich(long ? m.text.slice(0, 1000) + '…' : m.text));
      if (long) t.append(h('button.more', { type: 'button', onclick: () => t.replaceChildren(...rich(m.text)) }, 'Ler mais'));
      b.append(t);
    }
    if (m.pending && m.progress != null && !m.failed) b.append(h('div.progress', h('i', { style: `width:${m.progress * 100}%` })));
    if (m.failed) b.append(h('div.failed', h('span', m.failed), h('button', { type: 'button', onclick: () => cb.retry(m) }, 'Tentar de novo'), h('button', { type: 'button', onclick: () => cb.discard(m) }, 'Descartar')));
  }
  b.append(foot);
  if (!m.pending && !m.deleted) b.append(iconBtn('chevron-down', 'Opções da mensagem', (e) => { const r = e.currentTarget.getBoundingClientRect(); cb.menu(m, r.left, r.bottom); }, { class: 'opts' }));
  const col = h('div.col', b);
  if (m.reactions?.length) {
    const kinds = [...new Set(m.reactions.map((r) => r.emoji))];
    col.append(h('button.reacts', { type: 'button', 'aria-label': 'Ver reações', onclick: () => cb.reactions(m) }, kinds.slice(0, 4).join(''), m.reactions.length > 1 && h('small', m.reactions.length)));
  }
  add(el, [group && !mine && h('span.ava', !cont && userAvatar(m.senderId, 30)), col]);
  return el;
}
const add = (el, kids) => el.append(...kids.filter(Boolean));

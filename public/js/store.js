import { fmtPhone, h, icon, fileUrl } from './util.js';

export const state = {
  me: null, chats: new Map(), users: new Map(), contacts: [], statuses: [], maxUpload: 1e8,
  typing: new Map(), // chatId -> Map(userId -> {kind, timer})
  chatId: null, tab: 'chats', connected: false, link: 'connecting', outbox: [],
};

const bus = new EventTarget();
export function on(t, fn) {
  const l = (e) => fn(e.detail);
  bus.addEventListener(t, l);
  return () => bus.removeEventListener(t, l);
}
export const emit = (t, d) => bus.dispatchEvent(new CustomEvent(t, { detail: d }));

export function putUsers(list = []) {
  for (const u of list) state.users.set(u.id, u);
}
export const user = (id) => state.users.get(id) ?? { id, name: '', phone: '', about: '' };
/** Nome salvo nos contatos; senão, o número completo. */
export function nameOf(id, { me = 'Você' } = {}) {
  if (id === state.me.id && me) return me;
  const u = user(id);
  return u.contactName || fmtPhone(u.phone) || (u.name ? '~' + u.name : 'Desconhecido');
}
/** ~Nome que a pessoa escolheu, para quem não está nos contatos. */
export const pushName = (id) => { const u = user(id); return !u.contactName && u.phone && u.name && id !== state.me.id ? '~' + u.name : ''; };
export const chatTitle = (c) => (c.type === 'group' ? c.name : c.peerId === state.me.id ? 'Você (anotações)' : nameOf(c.peerId));
export const isMuted = (c) => c.mutedUntil > Date.now();

const HUES = ['#c2410c', '#0f766e', '#7c3aed', '#be185d', '#1d4ed8', '#4d7c0f', '#a16207', '#0e7490'];
export const colorOf = (id) => HUES[id % HUES.length];
export function avatar(file, label, id = 0, size = 46, group = false) {
  const el = h('span.avatar', { style: `--s:${size}px;--c:${colorOf(id)}` });
  if (file) el.append(h('img', { src: fileUrl(file), alt: '', loading: 'lazy' }));
  else {
    const letters = label.replace(/^~/, '').match(/^\p{L}|(?<=\s)\p{L}/gu);
    el.append(group ? icon('users', size * 0.5) : letters ? letters.slice(0, 2).join('').toUpperCase() : icon('user', size * 0.5));
  }
  return el;
}
export const userAvatar = (id, size) => {
  const u = id === state.me.id ? state.me : user(id);
  return avatar(u.avatar, u.contactName || u.name || '', id, size);
};
export const chatAvatar = (c, size) => (c.type === 'group' ? avatar(c.avatar, '', c.id, size, true) : userAvatar(c.peerId, size));

export const MEDIA_LABEL = { image: ['image', 'Foto'], video: ['video', 'Vídeo'], audio: ['mic', 'Áudio'], document: ['file-text', 'Documento'], sticker: ['sticker', 'Figurinha'], location: ['map-pin', 'Localização'], contact: ['user', 'Contato'], poll: ['chart-bar', 'Enquete'] };
export const plainText = (t) => t.replace(/@\[(\d+)\]/g, (_, id) => '@' + (Number(id) === state.me.id ? state.me.name : nameOf(Number(id)))).replace(/```|(?<!\w)[*_~`]|[*_~`](?!\w)/g, '');

export function systemText(m) {
  const { event, targets = [], name, secs, on: flag } = m.meta;
  const me = m.senderId === state.me.id;
  const who = nameOf(m.senderId);
  const them = targets.map((t) => nameOf(t)).join(', ');
  const v = (a, b) => `${who} ${me ? b ?? a : a}`;
  switch (event) {
    case 'created': return `${v('criou')} o grupo “${name}”`;
    case 'renamed': return `${v('mudou')} o nome do grupo para “${name}”`;
    case 'description': return `${v('mudou')} a descrição do grupo`;
    case 'photo': return `${v('mudou')} a foto do grupo`;
    case 'added': return `${v('adicionou')} ${them}`;
    case 'left': return `${them || who} saiu do grupo`;
    case 'removed': return `${v('removeu')} ${them}`;
    case 'joined': return `${v('entrou')} no grupo`;
    case 'promoted': return `${v('tornou')} ${them} admin`;
    case 'demoted': return `${v('tirou')} ${them} da administração`;
    case 'pinned': return `${v('fixou')} uma mensagem`;
    case 'disappear': return secs ? `${v('ativou')} mensagens temporárias (${DURATION[secs] ?? `${Math.round(secs / 86400)} dias`})` : `${v('desativou')} as mensagens temporárias`;
    case 'adminsSend': return `${v('definiu')}: ${flag ? 'só admins enviam mensagens' : 'todos enviam mensagens'}`;
    case 'adminsEdit': return `${v('definiu')}: ${flag ? 'só admins editam os dados' : 'todos editam os dados'}`;
    default: return '';
  }
}
export const DURATION = { 86400: '24 horas', 604800: '7 dias', 7776000: '90 dias' };

export function callText(m) {
  const video = m.meta.kind === 'video' ? 'de vídeo' : 'de voz';
  const mine = m.senderId === state.me.id;
  const joined = m.meta.joined?.includes(state.me.id);
  if (m.meta.state === 'ringing') return { icon: mine ? 'phone-outgoing' : 'phone-incoming', text: `Chamada ${video}`, sub: 'Chamando…', live: true };
  if (m.meta.state === 'ongoing') return { icon: 'phone', text: `Chamada ${video}`, sub: 'Em andamento', live: true };
  if (mine) return { icon: 'phone-outgoing', text: `Chamada ${video}`, sub: m.meta.state === 'ended' ? null : m.meta.state === 'declined' ? 'Recusada' : 'Não atendida' };
  if (!joined) return { icon: 'phone-missed', text: `Chamada ${video} ${m.meta.state === 'declined' ? 'recusada' : 'perdida'}`, missed: true };
  return { icon: 'phone-incoming', text: `Chamada ${video}` };
}

/** Conteúdo curto de uma mensagem, para a lista, respostas e fixadas. */
export function snippet(m) {
  if (m.deleted) return [icon('ban', 15), 'Mensagem apagada'];
  if (m.type === 'system') return [systemText(m)];
  if (m.type === 'call') { const c = callText(m); return [icon(c.icon, 15), c.text]; }
  if (m.viewOnce) return [icon('eye', 15), 'Visualização única'];
  const l = MEDIA_LABEL[m.type];
  const text = plainText(m.text ?? '');
  return [l && icon(l[0], 15), m.type === 'document' ? text || m.media?.name : m.type === 'contact' ? m.meta.name : text || l?.[1]];
}
export const tickIcon = (t) => h('span.tick', { class: t, title: { sent: 'Enviada', delivered: 'Entregue', read: 'Lida', pending: 'Enviando', failed: 'Não enviada' }[t] }, icon({ sent: 'check', pending: 'clock', failed: 'circle-alert' }[t] ?? 'check-check', 16));

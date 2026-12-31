import { customize } from './customize.js';
import { attempt, bytes, chooseBox, confirmBox, copy, dialog, fileUrl, fmtPhone, h, icon, iconBtn, menuAt, plural, promptBox, relTime } from './util.js';
import { api } from './api.js';
import { DURATION, chatAvatar, chatTitle, isMuted, nameOf, pushName, putUsers, state, user, userAvatar } from './store.js';
import { openDirect } from './sync.js';
import { blockUser, clearChat, disappearing } from './chat.js';
import { contactDialog, go, muteMenu, pickContacts, uploadAvatar } from './dialogs.js';
import { rich, videoThumb, viewer } from './bubble.js';

const item = (ic, label, sub, fn, kind) => h('button.row.item', { type: 'button', class: kind, onclick: fn, disabled: !fn }, icon(ic, 20), h('span.row-main', h('b', label), sub && h('small', sub)));

/** Painel lateral com os dados da conversa. */
export function infoPane(chat, close) {
  const c = state.chats.get(chat.id) ?? chat;
  const group = c.type === 'group';
  const u = group ? null : c.peerId === state.me.id ? { ...state.me, contactName: null } : user(c.peerId);
  const admin = c.role === 'admin' && !c.left;
  const canEdit = group && !c.left && (admin || !c.adminsEdit);
  const patch = (b) => attempt(() => api.patch(`/chats/${c.id}`, b));
  const self = u?.id === state.me.id;

  return h('aside.info', h('header.chat-head', iconBtn('x', 'Fechar', close), h('b', group ? 'Dados do grupo' : 'Dados do contato')), h('div.scroll',
    h('div.hero',
      canEdit ? h('button.pic.has', { type: 'button', 'aria-label': 'Trocar foto do grupo', onclick: async () => { const id = await attempt(uploadAvatar); if (id && id !== true) patch({ avatar: id }); } }, chatAvatar(c, 120), h('span.pic-ic', icon('camera', 18)))
        : h('button.pic.has', { type: 'button', 'aria-label': 'Ver foto', onclick: () => (group ? c.avatar : u.avatar) && dialog(chatTitle(c), h('img.full', { src: `/api/photo/${group ? 'chat/' + c.id : 'person/' + u.id}`, alt: 'Foto de perfil', onerror: (e) => { const small = fileUrl(group ? c.avatar : u.avatar); if (!e.target.src.endsWith(small)) e.target.src = small; } }), { cls: 'small' }) }, chatAvatar(c, 120)),
      h('h2', chatTitle(c), canEdit && iconBtn('pencil', 'Mudar nome', async () => { const v = await promptBox('Nome do grupo', { value: c.name }); if (v?.trim()) patch({ name: v }); })),
      group ? h('p.muted', `Grupo · ${plural(c.members.length, 'participante', 'participantes')}`) : u.phone && h('button.big-phone', { type: 'button', title: 'Copiar número', onclick: () => copy(u.phone) }, fmtPhone(u.phone), icon('copy', 16)),
      !group && pushName(u.id) && h('p.muted', pushName(u.id)),
      !group && u.lastSeen && !u.online && h('p.muted', `Visto por último ${relTime(u.lastSeen)}`),
      !group && !self && u.phone && h('div.hero-acts', h('button.btn', { type: 'button', onclick: () => contactDialog({ phone: u.phone, name: u.contactName || u.name, fixed: !!u.contactName }) }, icon(u.contactName ? 'pencil' : 'user-plus', 18), u.contactName ? 'Editar' : 'Salvar'))),
    (group || u.about) && h('section.card', h('h3', group ? 'Descrição' : 'Recado'), h('p', rich(group ? c.description || 'Sem descrição' : u.about)), canEdit && h('button.link', { type: 'button', onclick: async () => { const v = await promptBox('Descrição do grupo', { value: c.description, max: 1000, multiline: true }); if (v != null) patch({ description: v }); } }, 'Editar descrição')),
    h('section.card',
      item('image', 'Mídia, documentos e links', null, () => gallery(c)),
      item(isMuted(c) ? 'bell-off' : 'bell', 'Notificações', isMuted(c) ? 'Silenciadas' : 'Ativas', () => muteMenu(c)),
      window.MyMSSApp?.chatNotices && item('bell', 'Som desta conversa', 'Toque e vibração próprios', () => window.MyMSSApp.chatNotices(String(c.id), chatTitle(c))),
      item('palette', 'Aparência', 'Cores e fundo só desta conversa', () => customize(c.id)),
      !c.left && item('timer', 'Mensagens temporárias', c.disappear ? DURATION[c.disappear] : 'Desativadas', group && !admin && c.adminsEdit ? null : () => disappearing(c))),
    group && admin && h('section.card', h('h3', 'Permissões'),
      item('message-circle', 'Quem envia mensagens', c.adminsSend ? 'Só admins' : 'Todos', async () => { const v = await chooseBox('Quem envia mensagens', [[false, 'Todos'], [true, 'Só admins']], c.adminsSend); if (v != null) patch({ adminsSend: v }); }),
      item('pencil', 'Quem edita os dados do grupo', c.adminsEdit ? 'Só admins' : 'Todos', async () => { const v = await chooseBox('Quem edita os dados', [[false, 'Todos'], [true, 'Só admins']], c.adminsEdit); if (v != null) patch({ adminsEdit: v }); }),
      item('link', 'Copiar link de convite', null, () => copyInvite(c)),
      item('refresh-cw', 'Redefinir link', 'O link antigo para de funcionar', async () => { if (await confirmBox('Redefinir link?', 'Quem tiver o link antigo não consegue mais entrar.', 'Redefinir')) attempt(() => api.post(`/chats/${c.id}/invite`), 'Link novo criado'); })),
    group && h('section.card', h('h3', plural(c.members.length, 'participante', 'participantes')),
      admin && item('user-plus', 'Adicionar participantes', null, async () => {
        const list = await pickContacts('Adicionar ao grupo', { action: 'Adicionar', exclude: c.members.map((m) => m.id) });
        if (!list) return;
        const r = await attempt(() => api.post(`/chats/${c.id}/members`, { ids: list.map((x) => x.userId) }));
        if (r?.refused.length) dialog('Convite necessário', h('p', `${r.refused.map((id) => nameOf(id)).join(', ')} só entra em grupos por convite. Envie o link do grupo.`), { cls: 'small', actions: [{ label: 'Copiar link', kind: 'primary', run: () => copyInvite(c) }] });
      }),
      c.members.map((m) => h('button.row', { type: 'button', onclick: (e) => m.id !== state.me.id && menuAt(e, [
        ['message-circle', 'Conversar', async () => { const d = await attempt(() => openDirect({ userId: m.id })); if (d) go(d.id); }],
        !user(m.id).contactName && user(m.id).phone && ['user-plus', 'Salvar contato', () => contactDialog({ phone: user(m.id).phone, name: user(m.id).name })],
        admin && ['badge-check', m.role === 'admin' ? 'Tirar da administração' : 'Tornar admin', () => attempt(() => api.patch(`/chats/${c.id}/members/${m.id}`, { role: m.role === 'admin' ? 'member' : 'admin' }))],
        admin && ['x', 'Remover do grupo', async () => { if (await confirmBox(`Remover ${nameOf(m.id)}?`, 'A pessoa deixa de receber as mensagens do grupo.', 'Remover', 'danger')) attempt(() => api.del(`/chats/${c.id}/members/${m.id}`)); }, 'danger'],
      ]) }, userAvatar(m.id, 40), h('span.row-main', h('b', nameOf(m.id)), h('small', pushName(m.id) || (m.id === state.me.id ? state.me.about : user(m.id).about))), m.role === 'admin' && h('span.tag', 'Admin')))),
    h('section.card',
      item('eraser', 'Limpar conversa', null, () => clearChat(c), 'danger'),
      !group && !self && item('ban', u.blocked ? 'Desbloquear' : 'Bloquear', null, () => (u.blocked ? attempt(() => api.put(`/blocks/${u.id}`, { on: false }), 'Desbloqueado') : blockUser(u.id)), 'danger'),
      !group && u.contactName && item('user', 'Remover dos contatos', null, async () => { if (await confirmBox('Remover contato?', 'A conversa continua salva.', 'Remover', 'danger')) attempt(() => api.del('/contacts/' + u.id), 'Contato removido'); }, 'danger'),
      group && !c.left && item('log-out', 'Sair do grupo', null, async () => { if (await confirmBox('Sair do grupo?', 'Você para de receber as mensagens deste grupo.', 'Sair', 'danger')) attempt(() => api.del(`/chats/${c.id}/members/${state.me.id}`)); }, 'danger'),
      (!group || c.left) && item('trash-2', 'Apagar conversa', null, () => clearChat(c, true), 'danger'))));
}

const copyInvite = async (c) => { const r = await attempt(() => api.get(`/chats/${c.id}/invite`)); if (r) copy(r.link); };
async function gallery(c) {
  const box = h('div');
  const tabs = h('div.chips.tabs');
  const show = async (kind) => {
    [...tabs.children].forEach((t) => t.classList.toggle('on', t.dataset.kind === kind));
    box.replaceChildren(h('span.spin'));
    const r = await attempt(() => api.get(`/chats/${c.id}/gallery?kind=${kind}`));
    if (!r) return;
    putUsers(r.users);
    const open = (m) => { d.close(); document.dispatchEvent(new CustomEvent('open-chat', { detail: { id: c.id, jump: m.id } })); };
    box.replaceChildren(!r.messages.length ? h('p.muted', 'Nada por aqui ainda.') : kind === 'media'
      ? h('div.gallery', r.messages.map((m) => h('button', { type: 'button', 'aria-label': 'Abrir mídia', onclick: () => viewer(m, [...r.messages].reverse()) }, m.type === 'video' ? [videoThumb(m), h('span.play-over', icon('play', 20))] : h('img', { src: fileUrl(m.media), alt: '', loading: 'lazy' }))))
      : h('div', r.messages.map((m) => (kind === 'docs'
        ? h('a.row', { href: fileUrl(m.media, true) }, icon('file-text'), h('span.row-main', h('b', m.media.name), h('small', `${bytes(m.media.size)} · ${nameOf(m.senderId)}`)))
        : h('div.row.static', icon('link'), h('span.row-main', rich(m.text), h('small', nameOf(m.senderId))), iconBtn('chevron-right', 'Ir para a mensagem', () => open(m)))))));
  };
  tabs.append(...[['media', 'Mídia'], ['docs', 'Documentos'], ['links', 'Links']].map(([k, l]) => h('button', { type: 'button', data: { kind: k }, onclick: () => show(k) }, l)));
  const d = dialog('Mídia, documentos e links', [tabs, box]);
  show('media');
}

import { look, setLook } from './look.js';
import { attempt, chooseBox, countryOf, dialog, fmtPhone, h, icon, norm, phoneInput, pickFiles, plural, resizeImage, toast, uid } from './util.js';
import { api, upload } from './api.js';
import { avatar, chatAvatar, chatTitle, nameOf, state, user, userAvatar } from './store.js';
import { openDirect, putChat } from './sync.js';

export const go = (chatId) => document.dispatchEvent(new CustomEvent('open-chat', { detail: chatId }));

export async function openPhone(phone) {
  const r = await attempt(() => api.get('/lookup?phone=' + encodeURIComponent(phone)));
  if (!r) return;
  if (r.user) return go((await openDirect({ userId: r.user.id })).id);
  dialog('Número sem WhatsApp', h('p', h('b', fmtPhone(r.phone)), ' não tem WhatsApp. Confira se o número está completo e correto.'), { cls: 'small', actions: [{ label: 'Entendi', kind: 'primary' }] });
}
export function contactDialog({ name = '', phone = '', fixed = false } = {}) {
  const n = h('input', { value: name, maxLength: 100, autocomplete: 'off', placeholder: 'Nome do contato' });
  const p = phoneInput({ value: phone, country: (phone && countryOf(phone)) || countryOf(state.me.phone) });
  dialog(fixed ? 'Editar contato' : 'Novo contato', [h('label.field', h('span', 'Nome'), n), fixed ? h('p.big-phone', fmtPhone(phone)) : p.el], { cls: 'small', actions: [{ label: 'Cancelar' }, { label: 'Salvar', kind: 'primary', run: async () => {
    const num = fixed ? phone : p.value();
    if (!n.value.trim()) return toast('Dê um nome ao contato', 'bad'), false;
    if (!num) return toast('Digite o número completo, com DDD', 'bad'), false;
    const r = await attempt(() => api.post('/contacts', { phone: num, name: n.value }), 'Contato salvo');
    if (!r) return false;
  } }] });
  if (!fixed) n.focus();
}

/** Escolhe contatos. `all` inclui quem não está no app. Resolve para lista ou null. */
export function pickContacts(title, { action = 'Continuar', exclude = [], all = false } = {}) {
  return new Promise((resolve) => {
    const chosen = new Map();
    let result = null;
    const people = new Map(state.contacts.filter((c) => all || c.userId).map((c) => [c.phone, c]));
    // Pessoas com quem já existe conversa também podem ser escolhidas, mesmo sem salvar.
    for (const c of state.chats.values()) if (c.type === 'direct' && c.peerId !== state.me.id) { const u = user(c.peerId); if (u.phone && !people.has(u.phone)) people.set(u.phone, { phone: u.phone, name: nameOf(u.id), userId: u.id }); }
    const list = [...people.values()].filter((c) => !exclude.includes(c.userId));
    const box = h('div.pick');
    const chips = h('div.chips');
    const search = h('input', { type: 'search', placeholder: 'Buscar nome ou número', 'aria-label': 'Buscar', oninput: () => paint() });
    const paint = () => {
      const q = norm(search.value);
      const digits = q.replace(/\D/g, '');
      box.replaceChildren(...list.filter((c) => norm(c.name).includes(q) || (digits && c.phone.includes(digits))).map((c) => {
        const on = chosen.has(c.phone);
        return h('button.row', { type: 'button', role: 'checkbox', 'aria-checked': String(on), onclick: () => { on ? chosen.delete(c.phone) : chosen.set(c.phone, c); paint(); } },
          c.userId ? userAvatar(c.userId, 40) : avatar(null, c.name, 3, 40), h('span.row-main', h('b', c.name), h('small', fmtPhone(c.phone))), h('span.box', { class: on ? 'on' : '' }, on && icon('check', 14)));
      }));
      if (!box.children.length) box.append(h('p.muted', list.length ? 'Ninguém encontrado' : 'Adicione contatos primeiro.'));
      chips.textContent = chosen.size ? plural(chosen.size, 'escolhido', 'escolhidos') : '';
    };
    paint();
    dialog(title, [h('div.field', search), chips, box], { actions: [{ label: action, kind: 'primary', run: () => { if (!chosen.size) return toast('Escolha pelo menos uma pessoa', 'bad'), false; result = [...chosen.values()]; } }], onclose: () => resolve(result) });
  });
}

export async function uploadAvatar() {
  const [f] = await pickFiles({ accept: 'image/*' });
  if (!f) return null;
  const { blob } = await resizeImage(f, 640, { square: true });
  return (await upload(blob, 'foto.jpg')).id;
}

export async function newGroup() {
  const people = await pickContacts('Novo grupo', { action: 'Avançar' });
  if (!people) return;
  let file = null;
  const name = h('input', { maxLength: 100, placeholder: 'Ex.: Família', autocomplete: 'off' });
  const pic = h('button.pic', { type: 'button', 'aria-label': 'Foto do grupo', onclick: async () => { const id = await attempt(uploadAvatar); if (id && id !== true) { file = id; pic.replaceChildren(avatar(id, '', 1, 84)); } } }, icon('camera', 28));
  dialog('Novo grupo', [pic, h('label.field', h('span', 'Nome do grupo'), name), h('p.muted', plural(people.length, 'pessoa', 'pessoas') + ': ' + people.map((p) => p.name).join(', '))], { cls: 'small', actions: [{ label: 'Criar grupo', kind: 'primary', run: async () => {
    if (!name.value.trim()) return toast('Dê um nome ao grupo', 'bad'), false;
    const r = await attempt(() => api.post('/chats/group', { name: name.value, avatar: file, members: people.map((p) => p.userId) }));
    if (!r) return false;
    putChat(r);
    if (r.refused.length) toast(`${plural(r.refused.length, 'pessoa não permite', 'pessoas não permitem')} ser adicionada a grupos. Envie o link de convite.`);
    go(r.chat.id);
  } }] });
  name.focus();
}

export function newChat() {
  dialog('Nova conversa', (close) => {
    const p = phoneInput({ country: countryOf(state.me.phone) });
    const act = (ic, label, fn) => h('button.row.act', { type: 'button', onclick: () => { close(); fn(); } }, h('span.act-ic', icon(ic)), label);
    const list = h('div');
    const paint = (q = '') => list.replaceChildren(...state.contacts.filter((c) => norm(c.name).includes(norm(q)) || c.phone.includes(q.replace(/\D/g, '') || '#')).map((c) => h('button.row', { type: 'button', onclick: () => { close(); openPhone(c.phone); } }, c.userId ? userAvatar(c.userId, 42) : avatar(null, c.name, 3, 42), h('span.row-main', h('b', c.name), h('small', fmtPhone(c.phone))))));
    paint();
    return [
      h('form.dial-form', { onsubmit: (e) => { e.preventDefault(); const v = p.value(); if (!v) return toast('Digite o número completo, com DDD', 'bad'); close(); openPhone(v); } }, p.el, h('button.btn.primary', { type: 'submit' }, 'Conversar com este número')),
      act('users', 'Novo grupo', newGroup), act('user-plus', 'Novo contato', () => contactDialog()),
      act('message-circle', 'Anotações para mim', async () => { const c = await attempt(() => openDirect({ userId: state.me.id })); if (c) go(c.id); }),
      h('h3.sec', 'Contatos'), h('div.field', h('input', { type: 'search', placeholder: 'Buscar contato', 'aria-label': 'Buscar contato', oninput: (e) => paint(e.target.value) })), list,
      !state.contacts.length && h('p.muted', 'Seus contatos do celular aparecem aqui quando a sincronização terminar.'),
    ];
  });
}

/** Lista de conversas com busca; as marcadas entram em `chosen`. */
function chatPicker(chosen, allowed = () => true) {
  const chats = [...state.chats.values()].filter(allowed).sort((a, b) => (b.last?.id ?? 0) - (a.last?.id ?? 0));
  const box = h('div.pick');
  const paint = (q = '') => box.replaceChildren(...chats.filter((c) => norm(chatTitle(c)).includes(norm(q))).map((c) => h('button.row', { type: 'button', role: 'checkbox', 'aria-checked': String(chosen.has(c.id)), onclick: () => { chosen.has(c.id) ? chosen.delete(c.id) : chosen.add(c.id); paint(q); } }, chatAvatar(c, 40), h('span.row-main', h('b', chatTitle(c))), h('span.box', { class: chosen.has(c.id) ? 'on' : '' }, chosen.has(c.id) && icon('check', 14)))));
  paint();
  return [h('div.field', h('input', { type: 'search', placeholder: 'Buscar conversa', 'aria-label': 'Buscar conversa', oninput: (e) => paint(e.target.value) })), box];
}
/** Cria ou muda uma lista própria de conversas (Trabalho, Família…). */
export function listDialog(old, done) {
  const chosen = new Set(old?.chats ?? []);
  const name = h('input', { maxLength: 24, value: old?.name ?? '', placeholder: 'Ex.: Trabalho', autocomplete: 'off' });
  const rest = () => look.lists.filter((l) => l.id !== old?.id);
  dialog(old ? 'Editar lista' : 'Nova lista', [h('label.field', h('span', 'Nome da lista'), name), chatPicker(chosen, (c) => c.last || c.type === 'group')], { actions: [
    old && { label: 'Apagar lista', kind: 'danger', run: () => { setLook({ lists: rest() }); done(null); } },
    { label: 'Salvar', kind: 'primary', run: () => {
      if (!name.value.trim()) return toast('Dê um nome à lista', 'bad'), false;
      const l = { id: old?.id ?? uid(), name: name.value.trim(), chats: [...chosen] };
      setLook({ lists: old ? look.lists.map((x) => (x.id === l.id ? l : x)) : [...look.lists, l] });
      done(l.id);
    } }].filter(Boolean) });
}
export function forwardDialog(ids, done) {
  const chosen = new Set();
  const list = chatPicker(chosen, (c) => !c.left && !(c.adminsSend && c.role !== 'admin'));
  dialog('Encaminhar para…', list, { actions: [{ label: 'Encaminhar', kind: 'primary', run: async () => {
    if (!chosen.size) return toast('Escolha uma conversa', 'bad'), false;
    const r = await attempt(() => api.post('/forward', { ids, chatIds: [...chosen] }));
    if (!r) return false;
    toast(r.errors.length ? `Encaminhada em parte: ${r.errors[0]}` : 'Encaminhada');
    done?.();
    if (chosen.size === 1) go([...chosen][0]);
  } }] });
}

export function pollDialog(done) {
  const q = h('input', { maxLength: 300, placeholder: 'Faça uma pergunta' });
  const opts = h('div.poll-form');
  const addOpt = () => { if (opts.children.length < 12) opts.append(h('input', { maxLength: 100, placeholder: `Opção ${opts.children.length + 1}`, 'aria-label': `Opção ${opts.children.length + 1}`, oninput: () => { if (opts.lastChild.value) addOpt(); } })); };
  addOpt();
  addOpt();
  const multi = h('input', { type: 'checkbox' });
  dialog('Criar enquete', [h('label.field', h('span', 'Pergunta'), q), h('div.field', h('span', 'Opções'), opts), h('label.check', multi, 'Permitir várias respostas')], { cls: 'small', actions: [{ label: 'Enviar', kind: 'primary', run: () => {
    const options = [...new Set([...opts.children].map((i) => i.value.trim()).filter(Boolean))];
    if (!q.value.trim() || options.length < 2) return toast('Escreva a pergunta e pelo menos 2 opções diferentes', 'bad'), false;
    done({ question: q.value.trim(), options, multi: multi.checked });
  } }] });
  q.focus();
}

export async function joinInvite(code) {
  const g = await attempt(() => api.get('/invite/' + encodeURIComponent(code)));
  if (!g) return;
  if (g.joined) return go(g.id);
  dialog('Convite para grupo', h('div.center', avatar(g.avatar, '', g.id, 84, true), h('h3', g.name), h('p.muted', plural(g.count, 'participante', 'participantes')), h('p', g.description)), { cls: 'small', actions: [{ label: 'Agora não' }, { label: 'Entrar no grupo', kind: 'primary', run: async () => { const r = await attempt(() => api.post('/invite/' + encodeURIComponent(code))); if (!r) return false; putChat(r); go(r.chat.id); } }] });
}

export async function muteMenu(c) {
  if (c.mutedUntil > Date.now()) return attempt(() => api.patch(`/chats/${c.id}/mine`, { mutedUntil: 0 }), 'Notificações ligadas');
  const v = await chooseBox('Silenciar por', [[8 * 36e5, '8 horas'], [7 * 864e5, '1 semana'], [1e14, 'Sempre']]);
  if (v) attempt(() => api.patch(`/chats/${c.id}/mine`, { mutedUntil: Date.now() + v }), 'Conversa silenciada');
}

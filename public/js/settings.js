import { attempt, chooseBox, confirmBox, copy, dialog, fmtPhone, h, icon, promptBox, toast } from './util.js';
import { api } from './api.js';
import { nameOf, state, userAvatar } from './store.js';
import { uploadAvatar } from './dialogs.js';

const WHO = [['all', 'Todos'], ['contacts', 'Meus contatos'], ['none', 'Ninguém']];
const who = Object.fromEntries(WHO);
const item = (ic, label, sub, fn, kind) => h('button.row.item', { type: 'button', class: kind, onclick: fn }, icon(ic, 20), h('span.row-main', h('b', label), sub && h('small', sub)));
const patch = (b, ok) => attempt(() => api.patch('/me', b), ok);

async function enableNotices() {
  if (!window.Notification) return toast('Este navegador não aceita notificações', 'bad');
  if ((await Notification.requestPermission()) === 'granted') toast('Notificações ligadas');
  else toast('As notificações estão bloqueadas nas permissões do navegador', 'bad');
}

export function settingsPane() {
  const me = state.me;
  const p = me.privacy;
  const rule = (key, ic, label) => item(ic, label, who[p[key]] ?? '', async () => { const v = await chooseBox(label, key === 'groups' ? WHO.slice(0, 2) : WHO, p[key]); if (v) patch({ privacy: { [key]: v } }); });
  return [
    h('div.hero', h('button.pic.has', { type: 'button', 'aria-label': 'Trocar foto', onclick: async () => {
      const v = me.avatar ? await chooseBox('Foto do perfil', [['new', 'Escolher outra'], ['none', 'Remover foto']]) : 'new';
      if (v === 'none') return patch({ avatar: null });
      if (v) { const id = await attempt(uploadAvatar); if (id && id !== true) patch({ avatar: id }, 'Foto atualizada'); }
    } }, userAvatar(me.id, 104), h('span.pic-ic', icon('camera', 18))), h('h2', me.name), h('button.big-phone', { type: 'button', title: 'Copiar número', onclick: () => copy(me.phone) }, fmtPhone(me.phone), icon('copy', 16))),
    h('section.card',
      item('user', 'Nome', me.name, async () => { const v = await promptBox('Seu nome', { value: me.name, max: 25 }); if (v?.trim()) patch({ name: v }); }),
      item('info', 'Recado', me.about, async () => { const v = await promptBox('Seu recado', { value: me.about, max: 139 }); if (v != null) patch({ about: v }); }),
      item('link', 'Meu link de conversa', 'Quem abrir já cai na conversa com você', () => copy(`https://wa.me/${me.phone.slice(1)}`))),
    h('section.card', h('h3', 'Privacidade'),
      rule('lastSeen', 'clock', 'Visto por último e online'), rule('photo', 'image', 'Foto do perfil'), rule('about', 'info', 'Recado'), rule('groups', 'users', 'Quem me adiciona a grupos'),
      item('check-check', 'Confirmação de leitura', p.readReceipts ? 'Ligada' : 'Desligada', () => patch({ privacy: { readReceipts: !p.readReceipts } })),
      item('ban', 'Bloqueados', null, blockedList)),
    h('section.card', h('h3', 'Aplicativo'),
      item('bell', 'Notificações', window.Notification?.permission === 'granted' ? 'Ligadas, com o MyMSS aberto no navegador' : 'Tocar para ligar', () => enableNotices().then(() => document.dispatchEvent(new Event('repaint')))),
      item('message-circle', 'Sons', localStorage.sounds === 'off' ? 'Desligados' : 'Ligados', () => { localStorage.sounds = localStorage.sounds === 'off' ? 'on' : 'off'; document.dispatchEvent(new Event('repaint')); }),
      item('palette', 'Tema', { light: 'Claro', dark: 'Escuro' }[localStorage.theme] ?? 'Automático', async () => { const v = await chooseBox('Tema', [['auto', 'Automático'], ['light', 'Claro'], ['dark', 'Escuro']], localStorage.theme || 'auto'); if (v) { localStorage.theme = v; window.applyTheme(); document.dispatchEvent(new Event('repaint')); } }),
      item('image', 'Fundo da conversa', { azul: 'Azul', verde: 'Verde', rosa: 'Rosa', liso: 'Liso' }[localStorage.wall] ?? 'Padrão', async () => { const v = await chooseBox('Fundo da conversa', [['padrao', 'Padrão'], ['azul', 'Azul'], ['verde', 'Verde'], ['rosa', 'Rosa'], ['liso', 'Liso']], localStorage.wall || 'padrao'); if (v) { localStorage.wall = v; window.applyTheme(); document.dispatchEvent(new Event('repaint')); } })),
    h('section.card', item('log-out', 'Desconectar este computador', 'As conversas são apagadas daqui e continuam no celular', async () => { if (await confirmBox('Desconectar?', 'O MyMSS sai do seu WhatsApp e apaga as conversas deste computador. No celular nada muda.', 'Desconectar', 'danger')) { for (const k of Object.keys(localStorage)) if (/^(draft|outbox):/.test(k)) localStorage.removeItem(k); await attempt(() => api.post('/link/logout')); location.reload(); } }, 'danger')),
  ];
}
function blockedList() {
  const list = [...state.users.values()].filter((u) => u.blocked);
  const d = dialog('Bloqueados', list.length ? list.map((u) => h('div.row.static', userAvatar(u.id, 40), h('span.row-main', h('b', nameOf(u.id)), h('small', fmtPhone(u.phone))), h('button.btn.sm', { type: 'button', onclick: async () => { if (await attempt(() => api.put(`/blocks/${u.id}`, { on: false }), 'Desbloqueado')) d.close(); } }, 'Desbloquear'))) : h('p.muted', 'Ninguém bloqueado.'), { cls: 'small' });
}

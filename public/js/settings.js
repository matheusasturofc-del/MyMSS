import { attempt, chooseBox, confirmBox, copy, dateTime, dialog, fmtPhone, h, icon, phoneInput, promptBox, relTime, toast } from './util.js';
import { api } from './api.js';
import { nameOf, state, userAvatar } from './store.js';
import { uploadAvatar } from './dialogs.js';
import { codeInput } from './login.js';

const WHO = [['all', 'Todos'], ['contacts', 'Meus contatos'], ['none', 'Ninguém']];
const who = Object.fromEntries(WHO);
const item = (ic, label, sub, fn, kind) => h('button.row.item', { type: 'button', class: kind, onclick: fn }, icon(ic, 20), h('span.row-main', h('b', label), sub && h('small', sub)));
const patch = (b, ok) => attempt(() => api.patch('/me', b), ok);

export async function enablePush(ask = true) {
  if (!('PushManager' in window) || !('serviceWorker' in navigator)) { if (ask) toast('Este navegador não aceita notificações. No iPhone, adicione o app à Tela de Início primeiro.', 'bad'); return false; }
  if (Notification.permission !== 'granted' && (!ask || (await Notification.requestPermission()) !== 'granted')) { if (ask) toast('As notificações estão bloqueadas no navegador', 'bad'); return false; }
  try {
    const reg = await navigator.serviceWorker.ready;
    const key = Uint8Array.from(atob(state.vapidKey.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
    const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key }));
    await api.post('/push', sub.toJSON());
    state.push = true;
    if (ask) toast('Notificações ligadas');
    return true;
  } catch (e) {
    if (ask) toast('Não consegui ligar as notificações: ' + e.message, 'bad');
    return false;
  }
}

export function settingsPane() {
  const me = state.me;
  const p = me.privacy;
  const rule = (key, ic, label) => item(ic, label, who[p[key]], async () => { const v = await chooseBox(label, WHO, p[key]); if (v) patch({ privacy: { [key]: v } }); });
  const link = `${location.origin}/#phone=${me.phone}`;
  return [
    h('div.hero', h('button.pic.has', { type: 'button', 'aria-label': 'Trocar foto', onclick: async () => {
      const v = me.avatar ? await chooseBox('Foto do perfil', [['new', 'Escolher outra'], ['none', 'Remover foto']]) : 'new';
      if (v === 'none') return patch({ avatar: null });
      if (v) { const id = await attempt(uploadAvatar); if (id && id !== true) patch({ avatar: id }, 'Foto atualizada'); }
    } }, userAvatar(me.id, 104), h('span.pic-ic', icon('camera', 18))), h('h2', me.name), h('button.big-phone', { type: 'button', title: 'Copiar número', onclick: () => copy(me.phone) }, fmtPhone(me.phone), icon('copy', 16))),
    h('section.card',
      item('user', 'Nome', me.name, async () => { const v = await promptBox('Seu nome', { value: me.name, max: 50 }); if (v?.trim()) patch({ name: v }); }),
      item('info', 'Recado', me.about, async () => { const v = await promptBox('Seu recado', { value: me.about, max: 140 }); if (v != null) patch({ about: v }); }),
      item('link', 'Meu link de conversa', 'Quem abrir já cai na conversa com você', () => copy(link))),
    h('section.card', h('h3', 'Privacidade'),
      rule('lastSeen', 'clock', 'Visto por último e online'), rule('photo', 'image', 'Foto do perfil'), rule('about', 'info', 'Recado'), rule('groups', 'users', 'Quem me adiciona a grupos'),
      item('check-check', 'Confirmação de leitura', p.readReceipts ? 'Ligada' : 'Desligada', () => patch({ privacy: { readReceipts: !p.readReceipts } })),
      item('ban', 'Bloqueados', null, blockedList)),
    h('section.card', h('h3', 'Segurança'),
      item('key-round', 'Confirmação em duas etapas', me.hasPin ? 'Ligada' : 'Desligada', pinDialog),
      item('smartphone', 'Aparelhos conectados', null, devices),
      item('phone', 'Mudar número', null, changePhone)),
    h('section.card', h('h3', 'Aplicativo'),
      item('bell', 'Notificações', state.push ? 'Ligadas neste aparelho' : 'Tocar para ligar', () => enablePush().then(() => document.dispatchEvent(new Event('repaint')))),
      item('message-circle', 'Sons', localStorage.sounds === 'off' ? 'Desligados' : 'Ligados', () => { localStorage.sounds = localStorage.sounds === 'off' ? 'on' : 'off'; document.dispatchEvent(new Event('repaint')); }),
      item('palette', 'Tema', { light: 'Claro', dark: 'Escuro' }[localStorage.theme] ?? 'Automático', async () => { const v = await chooseBox('Tema', [['auto', 'Automático'], ['light', 'Claro'], ['dark', 'Escuro']], localStorage.theme || 'auto'); if (v) { localStorage.theme = v; window.applyTheme(); document.dispatchEvent(new Event('repaint')); } }),
      item('image', 'Fundo da conversa', { azul: 'Azul', verde: 'Verde', rosa: 'Rosa', liso: 'Liso' }[localStorage.wall] ?? 'Padrão', async () => { const v = await chooseBox('Fundo da conversa', [['padrao', 'Padrão'], ['azul', 'Azul'], ['verde', 'Verde'], ['rosa', 'Rosa'], ['liso', 'Liso']], localStorage.wall || 'padrao'); if (v) { localStorage.wall = v; window.applyTheme(); document.dispatchEvent(new Event('repaint')); } })),
    h('section.card', item('log-out', 'Sair', null, async () => { if (await confirmBox('Sair deste aparelho?', 'Suas conversas continuam salvas na conta.', 'Sair', 'danger')) { await attempt(() => api.post('/auth/logout')); leaveDevice(); } }, 'danger'), item('trash-2', 'Apagar minha conta', null, removeAccount, 'danger')),
  ];
}
function leaveDevice() {
  for (const k of Object.keys(localStorage)) if (/^(draft|outbox):/.test(k)) localStorage.removeItem(k);
  location.href = '/';
  location.reload();
}
function blockedList() {
  const list = [...state.users.values()].filter((u) => u.blocked);
  const d = dialog('Bloqueados', list.length ? list.map((u) => h('div.row.static', userAvatar(u.id, 40), h('span.row-main', h('b', nameOf(u.id)), h('small', fmtPhone(u.phone))), h('button.btn.sm', { type: 'button', onclick: async () => { if (await attempt(() => api.put(`/blocks/${u.id}`, { on: false }), 'Desbloqueado')) d.close(); } }, 'Desbloquear'))) : h('p.muted', 'Ninguém bloqueado.'), { cls: 'small' });
}
function pinDialog() {
  const on = state.me.hasPin;
  const cur = codeInput(null, 'PIN atual', { secret: true });
  const pin = codeInput(null, 'Novo PIN', { secret: true });
  const save = (v) => attempt(() => api.put('/me/pin', { pin: v, current: cur.value }), v ? 'PIN salvo' : 'Confirmação em duas etapas desligada').then((r) => !!r);
  dialog('Confirmação em duas etapas', [h('p.muted', 'Um PIN de 6 números pedido junto com o código sempre que sua conta entrar em um aparelho novo. Guarde bem: não há como recuperar.'), on && h('label.field', h('span', 'PIN atual'), cur), h('label.field', h('span', on ? 'Novo PIN' : 'Crie um PIN'), pin)], { cls: 'small', actions: [on && { label: 'Desligar', kind: 'danger', run: () => save(null) }, { label: 'Salvar PIN', kind: 'primary', run: () => (pin.value.length === 6 ? save(pin.value) : (toast('O PIN precisa ter 6 números', 'bad'), false)) }].filter(Boolean) });
}
async function devices() {
  const list = await attempt(() => api.get('/sessions'));
  if (!list) return;
  const d = dialog('Aparelhos conectados', [h('p.muted', 'Para usar em outro aparelho, entre lá com o mesmo número.'), list.map((s) => h('div.row.static', icon('smartphone'), h('span.row-main', h('b', s.device), h('small', s.current ? 'Este aparelho' : `Usado ${relTime(s.usedAt)}`), h('small', `Entrou em ${dateTime(s.createdAt)}`)), !s.current && h('button.btn.sm.danger', { type: 'button', onclick: async () => { if (await attempt(() => api.del(`/sessions/${s.id}`), 'Aparelho desconectado')) d.close(); } }, 'Sair')))], { cls: 'small' });
}
function changePhone() {
  const p = phoneInput();
  dialog('Mudar número', [h('p.muted', 'Conversas, grupos e contatos passam para o número novo. Enviaremos um código para ele.'), p.el], { cls: 'small', actions: [{ label: 'Enviar código', kind: 'primary', run: async () => {
    const phone = p.value();
    if (!phone) return toast('Digite o número completo, com DDD', 'bad'), false;
    const r = await attempt(() => api.post('/auth/code', { phone }));
    if (!r) return false;
    const c = codeInput();
    dialog('Confirme o número novo', [h('p', 'Código enviado para ', h('b', fmtPhone(phone))), r.devCode && h('p.dev', 'Modo de teste. Código: ', h('b', r.devCode)), c], { cls: 'small', actions: [{ label: 'Confirmar', kind: 'primary', run: async () => !!(await attempt(() => api.post('/me/phone', { phone, code: c.value }), 'Número atualizado')) }] });
  } }] });
}
function removeAccount() {
  const p = phoneInput();
  dialog('Apagar minha conta', [h('p', 'Seu perfil, contatos, status e histórico serão apagados, e você sai de todos os grupos. As mensagens que você enviou continuam com quem recebeu. Não dá para desfazer.'), h('p', 'Digite seu número para confirmar:'), p.el], { cls: 'small', actions: [{ label: 'Cancelar' }, { label: 'Apagar conta', kind: 'danger', run: async () => { if (!p.value()) return toast('Digite o número completo', 'bad'), false; if (!(await attempt(() => api.del('/me', { phone: p.value() })))) return false; leaveDevice(); } }] });
}

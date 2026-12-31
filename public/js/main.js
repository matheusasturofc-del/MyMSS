import { look } from './look.js';
import { attempt, clock, dialog, fmtPhone, h, icon, iconBtn, listTime, menu, menuAt, norm, relTime, toast } from './util.js';
import { api, connect } from './api.js';
import { avatar, callText, chatAvatar, chatTitle, isMuted, nameOf, on, putUsers, snippet, state, tickIcon, user } from './store.js';
import { fetchChat, load, openDirect, restoreOutbox, typingText } from './sync.js';
import { login } from './login.js';
import { clearChat, currentChat, openChat } from './chat.js';
import { infoPane } from './info.js';
import { joinInvite, muteMenu, newChat, openPhone, contactDialog, listDialog } from './dialogs.js';
import { statusGroups, statusPane, textStatus } from './status.js';
import { enablePush, settingsPane } from './settings.js';
import './calls.js';

const root = document.getElementById('app');
const TABS = [['chats', 'message-circle', 'Conversas'], ['status', 'circle-dashed', 'Status'], ['calls', 'phone', 'Ligações'], ['settings', 'settings', 'Ajustes']];
let filter = 'all', query = '', archived = false, results = null, infoOpen = false;

const listPane = h('section.pane');
const main = h('main.main');
const side = h('div.side');
const nav = h('nav.nav', { 'aria-label': 'Principal' });
const offline = h('div.offline', { hidden: true, role: 'status' });
const syncing = h('div.offline.syncing', { hidden: true, role: 'status' });

/* ---------- navegação: o botão voltar do celular funciona ---------- */
function apply() {
  const { dataset } = document.body;
  const view = state.chatId ? (infoOpen ? 'info' : 'chat') : 'list';
  if (dataset.view && dataset.view !== view) dataset.from = dataset.view; // a animação depende de onde a pessoa estava
  dataset.view = view;
}
async function openById(id, jump) {
  const chat = state.chats.get(id) ?? (await attempt(() => fetchChat(id)));
  if (!chat) return;
  if (state.chatId !== id) {
    const first = !state.chatId;
    state.chatId = id;
    if (first) history.pushState({ chat: id }, ''); else history.replaceState({ chat: id }, '');
    closeInfo(false);
    openChat(chat, main, { back: () => history.back(), info: showInfo, openUser });
  }
  apply();
  paintList();
  if (jump) { await currentChat().ready; currentChat().jump(jump); }
}
function closeChat() {
  currentChat()?.destroy();
  state.chatId = null;
  closeInfo(false);
  empty();
  apply();
  paintList();
}
function showInfo() {
  if (infoOpen) return;
  infoOpen = true;
  history.pushState({ chat: state.chatId, info: true }, '');
  paintInfo();
  apply();
}
function closeInfo(back = true) {
  if (!infoOpen) return;
  if (back) return history.back();
  infoOpen = false;
  side.replaceChildren();
}
function paintInfo() {
  const c = state.chats.get(state.chatId);
  if (!infoOpen || !c) return;
  const y = side.querySelector('.scroll')?.scrollTop ?? 0;
  const first = !side.firstChild;
  side.replaceChildren(infoPane(c, () => closeInfo()));
  if (first) side.firstChild.classList.add('enter');
  side.querySelector('.scroll').scrollTop = y;
}
addEventListener('popstate', (e) => {
  if (infoOpen && !e.state?.info) { closeInfo(false); apply(); }
  if (state.chatId && !e.state?.chat) closeChat();
  else if (e.state?.chat && e.state.chat !== state.chatId) openById(e.state.chat);
});
async function openUser(id) {
  if (id === state.me.id) return;
  const c = await attempt(() => openDirect({ userId: id }));
  if (c) { await openById(c.id); showInfo(); }
}
document.addEventListener('open-chat', (e) => (typeof e.detail === 'object' ? openById(e.detail.id, e.detail.jump) : openById(e.detail)));
document.addEventListener('open-user', (e) => openUser(e.detail));
document.addEventListener('open-user-chat', async (e) => { const c = await attempt(() => openDirect({ userId: e.detail })); if (c) openById(c.id); });
document.addEventListener('open-phone', (e) => openPhone(e.detail));
document.addEventListener('save-contact', (e) => contactDialog(e.detail));
document.addEventListener('repaint', () => paintPane());

function empty() {
  main.replaceChildren(h('div.welcome', h('img', { src: '/icon.svg', alt: '' }), h('h2', 'Suas conversas, no seu número'), h('p', 'Escolha uma conversa ou digite um número completo para começar. Para as outras pessoas, você aparece no WhatsApp de sempre.'), h('button.btn.primary', { type: 'button', onclick: newChat }, icon('plus', 18), 'Nova conversa')));
}

/* ---------- listas ---------- */
const chatsSorted = () => [...state.chats.values()].filter((c) => c.last || c.type === 'group').sort((a, b) => b.pinned - a.pinned || (b.last?.id ?? 0) - (a.last?.id ?? 0) || b.createdAt - a.createdAt);
const unread = (c) => c.unread > 0 || c.markedUnread;

function chatRow(c) {
  const m = c.last;
  const typing = typingText(c);
  const draft = c.id !== state.chatId && localStorage[`draft:${c.id}`];
  const mine = m?.senderId === state.me.id;
  const pv = typing ? h('span.live', typing) : draft ? [h('span.draft', 'Rascunho: '), draft] : m ? [mine && !m.deleted && !['system', 'call'].includes(m.type) && tickIcon(m.tick), c.type === 'group' && !mine && m.type !== 'system' && `${user(m.senderId).contactName || user(m.senderId).name || nameOf(m.senderId)}: `, snippet(m)] : 'Grupo criado';
  const opts = (x, y) => menu(x, y, chatMenu(c));
  return h('button.row.chat-row', { type: 'button', class: [c.id === state.chatId ? 'on' : '', unread(c) ? 'unread' : ''].join(' '), data: { chat: c.id }, onclick: () => openById(c.id), oncontextmenu: (e) => { e.preventDefault(); opts(e.clientX, e.clientY); } },
    chatAvatar(c, 50), h('span.row-main', h('span.line', h('b', chatTitle(c)), h('time', m ? listTime(m.createdAt) : '')), h('span.line', h('span.preview', pv), h('span.badges', isMuted(c) && icon('bell-off', 15), c.pinned > 0 && icon('pin', 15), unread(c) && h('span.badge', { class: isMuted(c) ? 'quiet' : '', 'aria-label': `${c.unread} não lidas` }, c.unread || '')))));
}
const mine = (c, b, ok) => attempt(() => api.patch(`/chats/${c.id}/mine`, b), ok);
const chatMenu = (c) => [
  ['pin', c.pinned ? 'Desafixar' : 'Fixar', () => mine(c, { pinned: !c.pinned })],
  [c.archived ? 'archive-restore' : 'archive', c.archived ? 'Desarquivar' : 'Arquivar', () => mine(c, { archived: !c.archived }, c.archived ? 'Conversa desarquivada' : 'Conversa arquivada')],
  [isMuted(c) ? 'bell' : 'bell-off', isMuted(c) ? 'Ativar notificações' : 'Silenciar', () => muteMenu(c)],
  unread(c) ? ['check-check', 'Marcar como lida', () => attempt(() => api.post(`/chats/${c.id}/read`))] : ['mail', 'Marcar como não lida', () => mine(c, { markedUnread: true })],
  (c.type === 'direct' || c.left) && ['trash-2', 'Apagar conversa', () => clearChat(c, true), 'danger'],
];

const showList = (id) => { filter = id ?? 'all'; paintPane(); };
const myList = () => look.lists.find((l) => l.id === filter);
let box, head;
function paintPane() {
  if (!state.me) return;
  box = h('div.scroll');
  const t = TABS.find((x) => x[0] === state.tab)[2];
  const acts = { chats: [iconBtn('plus', 'Nova conversa', newChat), iconBtn('ellipsis-vertical', 'Mais', (e) => menuAt(e, [['star', 'Mensagens favoritas', starred], ['archive', 'Conversas arquivadas', () => { archived = true; paintPane(); }], ['check-check', 'Marcar tudo como lido', async () => { for (const c of state.chats.values()) if (unread(c)) await attempt(() => api.post(`/chats/${c.id}/read`)); }]]))], status: [iconBtn('plus', 'Novo status', textStatus)], calls: [] }[state.tab];
  head = h('header.pane-head', archived && state.tab === 'chats' ? [iconBtn('arrow-left', 'Voltar', () => { archived = false; paintPane(); }), h('h1', 'Arquivadas')] : [h('h1', t), acts]);
  let timer;
  const tools = state.tab === 'chats' && !archived && h('div.tools',
    h('input.search', { type: 'search', value: query, placeholder: 'Buscar conversas, números e mensagens', 'aria-label': 'Buscar', oninput: (e) => { query = e.target.value; results = null; paintList(); clearTimeout(timer); if (query.trim().length > 1) timer = setTimeout(async () => { const q = query; const r = await api.get('/search?q=' + encodeURIComponent(q.trim())).catch(() => null); if (r && q === query) { putUsers(r.users); results = r.messages; paintList(); } }, 250); } }),
    h('div.chips.tabs', [['all', 'Todas'], ['unread', 'Não lidas'], ['groups', 'Grupos'], ...look.lists.map((l) => [l.id, l.name])].map(([k, l]) => h('button', { type: 'button', class: filter === k ? 'on' : '', onclick: () => { filter = k; paintPane(); } }, l)),
      h('button', { type: 'button', 'aria-label': 'Nova lista', onclick: () => listDialog(null, showList) }, '+')));
  listPane.replaceChildren(...[head, tools, box].filter(Boolean));
  paintList();
  paintNav();
}
function paintList() {
  if (!box) return;
  const y = box.scrollTop;
  if (state.tab === 'settings') box.replaceChildren(...settingsPane());
  else if (state.tab === 'status') box.replaceChildren(...statusPane().flat(3).filter(Boolean));
  else if (state.tab === 'calls') { if (!box.dataset.calls) { box.dataset.calls = '1'; paintCalls(); } return; }
  else {
    const all = chatsSorted();
    const q = norm(query.trim());
    const digits = q.replace(/\D/g, '');
    if (q && !archived) {
      const hit = all.filter((c) => norm(chatTitle(c)).includes(q) || (c.type === 'direct' && (norm(user(c.peerId).name).includes(q) || (digits.length > 2 && user(c.peerId).phone?.includes(digits)))));
      const people = state.contacts.filter((c) => (norm(c.name).includes(q) || (digits.length > 2 && c.phone.includes(digits))) && !hit.some((x) => x.peerId === c.userId && c.userId));
      box.replaceChildren(...[
        hit.length && [h('h3.sec', 'Conversas'), hit.map(chatRow)],
        people.length && [h('h3.sec', 'Contatos'), people.map((c) => h('button.row', { type: 'button', onclick: () => openPhone(c.phone) }, avatar(c.userId && user(c.userId).avatar, c.name, c.userId || 3, 46), h('span.row-main', h('b', c.name), h('small', fmtPhone(c.phone)))))],
        results?.length && [h('h3.sec', 'Mensagens'), results.map(msgRow)],
        !hit.length && !people.length && !results?.length && h('p.muted.pad', results || q.length < 2 ? 'Nada encontrado.' : 'Buscando…'),
      ].flat(3).filter(Boolean));
    } else {
      const arch = all.filter((c) => c.archived);
      const list = archived ? arch : all.filter((c) => !c.archived && (filter === 'all' || (filter === 'unread' ? unread(c) || c.id === state.chatId : filter === 'groups' ? c.type === 'group' : myList()?.chats.includes(c.id))));
      box.replaceChildren(...[
        !archived && filter === 'all' && arch.length > 0 && h('button.row.arch', { type: 'button', onclick: () => { archived = true; paintPane(); } }, icon('archive', 20), h('b', 'Arquivadas'), h('small', arch.filter(unread).length || arch.length)),
        !archived && myList() && h('button.link.pad', { type: 'button', onclick: () => listDialog(myList(), showList) }, 'Editar esta lista'),
        ...list.map(chatRow),
        !list.length && h('div.none', h('p', archived ? 'Nenhuma conversa arquivada.' : filter === 'unread' ? 'Tudo lido.' : filter === 'groups' ? 'Você ainda não está em nenhum grupo.' : myList() ? 'Esta lista está vazia.' : 'Nenhuma conversa ainda.'), !archived && filter === 'all' && h('button.btn.primary', { type: 'button', onclick: newChat }, 'Começar uma conversa')),
      ].filter(Boolean));
    }
  }
  box.scrollTop = y;
}
const msgRow = (m) => { const c = state.chats.get(m.chatId); return c && h('button.row', { type: 'button', onclick: () => openById(m.chatId, m.id) }, chatAvatar(c, 42), h('span.row-main', h('span.line', h('b', chatTitle(c)), h('time', listTime(m.createdAt))), h('span.preview', `${nameOf(m.senderId)}: `, snippet(m)))); };
async function starred() {
  const r = await attempt(() => api.get('/starred'));
  if (!r) return;
  putUsers(r.users);
  const d = dialog('Mensagens favoritas', r.messages.length ? h('div', { onclick: () => d.close() }, r.messages.map(msgRow).filter(Boolean)) : h('p.muted', 'Toque em uma mensagem e escolha Favoritar para guardar aqui.'));
}
async function paintCalls() {
  const target = box;
  const r = await attempt(() => api.get('/calls'));
  if (!r || target !== box) return;
  putUsers(r.users);
  target.replaceChildren(...(r.messages.length ? r.messages.map((m) => {
    const c = state.chats.get(m.chatId);
    if (!c) return '';
    const t = callText(m);
    return h('div.row.static.call-row', chatAvatar(c, 46), h('button.row-main', { type: 'button', onclick: () => openById(c.id, m.id) }, h('b', { class: t.missed ? 'missed' : '' }, chatTitle(c)), h('small', icon(t.icon, 14), ` ${relTime(m.createdAt)}${m.meta.duration != null ? ' · ' + clock(m.meta.duration) : ''}`)));
  }) : [h('p.muted.pad', 'As ligações perdidas aparecem aqui. Para ligar ou atender, use o celular.')]));
}
function paintNav() {
  const n = [...state.chats.values()].filter((c) => unread(c) && !c.archived && !isMuted(c)).length;
  const fresh = statusGroups().others.some((o) => o.fresh);
  nav.replaceChildren(...TABS.map(([id, ic, label]) => h('button', { type: 'button', class: state.tab === id ? 'on' : '', 'aria-current': state.tab === id ? 'page' : null, onclick: () => { state.tab = id; archived = false; query = ''; results = null; paintPane(); if (state.chatId && matchMedia('(max-width: 760px)').matches) history.back(); } }, h('span.nav-ic', icon(ic), id === 'chats' && n > 0 && h('span.badge', n), id === 'status' && fresh && h('span.dot-new')), h('span', label))));
  document.title = n ? `(${n}) MyMSS` : 'MyMSS';
  if (n) navigator.setAppBadge?.(n).catch(() => {}); else navigator.clearAppBadge?.().catch(() => {});
}

let queued = false;
function refresh() {
  if (queued) return;
  queued = true;
  // setTimeout (e não requestAnimationFrame) para o título atualizar também com a aba escondida.
  setTimeout(() => { queued = false; if (!state.me) return; if (state.tab === 'chats') paintList(); paintNav(); }, 30);
}
for (const e of ['chats', 'typing']) on(e, refresh);
on('statuses', () => { if (state.tab === 'status') paintList(); refresh(); });
on('look', () => { if (!state.me || document.querySelector('dialog[open]')) return; if (!['all', 'unread', 'groups'].includes(filter) && !myList()) filter = 'all'; if (['chats', 'settings'].includes(state.tab) && !query) paintPane(); });
on('me', () => { if (state.tab === 'settings') paintList(); });
on('message', (m) => { if (m.type === 'call' && state.tab === 'calls' && box) paintCalls(); });
for (const e of ['chat', 'users', 'chats']) on(e, () => infoOpen && !document.querySelector('.info :focus-visible') && paintInfo());
on('closed', (id) => { if (state.chatId === id) { if (history.state?.chat) history.go(infoOpen ? -2 : -1); else closeChat(); } });
let offTimer;
function paintOffline() {
  clearTimeout(offTimer);
  const text = !state.connected ? 'O MyMSS está fechado. Abra de novo para continuar.' : state.link === 'open' ? state.drive ?? '' : state.link === 'blocked' ? 'O WhatsApp desconectou o MyMSS.' : 'Sem conexão com o WhatsApp. Tentando reconectar…';
  if (!text) { offline.hidden = true; return; }
  offTimer = setTimeout(() => { offline.hidden = false; offline.replaceChildren(text, state.connected && ['offline', 'blocked'].includes(state.link) ? h('button.link', { type: 'button', onclick: () => attempt(() => api.post('/link/retry')) }, 'Tentar agora') : ''); }, 2500);
}
for (const e of ['online', 'link', 'disconnected']) on(e, paintOffline);
let syncTimer;
on('history', ({ progress }) => {
  clearTimeout(syncTimer);
  syncing.hidden = progress === 100;
  syncing.textContent = `Trazendo suas conversas do WhatsApp${progress ? ` (${progress}%)` : ''}…`;
  syncTimer = setTimeout(() => (syncing.hidden = true), 20000);
});

addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !document.querySelector('dialog[open]') && state.chatId) history.back();
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k' && state.me) { e.preventDefault(); state.tab = 'chats'; archived = false; paintPane(); listPane.querySelector('.search')?.focus(); }
});

document.addEventListener('join-group', (e) => joinInvite(e.detail));

async function boot() {
  root.replaceChildren(h('div.boot', h('img', { src: '/icon.svg', alt: 'MyMSS' })));
  for (;;) {
    try { await load(); break; } catch (e) {
      if (e.status === 401) { await login(root); continue; }
      toast(e.message, 'bad');
      await new Promise((r) => setTimeout(r, 3000));
    }
  }
  restoreOutbox();
  root.replaceChildren(offline, syncing, h('div.shell', nav, listPane, main, side));
  history.replaceState(null, '');
  empty();
  apply();
  paintPane();
  connect();
  followHash();
  enablePush(false);
}
function followHash() {
  const id = Number(new URLSearchParams(location.hash.slice(1)).get('chat'));
  if (!id) return;
  history.replaceState(null, '', '/');
  openById(id);
}
addEventListener('hashchange', () => state.me && followHash());
navigator.serviceWorker?.register('/sw.js').catch(() => {});
navigator.serviceWorker?.addEventListener('message', (e) => e.data?.open && openById(e.data.open));
boot();

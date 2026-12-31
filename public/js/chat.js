import { customize } from './customize.js';
import { look, paintChat } from './look.js';
import { attempt, chooseBox, confirmBox, copy, dateTime, dayKey, dayLabel, dialog, h, icon, iconBtn, menu, menuAt, plural, relTime, save, toast } from './util.js';
import { api } from './api.js';
import { DURATION, chatAvatar, chatTitle, isMuted, nameOf, on as listen, plainText, pushName, putUsers, snippet, state, tickIcon, user, userAvatar } from './store.js';
import { discard, markRead, retry, submit, typingText } from './sync.js';
import { bubble, viewer } from './bubble.js';
import { composer } from './composer.js';
import { contactDialog, forwardDialog, muteMenu } from './dialogs.js';
import { emojiPanel } from './emoji.js';

let current = null;
export const currentChat = () => current;

export function presence(c) {
  const t = typingText(c);
  if (t) return t;
  if (c.type === 'group') return c.members.slice(0, 40).map((m) => (m.id === state.me.id ? 'Você' : user(m.id).contactName || user(m.id).name || nameOf(m.id))).join(', ');
  if (c.peerId === state.me.id) return 'Mensagens só para você';
  const u = user(c.peerId);
  return u.online ? 'online' : u.lastSeen ? `visto por último ${relTime(u.lastSeen)}` : pushName(c.peerId);
}

/** Abre a conversa em `root`. `ui` = {back, info, openUser}. */
export function openChat(chat, root, ui) {
  current?.destroy();
  let msgs = [];
  let more = false, newer = false, loading = false, alive = true, term = '';
  let unreadFrom = null, asked = false;
  const unreadAtOpen = chat.unread;
  const selected = new Map();
  let selecting = false;
  const c = () => state.chats.get(chat.id) ?? chat;
  const pend = () => state.outbox.filter((p) => p.chatId === chat.id);

  /* cabeçalho */
  const title = h('b');
  const sub = h('small');
  const ava = h('span');
  const head = h('header.chat-head');
  const pins = h('div.pins', { hidden: true });
  const banner = h('div.banner', { hidden: true });
  const list = h('div.messages', { tabIndex: -1, onscroll: onScroll });
  const down = h('button.down', { type: 'button', 'aria-label': 'Ir para o fim', hidden: true, onclick: toEnd }, icon('arrow-down'));
  const foot = h('div.chat-foot');
  const drop = h('div.dropzone', { hidden: true }, h('b', 'Solte para enviar'));
  const box = composer(chat, { submit: (body, x) => { submit(chat.id, body, x); if (newer) toEnd(); }, edit: (id, text) => attempt(() => api.patch(`/messages/${id}`, { text })) });

  root.replaceChildren(h('section.chat', { ondragover: (e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); drop.hidden = false; } }, ondrop: (e) => { e.preventDefault(); drop.hidden = true; if (e.dataTransfer.files.length && !foot.dataset.locked) box.sendFiles([...e.dataTransfer.files]); } }, head, pins, banner, h('div.list-wrap', list, down), foot, drop));
  paintChat(root.firstChild, chat.id);
  drop.addEventListener('dragleave', () => (drop.hidden = true));

  function paintHead() {
    if (selecting) {
      const all = [...selected.values()];
      const can = all.length && all.every((m) => !m.deleted && !m.viewOnce && !['system', 'call'].includes(m.type));
      return head.replaceChildren(iconBtn('x', 'Cancelar seleção', endSelect), h('b.grow', plural(selected.size, 'selecionada', 'selecionadas')),
        iconBtn('star', 'Favoritar', async () => { for (const m of all) await attempt(() => api.put(`/messages/${m.id}/star`, { on: true })); endSelect(); }, { disabled: !can }),
        iconBtn('copy', 'Copiar', () => { copy(all.sort((a, b) => a.id - b.id).map((m) => plainText(m.text)).filter(Boolean).join('\n')); endSelect(); }, { disabled: !can }),
        iconBtn('trash-2', 'Apagar', () => remove(all), { disabled: !all.length }),
        iconBtn('forward', 'Encaminhar', () => forwardDialog(all.map((m) => m.id), endSelect), { disabled: !can }));
    }
    const x = c();
    title.textContent = chatTitle(x);
    sub.textContent = presence(x);
    sub.className = typingText(x) ? 'live' : '';
    ava.replaceChildren(chatAvatar(x, 40));
    if (!head.contains(title)) head.replaceChildren(iconBtn('arrow-left', 'Voltar', ui.back, { class: 'back' }), h('button.chat-id', { type: 'button', onclick: () => ui.info(c()) }, ava, h('span', title, sub)), iconBtn('ellipsis-vertical', 'Mais opções', headMenu));
  }
  function headMenu(e) {
    const x = c();
    menuAt(e, [
      ['info', x.type === 'group' ? 'Dados do grupo' : 'Dados do contato', () => ui.info(x)],
      ['search', 'Buscar na conversa', searchBar],
      ['square-check', 'Selecionar mensagens', () => { selecting = true; root.firstChild.classList.add('selecting'); paintHead(); }],
      [isMuted(x) ? 'bell' : 'bell-off', isMuted(x) ? 'Ativar notificações' : 'Silenciar', () => muteMenu(x)],
      !x.left && ['timer', 'Mensagens temporárias', () => disappearing(x)],
      ['palette', 'Aparência', () => customize(x.id)],
      ['download', 'Exportar conversa', exportChat],
      ['eraser', 'Limpar conversa', () => clearChat(x)],
    ]);
  }
  async function exportChat() {
    toast('Preparando arquivo…');
    const lines = [];
    let before = '';
    const ok = await attempt(async () => {
      for (;;) {
        const r = await api.get(`/chats/${chat.id}/messages${before && '?before=' + before}`);
        putUsers(r.users);
        lines.unshift(...r.messages.map((m) => `[${dateTime(m.createdAt)}] ${m.type === 'system' ? '' : nameOf(m.senderId, { me: state.me.name }) + ': '}${snippet(m).filter((s) => typeof s === 'string').join(' ')}`));
        if (!r.more) return true;
        before = r.messages[0].id;
      }
    });
    if (ok) save(`${chatTitle(c())}.txt`, lines.join('\n'));
  }

  function paintFoot() {
    const x = c();
    const u = x.type === 'direct' ? user(x.peerId) : null;
    const lock = x.left ? 'Você não participa mais deste grupo.' : x.adminsSend && x.role !== 'admin' ? 'Só admins podem enviar mensagens.' : null;
    const state_ = lock || (u?.blocked ? 'blocked' : 'open');
    if (foot.dataset.state === state_) return;
    foot.dataset.state = state_;
    if (state_ === 'open') { delete foot.dataset.locked; foot.replaceChildren(box.el); return; }
    foot.dataset.locked = '1';
    foot.replaceChildren(h('div.locked', lock || h('button.link', { type: 'button', onclick: () => attempt(() => api.put(`/blocks/${x.peerId}`, { on: false }), 'Desbloqueado') }, 'Você bloqueou esta pessoa. Toque para desbloquear.')));
  }
  function paintBanner() {
    const x = c();
    const u = x.type === 'direct' && user(x.peerId);
    const stranger = u && u.phone && x.peerId !== state.me.id && !u.contactName && !u.blocked;
    banner.hidden = !stranger;
    if (stranger) banner.replaceChildren(h('span', pushName(x.peerId) ? `${pushName(x.peerId)} não está nos seus contatos` : 'Número fora dos seus contatos'), h('button.btn.sm', { type: 'button', onclick: () => contactDialog({ phone: u.phone, name: u.name }) }, 'Adicionar'), h('button.btn.sm.danger', { type: 'button', onclick: () => blockUser(x.peerId) }, 'Bloquear'));
  }
  let pinAt = 0;
  function paintPins() {
    const p = c().pins ?? [];
    pins.hidden = !p.length;
    if (!p.length) return;
    const m = p[pinAt % p.length];
    pins.replaceChildren(icon('pin', 16), h('button.quote-t', { type: 'button', onclick: () => { pinAt++; jump(m.id); paintPins(); } }, p.length > 1 && h('small', `${(pinAt % p.length) + 1}/${p.length} `), snippet(m)), iconBtn('x', 'Desafixar', () => attempt(() => api.put(`/messages/${m.id}/pin`, { secs: 0 }), 'Desafixada')));
  }

  /* lista */
  const cb = {
    openUser: ui.openUser, jump, retry, discard,
    reactions: (m) => dialog('Reações', m.reactions.map((r) => h('button.row', { type: 'button', disabled: r.userId !== state.me.id, onclick: (e) => { attempt(() => api.put(`/messages/${m.id}/reaction`, { emoji: '' })); e.currentTarget.closest('dialog').close(); } }, userAvatar(r.userId, 38), h('span.row-main', h('b', nameOf(r.userId)), r.userId === state.me.id && h('small', 'Toque para remover')), h('span.emoji', r.emoji))), { cls: 'small' }),
    menu: msgMenu,
  };
  const cont = (a, b) => !!a && a.type !== 'system' && a.senderId === b.senderId && b.createdAt - a.createdAt < 3e5 && dayKey(a.createdAt) === dayKey(b.createdAt);
  function make(m, prev) {
    const el = bubble(m, { group: c().type === 'group', cont: cont(prev, m), cb });
    el.msg = m;
    if (selected.has(m.id)) el.classList.add('sel');
    return el;
  }
  const day = (m) => h('div.day', h('span', dayLabel(m.createdAt)));
  function append(m, prev) {
    if (!prev || dayKey(prev.createdAt) !== dayKey(m.createdAt)) list.append(day(m));
    if (m.id && m.id === unreadFrom) list.append(h('div.unread-line', h('span', plural(unreadAtOpen, 'mensagem não lida', 'mensagens não lidas'))));
    list.append(make(m, prev));
  }
  function render() {
    const all = newer ? msgs : [...msgs, ...pend()];
    list.replaceChildren();
    if (!more && all.length) list.append(h('div.start', icon('smartphone', 16), asked ? 'Pedido enviado. Se o celular estiver ligado e com internet, as mensagens chegam em instantes.' : h('button.link', { type: 'button', onclick: async () => { if (await attempt(() => api.post(`/chats/${chat.id}/older`))) { asked = true; render(); list.scrollTop = 0; } } }, 'Buscar mensagens mais antigas no celular')));
    all.forEach((m, i) => append(m, all[i - 1]));
    if (!all.length && !loading) list.append(h('div.empty', h('p', 'Nenhuma mensagem ainda.'), c().type === 'direct' && !foot.dataset.locked && h('button.btn', { type: 'button', onclick: () => submit(chat.id, { type: 'text', text: '👋' }) }, 'Mandar um 👋')));
  }
  const atEnd = () => list.scrollHeight - list.scrollTop - list.clientHeight < 120;
  const scrollEnd = () => { list.scrollTop = list.scrollHeight; };
  const find = (m) => list.querySelector(m.id ? `[data-id="${m.id}"]` : `[data-client="${m.clientId}"]`);

  async function loadPage(query = '') {
    loading = true;
    try {
      const r = await api.get(`/chats/${chat.id}/messages${query}`);
      if (!alive) return null;
      putUsers(r.users);
      return r;
    } finally { loading = false; }
  }
  async function toEnd() {
    if (newer) {
      const r = await attempt(() => loadPage());
      if (!r) return;
      msgs = r.messages; more = r.more; newer = false;
      render();
    }
    scrollEnd();
  }
  async function onScroll() {
    down.hidden = atEnd() && !newer;
    if (loading) return;
    if (more && list.scrollTop < 300) {
      const r = await loadPage(`?before=${msgs[0].id}`).catch(() => null);
      if (!r) return;
      const h0 = list.scrollHeight - list.scrollTop;
      msgs = [...r.messages, ...msgs]; more = r.more;
      render();
      list.scrollTop = list.scrollHeight - h0;
    } else if (newer && atEnd()) {
      const r = await loadPage(`?after=${msgs.at(-1).id}`).catch(() => null);
      if (!r) return;
      const y = list.scrollTop;
      msgs = [...msgs, ...r.messages]; newer = r.newer;
      render();
      list.scrollTop = y;
    }
  }
  async function jump(id) {
    let el = find({ id });
    if (!el) {
      const r = await attempt(() => loadPage(`?around=${id}`));
      if (!r) return;
      msgs = r.messages; more = r.more; newer = r.newer;
      render();
      el = find({ id });
    }
    if (!el) return toast('Essa mensagem não está mais disponível');
    el.scrollIntoView({ block: 'center' });
    el.classList.remove('flash');
    void el.offsetWidth;
    el.classList.add('flash');
  }

  /* ações da mensagem */
  function react(m, emoji) {
    const mine = m.reactions.find((r) => r.userId === state.me.id)?.emoji;
    attempt(() => api.put(`/messages/${m.id}/reaction`, { emoji: mine === emoji ? '' : emoji }));
  }
  function msgMenu(m, x, y) {
    if (m.pending) return;
    const ch = c();
    const mine = m.senderId === state.me.id;
    const active = !foot.dataset.locked;
    const normal = !m.deleted && !['call', 'system'].includes(m.type);
    const isAdmin = ch.type === 'direct' || ch.role === 'admin';
    let close;
    const quick = normal && !ch.left && h('div.quick', look.quick.map((e) => h('button', { type: 'button', class: m.reactions.some((r) => r.userId === state.me.id && r.emoji === e) ? 'on' : '', onclick: () => { close(); react(m, e); } }, e)), iconBtn('plus', 'Outra reação', () => { close(); const d = dialog('Reagir', emojiPanel((e) => { d.close(); react(m, e); }), { cls: 'small' }); }));
    close = menu(x, y, [
      normal && active && ['reply', 'Responder', () => box.reply(m)],
      normal && ch.type === 'group' && !mine && ['message-circle', 'Conversar em particular', () => document.dispatchEvent(new CustomEvent('open-user-chat', { detail: m.senderId }))],
      normal && !m.viewOnce && ['forward', 'Encaminhar', () => forwardDialog([m.id])],
      normal && m.text && ['copy', 'Copiar', () => copy(plainText(m.text))],
      normal && m.media && ['download', 'Baixar', () => h('a', { href: `/api/files/${m.media.id}?download`, download: m.media.name }).click()],
      normal && ['star', m.starred ? 'Desfavoritar' : 'Favoritar', () => attempt(() => api.put(`/messages/${m.id}/star`, { on: !m.starred }))],
      normal && !m.viewOnce && (isAdmin || !ch.adminsEdit) && !ch.left && ['pin', m.pinned ? 'Desafixar' : 'Fixar', async () => {
        const secs = m.pinned ? 0 : await chooseBox('Fixar por', [[86400, '24 horas'], [604800, '7 dias'], [2592000, '30 dias']], 604800);
        if (secs != null) attempt(() => api.put(`/messages/${m.id}/pin`, { secs }));
      }],
      normal && mine && active && !m.viewOnce && m.type === 'text' && Date.now() - m.createdAt < 9e5 && ['pencil', 'Editar', () => box.edit(m)],
      normal && mine && ['info', 'Dados da mensagem', () => info(m)],
      ['square-check', 'Selecionar', () => { selecting = true; root.firstChild.classList.add('selecting'); toggle(m); }],
      ['trash-2', 'Apagar', () => remove([m]), 'danger'],
    ], quick);
  }
  async function info(m) {
    const r = await attempt(() => api.get(`/messages/${m.id}/info`));
    if (!r) return;
    putUsers(r.users);
    const sec = (label, tick, rows, key) => h('section', h('h3.sec', tickIcon(tick), label), rows.length ? rows.map((x) => h('div.row.static', userAvatar(x.userId, 38), h('span.row-main', h('b', nameOf(x.userId)), key && h('small', dateTime(x[key]))))) : h('p.muted', 'Ninguém'));
    const read = r.rows.filter((x) => x.readAt);
    const del = r.rows.filter((x) => !x.readAt && x.deliveredAt);
    dialog('Dados da mensagem', [sec('Lida por', 'read', read, 'readAt'), sec('Entregue a', 'delivered', del, 'deliveredAt'), sec('Ainda não entregue a', 'sent', r.rows.filter((x) => !x.deliveredAt))], { cls: 'small' });
  }
  function remove(all) {
    const ch = c();
    const forAll = !ch.left && all.every((m) => !m.deleted && !['call', 'system'].includes(m.type) && ((m.senderId === state.me.id && Date.now() - m.createdAt < 60 * 36e5) || (ch.type === 'group' && ch.role === 'admin')));
    const run = (all_) => async () => { if (await attempt(() => api.post('/messages/delete', { ids: all.map((m) => m.id), forAll: all_ }))) endSelect(); };
    dialog(`Apagar ${plural(all.length, 'mensagem', 'mensagens')}?`, h('p', forAll ? 'Apagar para todos remove a mensagem de todos os participantes.' : 'A mensagem some só para você, também no celular.'), { cls: 'small', actions: [{ label: 'Cancelar' }, { label: 'Apagar para mim', kind: 'danger', run: run(false) }, ...(forAll ? [{ label: 'Apagar para todos', kind: 'danger', run: run(true) }] : [])] });
  }
  function toggle(m) {
    if (!m?.id || m.type === 'system') return;
    selected.has(m.id) ? selected.delete(m.id) : selected.set(m.id, m);
    find(m)?.classList.toggle('sel', selected.has(m.id));
    paintHead();
  }
  function endSelect() {
    selecting = false;
    selected.clear();
    root.firstChild?.classList.remove('selecting');
    list.querySelectorAll('.sel').forEach((e) => e.classList.remove('sel'));
    if (alive) paintHead();
  }
  list.addEventListener('click', (e) => { if (!selecting) return; const el = e.target.closest('.msg'); if (el) { e.preventDefault(); e.stopPropagation(); toggle(el.msg); } }, true);
  list.addEventListener('contextmenu', (e) => { const m = e.target.closest('.msg')?.msg; if (m && m.type !== 'system' && !getSelection().toString() && !e.target.closest('a')) { e.preventDefault(); msgMenu(m, e.clientX, e.clientY); } });
  list.addEventListener('dblclick', (e) => { const m = e.target.closest('.bubble')?.closest('.msg')?.msg; if (m?.id && !m.deleted && !foot.dataset.locked && !['call', 'system'].includes(m.type)) box.reply(m); });

  // Arrastar para o lado responde (celular).
  let sw = null;
  list.addEventListener('touchstart', (e) => { const el = e.target.closest('.msg'); sw = el?.msg?.id && !el.msg.deleted && !e.target.closest('.wave') && !['call', 'system'].includes(el.msg.type) ? { el, x: e.touches[0].clientX, y: e.touches[0].clientY, d: 0 } : null; }, { passive: true });
  list.addEventListener('touchmove', (e) => {
    if (!sw) return;
    const dx = e.touches[0].clientX - sw.x;
    if (!sw.d && Math.abs(e.touches[0].clientY - sw.y) > Math.abs(dx)) { sw = null; return; }
    sw.d = Math.max(0, Math.min(dx, 80));
    if (sw.d > 10) sw.el.style.transform = `translateX(${sw.d}px)`;
  }, { passive: true });
  list.addEventListener('touchend', () => { if (!sw) return; sw.el.style.transform = ''; if (sw.d > 55 && !foot.dataset.locked) { navigator.vibrate?.(15); box.reply(sw.el.msg); } sw = null; });

  /* busca dentro da conversa */
  function searchBar() {
    let hits = [], at = 0;
    const count = h('small');
    const step = (d) => { if (!hits.length) return; at = (at + d + hits.length) % hits.length; count.textContent = `${at + 1}/${hits.length}`; jump(hits[at].id); };
    let t;
    const input = h('input', { type: 'search', placeholder: 'Buscar na conversa', 'aria-label': 'Buscar na conversa', onkeydown: (e) => { if (e.key === 'Enter') step(e.shiftKey ? -1 : 1); if (e.key === 'Escape') { e.stopPropagation(); close(); } }, oninput: () => { clearTimeout(t); t = setTimeout(async () => {
      term = input.value.trim();
      const r = term.length > 1 ? await attempt(() => api.get(`/search?chat=${chat.id}&q=${encodeURIComponent(term)}`)) : null;
      hits = r?.messages ?? [];
      at = 0;
      count.textContent = term.length > 1 && !hits.length ? 'Nada encontrado' : '';
      if (hits.length) step(0);
    }, 300); } });
    const bar = h('div.search-bar', input, count, iconBtn('arrow-down', 'Mais antiga', () => step(1), { class: 'flip' }), iconBtn('arrow-down', 'Mais nova', () => step(-1)), iconBtn('x', 'Fechar busca', () => close()));
    const close = () => bar.remove();
    head.after(bar);
    input.focus();
  }

  /* eventos ao vivo */
  const off = [];
  const on = (t, fn) => off.push(listen(t, fn));
  on('message', (m) => {
    if (m.chatId !== chat.id) return;
    const old = (m.clientId && list.querySelector(`[data-client="${m.clientId}"]`)) || (m.id && find(m));
    const i = m.id ? msgs.findIndex((x) => x.id === m.id) : -1;
    if (m.id && i >= 0) msgs[i] = m;
    else if (m.id && !m.update && !newer) { msgs.push(m); msgs.sort((a, b) => a.id - b.id); }
    if (old) {
      const stick = atEnd();
      const prev = [...msgs, ...pend()];
      const k = prev.findIndex((x) => (m.id ? x.id === m.id : x.clientId === m.clientId));
      old.replaceWith(make(m, prev[k - 1]));
      if (stick) scrollEnd();
      return;
    }
    if (m.update || (newer && m.id)) return;
    const stick = atEnd() || m.senderId === state.me.id;
    list.querySelector('.empty')?.remove();
    const all = [...msgs, ...pend()];
    append(m, all[all.indexOf(m) - 1] ?? all.at(-2));
    list.lastElementChild.classList.add('new');
    if (stick) scrollEnd(); else down.hidden = false;
  });
  on('gone', (d) => {
    if (d.chatId !== chat.id) return;
    if (d.all) { msgs = []; more = false; newer = false; return render(); }
    if (d.client) return find({ clientId: d.client })?.remove();
    msgs = msgs.filter((m) => !d.ids.includes(m.id));
    for (const id of d.ids) find({ id })?.remove();
    paintPins();
  });
  on('ticks', (d) => {
    if (d.chatId !== chat.id) return;
    for (const m of msgs) if (d.ticks[m.id]) { m.tick = d.ticks[m.id]; find(m)?.querySelector('.foot .tick')?.replaceWith(tickIcon(m.tick)); }
  });
  on('progress', (p) => { const i = p.chatId === chat.id && find({ clientId: p.clientId })?.querySelector('.progress i'); if (i) i.style.width = p.progress * 100 + '%'; });
  on('look', () => paintChat(root.firstChild, chat.id));
  on('typing', (id) => id === chat.id && !selecting && paintHead());
  on('users', () => { if (!selecting) paintHead(); paintBanner(); paintFoot(); });
  on('chat', (x) => { if (x.id !== chat.id) return; chat.members = x.members; if (!selecting) paintHead(); paintFoot(); paintPins(); paintBanner(); });
  on('online', async () => {
    if (!state.connected || newer) return;
    const r = await loadPage().catch(() => null);
    if (!r) return;
    const stick = atEnd();
    const y = list.scrollTop;
    const from = r.messages[0]?.id ?? 0;
    const kept = msgs.filter((m) => m.id < from);
    msgs = [...kept, ...r.messages];
    // Mensagens antigas podem ter chegado do celular antes da primeira que está na tela.
    more = kept.length ? more || (await loadPage(`?before=${kept[0].id}`).catch(() => null))?.messages.length > 0 : r.more;
    if (!alive) return;
    render();
    if (stick) scrollEnd(); else list.scrollTop = y;
    markRead(c());
  });
  on('ws:history', () => { asked = false; });
  const editLast = () => { const m = msgs.findLast((x) => x.senderId === state.me.id && x.type === 'text' && !x.deleted && Date.now() - x.createdAt < 9e5); if (m) box.edit(m); };
  document.addEventListener('edit-last', editLast);

  paintHead(); paintFoot(); paintBanner(); paintPins();
  loading = true;
  list.append(h('div.empty', h('span.spin')));
  const ready = (async () => {
    const r = await loadPage().catch((e) => { toast(e.message, 'bad'); return null; });
    if (!alive) return;
    if (r) {
      msgs = r.messages; more = r.more;
      if (unreadAtOpen) unreadFrom = msgs.filter((m) => m.senderId !== state.me.id && !['system', 'call'].includes(m.type)).at(-unreadAtOpen)?.id;
    }
    render();
    list.classList.add('ready');
    const line = list.querySelector('.unread-line');
    if (line) line.scrollIntoView({ block: 'start' }); else scrollEnd();
    down.hidden = atEnd();
    markRead(c());
    box.focus();
  })();
  const openMedia = (e) => { const m = e.detail; if (m.chatId === chat.id) viewer(m, msgs.filter((x) => ['image', 'video'].includes(x.type) && !x.viewOnce && !x.deleted && x.media)); };
  document.addEventListener('open-media', openMedia);

  current = {
    id: chat.id, ready, jump, box,
    destroy() { alive = false; off.forEach((f) => f()); box.destroy(); document.removeEventListener('edit-last', editLast); document.removeEventListener('open-media', openMedia); current = null; root.replaceChildren(); },
  };
  return current;
}

/* ---------- ações de conversa usadas em mais de um lugar ---------- */
export async function disappearing(x) {
  const secs = await chooseBox('Mensagens novas somem após', [[0, 'Nunca'], ...Object.entries(DURATION).map(([k, v]) => [Number(k), v])], x.disappear);
  if (secs != null && secs !== x.disappear) attempt(() => api.patch(`/chats/${x.id}`, { disappear: secs }));
}
export async function clearChat(x, remove = false) {
  if (await confirmBox(remove ? 'Apagar conversa?' : 'Limpar conversa?', 'As mensagens somem do seu WhatsApp, também no celular. Os outros participantes continuam com as deles.', remove ? 'Apagar' : 'Limpar', 'danger')) attempt(() => api.post(`/chats/${x.id}/clear`, { remove }));
}
export async function blockUser(id) {
  if (await confirmBox(`Bloquear ${nameOf(id)}?`, 'Essa pessoa não vai mais conseguir ligar nem mandar mensagens para você no WhatsApp.', 'Bloquear', 'danger')) attempt(() => api.put(`/blocks/${id}`, { on: true }), 'Bloqueado');
}

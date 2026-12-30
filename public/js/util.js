const SVG = 'http://www.w3.org/2000/svg';

/** Cria elementos sem usar innerHTML: h('div.classe', {onclick}, filhos...) */
export function h(spec, props, ...kids) {
  if (props == null || typeof props !== 'object' || props.nodeType || Array.isArray(props)) {
    kids.unshift(props);
    props = {};
  }
  const [tag, ...cls] = spec.split('.');
  const el = document.createElement(tag || 'div');
  if (cls.length) el.className = cls.join(' ');
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className += ' ' + v;
    else if (k === 'style') el.style.cssText = v;
    else if (k === 'data') Object.assign(el.dataset, v);
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k in el && !['list', 'form', 'role'].includes(k)) el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  add(el, kids);
  return el;
}
export const add = (el, kids) => el.append(...[kids].flat(Infinity).filter((k) => k != null && k !== false && k !== true && k !== ''));
export function icon(name, size = 22) {
  const s = document.createElementNS(SVG, 'svg');
  const u = document.createElementNS(SVG, 'use');
  u.setAttribute('href', `/icons.svg#${name}`);
  s.setAttribute('width', size);
  s.setAttribute('height', size);
  s.setAttribute('aria-hidden', 'true');
  s.append(u);
  return s;
}
export const iconBtn = (name, label, onclick, props = {}) => h('button.icon-btn', { type: 'button', title: label, 'aria-label': label, onclick, ...props }, icon(name));

/* ---------- telefone ---------- */
const lib = () => window.libphonenumber;
export const fmtPhone = (p) => (p ? lib().parsePhoneNumberFromString(p)?.formatInternational() ?? p : '');
export const toE164 = (raw, country) => {
  const p = lib().parsePhoneNumberFromString(String(raw), country);
  return p?.isValid() ? p.number : null;
};
export const countryOf = (p) => lib().parsePhoneNumberFromString(p)?.country;
const flag = (c) => c.replace(/./g, (x) => String.fromCodePoint(127397 + x.charCodeAt()));

/** Campo de telefone completo: país + número. `value()` devolve E.164 ou null. */
export function phoneInput({ country, value } = {}) {
  const names = new Intl.DisplayNames(['pt-BR'], { type: 'region' });
  const list = lib().getCountries().map((c) => ({ c, name: names.of(c), code: lib().getCountryCallingCode(c) })).sort((a, b) => a.name.localeCompare(b.name, 'pt'));
  const guess = country || /-([A-Z]{2})$/.exec(navigator.language)?.[1] || 'BR';
  const sel = h('select', { 'aria-label': 'País', onchange: () => { code.textContent = '+' + lib().getCountryCallingCode(sel.value); format(); num.focus(); } },
    list.map((x) => h('option', { value: x.c }, `${flag(x.c)} ${x.name} (+${x.code})`)));
  sel.value = list.some((x) => x.c === guess) ? guess : 'BR';
  const code = h('span.dial', '+' + lib().getCountryCallingCode(sel.value));
  const num = h('input', { type: 'tel', autocomplete: 'tel', inputMode: 'tel', placeholder: 'DDD + número', 'aria-label': 'Número com DDD', oninput: () => format() });
  const hint = h('p.phone-hint', { 'aria-live': 'polite' });
  const get = () => toE164(num.value, sel.value);
  function format() {
    const raw = num.value.trim();
    if (raw.startsWith('+')) {
      const p = lib().parsePhoneNumberFromString(raw);
      if (p?.isValid() && p.country) {
        sel.value = p.country;
        code.textContent = '+' + p.countryCallingCode;
        num.value = p.formatNational().replace(/^0/, '');
      }
    } else if (num.selectionStart === num.value.length) {
      const digits = raw.replace(/\D/g, '');
      const f = new (lib().AsYouType)(sel.value).input(digits);
      if (f.replace(/\D/g, '') === digits && !/\D$/.test(f)) num.value = f;
    }
    const ok = get();
    hint.textContent = ok ? `Número completo: ${fmtPhone(ok)}` : raw ? 'Continue até completar o número, com DDD.' : '';
    hint.classList.toggle('ok', !!ok);
  }
  const el = h('div.phone', h('label.field', h('span', 'País'), sel), h('label.field', h('span', 'Telefone'), h('div.phone-row', code, num)), hint);
  if (value) { num.value = value; format(); }
  return { el, value: get, focus: () => num.focus() };
}

/* ---------- datas e tamanhos ---------- */
const df = (o) => { const f = new Intl.DateTimeFormat('pt-BR', o); return (t) => f.format(t); };
export const time = df({ hour: '2-digit', minute: '2-digit' });
const short = df({ day: '2-digit', month: '2-digit', year: '2-digit' });
const long = df({ day: 'numeric', month: 'long', year: 'numeric' });
const wd = df({ weekday: 'long' });
export const dateTime = df({ day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
export const dayKey = (t) => new Date(t).toDateString();
const daysAgo = (t) => Math.round((new Date().setHours(0, 0, 0, 0) - new Date(t).setHours(0, 0, 0, 0)) / 864e5);
export const dayLabel = (t) => { const d = daysAgo(t); return d === 0 ? 'Hoje' : d === 1 ? 'Ontem' : d < 7 ? wd(t) : long(t); };
export const listTime = (t) => { const d = daysAgo(t); return d === 0 ? time(t) : d === 1 ? 'Ontem' : d < 7 ? wd(t).replace('-feira', '') : short(t); };
export const relTime = (t) => { const d = daysAgo(t); return d === 0 ? `hoje às ${time(t)}` : d === 1 ? `ontem às ${time(t)}` : `${short(t)} às ${time(t)}`; };
export const clock = (s) => { s = Math.max(0, Math.round(s || 0)); const p = (n) => String(n).padStart(2, '0'); return s >= 3600 ? `${Math.floor(s / 3600)}:${p(Math.floor(s / 60) % 60)}:${p(s % 60)}` : `${Math.floor(s / 60)}:${p(s % 60)}`; };
export const bytes = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1).replace('.', ',')} MB`);
export const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
export const norm = (s) => String(s ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/* ---------- avisos, janelas e menus ---------- */
const top = () => [...document.querySelectorAll('dialog[open]')].at(-1) ?? document.body;
export function toast(text, kind = '') {
  const el = h('div.toast', { class: kind, role: 'status' }, text);
  document.querySelectorAll('.toast').forEach((t) => t.remove());
  top().append(el);
  setTimeout(() => el.remove(), 4000);
}
/** Executa e mostra o erro para a pessoa em vez de falhar calado. */
export const attempt = async (fn, ok) => {
  try {
    const r = await fn();
    if (ok) toast(ok);
    return r ?? true;
  } catch (e) {
    if (e?.name !== 'AbortError') toast(e.message || 'Algo deu errado', 'bad');
    return null;
  }
};

export function dialog(title, body, { actions = [], cls = '', onclose } = {}) {
  const d = h('dialog.modal', { class: cls, 'aria-label': title || 'Janela' });
  const close = () => d.open && d.close();
  add(d, [
    title && h('header.modal-head', h('h2', title), iconBtn('x', 'Fechar', close)),
    h('div.modal-body', typeof body === 'function' ? body(close) : body),
    actions.length > 0 && h('footer.modal-foot', actions.map((a) => h('button.btn', {
      type: 'button', class: a.kind,
      onclick: async (e) => { const b = e.currentTarget; b.disabled = true; try { if ((await a.run?.()) !== false) close(); } finally { b.disabled = false; } },
    }, a.label))),
  ]);
  d.addEventListener('close', () => { d.remove(); onclose?.(); });
  d.addEventListener('mousedown', (e) => e.target === d && close());
  document.body.append(d);
  d.showModal();
  return { el: d, close };
}
export const confirmBox = (title, text, label = 'Confirmar', kind = 'primary') =>
  new Promise((r) => {
    let v = false;
    dialog(title, h('p', text), { cls: 'small', actions: [{ label: 'Cancelar' }, { label, kind, run: () => { v = true; } }], onclose: () => r(v) });
  });
export const promptBox = (title, { value = '', max = 100, label = 'Salvar', multiline = false, placeholder = '' } = {}) =>
  new Promise((r) => {
    let v = null;
    const input = h(multiline ? 'textarea' : 'input', { value, maxLength: max, placeholder, 'aria-label': title, rows: 4, onkeydown: (e) => { if (e.key === 'Enter' && !multiline) { e.preventDefault(); v = input.value; d.close(); } } });
    const d = dialog(title, h('div.field', input), { cls: 'small', actions: [{ label: 'Cancelar' }, { label, kind: 'primary', run: () => { v = input.value; } }], onclose: () => r(v) });
    input.focus();
  });
export const chooseBox = (title, options, current) =>
  new Promise((r) => {
    let v;
    dialog(title, (close) => h('div.choices', options.map(([value, label]) => h('button.choice', { type: 'button', class: value === current ? 'on' : '', onclick: () => { v = value; close(); } }, label, value === current && icon('check', 18)))), { cls: 'small', onclose: () => r(v) });
  });

let openMenu;
/** Menu flutuante. itens: [ícone, texto, ação, 'danger'?] ou null. `head` é um elemento opcional no topo. */
export function menu(x, y, items, head) {
  openMenu?.();
  const prev = document.activeElement;
  const el = h('div.menu', { role: 'menu', popover: 'manual' }, head, items.filter(Boolean).map(([ic, label, fn, kind]) => h('button', { type: 'button', role: 'menuitem', class: kind, onclick: () => { close(); fn(); } }, icon(ic, 18), label)));
  const out = (e) => !el.contains(e.target) && close();
  const key = (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); prev?.focus?.(); }
    if (['ArrowDown', 'ArrowUp'].includes(e.key)) {
      e.preventDefault();
      const b = [...el.querySelectorAll('[role=menuitem]')];
      b[(b.indexOf(document.activeElement) + (e.key === 'ArrowDown' ? 1 : -1) + b.length) % b.length]?.focus();
    }
  };
  const close = () => { el.remove(); removeEventListener('pointerdown', out, true); removeEventListener('keydown', key, true); openMenu = null; };
  openMenu = close;
  top().append(el);
  el.showPopover?.();
  const r = el.getBoundingClientRect();
  el.style.left = Math.max(8, Math.min(x, innerWidth - r.width - 8)) + 'px';
  el.style.top = Math.max(8, Math.min(y, innerHeight - r.height - 8)) + 'px';
  setTimeout(() => { addEventListener('pointerdown', out, true); addEventListener('keydown', key, true); });
  return close;
}
export const menuAt = (e, items, head) => { const r = e.currentTarget.getBoundingClientRect(); return menu(r.left, r.bottom + 4, items, head); };

export function pickFiles({ accept = '', multiple = false, capture } = {}) {
  return new Promise((r) => {
    const i = h('input', { type: 'file', accept, multiple, style: 'display:none' });
    if (capture) i.setAttribute('capture', capture);
    i.onchange = () => { r([...i.files]); i.remove(); };
    i.oncancel = () => { r([]); i.remove(); };
    document.body.append(i);
    i.click();
  });
}
export const copy = (text) => attempt(() => navigator.clipboard.writeText(text), 'Copiado');
export function save(name, content, type = 'text/plain') {
  if (window.MyMSSApp) return window.MyMSSApp.save(name, type, content);
  const a = h('a', { href: URL.createObjectURL(new Blob([content], { type })), download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
export const uid = () => (crypto.randomUUID ? crypto.randomUUID() : [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join(''));

/* ---------- imagens ---------- */
export async function resizeImage(file, max = 1600, { square = false, type = 'image/jpeg', quality = 0.82 } = {}) {
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }).catch(() => { throw new Error('Não consegui abrir esta imagem'); });
  const side = Math.min(bmp.width, bmp.height);
  const [sx, sy, sw, sh] = square ? [(bmp.width - side) / 2, (bmp.height - side) / 2, side, side] : [0, 0, bmp.width, bmp.height];
  const k = Math.min(1, max / Math.max(sw, sh));
  const c = h('canvas', { width: Math.round(sw * k), height: Math.round(sh * k) });
  const ctx = c.getContext('2d');
  if (type === 'image/jpeg') { ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height); }
  ctx.drawImage(bmp, sx, sy, sw, sh, 0, 0, c.width, c.height);
  const blob = await new Promise((r) => c.toBlob(r, type, quality));
  return { blob, w: c.width, h: c.height };
}
export const fileUrl = (f, dl) => `/api/files/${typeof f === 'string' ? f : f.id}${dl ? '?download' : ''}`;

/* ---------- sons ---------- */
let ac;
function beep(freqs, dur = 0.12, vol = 0.08) {
  try {
    ac ??= new AudioContext();
    freqs.forEach((f, i) => {
      const o = ac.createOscillator();
      const g = ac.createGain();
      const t = ac.currentTime + i * dur;
      o.frequency.value = f;
      g.gain.setValueAtTime(vol, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(g).connect(ac.destination);
      o.start(t);
      o.stop(t + dur);
    });
  } catch { /* sem áudio disponível */ }
}
export const sounds = {
  message: () => localStorage.sounds !== 'off' && beep([660, 880]),
  sent: () => localStorage.sounds !== 'off' && beep([520], 0.06, 0.04),
  end: () => beep([480, 360], 0.18),
  ring(outgoing) {
    const play = () => (outgoing ? beep([425], 0.9, 0.05) : beep([784, 988, 784, 988, 1175], 0.16, 0.12));
    play();
    const t = setInterval(play, outgoing ? 4000 : 2000);
    return () => clearInterval(t);
  },
};

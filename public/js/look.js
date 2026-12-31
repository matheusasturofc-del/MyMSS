// Aparência escolhida pela pessoa: vale na hora, fica guardada junto das conversas e pode mudar em cada conversa.
import { api } from './api.js';
import { emit, on } from './store.js';
import { fileUrl, toast } from './util.js';

const BASE = { theme: 'auto', accent: null, bar: null, mine: null, theirs: null, wall: null, photo: null, dim: 20, size: 100, shape: 'redondo', still: false, enter: false, sounds: true, quick: ['👍', '❤️', '😂', '😮', '😢', '🙏'], lists: [], chats: {} };
export const SHAPES = { redondo: ['16px', '5px', 'Redondo'], bolha: ['22px', '22px', 'Bolha'], suave: ['9px', '3px', 'Suave'], reto: ['3px', '0px', 'Reto'] };
const cached = () => { try { return JSON.parse(localStorage.look); } catch { return null; } };
export const look = { ...BASE, theme: localStorage.theme || 'auto', sounds: localStorage.sounds !== 'off', ...cached() };

/* ---------- cores ---------- */
const HEX = /^#[0-9a-f]{6}$/i;
const rgb = (x) => [1, 3, 5].map((i) => parseInt(x.slice(i, i + 2), 16));
export function toHsl(x) {
  const [r, g, b] = rgb(x).map((v) => v / 255);
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min, l = (max + min) / 2;
  const hue = !d ? 0 : max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [hue * 60, d ? d / (1 - Math.abs(2 * l - 1)) : 0, l];
}
export function fromHsl(hue, s, l) {
  const f = (n) => { const k = (n + hue / 30) % 12; return Math.round(255 * (l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1)))).toString(16).padStart(2, '0'); };
  return '#' + f(0) + f(8) + f(4);
}
const light = (x) => { const [r, g, b] = rgb(x).map((v) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const DARK = '#14182a', WHITE = '#ffffff';
/** Letra clara ou escura: a que dá mais contraste com o fundo. */
export const inkOn = (x) => { const l = light(x); return 1.05 / (l + 0.05) > (l + 0.05) / (light(DARK) + 0.05) ? WHITE : DARK; };
const dark = () => document.documentElement.dataset.theme === 'dark';
/** Cor clara escolhida no tema claro ganha uma versão escura no tema escuro. */
const shade = (x, max, to) => { const [hue, s, l] = toHsl(x); return dark() && l > max ? fromHsl(hue, s * 0.65, to) : x; };
const ok = (x) => (HEX.test(x ?? '') ? x : null);
export const bubbleColor = (x) => shade(x, 0.5, 0.25);
export const wallColor = (x) => shade(x, 0.3, 0.09);

/* ---------- aplicar ---------- */
function applyRoot() {
  localStorage.theme = look.theme;
  window.applyTheme();
  const { style, dataset } = document.documentElement;
  style.cssText = '';
  const accent = ok(look.accent), bar = ok(look.bar);
  if (accent) { style.setProperty('--accent', accent); style.setProperty('--on-accent', inkOn(accent)); }
  if (bar) {
    const [hue, s, l] = toHsl(bar);
    const base = Math.min(l, 0.3); // o texto da barra é sempre claro
    style.setProperty('--night', fromHsl(hue, s, base));
    style.setProperty('--night-2', fromHsl(hue, s, base + 0.09));
  }
  style.setProperty('--fs', Math.min(1.6, Math.max(0.8, look.size / 100 || 1)));
  const [r, tail] = SHAPES[look.shape] ?? SHAPES.redondo;
  style.setProperty('--r', r);
  style.setProperty('--tail', tail);
  window.mssSounds = look.sounds;
  dataset.still = look.still ? '1' : '';
  localStorage.lookCss = style.cssText;
}
const photos = new Map(); // o papel de parede é baixado uma vez por sessão
const photoUrl = (id) => { if (!photos.has(id)) photos.set(id, fetch(fileUrl(id)).then((r) => (r.ok ? r.blob() : Promise.reject())).then(URL.createObjectURL).catch(() => { photos.delete(id); return null; })); return photos.get(id); };
export const lookOf = (chatId) => {
  const own = look.chats[chatId] ?? {};
  const out = { ...look, ...own };
  if ('wall' in own && own.wall !== 'foto') out.photo = null;
  return out;
};
/** Pinta uma conversa (ou a amostra) com o que vale para ela. */
export function paintChat(el, chatId) {
  const x = lookOf(chatId);
  for (const p of ['--mine', '--mine-2', '--mine-ink', '--mine-ink-2', '--theirs', '--theirs-ink', '--theirs-ink-2', '--mine-read', '--wall', 'background-image']) el.style.removeProperty(p);
  for (const k of ['mine', 'theirs']) {
    const c = ok(x[k]) && bubbleColor(x[k]);
    el.toggleAttribute(`data-${k}`, !!c);
    if (!c) continue;
    const ink = inkOn(c);
    el.style.setProperty(`--${k}`, c);
    el.style.setProperty(`--${k}-ink`, ink);
    el.style.setProperty(`--${k}-ink-2`, `rgb(${rgb(ink).join(' ')} / .82)`);
    if (k === 'mine') { el.style.setProperty('--mine-2', `color-mix(in srgb, ${c} 86%, ${ink})`); el.style.setProperty('--mine-read', ink === WHITE ? '#9fdcff' : '#0a5fae'); }
  }
  const color = ok(x.wall);
  const photo = x.wall === 'foto' && /^fundo-[\w-]+$/.test(x.photo ?? '') ? x.photo : null;
  el.toggleAttribute('data-paper', !!(color || photo));
  if (color) el.style.setProperty('--wall', wallColor(color));
  el.paper = photo;
  if (photo) photoUrl(photo).then((url) => {
    if (!url || el.paper !== photo) return;
    const k = Math.min(80, Math.max(0, Number(x.dim) || 0)) / 100;
    el.style.backgroundImage = `linear-gradient(rgb(0 0 0 / ${k}), rgb(0 0 0 / ${k})), url("${url}")`;
  });
}
function apply() { applyRoot(); emit('look'); }

/* ---------- guardar ---------- */
let timer = null;
function send() {
  clearTimeout(timer);
  timer = null;
  return api.put('/look', look).catch((e) => toast(e.message, 'bad'));
}
export const flush = () => timer && send();
/** Muda o geral ou, com `chatId`, só aquela conversa. Valor `undefined` numa conversa volta para o geral. */
export function setLook(change, chatId) {
  if (chatId) {
    const own = { ...look.chats[chatId], ...change };
    for (const k in own) if (own[k] === undefined) delete own[k];
    look.chats = { ...look.chats, [chatId]: own };
    if (!Object.keys(own).length) delete look.chats[chatId];
  } else Object.assign(look, change);
  cache();
  apply();
  clearTimeout(timer);
  timer = setTimeout(send, 500);
}
export const resetLook = (chatId) => (chatId ? setLook(Object.fromEntries(Object.keys(look.chats[chatId] ?? {}).map((k) => [k, undefined])), chatId) : setLook({ ...Object.fromEntries(['theme', 'accent', 'bar', 'mine', 'theirs', 'wall', 'photo', 'dim', 'size', 'shape', 'still'].map((k) => [k, BASE[k]])) }));
// No aparelho fica só o visual; listas e conversas não.
const cache = () => { const { chats, lists, photo, ...rest } = look; localStorage.look = JSON.stringify({ ...rest, wall: rest.wall === 'foto' ? null : rest.wall }); };
export function receiveLook(x) {
  if (timer) return;
  if (x) { Object.assign(look, BASE, x); cache(); } else Object.assign(look, { chats: {}, lists: [], photo: null });
  apply();
}
on('ws:look', (d) => receiveLook(d.look));
document.addEventListener('theme', apply);
addEventListener('pagehide', flush);
applyRoot();

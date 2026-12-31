// Janela "Personalizar": a amostra em cima muda junto com cada escolha.
import { api, upload } from './api.js';
import { emojiPanel } from './emoji.js';
import { SHAPES, bubbleColor, flush, fromHsl, inkOn, look, lookOf, paintChat, resetLook, setLook, toHsl, wallColor } from './look.js';
import { chatTitle, state } from './store.js';
import { attempt, confirmBox, dialog, h, icon, pickFiles, resizeImage } from './util.js';

const THEMES = [
  ['Padrão', { accent: null, bar: null, mine: null, theirs: null, wall: null }],
  ['Verde', { accent: '#1fa855', bar: '#0b3d2e', mine: '#d9fdd3', theirs: null, wall: '#efeae2' }],
  ['Azul', { accent: '#2f7bf6', bar: '#12305f', mine: '#cfe3ff', theirs: null, wall: '#e3ecf8' }],
  ['Roxo', { accent: '#8b5cf6', bar: '#331d63', mine: '#e4d8ff', theirs: null, wall: '#efeaf9' }],
  ['Rosa', { accent: '#ec4899', bar: '#5c1a3c', mine: '#ffd6e8', theirs: null, wall: '#fbecf3' }],
  ['Vermelho', { accent: '#e5383b', bar: '#4f1417', mine: '#ffd5d2', theirs: null, wall: '#f8eceb' }],
  ['Mar', { accent: '#0ea5a4', bar: '#0c3f45', mine: '#c5f1ee', theirs: null, wall: '#e2f1f1' }],
  ['Grafite', { accent: '#8d99ae', bar: '#1d1f24', mine: '#3a3f4b', theirs: null, wall: '#d9dce1' }],
];
const PAINT = {
  accent: ['#ffb31a', '#f97316', '#e5383b', '#ec4899', '#8b5cf6', '#2f7bf6', '#0ea5a4', '#1fa855'],
  bar: ['#1b2040', '#1d1f24', '#12305f', '#0c3f45', '#0b3d2e', '#331d63', '#5c1a3c', '#4f1417'],
  mine: ['#ffe6b0', '#d9fdd3', '#cfe3ff', '#e4d8ff', '#ffd6e8', '#c5f1ee', '#2f7bf6', '#3a3f4b'],
  theirs: ['#ffffff', '#f3f0ea', '#e8eefb', '#e9f7ea', '#fdeef5', '#fff6d6', '#dfe3ea', '#3a3f4b'],
  wall: ['#e4e8f1', '#efeae2', '#cfe0f5', '#cfe6da', '#f3dbe5', '#e6dcf7', '#f7ecc9', '#22262f'],
};
const SHOW = { mine: bubbleColor, theirs: bubbleColor, wall: wallColor };

export function customize(chatId) {
  const chat = chatId && state.chats.get(chatId);
  const values = () => (chatId ? look.chats[chatId] ?? {} : look);
  const set = (change, repaint = true) => { setLook(change, chatId); paintChat(sample, chatId); if (repaint) paint(); };
  const sample = h('div.chat.sample', { 'aria-hidden': 'true' },
    h('div.messages', bub('theirs', 'Oi! Gostou das cores?', '19:42'), bub('mine', 'Adorei, ficou a minha cara 😍', '19:43')));
  const body = h('div.look');
  const mixing = new Set();

  const row = (title, ...kids) => h('section', h('h3', title), ...kids);
  const pills = (options, value, pick) => h('div.chips.tabs', options.map(([v, label]) => h('button', { type: 'button', class: v === value ? 'on' : '', 'aria-pressed': String(v === value), onclick: () => pick(v) }, label)));
  const slider = (label, value, min, max, fn, cls = '') => h('label.slide', h('span', label), h('input', { type: 'range', class: cls, min, max, value, oninput: (e) => fn(Number(e.target.value)) }));
  const onoff = (title, sub, on, fn) => h('button.row.item', { type: 'button', role: 'switch', 'aria-checked': String(on), onclick: () => fn(!on) }, h('span.row-main', h('b', title), h('small', sub)), h('span.box', { class: on ? 'on' : '' }, on && icon('check', 14)));

  function colors(title, key) {
    const now = values()[key];
    const custom = /^#/.test(now ?? '') && !PAINT[key].includes(now);
    const see = SHOW[key] ?? ((x) => x);
    const none = chatId ? undefined : null;
    const dot = (c) => h('button.dot-color', { type: 'button', style: `--c:${see(c)};--i:${inkOn(see(c))}`, class: now === c ? 'on' : '', 'aria-label': `${title}: cor ${PAINT[key].indexOf(c) + 1}`, onclick: () => set({ [key]: c }) }, now === c && icon('check', 18));
    const kids = [h('div.dots',
      h('button.dot-auto', { type: 'button', class: now == null ? 'on' : '', onclick: () => set({ [key]: none }) }, chatId ? 'Geral' : 'Padrão'),
      PAINT[key].map(dot),
      h('button.dot-color.rainbow', { type: 'button', class: custom ? 'on' : '', 'aria-label': `${title}: outra cor`, onclick: () => { mixing.has(key) ? mixing.delete(key) : mixing.add(key); paint(); } }, icon('palette', 18)),
      key === 'wall' && h('button.dot-auto', { type: 'button', class: now === 'foto' ? 'on' : '', onclick: photo }, icon('image', 18), 'Foto'))];
    if (mixing.has(key)) {
      let [hue, s, l] = toHsl(/^#/.test(now ?? '') ? now : PAINT[key][1]);
      s = Math.max(s, 0.05);
      const mix = () => set({ [key]: fromHsl(hue, s, l) }, false);
      kids.push(h('div.mix', slider('Cor', Math.round(hue), 0, 359, (v) => { hue = v; mix(); }, 'hue'), slider('Força', Math.round(s * 100), 0, 100, (v) => { s = v / 100; mix(); }), slider('Brilho', Math.round(l * 100), 5, 97, (v) => { l = v / 100; mix(); })));
    }
    if (key === 'wall' && now === 'foto') kids.push(slider('Escurecer a foto', lookOf(chatId).dim, 0, 80, (v) => set({ dim: v }, false)));
    return row(title, ...kids);
  }
  async function photo() {
    const [f] = await pickFiles({ accept: 'image/*' });
    if (!f) return;
    const r = await attempt(async () => api.post('/look/photo', { file: (await upload((await resizeImage(f, 1800, { quality: 0.85 })).blob, 'fundo.jpg')).id }));
    if (r?.id) set({ wall: 'foto', photo: r.id });
  }
  function paint() {
    const v = values();
    body.replaceChildren(...[
      chatId ? h('p.muted', 'Vale só nesta conversa e só você vê.') : row('Claro ou escuro', pills([['auto', 'Automático'], ['light', 'Claro'], ['dark', 'Escuro']], look.theme, (theme) => set({ theme }))),
      row('Temas prontos', h('div.themes', THEMES.map(([name, t]) => {
        const c = { ...t, mine: t.mine ?? '#ffe6b0', wall: t.wall ?? '#e4e8f1' };
        const mine = chatId ? { mine: t.mine ?? undefined, theirs: undefined, wall: t.wall ?? undefined } : t;
        return h('button', { type: 'button', onclick: () => set(chatId ? mine : { ...mine, photo: null }) }, h('span.theme-ic', { style: `--w:${wallColor(c.wall)};--m:${bubbleColor(c.mine)};--a:${t.accent ?? '#ffb31a'}` }), name);
      }))),
      colors('Fundo da conversa', 'wall'),
      colors('Meus balões', 'mine'),
      colors('Balões dos outros', 'theirs'),
      ...(chatId ? [] : [
        colors('Cor principal', 'accent'),
        colors('Barra', 'bar'),
        row('Formato dos balões', pills(Object.entries(SHAPES).map(([k, x]) => [k, x[2]]), v.shape, (shape) => set({ shape }))),
        row('Tamanho da letra', slider('A', look.size, 80, 160, (size) => set({ size }, false), 'letters')),
        onoff('Animações', 'Movimento ao abrir conversas, menus e janelas', !look.still, (on) => set({ still: !on })),
      ]),
      h('button.link.reset', { type: 'button', onclick: async () => { if (await confirmBox('Voltar ao padrão?', chatId ? 'Esta conversa volta a usar a aparência geral.' : 'As cores, o fundo, a letra e os balões voltam ao padrão. O que você mudou em cada conversa continua.', 'Voltar')) { mixing.clear(); resetLook(chatId); paintChat(sample, chatId); paint(); } } }, chatId ? 'Usar a aparência geral' : 'Voltar tudo ao padrão'),
    ].filter(Boolean));
  }
  paintChat(sample, chatId);
  paint();
  dialog(chatId ? `Aparência: ${chatTitle(chat)}` : 'Personalizar', [sample, body], { cls: 'look-box', onclose: flush });
}
const bub = (who, text, time) => h(`div.msg.${who}`, h('div.col', h('div.bubble', h('span.text', text), h('span.foot', time, who === 'mine' && icon('check-check', 16)))));

/** Troca os seis emojis que aparecem ao segurar uma mensagem. */
export function quickDialog() {
  let at = 0;
  const slots = h('div.quick.slots');
  const paint = () => slots.replaceChildren(...look.quick.map((e, i) => h('button', { type: 'button', class: i === at ? 'on' : '', 'aria-label': `Reação ${i + 1}: ${e}`, onclick: () => { at = i; paint(); } }, e)));
  paint();
  dialog('Reações rápidas', [h('p.muted', 'Toque em uma e escolha o emoji novo.'), slots, emojiPanel((e) => { setLook({ quick: look.quick.map((x, i) => (i === at ? e : x)) }); at = (at + 1) % look.quick.length; paint(); })], { cls: 'small', onclose: flush });
}

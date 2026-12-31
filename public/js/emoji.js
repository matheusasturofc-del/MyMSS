import { attempt, h, icon } from './util.js';
import { api } from './api.js';
import { stickerArt } from './sticker.js';
import { on } from './store.js';

const SETS = [
  ['😀', '😀😃😄😁😆😅🤣😂🙂🙃😉😊😇🥰😍🤩😘😗😚😙🥲😋😛😜🤪😝🤑🤗🤭🤫🤔🤐🤨😐😑😶😏😒🙄😬🤥😌😔😪🤤😴😷🤒🤕🤢🤮🤧🥵🥶🥴😵🤯🤠🥳🥸😎🤓🧐😕😟🙁😮😯😲😳🥺😦😧😨😰😥😢😭😱😖😣😞😓😩😫🥱😤😡😠🤬😈👿💀💩🤡👻👽🤖😺😸😹😻😼😽🙀😿😾🙈🙉🙊'],
  ['👋', '👋🤚🖐️✋🖖👌🤌🤏✌️🤞🤟🤘🤙👈👉👆👇☝️👍👎✊👊🤛🤜👏🙌👐🤲🤝🙏✍️💅🤳💪🦵🦶👂👃🧠👀👅👄👶🧒👦👧🧑👨👩🧓👴👵🙅🙆💁🙋🙇🤦🤷👮👷🤴👸🦸🦹🧙🧚🧛🧜🧝💃🕺👯🏃🚶👫👭👬💏💑👪'],
  ['❤️', '❤️🧡💛💚💙💜🖤🤍🤎💔❣️💕💞💓💗💖💘💝💟💋💯💢💥💫💦💨💬💭💤✨⭐🌟🔥🎉🎊🎈🎁🏆🥇🥈🥉✅❌❓❗⚠️🚫♻️🔔🎵🎶➕➖'],
  ['🐶', '🐶🐱🐭🐹🐰🦊🐻🐼🐨🐯🦁🐮🐷🐸🐵🐔🐧🐦🐤🦆🦅🦉🦇🐺🐗🐴🦄🐝🐛🦋🐌🐞🐜🕷️🐢🐍🦎🐙🦑🦐🦀🐠🐟🐬🐳🦈🐊🐅🐆🐘🦒🐪🐎🐖🐑🐐🐕🐈🦜🦚🌵🎄🌲🌳🌴🌱🌿🍀🍁🍂🌷🌹🌺🌸🌼🌻🌞🌙🌎🌈☀️⛅🌧️⚡❄️🌊'],
  ['🍔', '🍏🍎🍐🍊🍋🍌🍉🍇🍓🍈🍒🍑🥭🍍🥥🥝🍅🥑🍆🥔🥕🌽🌶️🥒🥦🧄🧅🍞🥐🥖🧀🥚🍳🥞🥓🥩🍗🍖🌭🍔🍟🍕🥪🌮🌯🥗🍝🍜🍲🍣🍤🍚🍦🍰🎂🍮🍫🍿🍩🍪☕🍵🥤🧃🍺🍻🥂🍷🥃🍸🍹🧉'],
  ['⚽', '⚽🏀🏈⚾🎾🏐🏉🎱🏓🏸🥅⛳🏹🎣🥊🥋🛹⛸️🎿🏂🏋️🤸🏄🏊🚴🎯🎮🎲🎨🎬🎤🎧🎹🥁🎷🎸🎻🚗🚕🚌🏎️🚓🚑🚒🚚🚜🏍️🚲✈️🚀🚁⛵🚢🏠🏢🏥🏫🏖️🏝️⛰️🗽⛪'],
  ['💡', '⌚📱💻⌨️🖥️📷📹📺📻⏰⌛🔋💡🔦💸💵💳💎🔧🔨🔑🔒🚪🛏️🚿🛒🎀📦📫📝📅📌📎✂️📚📖📰🔍💊💉🧬🧹🧻🧼👕👖👗👟👠👜🎒👓☂️👑💍💄'],
  ['🇧🇷', '🇧🇷🇵🇹🇦🇴🇲🇿🇨🇻🇦🇷🇺🇾🇵🇾🇨🇱🇧🇴🇵🇪🇨🇴🇻🇪🇪🇨🇲🇽🇺🇸🇨🇦🇪🇸🇫🇷🇮🇹🇩🇪🇬🇧🇮🇪🇳🇱🇧🇪🇨🇭🇯🇵🇰🇷🇨🇳🇮🇳🇦🇺🇿🇦🏳️‍🌈🏴‍☠️'],
];
const split = (s) => [...new Intl.Segmenter('pt', { granularity: 'grapheme' }).segment(s)].map((x) => x.segment);
const recents = () => JSON.parse(localStorage.emojis || '[]');
const use = (e) => (localStorage.emojis = JSON.stringify([e, ...recents().filter((x) => x !== e)].slice(0, 32)));

/** Painel de emojis; com `onsticker`, ganha a aba de figurinhas. */
export function emojiPanel(onpick, onsticker) {
  const grid = h('div.emoji-grid');
  const btn = (e) => h('button', { type: 'button', onclick: () => { use(e); onpick(e); } }, e);
  const tabs = h('div.emoji-tabs');
  const show = (i) => {
    [...tabs.children].forEach((t, j) => t.classList.toggle('on', j === i));
    grid.className = 'emoji-grid';
    grid.scrollTop = 0;
    if (i === 0) return grid.replaceChildren(...(recents().length ? recents() : split('👍❤️😂😮😢🙏🔥🎉👏😍')).map(btn));
    if (i > SETS.length) return stickers();
    grid.replaceChildren(...split(SETS[i - 1][1]).map(btn));
  };
  async function stickers() {
    grid.className = 'emoji-grid stickers';
    if (!grid.querySelector('.new-sticker')) grid.replaceChildren(h('p.muted', 'Carregando…'));
    const list = await api.get('/stickers').catch(() => []);
    if (!grid.classList.contains('stickers')) return;
    const y = grid.scrollTop;
    const pick = (s) => h('button', { type: 'button', title: s.sound ? 'Enviar figurinha com som' : 'Enviar figurinha', onclick: () => onsticker(s) }, stickerArt({ file: s.id, lottie: s.mime === 'application/was' }), s.sound && h('span.snd', icon('volume-2', 13)));
    const [saved, recent] = [list.filter((s) => s.saved), list.filter((s) => !s.saved)];
    const sync = h('button.link.wide-row', { type: 'button', onclick: async () => { sync.disabled = true; if (!(await attempt(() => api.post('/stickers/sync'), 'Pedido feito. Elas aparecem aqui aos poucos.'))) sync.disabled = false; } }, 'Buscar minhas figurinhas do WhatsApp');
    grid.replaceChildren(
      h('button.new-sticker', { type: 'button', onclick: () => onsticker(null) }, icon('plus'), 'Criar'),
      ...saved.map(pick),
      ...(recent.length ? [h('small.wide-row', 'Usadas há pouco no WhatsApp'), ...recent.map(pick)] : []),
      sync,
    );
    grid.scrollTop = y;
  }
  // Enquanto chegam do WhatsApp, a lista aberta se atualiza sozinha.
  const off = on('ws:stickers', () => (panel.isConnected ? grid.classList.contains('stickers') && !panel.parentElement.hidden && stickers() : off()));
  tabs.append(...[icon('clock', 18), ...SETS.map((s) => s[0]), ...(onsticker ? [icon('sticker', 18)] : [])].map((t, i) => h('button', { type: 'button', 'aria-label': i === 0 ? 'Recentes' : i > SETS.length ? 'Figurinhas' : 'Categoria ' + i, onclick: () => show(i) }, t)));
  show(recents().length ? 0 : 1);
  const panel = h('div.emoji-panel', tabs, grid);
  return panel;
}

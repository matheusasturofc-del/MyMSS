import { h, icon } from './util.js';
import { api } from './api.js';
import { fileUrl } from './util.js';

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
    grid.replaceChildren(h('p.muted', 'Carregando…'));
    const list = await api.get('/stickers').catch(() => []);
    grid.replaceChildren(
      h('button.new-sticker', { type: 'button', onclick: () => onsticker(null) }, icon('plus'), 'Criar'),
      ...list.map((s) => h('button', { type: 'button', title: 'Enviar figurinha', onclick: () => onsticker(s.id) }, h('img', { src: fileUrl(s), alt: 'Figurinha', loading: 'lazy' }))),
    );
  }
  tabs.append(...[icon('clock', 18), ...SETS.map((s) => s[0]), ...(onsticker ? [icon('sticker', 18)] : [])].map((t, i) => h('button', { type: 'button', 'aria-label': i === 0 ? 'Recentes' : i > SETS.length ? 'Figurinhas' : 'Categoria ' + i, onclick: () => show(i) }, t)));
  show(recents().length ? 0 : 1);
  return h('div.emoji-panel', tabs, grid);
}

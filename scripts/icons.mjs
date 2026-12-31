// Gera public/icons.svg com os ícones usados no app: node scripts/icons.mjs
import fs from 'node:fs';
const names = `message-circle phone video circle-dashed settings search plus ellipsis-vertical arrow-left x send mic paperclip smile check check-check clock
 reply forward copy star pin trash-2 pencil info image camera file-text map-pin user users user-plus chart-bar sticker eye lock bell bell-off archive
 archive-restore mail log-out link share-2 download play pause phone-off mic-off video-off monitor-up switch-camera minimize-2 chevron-down chevron-right ban timer
 smartphone key-round palette phone-incoming phone-outgoing phone-missed circle-alert upload shield eraser square-check refresh-cw arrow-down circle-help volume-2 badge-check`.split(/\s+/);
let out = '<svg xmlns="http://www.w3.org/2000/svg">';
for (const n of names) {
  const s = fs.readFileSync(`node_modules/lucide-static/icons/${n}.svg`, 'utf8');
  out += `<symbol id="${n}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${s.replace(/<!--.*?-->/s, '').replace(/^[\s\S]*?<svg[^>]*>|<\/svg>\s*$/g, '').replace(/\s+/g, ' ').trim()}</symbol>`;
}
fs.writeFileSync('public/icons.svg', out + '</svg>\n');
console.log(names.length, 'ícones');

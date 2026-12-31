// Traduz as mensagens do WhatsApp para os tipos que a tela conhece.
import { WAMessageStubType as S, normalizeMessageContent, toNumber } from 'baileys';
import { digits, myId, person } from './store.js';

const IGNORE = ['protocolMessage', 'reactionMessage', 'encReactionMessage', 'pollUpdateMessage', 'keepInChatMessage', 'pinInChatMessage', 'albumMessage', 'editedMessage', 'eventResponseMessage', 'secretEncryptedMessage', 'pollAddOptionMessage', 'messageHistoryNotice', 'messageHistoryBundle', 'call'];
const POLLS = ['pollCreationMessage', 'pollCreationMessageV2', 'pollCreationMessageV3', 'pollCreationMessageV5', 'pollCreationMessageV6'];
export const pollOf = (c) => POLLS.map((k) => c?.[k]).find(Boolean);
const ENDED = [0, 4, 5]; // atendida, atendida em outro aparelho, em andamento
const NUM = (v) => (v == null ? undefined : toNumber(v));

export const isViewOnce = (msg) => {
  const m = msg.message ?? {};
  const inner = m.ephemeralMessage?.message ?? m;
  const c = normalizeMessageContent(m) ?? {};
  return !!(msg.key?.isViewOnce || inner.viewOnceMessage || inner.viewOnceMessageV2 || inner.viewOnceMessageV2Extension || c.imageMessage?.viewOnce || c.videoMessage?.viewOnce || c.audioMessage?.viewOnce);
};

/** Figurinha Lottie vem embrulhada num formato que a biblioteca não abre. */
export function unwrap(message) {
  const e = message?.ephemeralMessage?.message;
  if (e?.lottieStickerMessage) return { ...message, ephemeralMessage: { message: unwrap(e) } };
  const inner = message?.lottieStickerMessage?.message;
  if (!inner?.stickerMessage) return message;
  const { lottieStickerMessage, ...rest } = message;
  return { ...rest, stickerMessage: inner.stickerMessage };
}
export const wrap = (message) => {
  if (!message?.stickerMessage?.isLottie || message.stickerMessage.audioMessage) return message;
  const { stickerMessage, ...rest } = message;
  return { ...rest, lottieStickerMessage: { message: { stickerMessage } } };
};

/** Conteúdo -> {type, text, meta, media, ctx} ou null quando não é algo para mostrar. */
export function parseContent(message) {
  const c = normalizeMessageContent(message);
  if (!c) return null;
  const media = (x, name) => ({ mime: (x.mimetype || 'application/octet-stream').split(';')[0], size: NUM(x.fileLength) ?? 0, name });
  const dims = (x) => ({ w: x.width || undefined, h: x.height || undefined, duration: x.seconds || undefined, thumb: !!x.jpegThumbnail?.length || undefined });
  const out = (type, text, meta, m, x) => ({ type, text: text || '', meta: meta ?? {}, media: m ?? null, ctx: x?.contextInfo ?? null });
  let x;
  if (c.conversation) return out('text', c.conversation);
  if ((x = c.extendedTextMessage)) return out('text', x.text, {}, null, x);
  if ((x = c.imageMessage)) return out('image', x.caption, dims(x), media(x, 'foto.jpg'), x);
  if ((x = c.videoMessage ?? c.ptvMessage)) return out('video', x.caption, dims(x), media(x, 'video.mp4'), x);
  if ((x = c.audioMessage)) return out('audio', '', { voice: !!x.ptt, duration: x.seconds || 0, wave: x.waveform?.length ? [...x.waveform].map((n) => Math.min(100, n)) : undefined }, media(x, x.ptt ? 'audio.ogg' : 'audio.mp3'), x);
  if ((x = c.stickerMessage)) return out('sticker', '', { ...dims(x), sound: !!x.audioMessage || undefined, lottie: !!x.isLottie || undefined }, media(x, 'figurinha.webp'), x);
  if ((x = c.documentMessage)) return out('document', x.caption, {}, media(x, x.fileName || x.title || 'documento'), x);
  if ((x = c.locationMessage ?? c.liveLocationMessage)) return out('location', [x.name, x.address, x.caption].filter(Boolean).join('\n'), { lat: x.degreesLatitude, lng: x.degreesLongitude, live: !!c.liveLocationMessage }, null, x);
  if ((x = c.contactMessage ?? c.contactsArrayMessage?.contacts?.[0])) {
    const phone = /waid=(\d+)/.exec(x.vcard ?? '')?.[1] ?? /TEL[^:]*:([+\d\s().-]+)/i.exec(x.vcard ?? '')?.[1]?.replace(/[^\d+]/g, '') ?? '';
    const more = (c.contactsArrayMessage?.contacts?.length ?? 1) - 1;
    return out('contact', more > 0 ? `e mais ${more}` : '', { name: x.displayName || phone || 'Contato', phone: phone && !phone.startsWith('+') ? '+' + phone : phone }, null, x);
  }
  if ((x = pollOf(c))) return out('poll', x.name, { options: (x.options ?? []).map((o) => o.optionName), multi: x.selectableOptionsCount !== 1 }, null, x);
  if ((x = c.callLogMesssage)) return out('call', '', { kind: x.isVideo ? 'video' : 'audio', state: ENDED.includes(x.callOutcome) ? 'ended' : x.callOutcome === 3 ? 'declined' : 'missed', duration: NUM(x.durationSecs) || undefined, joined: ENDED.includes(x.callOutcome) ? [myId()] : [] });
  const known = Object.keys(c).filter((k) => c[k] != null && !['messageContextInfo', 'senderKeyDistributionMessage'].includes(k));
  if (!known.length || known.some((k) => IGNORE.includes(k))) return null;
  // Convites, botões, listas, eventos...: mostra o texto que houver e avisa que o resto está no celular.
  x = c[known[0]];
  const text = [x?.contentText, x?.text, x?.body?.text, x?.hydratedTemplate?.hydratedContentText, x?.title, x?.description, x?.caption, x?.name, x?.selectedDisplayText, x?.groupName].find((t) => typeof t === 'string' && t);
  return out('text', (text ? text + '\n' : '') + '_(Abra no celular para ver esta mensagem completa)_', {}, null, x);
}

/** Troca "@5511..." pela pessoa mencionada. */
export function mentions(text, ctx) {
  const ids = [];
  for (const jid of ctx?.mentionedJid ?? []) {
    const id = person(jid);
    if (!id) continue;
    ids.push(id);
    text = text.replaceAll('@' + digits(jid), `@[${id}]`);
  }
  return { text, ids };
}

const jidsIn = (params) => (params ?? []).flatMap((p) => {
  try { const o = JSON.parse(p); if (o && typeof o === 'object') return [person(o.phoneNumber, o.id, o.lid)]; } catch { /* veio como texto simples */ }
  return /@/.test(p) ? [person(p)] : [];
}).filter(Boolean);

/** Avisos de grupo e chamadas perdidas -> {type, meta}. */
export function parseStub(msg, senderId) {
  const p = msg.messageStubParameters ?? [];
  const sys = (event, extra) => ({ type: 'system', meta: { event, ...extra } });
  const on = ['on', 'true'].includes(p[0]);
  switch (msg.messageStubType) {
    case S.GROUP_CREATE: return sys('created', { name: p[0] ?? '' });
    case S.GROUP_CHANGE_SUBJECT: return sys('renamed', { name: p[0] ?? '' });
    case S.GROUP_CHANGE_DESCRIPTION: return sys('description');
    case S.GROUP_CHANGE_ICON: return sys('photo');
    case S.GROUP_CHANGE_ANNOUNCE: return sys('adminsSend', { on });
    case S.GROUP_CHANGE_RESTRICT: return sys('adminsEdit', { on });
    case S.CHANGE_EPHEMERAL_SETTING: return sys('disappear', { secs: Number(p[0]) || 0 });
    case S.GROUP_PARTICIPANT_ADD: { const t = jidsIn(p); return t.length === 1 && t[0] === senderId ? sys('joined') : sys('added', { targets: t }); }
    case S.GROUP_PARTICIPANT_INVITE: return sys('joined');
    case S.GROUP_PARTICIPANT_REMOVE: { const t = jidsIn(p); return t.length === 1 && t[0] === senderId ? sys('left') : sys('removed', { targets: t }); }
    case S.GROUP_PARTICIPANT_LEAVE: return sys('left', { targets: jidsIn(p) });
    case S.GROUP_PARTICIPANT_PROMOTE: return sys('promoted', { targets: jidsIn(p) });
    case S.GROUP_PARTICIPANT_DEMOTE: return sys('demoted', { targets: jidsIn(p) });
    case S.CALL_MISSED_VOICE: case S.CALL_MISSED_GROUP_VOICE: return { type: 'call', meta: { kind: 'audio', state: 'missed', joined: [] } };
    case S.CALL_MISSED_VIDEO: case S.CALL_MISSED_GROUP_VIDEO: return { type: 'call', meta: { kind: 'video', state: 'missed', joined: [] } };
    case S.CIPHERTEXT: return isViewOnce(msg) ? null : { type: 'text', text: '_Aguardando mensagem. Isso pode levar um instante; se não aparecer, veja no celular._', meta: { waiting: true } };
    default: return null;
  }
}

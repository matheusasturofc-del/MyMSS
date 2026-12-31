// WhatsApp de mentira: usa o formato de mensagens real da Baileys, sem tocar na rede.
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import { WAMessageStubType, generateWAMessage, proto } from 'baileys';

export const ME = '5511900000001@s.whatsapp.net';
export const ME_LID = '900000000000001@lid';
export const ANA = '5511912345671@s.whatsapp.net';
export const ANA_LID = '100000000000002@lid';
export const BIA = '5521987654321@s.whatsapp.net';
export const GROUP = '120363000000000001@g.us';

const cdn = new Map();
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, o) => {
  const u = String(url?.url ?? url);
  if (!u.startsWith('https://mmg.whatsapp.net/')) return realFetch(url, o);
  const b = cdn.get(new URL(u).pathname);
  return b ? new Response(b) : new Response('', { status: 404 });
};
const upload = async (file) => {
  const directPath = `/v/${cdn.size + 1}`;
  cdn.set(directPath, fs.readFileSync(file));
  return { mediaUrl: 'https://mmg.whatsapp.net' + directPath, directPath };
};
const silent = { level: 'silent', child: () => silent, trace() {}, debug() {}, info() {}, warn() {}, error() {} };
let n = 0;
const wid = () => 'AAAA' + String(++n).padStart(16, '0');
const now = () => Math.floor(Date.now() / 1000);

export const fake = { sock: null, calls: [], fail: null, sent: [] };
const jidList = (list) => list.map((id) => ({ id, phoneNumber: id.endsWith('@lid') ? undefined : id, admin: null }));
export const groups = new Map([[GROUP, { id: GROUP, subject: 'Família', desc: 'Só coisa boa', owner: ME, creation: 1700000000, participants: [{ id: ME, admin: 'admin' }, { id: ANA, lid: ANA_LID, admin: null }, { id: BIA, admin: null }] }]]);

export function makeSocket(config) {
  const ev = new EventEmitter();
  const emit = (name, data) => ev.emit('event', { [name]: data });
  const log = (name) => async (...a) => { fake.calls.push([name, ...a]); if (fake.fail) throw fake.fail; };
  const { creds } = config.auth;
  const sock = {
    config, emit,
    ev: { process: (fn) => ev.on('event', fn) },
    connect: async () => { emit('connection.update', { connection: 'connecting' }); creds.account ? sock.open() : emit('connection.update', { qr: 'qr-de-teste-' + ++n }); },
    pair() { creds.me = { id: ME.replace('@', ':7@'), lid: ME_LID, name: 'Pessoa Teste' }; creds.account = {}; emit('connection.update', { isNewLogin: true }); emit('creds.update', { me: creds.me }); sock.open(); },
    open: () => emit('connection.update', { connection: 'open' }),
    drop: (statusCode) => emit('connection.update', { connection: 'close', lastDisconnect: { error: { output: { statusCode } } } }),
    async requestPairingCode(phone) { fake.calls.push(['requestPairingCode', phone]); if (fake.fail) throw fake.fail; creds.pairingCode = 'ABCD1234'; creds.me = { id: phone + '@s.whatsapp.net', name: '~' }; emit('creds.update', creds); return creds.pairingCode; },
    destroy: async () => {}, logout: log('logout'),
    async sendMessage(jid, content, options = {}) {
      fake.calls.push(['sendMessage', jid, content, options]);
      if (fake.fail) throw fake.fail;
      if (content.pollVote || 'disappearingMessagesInChat' in content) return undefined;
      const m = await generateWAMessage(jid, content, { userJid: ME, upload, logger: silent, messageId: wid(), ...options });
      m.key.fromMe = true;
      if (!content.edit && !content.delete && !content.react && !content.pin) fake.sent.push(m);
      // A biblioteca também avisa pelo evento, como no aparelho de verdade.
      setImmediate(() => emit('messages.upsert', { type: 'append', messages: [m] }));
      setTimeout(() => emit('messages.update', [{ key: m.key, update: { status: 2 } }]), 20);
      return m;
    },
    groupFetchAllParticipating: async () => Object.fromEntries(groups),
    groupMetadata: async (jid) => groups.get(jid),
    groupCreate: async (subject, list) => { const g = { id: `12036300000000${100 + ++n}@g.us`, subject, owner: ME, creation: now(), participants: [{ id: ME, admin: 'superadmin' }, ...jidList(list)] }; groups.set(g.id, g); return g; },
    groupParticipantsUpdate: async (jid, list, action) => {
      fake.calls.push(['groupParticipantsUpdate', jid, list, action]);
      const g = groups.get(jid);
      if (action === 'remove') g.participants = g.participants.filter((p) => !list.includes(p.id));
      if (action === 'add') g.participants.push(...jidList(list));
      if (action === 'promote' || action === 'demote') for (const p of g.participants) if (list.includes(p.id)) p.admin = action === 'promote' ? 'admin' : null;
      return list.map((x) => ({ status: '200', jid: x }));
    },
    groupInviteCode: async () => 'ConviteDeTeste1234', groupRevokeInvite: async () => 'ConviteNovo56789',
    onWhatsApp: async (p) => (p.includes('0000') ? [] : [{ jid: p.replace('+', '') + '@s.whatsapp.net', exists: true }]),
    fetchBlocklist: async () => [], fetchStatus: async (jid) => [{ id: jid, status: { status: 'Disponível', setAt: new Date() } }],
    fetchPrivacySettings: async () => ({ last: 'all', profile: 'contacts', status: 'all', groupadd: 'all', readreceipts: 'all' }),
    profilePictureUrl: async (jid, type) => { fake.calls.push(['profilePictureUrl', jid, type]); return undefined; },
    sendPeerDataOperationMessage: log('sendPeerDataOperationMessage'),
  };
  for (const f of ['readMessages', 'sendPresenceUpdate', 'presenceSubscribe', 'chatModify', 'star', 'updateBlockStatus', 'addOrEditContact', 'removeContact', 'updateProfileName', 'updateProfileStatus', 'updateProfilePicture', 'removeProfilePicture', 'updateLastSeenPrivacy', 'updateProfilePicturePrivacy', 'updateStatusPrivacy', 'updateGroupsAddPrivacy', 'updateReadReceiptsPrivacy', 'groupLeave', 'groupUpdateSubject', 'groupUpdateDescription', 'groupSettingUpdate', 'groupToggleEphemeral', 'rejectCall', 'fetchMessageHistory']) sock[f] = log(f);
  return (fake.sock = sock);
}

/** Figurinha marcada como favorita no celular, do jeito que a sincronização da conta a entrega. */
export async function favorite(data, { on = true, lottie, sound, dead, at = Date.now() } = {}) {
  const { stickerMessage: x } = (await generateWAMessage(ANA, { sticker: data, ...(sound && { sound }), ...(lottie && { mimetype: 'application/was', isLottie: true }) }, { userJid: ME, upload, logger: silent })).message.audioStickerMessage?.message ?? (await generateWAMessage(ANA, { sticker: data, ...(lottie && { mimetype: 'application/was', isLottie: true }) }, { userJid: ME, upload, logger: silent })).message;
  const k = Buffer.from(x.fileSha256).toString('base64');
  if (dead) x.directPath = x.url = '/v/venceu';
  fake.sock.config.logger.trace({ syncAction: { index: ['favoriteSticker', k], operation: proto.SyncdMutation.SyncdOperation.SET, syncAction: { value: { timestamp: at, stickerAction: { ...pickMedia(x), isFavorite: on, isLottie: !!lottie, audio: x.audioMessage && pickMedia(x.audioMessage) } } } } }, 'processing sync action');
  return { k, x };
}
const pickMedia = ({ url, directPath, mediaKey, fileEncSha256, mimetype }) => ({ url, directPath, mediaKey, fileEncSha256, mimetype });

/** Mensagem recebida de `from` (em `chat`, se for grupo ou status). */
export async function incoming(from, content, { chat, name = 'Fulano', at = now(), key = {}, ...options } = {}) {
  const m = await generateWAMessage(chat ?? from, content, { userJid: from, upload, logger: silent, messageId: wid(), ...options });
  return proto.WebMessageInfo.fromObject({ ...m, key: { remoteJid: chat ?? from, fromMe: false, id: m.key.id, ...(chat ? { participant: from } : {}), ...key }, participant: undefined, pushName: name, messageTimestamp: at, status: undefined });
}
export async function receive(from, content, o) {
  const m = await incoming(from, content, o);
  fake.sock.emit('messages.upsert', { type: 'notify', messages: [m] });
  return m;
}
export const stub = (jid, participant, type, params) => proto.WebMessageInfo.fromObject({ key: { remoteJid: jid, id: wid(), fromMe: false, participant }, messageStubType: WAMessageStubType[type], messageStubParameters: params, messageTimestamp: now() });

/** Histórico que o celular manda logo depois de conectar (mensagens da mais nova para a mais antiga). */
export async function history() {
  const t = now() - 86400;
  const msgs = [];
  for (let i = 0; i < 70; i++) msgs.push(await incoming(ANA, { text: `Mensagem antiga ${i}` }, { at: t + i * 60, name: 'Aninha' }));
  msgs.push(await incoming(ANA, { text: 'Oi pessoal!' }, { chat: GROUP, at: t + 9000, name: 'Aninha' }));
  fake.sock.emit('messaging-history.set', {
    contacts: [{ id: ANA, lid: ANA_LID, name: 'Ana Souza' }, { id: BIA, name: 'Bia' }],
    chats: [{ id: ANA, unreadCount: 2, conversationTimestamp: t }, { id: GROUP, name: 'Família', unreadCount: 0 }],
    lidPnMappings: [{ lid: ANA_LID, pn: ANA }], messages: msgs.reverse(), progress: 100, syncType: 3,
  });
}

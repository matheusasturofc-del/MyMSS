import { look } from './look.js';
import { attempt, clock, dialog, h, icon, iconBtn, menuAt, norm, pickFiles, resizeImage, toast } from './util.js';
import { api, send as wsSend } from './api.js';
import { nameOf, snippet, state, user, userAvatar } from './store.js';
import { emojiPanel } from './emoji.js';
import { stopAudio } from './bubble.js';
import { pickContacts, pollDialog } from './dialogs.js';

const touch = matchMedia('(pointer: coarse)').matches;

/** Caixa de mensagem. `submit(body, extras)` envia; `edit(id, text)` salva edição. */
export function composer(chat, { submit, edit }) {
  let reply = null, editing = null, rec = null, lastTyping = 0, typingOff;
  const mentions = new Map(); // "@Nome" -> id
  const draftKey = `draft:${chat.id}`;

  const bar = h('div.reply-bar', { hidden: true });
  const suggest = h('div.suggest', { hidden: true });
  const panel = h('div', { hidden: true });
  const input = h('textarea', {
    rows: 1, placeholder: 'Mensagem', 'aria-label': 'Mensagem', maxLength: 10000, enterKeyHint: touch && !look.enter ? 'enter' : 'send',
    oninput: () => { grow(); typing('text'); suggestMentions(); },
    onkeydown: (e) => {
      if (!suggest.hidden && ['Enter', 'Tab'].includes(e.key)) { e.preventDefault(); suggest.firstChild?.click(); return; }
      if (e.key === 'Enter' && !e.shiftKey && (!touch || look.enter) && !e.isComposing) { e.preventDefault(); go(); }
      if (e.key === 'Escape' && (reply || editing || !panel.hidden)) { e.stopPropagation(); panel.hidden ? cancel() : (panel.hidden = true); }
      if (e.key === 'ArrowUp' && !input.value && !editing) document.dispatchEvent(new CustomEvent('edit-last'));
    },
    onpaste: (e) => { const f = [...e.clipboardData.files]; if (f.length) { e.preventDefault(); sendFiles(f); } },
  });
  const sendBtn = iconBtn('mic', 'Gravar áudio', () => (input.value.trim() || editing ? go() : record()), { class: 'send' });
  const row = h('div.compose-row', iconBtn('smile', 'Emojis e figurinhas', () => togglePanel()), iconBtn('paperclip', 'Anexar', attach), input, sendBtn);
  const el = h('div.composer', suggest, bar, row, panel);

  function grow() {
    input.style.height = 'auto';
    input.style.height = Math.min(input.scrollHeight, 150) + 'px';
    const mode = editing ? 'check' : input.value.trim() ? 'send' : 'mic';
    if (sendBtn.dataset.mode !== mode) {
      sendBtn.dataset.mode = mode;
      sendBtn.replaceChildren(icon(mode));
      sendBtn.title = { check: 'Salvar edição', send: 'Enviar', mic: 'Gravar áudio' }[mode];
      sendBtn.setAttribute('aria-label', sendBtn.title);
    }
    if (!editing) { if (input.value) localStorage[draftKey] = input.value; else localStorage.removeItem(draftKey); }
  }
  function typing(kind) {
    if (Date.now() - lastTyping > 2500 || !kind) { lastTyping = kind ? Date.now() : 0; wsSend('typing', { chatId: chat.id, kind }); }
    clearTimeout(typingOff);
    if (kind === 'text') typingOff = setTimeout(() => typing(null), 4000);
  }
  function encode(text) {
    const ids = [];
    for (const [label, id] of [...mentions].sort((a, b) => b[0].length - a[0].length)) {
      if (text.includes(label)) { text = text.replaceAll(label, `@[${id}]`); ids.push(id); }
    }
    return { text, ids };
  }
  const label = (id) => '@' + (user(id).contactName || user(id).name || nameOf(id));
  function decode(text) {
    return text.replace(/@\[(\d+)\]/g, (_, id) => { mentions.set(label(Number(id)), Number(id)); return label(Number(id)); });
  }
  function go() {
    const { text, ids } = encode(input.value.trim());
    if (editing) {
      const m = editing;
      if (!text && m.type === 'text') return;
      cancel();
      if (text !== m.text) edit(m.id, text);
      return;
    }
    if (!text) return;
    submit({ type: 'text', text, replyTo: reply?.id, meta: ids.length ? { mentions: ids } : undefined }, { reply });
    input.value = '';
    clearReply();
    grow();
    typing(null);
    input.focus();
  }
  function clearReply() { reply = null; bar.hidden = true; }
  function cancel() {
    if (editing) input.value = '';
    editing = null;
    clearReply();
    grow();
  }
  function showBar(ic, title, m) {
    bar.hidden = false;
    bar.replaceChildren(icon(ic, 20), h('div', h('b', title), h('span.quote-t', snippet(m))), iconBtn('x', 'Cancelar', cancel));
  }

  function suggestMentions() {
    const at = chat.type === 'group' && /(?:^|\s)@([\p{L}\d ]{0,20})$/u.exec(input.value.slice(0, input.selectionStart));
    const list = at ? chat.members.filter((m) => m.id !== state.me.id && norm(label(m.id)).includes(norm(at[1]))).slice(0, 6) : [];
    suggest.hidden = !list.length;
    suggest.replaceChildren(...list.map((m) => h('button.row', { type: 'button', onclick: () => {
      const pos = input.selectionStart;
      const start = pos - at[1].length - 1;
      mentions.set(label(m.id), m.id);
      input.value = input.value.slice(0, start) + label(m.id) + ' ' + input.value.slice(pos);
      suggest.hidden = true;
      input.focus();
      grow();
    } }, userAvatar(m.id, 32), h('span', nameOf(m.id)))));
  }
  function insert(text) {
    input.setRangeText(text, input.selectionStart, input.selectionEnd, 'end');
    grow();
  }
  function togglePanel() {
    if (!panel.hidden) { panel.hidden = true; return; }
    panel.replaceChildren(emojiPanel(insert, async (s) => {
      if (!s) {
        const [f] = await pickFiles({ accept: 'image/*' });
        if (!f) return;
        const r = await attempt(() => resizeImage(f, 512, { type: 'image/webp', quality: 0.85 }));
        if (r) submit({ type: 'sticker', meta: { w: r.w, h: r.h } }, { blob: r.blob, name: 'figurinha.webp', saveSticker: true });
      } else submit({ type: 'sticker', media: s.id, meta: { sound: s.sound || undefined, lottie: s.mime === 'application/was' || undefined } });
      panel.hidden = true;
    }));
    panel.hidden = false;
  }

  function attach(e) {
    menuAt(e, [
      ['image', 'Fotos e vídeos', async () => sendFiles(await pickFiles({ accept: 'image/*,video/*', multiple: true }))],
      touch && ['camera', 'Câmera', async () => sendFiles(await pickFiles({ accept: 'image/*', capture: 'environment' }))],
      ['file-text', 'Documento', async () => sendFiles(await pickFiles({ multiple: true }), true)],
      ['mic', 'Arquivo de áudio', async () => sendFiles(await pickFiles({ accept: 'audio/*', multiple: true }))],
      ['user', 'Contato', async () => {
        const list = await pickContacts('Enviar contato', { all: true, action: 'Enviar' });
        for (const c of list ?? []) submit({ type: 'contact', meta: { name: c.name, phone: c.phone } });
      }],
      ['map-pin', 'Localização atual', () => attempt(async () => {
        toast('Procurando sua localização…');
        const p = await new Promise((ok, no) => (navigator.geolocation ? navigator.geolocation.getCurrentPosition(ok, () => no(new Error('Não consegui sua localização. Verifique a permissão do navegador.')), { enableHighAccuracy: true, timeout: 15000 }) : no(new Error('Este navegador não informa localização'))));
        submit({ type: 'location', meta: { lat: p.coords.latitude, lng: p.coords.longitude } });
      })],
      ['chart-bar', 'Enquete', () => pollDialog((p) => submit({ type: 'poll', text: p.question, meta: { options: p.options, multi: p.multi } }))],
    ]);
  }

  /** Mostra a prévia com legenda antes de enviar. */
  function sendFiles(files, asDoc = false) {
    if (!files.length) return;
    const kind = (f) => (asDoc ? 'document' : /^image\/(jpeg|png|webp|avif|bmp)/.test(f.type) ? 'image' : f.type === 'video/mp4' ? 'video' : f.type.startsWith('audio/') ? 'audio' : 'document');
    const urls = files.map((f) => URL.createObjectURL(f));
    const cap = h('input', { placeholder: 'Legenda (opcional)', 'aria-label': 'Legenda', maxLength: 1000 });
    const single = files.length === 1 && ['image', 'video'].includes(kind(files[0]));
    const once = h('input', { type: 'checkbox' });
    const hd = h('input', { type: 'checkbox' });
    const replying = reply;
    let sent = false;
    const doSend = async () => {
      sent = true;
      clearReply();
      for (const [i, f] of files.entries()) {
        const type = kind(f);
        const text = i === 0 && type !== 'audio' ? encode(cap.value.trim()).text : '';
        let blob = f;
        let meta = {};
        if (type === 'image') {
          const r = await resizeImage(f, hd.checked ? 4096 : 1600, { quality: hd.checked ? 0.92 : 0.82 }).catch(() => null);
          if (r) { blob = r.blob; meta = { w: r.w, h: r.h }; } else meta = await mediaSize(urls[i], 'img');
        } else if (type === 'video') meta = await mediaSize(urls[i], 'video');
        else if (type === 'audio') meta = { voice: false, duration: (await mediaSize(urls[i], 'audio')).duration };
        submit({ type, text, meta, viewOnce: single && once.checked, replyTo: i === 0 ? replying?.id : undefined }, { blob, name: f.name, reply: i === 0 ? replying : null });
      }
    };
    const d = dialog(files.length > 1 ? `Enviar ${files.length} arquivos` : 'Enviar arquivo', [
      h('div.previews', { class: files.length === 1 ? 'one' : '' }, files.map((f, i) => ({
        image: () => h('img', { src: urls[i], alt: f.name }), video: () => h('video', { src: urls[i], controls: true, playsInline: true }),
      }[kind(f)] ?? (() => h('div.doc', h('span.doc-ic', icon(kind(f) === 'audio' ? 'mic' : 'file-text')), h('span', h('b', f.name)))))())),
      h('form.field', { onsubmit: (e) => { e.preventDefault(); doSend(); d.close(); } }, cap),
      files.some((f) => kind(f) === 'image') && h('label.check', hd, 'Enviar em alta qualidade (HD)'),
      single && h('label.check', once, 'Visualização única'),
    ], { actions: [{ label: 'Cancelar' }, { label: 'Enviar', kind: 'primary', run: () => { doSend(); } }], onclose: () => { if (!sent) urls.forEach(URL.revokeObjectURL); } });
    if (!touch) cap.focus();
  }

  /* ---------- gravação de voz ---------- */
  async function record() {
    if (rec) return;
    if (!navigator.mediaDevices || !window.MediaRecorder) return toast('Este navegador não grava áudio. Use HTTPS e um navegador atual.', 'bad');
    const stream = await attempt(() => navigator.mediaDevices.getUserMedia({ audio: true }).catch(() => { throw new Error('Permita o uso do microfone para gravar'); }));
    if (!stream) return;
    stopAudio();
    const type = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus'].find((t) => MediaRecorder.isTypeSupported(t));
    const mr = new MediaRecorder(stream, { mimeType: type, audioBitsPerSecond: 32000 });
    const chunks = [];
    const peaks = [];
    const ctx = new AudioContext();
    const an = ctx.createAnalyser();
    an.fftSize = 512;
    ctx.createMediaStreamSource(stream).connect(an);
    const buf = new Uint8Array(an.fftSize);
    let ms = 0, last = performance.now();
    const t = h('span.rec-time', '0:00');
    const live = h('div.wave.live');
    const once = h('button.icon-btn.once-toggle', { type: 'button', title: 'Visualização única', 'aria-label': 'Visualização única', 'aria-pressed': 'false', onclick: () => once.setAttribute('aria-pressed', String(once.getAttribute('aria-pressed') !== 'true')) }, h('span.once-ic', '1'));
    const pause = iconBtn('pause', 'Pausar', () => { if (mr.state === 'recording') mr.pause(); else mr.resume(); pause.replaceChildren(icon(mr.state === 'paused' ? 'mic' : 'pause')); });
    const tick = setInterval(() => {
      const now = performance.now();
      if (mr.state === 'recording') {
        ms += now - last;
        an.getByteTimeDomainData(buf);
        peaks.push(Math.min(100, (Math.max(...buf) - 128) * 1.6));
        live.append(h('i', { style: `height:${Math.max(8, peaks.at(-1))}%` }));
        if (live.children.length > 60) live.firstChild.remove();
        typing('voice');
      }
      last = now;
      t.textContent = clock(ms / 1000);
    }, 100);
    const finish = (ok) => {
      if (!rec) return;
      rec = null;
      clearInterval(tick);
      mr.onstop = () => {
        stream.getTracks().forEach((x) => x.stop());
        ctx.close();
        if (!ok || ms < 600) { if (ok) toast('Áudio muito curto'); return; }
        const n = 48;
        const wave = Array.from({ length: n }, (_, i) => Math.round(Math.max(0, ...peaks.slice(Math.floor((i * peaks.length) / n), Math.max(Math.floor(((i + 1) * peaks.length) / n), Math.floor((i * peaks.length) / n) + 1)))));
        submit({ type: 'audio', meta: { voice: true, duration: ms / 1000, wave }, replyTo: reply?.id, viewOnce: once.getAttribute('aria-pressed') === 'true' }, { blob: new Blob(chunks, { type: type.split(';')[0] }), name: 'audio.' + (type.includes('mp4') ? 'm4a' : type.includes('ogg') ? 'ogg' : 'webm'), reply });
        clearReply();
      };
      mr.state === 'inactive' ? mr.onstop() : mr.stop();
      row.replaceChildren(...normal);
      typing(null);
    };
    const normal = [...row.childNodes];
    rec = { finish };
    mr.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    mr.start(250);
    row.replaceChildren(iconBtn('trash-2', 'Descartar áudio', () => finish(false)), h('span.rec-dot'), t, live, pause, once, iconBtn('send', 'Enviar áudio', () => finish(true), { class: 'send' }));
  }

  input.value = localStorage[draftKey] ?? '';
  requestAnimationFrame(grow);
  return {
    el, sendFiles,
    focus: () => !touch && input.focus(),
    reply(m) { editing = null; reply = m; showBar('reply', nameOf(m.senderId), m); input.focus(); grow(); },
    edit(m) { clearReply(); editing = m; input.value = decode(m.text); showBar('pencil', 'Editar mensagem', m); input.focus(); grow(); },
    destroy() { rec?.finish(false); if (lastTyping) typing(null); },
  };
}

/** Medidas da mídia e, para vídeo, uma miniatura (em base64) para aparecer na conversa. */
export const mediaSize = (url, tag) =>
  new Promise((r) => {
    const el = tag === 'img' ? new Image() : document.createElement(tag);
    const done = () => {
      const [w, h2] = [el.naturalWidth || el.videoWidth, el.naturalHeight || el.videoHeight];
      const out = { w: w || undefined, h: h2 || undefined, duration: Number.isFinite(el.duration) ? el.duration : undefined };
      if (tag === 'video' && w && el.readyState >= 2) {
        const k = 200 / Math.max(w, h2);
        const c = h('canvas', { width: Math.round(w * k), height: Math.round(h2 * k) });
        try { c.getContext('2d').drawImage(el, 0, 0, c.width, c.height); out.thumb = c.toDataURL('image/jpeg', 0.6).split(',')[1]; } catch { /* segue sem miniatura */ }
      }
      r(out);
    };
    el.onerror = done;
    if (tag === 'img') el.onload = done;
    else if (tag === 'audio') { el.preload = 'metadata'; el.onloadedmetadata = done; }
    else { el.preload = 'auto'; el.muted = true; el.onloadeddata = () => { el.onseeked = done; el.currentTime = Math.min(0.1, (el.duration || 1) / 2); }; }
    setTimeout(done, 5000);
    el.src = url;
  });

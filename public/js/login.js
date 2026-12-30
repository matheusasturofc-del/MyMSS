import { attempt, fmtPhone, h, icon, phoneInput, toast } from './util.js';
import { api } from './api.js';
import { avatar } from './store.js';
import { uploadAvatar } from './dialogs.js';

const shell = (root, ...kids) => root.replaceChildren(h('main.login', h('div.login-card', h('div.brand', h('img', { src: '/icon.svg', alt: '' }), 'MyMSS'), ...kids)));

/** Campo de 6 números; chama `done` ao completar. */
export function codeInput(done, label = 'Código de 6 números', { secret = false } = {}) {
  const i = h('input.code', { inputMode: 'numeric', maxLength: 6, 'aria-label': label, placeholder: '••••••', autocomplete: secret ? 'off' : 'one-time-code', type: secret ? 'password' : 'text', oninput: () => { i.value = i.value.replace(/\D/g, ''); if (i.value.length === 6) done?.(i.value); } });
  return i;
}
const busyBtn = (label) => h('button.btn.primary.wide', { type: 'submit' }, label);
const busy = async (b, fn) => { b.disabled = true; try { return await attempt(fn); } finally { b.disabled = false; } };

export function login(root) {
  return new Promise((done) => {
    let phone;
    function askPhone() {
      const p = phoneInput({ value: phone });
      const b = busyBtn('Receber código');
      shell(root, h('h1', 'Entre com seu número'), h('p.muted', 'Use o número completo: país, DDD e telefone. Enviamos um código para confirmar que ele é seu.'),
        h('form', { onsubmit: (e) => { e.preventDefault(); phone = p.value(); if (!phone) return toast('Digite o número completo, com DDD', 'bad'); busy(b, async () => askCode(await api.post('/auth/code', { phone }))); } }, p.el, b));
      p.focus();
    }
    function askCode(r) {
      let left = r.resendIn;
      const again = h('button.link', { type: 'button', onclick: () => busy(again, async () => askCode(await api.post('/auth/code', { phone }))) });
      const tick = () => { again.disabled = left > 0; again.textContent = left > 0 ? `Reenviar código em ${left}s` : 'Reenviar código'; };
      tick();
      const t = setInterval(() => { if (!again.isConnected || left <= 0) return clearInterval(t); left--; tick(); }, 1000);
      const b = busyBtn('Confirmar');
      const go = (code) => busy(b, async () => { const x = await api.post('/auth/login', { phone, code }); x.needPin ? askPin(code) : done(); });
      const c = codeInput(go);
      shell(root, h('h1', 'Digite o código'), h('p.muted', 'Enviamos para ', h('b', fmtPhone(phone)), '. ', h('button.link', { type: 'button', onclick: askPhone }, 'Número errado?')),
        r.devCode && h('p.dev', 'Modo de teste, sem SMS. Seu código é ', h('b', r.devCode)),
        h('form', { onsubmit: (e) => { e.preventDefault(); go(c.value); } }, c, b), again);
      c.focus();
    }
    function askPin(code) {
      const b = busyBtn('Entrar');
      const go = (pin) => busy(b, async () => { await api.post('/auth/login', { phone, code, pin }); done(); });
      const c = codeInput(go, 'PIN de 6 números', { secret: true });
      shell(root, h('h1', 'Digite seu PIN'), h('p.muted', 'Esta conta usa confirmação em duas etapas.'), h('form', { onsubmit: (e) => { e.preventDefault(); go(c.value); } }, c, b));
      c.focus();
    }
    askPhone();
  });
}
/** Primeiro acesso: nome e foto. */
export function setup(root, me) {
  return new Promise((done) => {
    let file = null;
    const name = h('input', { maxLength: 50, autocomplete: 'name', placeholder: 'Como você quer aparecer' });
    const pic = h('button.pic', { type: 'button', 'aria-label': 'Escolher foto', onclick: async () => { const id = await attempt(uploadAvatar); if (id && id !== true) { file = id; pic.replaceChildren(avatar(id, '', 1, 96)); } } }, icon('camera', 30));
    const b = busyBtn('Começar');
    shell(root, h('h1', 'Seu perfil'), h('p.muted', fmtPhone(me.phone)), h('form', { onsubmit: (e) => { e.preventDefault(); if (!name.value.trim()) return toast('Digite seu nome', 'bad'); busy(b, async () => { await api.patch('/me', { name: name.value, ...(file ? { avatar: file } : {}) }); done(); }); } }, pic, h('label.field', h('span', 'Nome'), name), b));
    name.focus();
  });
}

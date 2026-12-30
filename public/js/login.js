import { attempt, copy, h, icon, phoneInput } from './util.js';
import { api } from './api.js';

const step = (n, ...text) => h('li', h('b', n), h('span', ...text));
const b = (t) => h('b', t);
const MENU = [step(1, 'Abra o ', b('WhatsApp'), ' no celular'), step(2, 'Toque em ', b('Mais opções ⋮'), ' (Android) ou ', b('Configurações'), ' (iPhone) e depois em ', b('Aparelhos conectados'))];

/** Conecta por código (no próprio celular) ou por QR code (outra tela). */
export async function login(root) {
  let mode = /Android|iPhone|iPad/.test(navigator.userAgent) ? 'code' : 'qr';
  let shown, renew = false;
  const title = h('h1');
  const note = h('p.notice', { hidden: true });
  const body = h('div');
  const status = h('p.muted', { role: 'status' });
  const other = h('button.link', { type: 'button', onclick: () => { mode = mode === 'qr' ? 'code' : 'qr'; paint(last); } });
  root.replaceChildren(h('main.login', h('div.login-card.link-card', h('div.brand', h('img', { src: '/icon.svg', alt: '' }), 'MyMSS'), title, note, body, status, h('p.center', other))));

  const again = (label) => h('button.btn.primary', { type: 'button', onclick: async (e) => { e.currentTarget.disabled = true; await attempt(() => api.post('/link/retry')); } }, icon('refresh-cw', 18), label);
  function qrView(l) {
    return [h('ol.steps', ...MENU.map((x) => x.cloneNode(true)), step(3, 'Toque em ', b('Conectar um aparelho'), ' e aponte para este código')),
      h('div.qr', { qr: () => h('img', { src: l.qr, alt: 'QR code para conectar o WhatsApp' }), expired: () => again('Gerar novo código'), offline: () => again('Tentar de novo'), blocked: () => again('Tentar de novo') }[l.status]?.() ?? h('span.spin'))];
  }
  function codeView(l) {
    if (['pairing', 'open', 'offline', 'blocked'].includes(l.status)) return [h('div.qr', ['offline', 'blocked'].includes(l.status) ? again('Tentar de novo') : h('span.spin'))];
    if (l.code && !renew) {
      const code = `${l.code.slice(0, 4)}-${l.code.slice(4)}`;
      return [h('button.pair-code', { type: 'button', title: 'Copiar código', onclick: () => copy(l.code) }, code, icon('copy', 20)),
        h('ol.steps', ...MENU.map((x) => x.cloneNode(true)), step(3, 'Toque em ', b('Conectar um aparelho'), ' e depois em ', b('Conectar com número de telefone')), step(4, 'Digite o código acima e volte para cá')),
        h('p.muted.center', 'Se o WhatsApp mostrar um aviso pedindo o código, é só tocar nele.'),
        h('p.center', h('button.link', { type: 'button', onclick: () => { renew = true; paint(last); } }, 'Pedir outro código'))];
    }
    const phone = phoneInput();
    const go = h('button.btn.primary.wide', { type: 'submit' }, 'Receber código');
    return [h('p', 'Digite o número do seu WhatsApp. Você recebe um código para digitar nele.'),
      h('form', { onsubmit: async (e) => {
        e.preventDefault();
        const v = phone.value();
        if (!v) return phone.focus();
        go.disabled = true;
        const r = await attempt(() => api.post('/link/code', { phone: v }));
        go.disabled = false;
        if (r?.code) { renew = false; paint({ ...last, status: 'qr', code: r.code }); }
      } }, phone.el, go)];
  }
  function driveView(l) {
    const link = (url, t) => h('a', { href: url, target: '_blank', rel: 'noopener' }, t);
    const field = (label, props) => { const input = h('input', { autocomplete: 'off', spellcheck: false, ...props }); return { input, el: h('label.field', h('span', label), input) }; };
    const id = field('ID do cliente', { value: l.clientId ?? '', placeholder: '….apps.googleusercontent.com' });
    const secret = field('Chave secreta do cliente', { type: 'password', placeholder: l.clientId ? 'Já guardada' : '' });
    const C = 'https://console.cloud.google.com/';
    return [h('p', 'As conversas ficam só no seu Drive, numa pasta chamada MyMSS. O Google pede este cadastro grátis uma única vez:'),
      h('ol.steps',
        step(1, link(C + 'projectcreate', 'Crie um projeto'), ' com o nome MyMSS'),
        step(2, link(C + 'apis/library/drive.googleapis.com', 'Ative o Google Drive API')),
        step(3, link(C + 'auth/overview', 'Configure a tela de acesso'), ': nome MyMSS, seu e-mail, público ', b('Externo')),
        step(4, link(C + 'auth/audience', 'Publique o app'), ', senão o Google desconecta a cada 7 dias'),
        step(5, link(C + 'auth/clients/create', 'Crie o cliente'), ' do tipo ', b('App para computador'), ' e copie os dois códigos para cá')),
      h('form', { onsubmit: async (e) => {
        e.preventDefault();
        const r = await attempt(() => api.post('/drive', { clientId: id.input.value, secret: secret.input.value }));
        if (r?.url) location.href = r.url;
      } }, id.el, secret.el, h('button.btn.primary.wide', { type: 'submit' }, 'Vincular Google Drive'))];
  }
  let last = { status: 'connecting' };
  function paint(l) {
    last = l;
    const form = mode === 'code' && ['connecting', 'qr', 'expired', 'server'].includes(l.status) && (!l.code || renew);
    // O formulário não pode ser refeito enquanto a pessoa digita.
    const drive = l.status.startsWith('drive');
    title.textContent = drive ? 'Vincule seu Google Drive' : 'Conecte seu WhatsApp';
    other.hidden = drive;
    const key = drive ? l.status : mode + (form ? 'form' : mode === 'code' ? l.status + (l.code ?? '') : l.status + (l.qr ?? ''));
    note.hidden = !l.notice;
    note.textContent = l.notice ?? '';
    other.textContent = mode === 'qr' ? 'Conectar com o número de telefone' : 'Conectar com QR code';
    status.textContent = l.status === 'server' ? 'O MyMSS está fechado. Abra de novo para continuar.'
      : { drive: '', 'drive-load': 'Abrindo suas conversas do Drive…', pairing: 'Código aceito! Conectando…', open: 'Quase lá…', offline: 'Sem conexão com o WhatsApp.', blocked: '' }[l.status]
      ?? (mode === 'code' ? '' : { qr: 'O código muda sozinho de tempos em tempos.', expired: 'O código venceu, ou não há internet.' }[l.status] ?? 'Preparando o código…');
    if (key === shown) return;
    shown = key;
    body.replaceChildren(...(l.status === 'drive' ? driveView(l) : drive ? [h('div.qr', h('span.spin'))] : mode === 'qr' ? qrView(l) : codeView(l)));
  }
  for (;;) {
    const l = await api.get('/link').catch(() => ({ status: 'server' }));
    if (l.status === 'open' && l.me) return;
    paint(l);
    await new Promise((r) => setTimeout(r, 1200));
  }
}

import { attempt, h, icon } from './util.js';
import { api } from './api.js';

const step = (n, ...text) => h('li', h('b', n), h('span', ...text));

/** Mostra o QR code até o celular confirmar. */
export async function login(root) {
  const box = h('div.qr');
  const note = h('p.notice', { hidden: true });
  const status = h('p.muted', { role: 'status' });
  root.replaceChildren(h('main.login', h('div.login-card.link-card', h('div.brand', h('img', { src: '/icon.svg', alt: '' }), 'MyMSS'),
    h('h1', 'Conecte seu WhatsApp'), note,
    h('ol.steps', step(1, 'Abra o ', h('b', 'WhatsApp'), ' no celular'), step(2, 'Toque em ', h('b', 'Mais opções ⋮'), ' (Android) ou ', h('b', 'Configurações'), ' (iPhone) e depois em ', h('b', 'Aparelhos conectados')), step(3, 'Toque em ', h('b', 'Conectar um aparelho'), ' e aponte para este código')),
    box, status)));
  const again = (label) => h('button.btn.primary', { type: 'button', onclick: async (e) => { e.currentTarget.disabled = true; await attempt(() => api.post('/link/retry')); } }, icon('refresh-cw', 18), label);
  let shown;
  for (;;) {
    const l = await api.get('/link').catch(() => ({ status: 'server' }));
    if (l.status === 'open' && l.me) return;
    const key = l.status + (l.qr ?? '');
    if (key !== shown) {
      shown = key;
      note.hidden = !l.notice;
      note.textContent = l.notice ?? '';
      box.replaceChildren({
        qr: () => h('img', { src: l.qr, alt: 'QR code para conectar o WhatsApp' }),
        expired: () => again('Gerar novo código'), offline: () => again('Tentar de novo'), blocked: () => again('Tentar de novo'),
      }[l.status]?.() ?? h('span.spin'));
      status.textContent = { qr: 'O código muda sozinho de tempos em tempos.', expired: 'O código venceu, ou não há internet.', pairing: 'Código lido! Conectando…', open: 'Quase lá…', offline: 'Sem conexão com o WhatsApp.', blocked: '', server: 'O MyMSS foi fechado no computador. Abra de novo para continuar.' }[l.status] ?? 'Preparando o código…';
    }
    await new Promise((r) => setTimeout(r, 1200));
  }
}

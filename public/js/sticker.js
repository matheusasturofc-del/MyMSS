// Figurinha na tela: parada, animada (WebP ou Lottie) e com som.
import { api } from './api.js';
import { fileUrl, h, icon } from './util.js';

let lib;
const lottie = () => (lib ??= new Promise((ok, bad) => { document.head.append(h('script', { src: '/vendor/lottie.js', onload: () => ok(window.lottie), onerror: () => { lib = null; bad(); } })); }));
// Só anima o que está à vista, e solta a memória de quem saiu da tela.
const seen = new IntersectionObserver((list) => { for (const { target: el, isIntersecting: on } of list) el.show(on); }, { rootMargin: '80px' });

/** `s`: {file, url, lottie}. */
export function stickerArt(s, cls = '') {
  if (!s.lottie) return h('img', { src: s.url || fileUrl(s.file), alt: 'Figurinha', loading: 'lazy', class: cls });
  const el = h('span.lottie', { role: 'img', 'aria-label': 'Figurinha animada', class: cls });
  let anim = null, visible = false;
  el.show = async (on) => {
    visible = on;
    if (!el.isConnected) { seen.unobserve(el); on = false; }
    if (!on) { anim?.destroy(); anim = null; return; }
    if (anim || el.busy) return;
    el.busy = true;
    try {
      const [l, animationData] = await Promise.all([lottie(), api.get(fileUrl(s.file).slice(4) + '?lottie')]);
      if (visible && el.isConnected) anim = l.loadAnimation({ container: el, renderer: 'svg', loop: !matchMedia('(prefers-reduced-motion: reduce)').matches, autoplay: true, animationData });
    } catch { el.replaceChildren(icon('sticker', 40)); }
    el.busy = false;
  };
  seen.observe(el);
  return el;
}
let audio;
export function playSticker(file) {
  audio?.pause();
  audio = new Audio(fileUrl(file) + '?sound');
  audio.play().catch(() => {});
  return () => audio.pause();
}

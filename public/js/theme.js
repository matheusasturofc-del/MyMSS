// Aplica tema e cores antes de a página aparecer, para não piscar. Quem calcula as cores é look.js.
window.applyTheme = () => {
  const t = localStorage.theme || 'auto';
  document.documentElement.dataset.theme = t === 'auto' ? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') : t;
};
applyTheme();
document.documentElement.style.cssText = localStorage.lookCss || '';
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { applyTheme(); document.dispatchEvent(new Event('theme')); });

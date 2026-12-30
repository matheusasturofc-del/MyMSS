// Aplica o tema antes de a página aparecer, para não piscar.
window.applyTheme = () => {
  const t = localStorage.theme || 'auto';
  document.documentElement.dataset.theme = t === 'auto' ? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') : t;
  document.documentElement.dataset.wall = localStorage.wall || 'padrao';
};
applyTheme();
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme);

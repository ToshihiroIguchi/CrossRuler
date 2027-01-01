// Light or dark colours: those of the system, or the ones chosen here. Not a module, because it has to run before the page is drawn.
(() => {
  const KEY = 'crossruler.theme', root = document.documentElement, dark = matchMedia('(prefers-color-scheme: dark)');
  let choice = 'system';
  try { const v = localStorage.getItem(KEY); if (v === 'light' || v === 'dark') choice = v; } catch { /* no storage: as the system */ }
  const apply = () => {
    root.dataset.theme = choice === 'system' ? (dark.matches ? 'dark' : 'light') : choice;
    document.querySelectorAll('[data-theme-choice]').forEach((b) => { const on = b.dataset.themeChoice === choice; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); });
  };
  apply();
  dark.addEventListener('change', apply);
  addEventListener('DOMContentLoaded', () => {
    document.querySelectorAll('[data-theme-choice]').forEach((b) => {
      b.onclick = () => {
        choice = b.dataset.themeChoice; apply();
        try { if (choice === 'system') localStorage.removeItem(KEY); else localStorage.setItem(KEY, choice); } catch { /* kept until the page is closed */ }
      };
    });
    apply();
  });
})();

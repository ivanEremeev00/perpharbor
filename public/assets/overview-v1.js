// Runs before the overview is parsed. If scripts are unavailable the HTML stays readable.
(() => {
  const page = document.documentElement;
  page.classList.add('terminal-starting');
  const revealOverview = () => page.classList.remove('terminal-starting');
  window.addEventListener('error', (event) => {
    if (event instanceof ErrorEvent || event.target instanceof HTMLScriptElement) revealOverview();
  }, true);
  window.addEventListener('unhandledrejection', revealOverview);
})();

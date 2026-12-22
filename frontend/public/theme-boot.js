// Applies the cached appearance before first paint, so there is no flash of the wrong theme.
// Also adds the web app manifest link, outside the demo.
// Keep in step with src/theme/appearance.ts (storage key, attribute names, icon paths).
(function () {
  var themes = ['nova', 'geisha-girl', 'pink-surprise', 'sunset-buff', 'citrus-cocktail', 'greenheart-orange', 'snow-princess-slate'];
  var theme = 'geisha-girl', mode = 'auto';
  try {
    var saved = JSON.parse(localStorage.getItem('calendula.appearance') || 'null');
    if (saved && themes.indexOf(saved.theme) >= 0) theme = saved.theme;
    if (saved && (saved.mode === 'light' || saved.mode === 'dark' || saved.mode === 'auto')) mode = saved.mode;
  } catch (e) { /* no storage: defaults */ }
  var dark = mode === 'dark' || (mode === 'auto' && window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches);
  var root = document.documentElement;
  root.setAttribute('data-theme', theme);
  root.setAttribute('data-mode', dark ? 'dark' : 'light');
  var icon = document.getElementById('favicon');
  if (icon) icon.setAttribute('href', '/icons/' + theme + '-favicon.svg');
  var touch = document.getElementById('touch-icon');
  if (touch) touch.setAttribute('href', '/icons/' + theme + '-192.png');
  // The web app manifest (served by the worker), except in the demo (src/lib/demo.ts), which asks nothing of it.
  var path = location.pathname;
  if (path !== '/demo' && path.indexOf('/demo/') !== 0) {
    var link = document.createElement('link');
    link.rel = 'manifest';
    link.href = '/manifest.webmanifest';
    document.head.appendChild(link);
  }
})();

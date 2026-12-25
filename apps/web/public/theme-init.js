// Antes de cargar React: elige el modo (el guardado o el del sistema) para que la página no
// parpadee en blanco al abrir en modo noche. Archivo aparte porque la CSP no deja scripts en línea.
// La clave es la de THEME_STORAGE_KEY en src/theme.ts.
/* global window, document, localStorage */
(function () {
  var mode = null;
  try {
    mode = localStorage.getItem('fasttrack-theme');
  } catch {
    // Sin almacenamiento: sigue al sistema.
  }
  if (mode !== 'light' && mode !== 'dark') {
    mode = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  document.documentElement.dataset.theme = mode;
  document.documentElement.style.colorScheme = mode;
})();

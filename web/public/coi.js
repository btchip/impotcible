// Loaded before the app: if the host did not make the page cross-origin
// isolated, install coi-sw.js and reload once so it can add the headers.
(function () {
  if (window.crossOriginIsolated) return sessionStorage.removeItem('coi-reload');
  if (!window.isSecureContext || !('serviceWorker' in navigator)) return;
  if (sessionStorage.getItem('coi-reload')) return; // already tried: let the app report it
  navigator.serviceWorker.register('coi-sw.js').then(function (reg) {
    if (!reg) return;
    function reload() {
      sessionStorage.setItem('coi-reload', '1');
      location.reload();
    }
    if (navigator.serviceWorker.controller) return reload();
    var sw = reg.installing || reg.waiting || reg.active;
    if (sw && sw.state === 'activated') return reload();
    if (sw) sw.addEventListener('statechange', function () { if (sw.state === 'activated') reload(); });
  }).catch(function () {});
})();

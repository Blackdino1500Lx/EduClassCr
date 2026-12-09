/*! edev-stats.js — analíticas sin cookies para los sitios de edev.
 * Uso: <script defer src="https://edevcr.com/edev-stats.js" data-site="imperium"></script>
 * No usa cookies ni localStorage. Si el servidor no responde, no hace nada.
 */
(function () {
  'use strict';

  var API = 'https://db.edevcr.com/rest/v1/rpc/';
  var KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJyb2xlIjoiYW5vbiIsImlzcyI6InN1cGFiYXNlIiwiaWF0IjoxNzg5MjM4MzczLCJleHAiOjE5NDY5MTgzNzN9.eOhfkhTwKTlGgk72VM1RzFc44e8wMMdRVGjtbw0_eA8';
  var PING_MS = 30000;

  var script = document.currentScript;
  var site = script && script.getAttribute('data-site');

  /* ---------- Filtros: no contar bots, pruebas locales ni precargas ---------- */

  function shouldSkip() {
    if (!site || !window.fetch || !window.JSON) return true;
    if (navigator.webdriver) return true;
    if (/bot|crawl|spider|slurp|headless|lighthouse|pagespeed|preview/i.test(navigator.userAgent)) return true;
    if (location.protocol === 'file:') return true;
    if (/^(localhost|127\.|10\.|192\.168\.|\[?::1\]?$)/.test(location.hostname)) return true;
    if (document.visibilityState === 'prerender') return true;
    return false;
  }

  if (shouldSkip()) return;

  /* ---------- Envío ---------- */

  function call(fn, body, keepalive) {
    try {
      return fetch(API + fn, {
        method: 'POST',
        keepalive: !!keepalive,
        headers: { 'Content-Type': 'application/json', apikey: KEY, Authorization: 'Bearer ' + KEY },
        body: JSON.stringify(body)
      })
        .then(function (r) { return r.ok && r.status !== 204 ? r.json() : null; })
        .catch(function () { return null; });
    } catch (e) {
      return Promise.resolve(null);
    }
  }

  /* ---------- Tiempo en la página (solo cuenta mientras está visible) ---------- */

  var id = null;
  var visibleMs = 0;
  var visibleSince = null;
  var timer = null;
  var lastPath = null;
  var firstView = true;

  function seconds() {
    var ms = visibleMs + (visibleSince ? Date.now() - visibleSince : 0);
    return Math.round(ms / 1000);
  }

  function ping(final) {
    if (!id) return;
    call('stats_ping', { p_id: id, p_seconds: seconds() }, final);
  }

  function startClock() {
    if (visibleSince) return;
    visibleSince = Date.now();
    clearInterval(timer);
    timer = setInterval(function () { ping(false); }, PING_MS);
  }

  function stopClock() {
    if (visibleSince) visibleMs += Date.now() - visibleSince;
    visibleSince = null;
    clearInterval(timer);
  }

  /* ---------- Página vista ---------- */

  function track() {
    var path = location.pathname;
    if (path === lastPath) return;
    if (id) { stopClock(); ping(true); }
    lastPath = path;
    id = null;
    visibleMs = 0;
    // El referrer solo vale para la primera página; después es navegación interna.
    var ref = firstView && document.referrer ? document.referrer : null;
    firstView = false;
    call('stats_track', { p_site: site, p_path: path, p_ref: ref }).then(function (res) {
      if (typeof res === 'string') id = res;
    });
    if (document.visibilityState === 'visible') startClock();
  }

  // Sitios de una sola página (cambian la URL sin recargar).
  function watchHistory() {
    var push = history.pushState;
    history.pushState = function () {
      var out = push.apply(this, arguments);
      track();
      return out;
    };
    window.addEventListener('popstate', track);
  }

  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible') {
      startClock();
    } else {
      stopClock();
      ping(true);
    }
  });
  window.addEventListener('pagehide', function () { stopClock(); ping(true); });

  watchHistory();
  track();
})();

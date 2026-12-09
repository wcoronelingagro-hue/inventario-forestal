/* Service worker: guarda la app en el celular para que abra y funcione sin conexión.
   Al publicar cambios (código o datos), subir VERSION para que los celulares descarguen la nueva. */
var VERSION = 'inventario-forestal-1.0.0';
var ARCHIVOS = ['./', 'index.html', 'manifest.json', 'css/app.css', 'js/datos.js', 'js/zip.js', 'js/app.js',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/logo_ecoplanta.png', 'img/fondo.svg', 'img/hojas.svg', 'img/orto_inventario.jpg'];

self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(VERSION).then(function (c) { return c.addAll(ARCHIVOS); }).then(function () { return self.skipWaiting(); }));
});
self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (ks) {
    return Promise.all(ks.filter(function (k) { return k !== VERSION; }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});
self.addEventListener('fetch', function (e) {
  var u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== self.location.origin) return;
  e.respondWith(caches.match(e.request, { ignoreSearch: true }).then(function (r) {
    if (r) return r;
    return fetch(e.request).catch(function () {
      if (e.request.mode === 'navigate') return caches.match('index.html');
    });
  }));
});

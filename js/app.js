/* App independiente de seguimiento del inventario forestal (ficha MMV-1) · ECOPLANTA PRI SAS
   Funciona sin internet: los datos base vienen de js/datos.js (BASE_ARBOLES_INVENTARIO.csv) y los
   registros de campo se guardan en el celular (IndexedDB). Se entregan como un paquete ZIP
   (CSV para la hoja SEGUIMIENTO del Excel + árboles nuevos + fotos) que se comparte por WhatsApp, correo o Drive. */
'use strict';
const VERSION_APP = '1.1.1';
const INV = window.INV;
const O = INV.orto;
const $ = (s, r = document) => r.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/* ------------------------------------------------------------------ almacenamiento (IndexedDB) */
const DB = {
  db: null,
  abrir() {
    return new Promise((ok, mal) => {
      const r = indexedDB.open('inventario_forestal', 1);
      r.onupgradeneeded = () => {
        r.result.createObjectStore('registros', { keyPath: 'uid' });
        r.result.createObjectStore('arboles', { keyPath: 'id' });
      };
      r.onsuccess = () => { this.db = r.result; ok(); };
      r.onerror = () => mal(r.error);
    });
  },
  tx(store, modo, fn) {
    return new Promise((ok, mal) => {
      const t = this.db.transaction(store, modo); const s = t.objectStore(store); let res;
      Promise.resolve(fn(s)).then(v => { res = v; });
      t.oncomplete = () => ok(res); t.onerror = () => mal(t.error);
    });
  },
  todos(store) { return new Promise((ok, mal) => { const r = this.db.transaction(store).objectStore(store).getAll(); r.onsuccess = () => ok(r.result); r.onerror = () => mal(r.error); }); },
  poner(store, obj) { return this.tx(store, 'readwrite', s => { s.put(obj); }); },
  borrar(store, key) { return this.tx(store, 'readwrite', s => { s.delete(key); }); },
  limpiar(store) { return this.tx(store, 'readwrite', s => { s.clear(); }); },
};

/* ------------------------------------------------------------------ estado */
const E = {
  registros: [], nuevos: [],
  vista: 'mapa', pila: [],
  campana: localStorage.getItem('inv_campana') || hoyISO().slice(0, 8) + '01',
  responsable: localStorage.getItem('inv_responsable') || '',
  gps: null, gpsError: null, objetivo: null, seleccion: null, ruta: localStorage.getItem('inv_ruta') === '1',
  filtro: 'todos', buscar: '', pick: null, borradorNuevo: null,
  mapa: { s: 1, tx: 0, ty: 0, iniciado: false },
};

function hoyISO() { const d = new Date(); return new Date(d - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 10); }
function fechaTxt(iso) { if (!iso) return 'sin fecha'; const [a, m, d] = iso.split('-'); return `${d}/${m}/${a}`; }
function num(t) { if (t === '' || t == null) return null; const v = parseFloat(String(t).replace(',', '.')); return isNaN(v) ? null : v; }
function n1(v) { return v == null ? '' : (Math.round(v * 10) / 10).toLocaleString('es-CO', { maximumFractionDigits: 1 }); }
function toast(msg, ms = 2600) { const t = $('#toast'); t.textContent = msg; t.hidden = false; clearTimeout(toast.h); toast.h = setTimeout(() => t.hidden = true, ms); }
function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }

/* Coordenadas en el mismo formato de los formatos de campo: 5° 6'28.56"N  72°24'53.43"O */
function gms(v, pos, neg) {
  const h = v < 0 ? neg : pos; let a = Math.abs(v); let d = Math.floor(a); let mf = (a - d) * 60; let m = Math.floor(mf);
  let s = Math.round((mf - m) * 60 * 100) / 100;
  if (s >= 60) { s = 0; m += 1; } if (m >= 60) { m = 0; d += 1; }
  return `${d}°${String(m).padStart(2, ' ')}'${s.toFixed(2)}"${h}`;
}
const latTxt = v => gms(v, 'N', 'S'), lonTxt = v => gms(v, 'E', 'O');
function distM(a, b) { const la = (a.lat + b.lat) / 2 * Math.PI / 180; const dy = (a.lat - b.lat) * 111320, dx = (a.lon - b.lon) * 111320 * Math.cos(la); return Math.hypot(dx, dy); }
function rumbo(de, a) { const la = de.lat * Math.PI / 180; const dy = a.lat - de.lat, dx = (a.lon - de.lon) * Math.cos(la); return (Math.atan2(dx, dy) * 180 / Math.PI + 360) % 360; }
function cardinal(g) { return ['norte', 'noreste', 'este', 'sureste', 'sur', 'suroeste', 'oeste', 'noroeste'][Math.round(g / 45) % 8]; }
const aPx = (lat, lon) => ({ x: (lon - O.oeste) / (O.este - O.oeste) * O.ancho, y: (O.norte - lat) / (O.norte - O.sur) * O.alto });
const dePx = (x, y) => ({ lon: O.oeste + x / O.ancho * (O.este - O.oeste), lat: O.norte - y / O.alto * (O.norte - O.sur) });

/* ------------------------------------------------------------------ modelo */
const arboles = () => INV.arboles.concat(E.nuevos);
const arbol = id => arboles().find(a => a.id === id);
function registrosDe(id) {
  const h = INV.historial.filter(r => r.id === id).map(r => Object.assign({ origen: 'base' }, r));
  const a = E.registros.filter(r => r.id === id).map(r => Object.assign({ origen: 'app' }, r));
  return h.concat(a).sort((x, y) => (x.fecha || '0000') < (y.fecha || '0000') ? -1 : (x.fecha || '0000') > (y.fecha || '0000') ? 1 : (x.creado || '') < (y.creado || '') ? -1 : 1);
}
function dapAnterior(id, fecha, excluirUid) {
  const rs = registrosDe(id).filter(r => r.dap != null && r.fecha && r.fecha < fecha && r.uid !== excluirUid);
  return rs.length ? rs[rs.length - 1] : null;
}
const enCampana = r => r.fecha && r.fecha >= E.campana;
function ultimoCampana(id) { const rs = E.registros.filter(r => r.id === id && enCampana(r)).sort((a, b) => a.fecha < b.fecha ? -1 : 1); return rs[rs.length - 1] || null; }
function alertasDe(r) {
  if (!r) return [];
  const al = [];
  if (r.erca === 'Alto') al.push('Riesgo de caída ALTO');
  if (r.distLinea != null && r.distLinea < INV.parametros.distMinLinea) al.push(`Follaje a ${n1(r.distLinea)} m de la línea (mín. ${n1(INV.parametros.distMinLinea)} m)`);
  if (['Caído', 'Muerto en pie'].includes(r.estado)) al.push(r.estado);
  const ant = r.dap != null ? dapAnterior(r.id, r.fecha, r.uid) : null;
  if (ant && r.dap < ant.dap) al.push(`DAP menor que el anterior (${n1(ant.dap)} cm)`);
  return al;
}
function estadoCampana(a) {
  const r = ultimoCampana(a.id);
  if (!r) return { clase: '', txt: 'Pendiente', r: null };
  return alertasDe(r).length ? { clase: 'alerta', txt: 'Alerta', r } : { clase: 'registrado', txt: 'Registrado', r };
}
function siguienteIdNuevo() { let n = 1; const ids = new Set(arboles().map(a => a.id)); while (ids.has('N' + String(n).padStart(2, '0'))) n++; return 'N' + String(n).padStart(2, '0'); }

/* ------------------------------------------------------------------ navegación */
function ir(vista, params = {}, apilar = true) {
  if (apilar && E.vista !== vista) E.pila.push({ vista: E.vista, params: E.params });
  E.vista = vista; E.params = params;
  $('#hoja').hidden = true;
  const raiz = ['mapa', 'lista', 'resumen', 'exportar'].includes(vista);
  if (raiz) E.pila = [];
  $('#btnAtras').hidden = raiz; $('#logoBarra').hidden = !raiz;
  document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('activo', b.dataset.tab === vista));
  const v = $('#vista'); v.className = vista === 'mapa' ? 'mapa-activo' : ''; v.innerHTML = '';
  ({ mapa: vMapa, lista: vLista, resumen: vResumen, exportar: vExportar, ficha: vFicha, visita: vVisita, nuevo: vNuevo })[vista](v, params);
  if (vista !== 'mapa') window.scrollTo(0, 0);
}
function atras() { const p = E.pila.pop(); if (p) ir(p.vista, p.params, false); else ir('mapa', {}, false); }
$('#btnAtras').onclick = atras;
document.querySelectorAll('#tabs button').forEach(b => b.onclick = () => { E.pick = null; ir(b.dataset.tab); });
function titulo(t) { $('#titulo').textContent = t; }

/* ------------------------------------------------------------------ GPS */
function iniciarGps() {
  const chip = $('#chipGps');
  if (!('geolocation' in navigator)) { chip.textContent = 'Sin GPS'; chip.className = 'chip off'; return; }
  navigator.geolocation.watchPosition(p => {
    E.gps = { lat: p.coords.latitude, lon: p.coords.longitude, prec: p.coords.accuracy, t: Date.now() }; E.gpsError = null;
    chip.textContent = `GPS ±${Math.round(p.coords.accuracy)} m`; chip.className = 'chip ok';
    if (E.vista === 'mapa') { pintarYo(); pintarBanda(); }
  }, err => {
    E.gpsError = err.message; chip.textContent = 'GPS apagado'; chip.className = 'chip off';
    if (E.vista === 'mapa') pintarBanda();
  }, { enableHighAccuracy: true, maximumAge: 5000, timeout: 30000 });
}

/* ------------------------------------------------------------------ MAPA */
function vMapa(v) {
  titulo('Inventario forestal');
  v.innerHTML = `
    <div class="mapa" id="mapa">
      <div class="lienzo" id="lienzo">
        <img src="img/${esc(O.archivo)}" width="${O.ancho}" height="${O.alto}" alt="Ortofoto">
        <svg id="capaSvg" width="${O.ancho}" height="${O.alto}"></svg>
      </div>
      <div class="banda" id="banda" hidden></div>
      <div class="ctrl">
        <button id="zMas" title="Acercar">＋</button><button id="zMenos" title="Alejar">－</button>
        <button id="bTodo" title="Ver el mapa completo">⤢</button>
        <button id="bYo" title="Centrar en mi posición">📍</button>
        <button id="bRuta" title="Ruta sugerida" class="${E.ruta ? 'on' : ''}">〰️</button>
        <button id="bNuevo" title="Árbol nuevo">🌱</button>
      </div>
      <div class="leyenda"><span><i></i>Pendiente</span><span><i class="r"></i>Registrado</span><span><i class="a"></i>Alerta</span>
        <span><i class="c"></i>Caído</span><span><i class="v"></i>Verificar</span><span><i class="n"></i>Nuevo</span></div>
    </div>`;
  const lienzo = $('#lienzo');
  for (const a of arboles()) {
    const p = aPx(a.lat, a.lon), st = estadoCampana(a);
    const cls = ['mk', st.clase, a.estadoMapa === 'CAIDO' && !st.r ? 'caido' : '', a.estadoMapa === 'VERIFICAR' ? 'verificar' : '', a.estadoMapa === 'NUEVO' ? 'nuevo' : '',
      E.seleccion === a.id ? 'sel' : ''].join(' ');
    const d = document.createElement('div'); d.className = cls; d.dataset.id = a.id; d.style.left = p.x + 'px'; d.style.top = p.y + 'px';
    d.innerHTML = `<div class="pt"></div><div class="et">${esc(a.id)}</div>`;
    d.querySelector('.pt').addEventListener('click', ev => { ev.stopPropagation(); if (!E.mapa.movio) seleccionar(a.id); });
    lienzo.appendChild(d);
  }
  const yo = document.createElement('div'); yo.className = 'mk yo'; yo.id = 'mkYo'; yo.hidden = true; yo.innerHTML = '<div class="pt"></div>'; lienzo.appendChild(yo);
  pintarSvg(); pintarYo(); pintarBanda();
  activarGestos();
  $('#zMas').onclick = () => zoom(1.5); $('#zMenos').onclick = () => zoom(1 / 1.5);
  $('#bTodo').onclick = verTodo;
  $('#bYo').onclick = () => { if (E.gps) centrar(E.gps.lat, E.gps.lon, 1); else toast('Sin posición GPS. Active la ubicación del celular.'); };
  $('#bRuta').onclick = () => { E.ruta = !E.ruta; localStorage.setItem('inv_ruta', E.ruta ? '1' : '0'); $('#bRuta').classList.toggle('on', E.ruta); pintarSvg(); };
  $('#bNuevo').onclick = () => { E.borradorNuevo = null; ir('nuevo'); };
  if (E.seleccion) mostrarHoja(E.seleccion);
}

function aplicarTransform() {
  const m = E.mapa, l = $('#lienzo'); if (!l) return;
  l.style.transform = `translate(${m.tx}px,${m.ty}px) scale(${m.s})`;
  const inv = 1 / m.s;
  l.querySelectorAll('.mk').forEach(k => k.style.transform = `scale(${inv})`);
  const svg = $('#capaSvg'); if (svg) svg.querySelectorAll('[data-grosor]').forEach(e => e.setAttribute('stroke-width', e.dataset.grosor * inv));
}
function limitesEscala() { const c = $('#mapa').getBoundingClientRect(); const fit = Math.min(c.width / O.ancho, c.height / O.alto); return { min: fit * 0.8, max: fit * 25, fit, c }; }
/* Escala con la que la zona de los árboles llena la pantalla: referencia para acercar al guiar o al centrar. */
function escalaArboles() {
  const c = $('#mapa').getBoundingClientRect(), ps = arboles().map(a => aPx(a.lat, a.lon));
  const w = Math.max(...ps.map(p => p.x)) - Math.min(...ps.map(p => p.x)), h = Math.max(...ps.map(p => p.y)) - Math.min(...ps.map(p => p.y));
  return Math.min((c.width - 120) / Math.max(w, 50), (c.height - 190) / Math.max(h, 50));
}
/* Vista inicial y botón ⤢: la ortofoto COMPLETA de ECOPLANTA, centrada en el espacio libre
   (deja 64 px a la derecha para los botones y 64 px abajo para la leyenda). */
function verTodo() {
  const m = E.mapa, { c } = limitesEscala();
  const W = c.width - 64, H = c.height - 64;
  m.s = Math.min((W - 16) / O.ancho, (H - 16) / O.alto);
  m.tx = (W - O.ancho * m.s) / 2; m.ty = (H - O.alto * m.s) / 2; aplicarTransform();
}
function activarGestos() {
  const mapa = $('#mapa'), m = E.mapa;
  if (!m.iniciado) { verTodo(); m.iniciado = true; }
  aplicarTransform();
  const ptrs = new Map(); let ini = null;
  mapa.addEventListener('pointerdown', e => {
    if (e.target.closest('.ctrl,.banda,.leyenda')) return;
    ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
    m.movio = false; ini = { x: e.clientX, y: e.clientY, tx: m.tx, ty: m.ty, s: m.s, d: null, cx: 0, cy: 0 };
    if (ptrs.size === 2) { const [a, b] = [...ptrs.values()]; ini.d = Math.hypot(a.x - b.x, a.y - b.y); ini.cx = (a.x + b.x) / 2; ini.cy = (a.y + b.y) / 2; }
  });
  mapa.addEventListener('pointermove', e => {
    if (!ptrs.has(e.pointerId) || !ini) return;
    ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const r = mapa.getBoundingClientRect();
    if (ptrs.size === 1) {
      const dx = e.clientX - ini.x, dy = e.clientY - ini.y;
      if (Math.hypot(dx, dy) > 6) m.movio = true;
      if (m.movio) { m.tx = ini.tx + dx; m.ty = ini.ty + dy; aplicarTransform(); }
    } else if (ptrs.size === 2 && ini.d) {
      const [a, b] = [...ptrs.values()]; const d = Math.hypot(a.x - b.x, a.y - b.y); const { min, max } = limitesEscala();
      const s = Math.min(max, Math.max(min, ini.s * d / ini.d)); const cx = ini.cx - r.left, cy = ini.cy - r.top;
      m.tx = cx - (cx - ini.tx) * s / ini.s; m.ty = cy - (cy - ini.ty) * s / ini.s; m.s = s; m.movio = true; aplicarTransform();
    }
  });
  const fin = e => {
    if (!ptrs.has(e.pointerId)) return;
    ptrs.delete(e.pointerId);
    if (ptrs.size === 0 && ini && !m.movio && e.type === 'pointerup' && !e.target.closest('.mk')) tocarMapa(e);
    if (ptrs.size === 1) { const [p] = [...ptrs.values()]; ini = { x: p.x, y: p.y, tx: m.tx, ty: m.ty, s: m.s, d: null }; }
    setTimeout(() => { if (ptrs.size === 0) m.movio = false; }, 0);
  };
  mapa.addEventListener('pointerup', fin); mapa.addEventListener('pointercancel', fin); mapa.addEventListener('pointerleave', fin);
  mapa.addEventListener('wheel', e => { e.preventDefault(); const r = mapa.getBoundingClientRect(); zoom(e.deltaY < 0 ? 1.2 : 1 / 1.2, e.clientX - r.left, e.clientY - r.top); }, { passive: false });
}
function zoom(f, cx, cy) {
  const m = E.mapa, { min, max, c } = limitesEscala();
  if (cx == null) { cx = c.width / 2; cy = c.height / 2; }
  const s = Math.min(max, Math.max(min, m.s * f));
  m.tx = cx - (cx - m.tx) * s / m.s; m.ty = cy - (cy - m.ty) * s / m.s; m.s = s; aplicarTransform();
}
function centrar(lat, lon, escalaMin) {
  const m = E.mapa, { c, max } = limitesEscala(); const p = aPx(lat, lon);
  if (escalaMin) m.s = Math.min(max, Math.max(m.s, escalaArboles() * escalaMin));
  m.tx = c.width / 2 - p.x * m.s; m.ty = c.height / 2 - p.y * m.s; aplicarTransform();
}
function tocarMapa(e) {
  const r = $('#mapa').getBoundingClientRect(), m = E.mapa;
  const x = (e.clientX - r.left - m.tx) / m.s, y = (e.clientY - r.top - m.ty) / m.s;
  if (E.pick) {
    if (x < 0 || y < 0 || x > O.ancho || y > O.alto) { toast('Ese punto queda fuera de la ortofoto de ECOPLANTA.'); return; }
    const ll = dePx(x, y); const cb = E.pick; E.pick = null; cb(ll); return;
  }
  if (E.seleccion) { E.seleccion = null; $('#hoja').hidden = true; document.querySelectorAll('.mk.sel').forEach(k => k.classList.remove('sel')); }
}
function pintarSvg() {
  const svg = $('#capaSvg'); if (!svg) return;
  let h = '';
  if (E.ruta) {
    const pts = INV.ruta.map(arbol).filter(Boolean).map(a => aPx(a.lat, a.lon)).map(p => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
    h += `<polyline points="${pts}" fill="none" stroke="#fff" stroke-opacity=".85" data-grosor="3" stroke-dasharray="0" stroke-linejoin="round"/>`;
  }
  if (E.objetivo && E.gps) {
    const a = arbol(E.objetivo); if (a) { const p1 = aPx(E.gps.lat, E.gps.lon), p2 = aPx(a.lat, a.lon); h += `<line x1="${p1.x}" y1="${p1.y}" x2="${p2.x}" y2="${p2.y}" stroke="#FFEB3B" data-grosor="4" stroke-dasharray="10 6"/>`; }
  }
  svg.innerHTML = h; aplicarTransform();
}
function pintarYo() {
  const yo = $('#mkYo'); if (!yo) return;
  if (!E.gps) { yo.hidden = true; return; }
  const p = aPx(E.gps.lat, E.gps.lon); yo.style.left = p.x + 'px'; yo.style.top = p.y + 'px';
  yo.hidden = p.x < 0 || p.y < 0 || p.x > O.ancho || p.y > O.alto;
  pintarSvg();
}
function pintarBanda() {
  const b = $('#banda'); if (!b) return;
  if (E.pick) {
    b.hidden = false; b.innerHTML = `<b>Toque en el mapa el sitio del árbol nuevo</b><br><button class="btn peq" id="bCancelPick">Cancelar</button>`;
    $('#bCancelPick').onclick = () => { E.pick = null; ir('nuevo', {}, false); }; return;
  }
  if (E.objetivo) {
    const a = arbol(E.objetivo);
    if (!E.gps) { b.hidden = false; b.innerHTML = `Guiando a <b>${esc(a.id)} ${esc(a.comun)}</b><br><span class="suave">Esperando señal GPS… ${E.gpsError ? '(' + esc(E.gpsError) + ')' : ''}</span><br><button class="btn peq" id="bFinGuia">Terminar</button>`; }
    else {
      const d = distM(E.gps, a), g = rumbo(E.gps, a);
      b.hidden = false;
      b.innerHTML = `<span class="flecha" style="transform:rotate(${g}deg)">⬆</span> <b>${esc(a.id)} ${esc(a.comun)}</b> · ${d < 1000 ? Math.round(d) + ' m' : (d / 1000).toFixed(1) + ' km'} al ${cardinal(g)}
        ${d <= Math.max(8, E.gps.prec) ? '<br><b style="color:#1B5E20">Está en el sitio.</b> <button class="btn peq prim" id="bRegAqui">Registrar visita</button>' : ''}
        <br><span class="suave">La flecha apunta con el norte hacia arriba (como el mapa).</span> <button class="btn peq" id="bFinGuia">Terminar</button>`;
      const br = $('#bRegAqui'); if (br) br.onclick = () => ir('visita', { id: a.id });
    }
    $('#bFinGuia').onclick = () => { E.objetivo = null; pintarSvg(); pintarBanda(); };
    return;
  }
  if (E.gps) {
    const pend = arboles().filter(a => !estadoCampana(a).r);
    if (!pend.length) { b.hidden = false; b.innerHTML = '<b>Campaña completa:</b> todos los árboles tienen registro.'; return; }
    const cer = pend.map(a => ({ a, d: distM(E.gps, a) })).sort((x, y) => x.d - y.d)[0];
    b.hidden = false; b.innerHTML = `Pendiente más cercano: <b>${esc(cer.a.id)} ${esc(cer.a.comun)}</b> a ${Math.round(cer.d)} m al ${cardinal(rumbo(E.gps, cer.a))} <button class="btn peq" id="bGuiaCer">Guiarme</button>`;
    $('#bGuiaCer').onclick = () => guiar(cer.a.id);
    return;
  }
  b.hidden = true;
}
function guiar(id) { E.objetivo = id; if (E.vista !== 'mapa') ir('mapa'); else { pintarSvg(); pintarBanda(); } const a = arbol(id); setTimeout(() => centrar(E.gps ? (E.gps.lat + a.lat) / 2 : a.lat, E.gps ? (E.gps.lon + a.lon) / 2 : a.lon, 1.5), 30); }
function seleccionar(id) {
  E.seleccion = id;
  document.querySelectorAll('.mk').forEach(k => k.classList.toggle('sel', k.dataset.id === id));
  mostrarHoja(id);
}
function mostrarHoja(id) {
  const a = arbol(id), st = estadoCampana(a), ult = registrosDe(id).filter(r => r.dap != null).pop();
  const h = $('#hoja'); h.hidden = false;
  h.innerHTML = `<button class="cerrar" id="hCerrar">×</button>
    <h2>${esc(a.id)} · ${esc(a.comun)}</h2>
    <div class="cient suave">${esc(a.cientifico || 'sin nombre científico')}</div>
    <p style="margin:6px 0;font-size:14px"><span class="est ${st.clase}">${st.txt}</span>
      ${ult ? ` Último DAP: <b>${n1(ult.dap)} cm</b> (${fechaTxt(ult.fecha)})` : ''}
      ${E.gps ? ` · a ${Math.round(distM(E.gps, a))} m` : ''}</p>
    <div class="botones"><button class="btn prim" id="hVisita">Registrar visita</button><button class="btn" id="hGuia">Guiarme</button><button class="btn" id="hFicha">Ficha</button></div>`;
  $('#hCerrar').onclick = () => { E.seleccion = null; h.hidden = true; document.querySelectorAll('.mk.sel').forEach(k => k.classList.remove('sel')); };
  $('#hVisita').onclick = () => ir('visita', { id });
  $('#hGuia').onclick = () => { h.hidden = true; guiar(id); };
  $('#hFicha').onclick = () => ir('ficha', { id });
}

/* ------------------------------------------------------------------ LISTA */
function vLista(v) {
  titulo('Árboles');
  const pend = arboles().filter(a => !estadoCampana(a).r).length;
  v.innerHTML = `
    <div class="buscar"><input id="q" type="search" placeholder="Buscar por ID, nombre o especie" value="${esc(E.buscar)}"><button class="btn" id="bNuevoL">＋ Nuevo</button></div>
    <div class="filtros" id="filtros">
      ${[['todos', 'Todos'], ['pend', `Pendientes (${pend})`], ['reg', 'Registrados'], ['alerta', 'Alertas'], ['caidos', 'Caídos'], ['verificar', 'Verificar'], ['nuevos', 'Nuevos']]
        .map(([k, t]) => `<button data-f="${k}" class="${E.filtro === k ? 'activo' : ''}">${t}</button>`).join('')}
    </div>
    <p class="suave" style="font-size:13px;margin:6px 2px">Orden de la ruta sugerida del mapa · campaña desde ${fechaTxt(E.campana)}</p>
    <div id="filas"></div>`;
  const pintar = () => {
    const q = E.buscar.trim().toLowerCase();
    const lista = arboles().slice().sort((a, b) => (a.orden || 999) - (b.orden || 999) || a.id.localeCompare(b.id)).filter(a => {
      const st = estadoCampana(a);
      if (q && !`${a.id} ${a.comun} ${a.cientifico} ${a.area}`.toLowerCase().includes(q)) return false;
      return ({ todos: true, pend: !st.r, reg: !!st.r, alerta: st.clase === 'alerta', caidos: a.estadoMapa === 'CAIDO', verificar: a.estadoMapa === 'VERIFICAR', nuevos: a.estadoMapa === 'NUEVO' })[E.filtro];
    });
    $('#filas').innerHTML = lista.length ? lista.map(a => {
      const st = estadoCampana(a), ult = registrosDe(a.id).filter(r => r.dap != null).pop();
      const idc = a.estadoMapa === 'CAIDO' ? 'caido' : a.estadoMapa === 'NUEVO' ? 'nuevo' : '';
      return `<button class="fila" data-id="${esc(a.id)}"><span class="id ${idc}">${esc(a.id)}</span>
        <span class="txt"><b>${esc(a.comun)}</b><small><i>${esc(a.cientifico)}</i>${ult ? ' · DAP ' + n1(ult.dap) + ' cm' : ''}${a.estadoMapa === 'VERIFICAR' ? ' · por verificar' : ''}${a.estadoMapa === 'CAIDO' ? ' · caído (informe 202606)' : ''}</small></span>
        <span class="est ${st.clase}">${st.txt}</span></button>`;
    }).join('') : '<p class="suave">No hay árboles con ese filtro.</p>';
    document.querySelectorAll('.fila').forEach(f => f.onclick = () => ir('ficha', { id: f.dataset.id }));
  };
  $('#q').oninput = e => { E.buscar = e.target.value; pintar(); };
  $('#filtros').onclick = e => { const b = e.target.closest('button'); if (!b) return; E.filtro = b.dataset.f; document.querySelectorAll('#filtros button').forEach(x => x.classList.toggle('activo', x === b)); pintar(); };
  $('#bNuevoL').onclick = () => { E.borradorNuevo = null; ir('nuevo'); };
  pintar();
}

/* ------------------------------------------------------------------ FICHA */
function vFicha(v, { id }) {
  const a = arbol(id); titulo(`${a.id} · ${a.comun}`);
  const st = estadoCampana(a), regs = registrosDe(id).slice().reverse();
  v.innerHTML = `
    <div class="tarjeta">
      <div class="cab-ficha"><div class="id" style="${a.estadoMapa === 'CAIDO' ? 'background:var(--rojo)' : a.estadoMapa === 'NUEVO' ? 'background:var(--azul)' : ''}">${esc(a.id)}</div>
        <div><b style="font-size:19px">${esc(a.comun)}</b><div class="cient suave">${esc(a.cientifico || 'sin nombre científico')}</div>
        <span class="est ${st.clase}">${st.txt}</span> <span class="est">${esc({ VIGENTE: 'Verificado 2026', VERIFICAR: 'Por verificar', CAIDO: 'Caído', NUEVO: 'Nuevo' }[a.estadoMapa] || a.estadoMapa)}</span></div></div>
      <dl class="datos" style="margin-top:12px">
        <dt>Coordenadas</dt><dd>${esc(a.latTxt)} &nbsp; ${esc(a.lonTxt)}</dd>
        ${a.area ? `<dt>Área</dt><dd>${esc(a.area)}</dd>` : ''}
        ${a.nEspecie ? `<dt>Individuos de la especie (2025)</dt><dd>${a.nEspecie.toLocaleString('es-CO')}</dd>` : ''}
        ${a.servicios ? `<dt>Servicios ecosistémicos</dt><dd>${esc(a.servicios)}</dd>` : ''}
        ${a.orden ? `<dt>Orden en la ruta</dt><dd>${a.orden} de ${INV.ruta.length}</dd>` : ''}
        ${E.gps ? `<dt>Distancia desde usted</dt><dd>${Math.round(distM(E.gps, a))} m al ${cardinal(rumbo(E.gps, a))}</dd>` : ''}
      </dl>
      ${a.obs ? `<div class="aviso amarillo">${esc(a.obs)}</div>` : ''}
      <div class="botones"><button class="btn prim" id="fVisita">Registrar visita</button><button class="btn" id="fGuia">Guiarme</button><button class="btn" id="fMapa">Ver en el mapa</button></div>
    </div>
    <h3>Historial (${regs.length})</h3>
    <div id="hist">${regs.map(r => histItem(r)).join('') || '<p class="suave">Sin registros.</p>'}</div>`;
  $('#fVisita').onclick = () => ir('visita', { id });
  $('#fGuia').onclick = () => guiar(id);
  $('#fMapa').onclick = () => { E.seleccion = id; ir('mapa'); setTimeout(() => centrar(a.lat, a.lon, 2), 30); };
  pintarFotos(v);
  v.querySelectorAll('[data-borrar]').forEach(b => b.onclick = async () => {
    if (!confirm('¿Eliminar este registro de la app? (solo de este celular; si ya lo envió, también debe quitarlo del Excel)')) return;
    await DB.borrar('registros', b.dataset.borrar); await cargar(); ir('ficha', { id }, false); toast('Registro eliminado');
  });
  v.querySelectorAll('[data-editar]').forEach(b => b.onclick = () => ir('visita', { id, uid: b.dataset.editar }));
}
function histItem(r) {
  const ant = r.dap != null && r.fecha ? dapAnterior(r.id, r.fecha, r.uid) : null;
  const dl = ant ? r.dap - ant.dap : null;
  const al = r.origen === 'app' ? alertasDe(r) : [];
  const partes = [
    r.dap != null ? `DAP <b>${n1(r.dap)} cm</b>${dl != null ? ` <span class="delta ${dl < 0 ? 'neg' : dl > 0 ? 'pos' : ''}">(${dl > 0 ? '+' : ''}${n1(dl)})</span>` : ''}` : '',
    r.altura != null ? `altura ${n1(r.altura)} m` : '', r.estado ? `estado <b>${esc(r.estado)}</b>` : '', r.vigor ? `follaje ${esc(r.vigor)}` : '',
    r.afectacion && r.afectacion !== 'Ninguna' ? `afectación ${esc(r.afectacion)}` : '', r.erca ? `riesgo <b>${esc(r.erca)}</b>` : '',
    r.distLinea != null ? `a ${n1(r.distLinea)} m de la línea` : '', r.accion && r.accion !== 'Ninguna' ? `acción: ${esc(r.accion)}` : ''].filter(Boolean).join(' · ');
  return `<div class="hist ${r.origen === 'app' ? 'app' : ''}">
    <div class="f">${fechaTxt(r.fecha)} <small>· ${esc(r.origen === 'app' ? 'App · ' + (r.responsable || '') : r.fuente)}</small></div>
    <p>${partes || '—'}</p>
    ${r.lat ? `<p class="suave">GPS: ${esc(latTxt(r.lat))} ${esc(lonTxt(r.lon))}${r.prec ? ` (±${Math.round(r.prec)} m)` : ''}</p>` : ''}
    ${r.obs ? `<p class="suave">${esc(r.obs)}</p>` : ''}
    ${al.map(x => `<div class="aviso rojo">⚠ ${esc(x)}</div>`).join('')}
    ${r.fotos && r.fotos.length ? `<div class="fotos" data-fotos="${esc(r.uid)}"></div>` : ''}
    ${r.origen === 'app' ? `<div class="botones"><button class="btn peq" data-editar="${esc(r.uid)}">Editar</button><button class="btn peq rojo" data-borrar="${esc(r.uid)}">Eliminar</button></div>` : ''}
  </div>`;
}
function pintarFotos(v) {
  v.querySelectorAll('[data-fotos]').forEach(c => {
    const r = E.registros.find(x => x.uid === c.dataset.fotos); if (!r) return;
    r.fotos.forEach(bl => { const im = document.createElement('img'); im.src = URL.createObjectURL(bl); im.onclick = () => verFoto(im.src); c.appendChild(im); });
  });
}
function verFoto(src) { const d = document.createElement('div'); d.className = 'visor'; d.innerHTML = `<img src="${src}">`; d.onclick = () => d.remove(); document.body.appendChild(d); }

/* ------------------------------------------------------------------ VISITA (formulario) */
function seg(nombre, opciones, valor, extra = '') {
  return `<div class="seg ${extra}" data-seg="${nombre}">${opciones.map(o => `<button type="button" data-v="${esc(o)}" class="${o === valor ? 'sel' : ''}">${esc(o)}</button>`).join('')}</div>`;
}
function vVisita(v, { id, uid: uidEditar }) {
  const a = arbol(id); const previo = uidEditar ? E.registros.find(r => r.uid === uidEditar) : null;
  titulo(`${previo ? 'Editar' : 'Visita'} · ${a.id} ${a.comun}`);
  const r = previo ? Object.assign({}, previo, { fotos: previo.fotos.slice() }) :
    { uid: uid(), id, fecha: hoyISO(), dap: null, altura: null, estado: a.estadoMapa === 'CAIDO' ? 'Caído' : '', afectacion: 'Ninguna', vigor: '', distLinea: null, erca: '', accion: 'Ninguna',
      responsable: E.responsable, obs: '', lat: null, lon: null, prec: null, fotos: [] };
  const ant = () => dapAnterior(id, $('#vFecha').value || hoyISO(), r.uid);
  const L = INV.listas;
  v.innerHTML = `
    <form id="fv" novalidate>
    <div class="tarjeta" style="padding:10px 14px"><b>${esc(a.id)} · ${esc(a.comun)}</b> <span class="cient suave">${esc(a.cientifico)}</span>
      ${a.obs ? `<div class="aviso amarillo" style="margin-bottom:0">${esc(a.obs)}</div>` : ''}</div>
    <fieldset><legend>Visita</legend>
      <div class="dos">
        <label class="campo" id="cFecha"><span>Fecha <b class="req">*</b></span><input type="date" id="vFecha" value="${esc(r.fecha)}"></label>
        <label class="campo" id="cResp"><span>Responsable <b class="req">*</b></span><input id="vResp" value="${esc(r.responsable)}" placeholder="Nombre" autocomplete="name"></label>
      </div>
      <div class="campo"><span>Ubicación GPS del árbol</span>
        <div id="vGpsTxt" class="suave" style="font-size:14px;margin-bottom:6px"></div>
        <button type="button" class="btn peq" id="vGpsBtn">📍 Tomar coordenada aquí</button>
        <small>Opcional. Sirve para corregir la ubicación del inventario; la base conserva la del formato de campo.</small></div>
    </fieldset>
    <fieldset><legend>Medición</legend>
      <div class="dos">
        <label class="campo" id="cDap"><span>DAP (cm) <b class="req" id="reqDap">*</b></span><input id="vDap" inputmode="decimal" value="${esc(n1(r.dap))}" placeholder="a 1,50 m del suelo">
          <small id="vDapAnt"></small></label>
        <label class="campo"><span>Altura aprox. (m)</span><input id="vAlt" inputmode="decimal" value="${esc(n1(r.altura))}"></label>
      </div>
    </fieldset>
    <fieldset><legend>Estado</legend>
      <div class="campo" id="cEstado"><span>Estado fitosanitario <b class="req">*</b></span>${seg('estado', L.estado, r.estado)}</div>
      <label class="campo"><span>Afectación principal</span><select id="vAfec">${L.afectacion.map(o => `<option ${o === r.afectacion ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select></label>
      <div class="campo"><span>Vigor del follaje</span>${seg('vigor', L.vigor, r.vigor)}</div>
    </fieldset>
    <fieldset><legend>Seguridad (MMV-1)</legend>
      <label class="campo"><span>Distancia follaje – línea eléctrica (m)</span><input id="vDist" inputmode="decimal" value="${esc(n1(r.distLinea))}" placeholder="vacío si no hay línea cerca">
        <small>NT-06: mínimo ${n1(INV.parametros.distMinLinea)} m entre el follaje y la línea de media tensión.</small></label>
      <div class="campo"><span>Riesgo de caída (ERCA)</span>${seg('erca', L.erca, r.erca, 'erca')}</div>
      <label class="campo"><span>Acción requerida</span><select id="vAcc">${L.accion.map(o => `<option ${o === r.accion ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select></label>
    </fieldset>
    <fieldset><legend>Registro fotográfico y observaciones</legend>
      <div class="campo"><div class="fotos" id="vFotos"></div>
        <label class="btn peq" style="margin-top:8px">📷 Agregar fotos<input type="file" accept="image/*" capture="environment" multiple id="vFotoIn" hidden></label>
        <small>Las fotos se guardan limpias (sin sello); la fecha y la ubicación quedan como datos del registro.</small></div>
      <label class="campo"><span>Observaciones</span><textarea id="vObs">${esc(r.obs)}</textarea></label>
    </fieldset>
    <div id="vAlertas"></div>
    <button class="btn prim ancho" type="submit">💾 Guardar registro</button>
    </form>`;
  // segmentados
  v.querySelectorAll('[data-seg]').forEach(g => g.onclick = e => {
    const b = e.target.closest('button'); if (!b) return; const ya = b.classList.contains('sel');
    g.querySelectorAll('button').forEach(x => x.classList.remove('sel')); if (!ya) b.classList.add('sel');
    r[g.dataset.seg] = ya ? '' : b.dataset.v;
    if (g.dataset.seg === 'estado') { if (r.estado === 'Caído' && $('#vAcc').value === 'Ninguna') $('#vAcc').value = 'Retiro de material caído'; }
    revisar();
  });
  const gpsTxt = () => { $('#vGpsTxt').textContent = r.lat ? `${latTxt(r.lat)}  ${lonTxt(r.lon)}  (±${Math.round(r.prec || 0)} m)` : 'Sin coordenada tomada.'; };
  gpsTxt();
  $('#vGpsBtn').onclick = () => {
    if (!E.gps) { toast('Sin señal GPS todavía. Active la ubicación y espere unos segundos.'); return; }
    r.lat = E.gps.lat; r.lon = E.gps.lon; r.prec = E.gps.prec; gpsTxt();
    const d = distM(E.gps, a); if (d > 15) toast(`Ojo: está a ${Math.round(d)} m del punto del inventario.`, 4000);
  };
  const pintarF = () => {
    const c = $('#vFotos'); c.innerHTML = '';
    r.fotos.forEach((bl, i) => { const q = document.createElement('div'); q.className = 'q'; const src = URL.createObjectURL(bl);
      q.innerHTML = `<img src="${src}"><button type="button" title="Quitar">×</button>`; q.querySelector('img').onclick = () => verFoto(src);
      q.querySelector('button').onclick = () => { r.fotos.splice(i, 1); pintarF(); }; c.appendChild(q); });
  };
  pintarF();
  $('#vFotoIn').onchange = async e => { for (const f of e.target.files) r.fotos.push(await comprimir(f)); e.target.value = ''; pintarF(); };
  const revisar = () => {
    const a0 = ant(); const dap = num($('#vDap').value);
    $('#vDapAnt').innerHTML = a0 ? `Anterior: ${n1(a0.dap)} cm (${fechaTxt(a0.fecha)})${dap != null ? ` → <span class="delta ${dap < a0.dap ? 'neg' : dap > a0.dap ? 'pos' : ''}">${dap - a0.dap > 0 ? '+' : ''}${n1(dap - a0.dap)} cm</span>` : ''}` : 'Sin medición anterior';
    const sinDap = ['Caído', 'No encontrado'].includes(r.estado); $('#reqDap').hidden = sinDap;
    const tmp = Object.assign({}, r, { fecha: $('#vFecha').value, dap, distLinea: num($('#vDist').value), uid: r.uid, id });
    const al = alertasDe(tmp);
    if (a0 && dap != null && a0.dap && Math.abs(dap - a0.dap) / a0.dap > 0.3) al.push('Cambio de DAP mayor al 30 %: confirme la medida');
    $('#vAlertas').innerHTML = al.map(x => `<div class="aviso rojo">⚠ ${esc(x)}</div>`).join('');
  };
  ['vDap', 'vDist', 'vFecha'].forEach(i => $('#' + i).addEventListener('input', revisar));
  revisar();
  $('#fv').onsubmit = async e => {
    e.preventDefault();
    r.fecha = $('#vFecha').value; r.responsable = $('#vResp').value.trim(); r.dap = num($('#vDap').value); r.altura = num($('#vAlt').value);
    r.afectacion = $('#vAfec').value; r.distLinea = num($('#vDist').value); r.accion = $('#vAcc').value; r.obs = $('#vObs').value.trim();
    const faltan = [];
    const marca = (idc, malo) => { $('#' + idc).classList.toggle('falta', malo); if (malo) faltan.push(idc); };
    marca('cFecha', !r.fecha); marca('cResp', !r.responsable); marca('cEstado', !r.estado);
    marca('cDap', r.dap == null && !['Caído', 'No encontrado'].includes(r.estado));
    if (faltan.length) { toast('Complete los campos marcados en rojo.'); $('#' + faltan[0]).scrollIntoView({ behavior: 'smooth', block: 'center' }); return; }
    r.creado = r.creado || new Date().toISOString(); r.modificado = new Date().toISOString();
    if (r.enviado) { r.reenviar = true; r.enviado = null; }   // corregido después de enviarlo: va en el próximo paquete

    E.responsable = r.responsable; localStorage.setItem('inv_responsable', r.responsable);
    await DB.poner('registros', r); await cargar();
    const al = alertasDe(r);
    toast(al.length ? `Guardado con alerta: ${al[0]}` : `Registro de ${id} guardado.`, 3500);
    E.pila = []; ir('ficha', { id }, false); E.pila = [{ vista: 'mapa', params: {} }];
  };
}
function comprimir(file, max = 1280, q = 0.82) {
  return new Promise(ok => {
    const img = new Image(); const url = URL.createObjectURL(file);
    img.onload = () => {
      const k = Math.min(1, max / Math.max(img.width, img.height)); const c = document.createElement('canvas');
      c.width = Math.round(img.width * k); c.height = Math.round(img.height * k); c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url); c.toBlob(b => ok(b || file), 'image/jpeg', q);
    };
    img.onerror = () => ok(file); img.src = url;
  });
}

/* ------------------------------------------------------------------ ÁRBOL NUEVO */
function vNuevo(v) {
  titulo('Árbol nuevo');
  const b = E.borradorNuevo || (E.borradorNuevo = { id: siguienteIdNuevo(), comun: '', cientifico: '', area: '', lat: null, lon: null, prec: null, obs: '', origen: '' });
  const especies = [...new Map(arboles().filter(a => a.comun).map(a => [a.comun, a.cientifico])).entries()];
  v.innerHTML = `
    <form id="fn" novalidate>
    <div class="aviso azul">Se crea con el ID <b>${esc(b.id)}</b>. Después de guardarlo se abre el formulario de visita para medir el DAP y el estado.</div>
    <fieldset><legend>Identificación</legend>
      <label class="campo" id="cnComun"><span>Nombre común <b class="req">*</b></span><input id="nComun" list="dlEsp" value="${esc(b.comun)}" autocomplete="off">
        <datalist id="dlEsp">${especies.map(([c]) => `<option value="${esc(c)}">`).join('')}</datalist></label>
      <label class="campo"><span>Nombre científico</span><input id="nCient" value="${esc(b.cientifico)}"><small>Se llena solo si la especie ya está en el inventario.</small></label>
      <label class="campo"><span>Área</span><input id="nArea" value="${esc(b.area)}" placeholder="Ej.: Laboratorio, zona administrativa, dique…"></label>
    </fieldset>
    <fieldset><legend>Ubicación <b class="req">*</b></legend>
      <div id="nUb" class="campo"><div id="nUbTxt" style="font-weight:600"></div></div>
      <div class="botones"><button type="button" class="btn" id="nGps">📍 Usar mi GPS</button><button type="button" class="btn" id="nPick">🗺️ Elegir en el mapa</button></div>
    </fieldset>
    <label class="campo"><span>Observaciones</span><textarea id="nObs">${esc(b.obs)}</textarea></label>
    <button class="btn prim ancho" type="submit">Guardar y registrar visita</button>
    </form>`;
  const guardarBorrador = () => { b.comun = $('#nComun').value.trim(); b.cientifico = $('#nCient').value.trim(); b.area = $('#nArea').value.trim(); b.obs = $('#nObs').value.trim(); };
  const ub = () => { $('#nUbTxt').innerHTML = b.lat ? `${esc(latTxt(b.lat))} &nbsp; ${esc(lonTxt(b.lon))} <span class="suave">(${b.origen === 'gps' ? 'GPS ±' + Math.round(b.prec) + ' m' : 'elegido en el mapa'})</span>` : '<span class="suave">Sin ubicación.</span>'; };
  ub();
  $('#nComun').oninput = () => { const m = especies.find(([c]) => c.toLowerCase() === $('#nComun').value.trim().toLowerCase()); if (m && !$('#nCient').value) $('#nCient').value = m[1]; };
  $('#nGps').onclick = () => { if (!E.gps) { toast('Sin señal GPS todavía.'); return; } Object.assign(b, { lat: E.gps.lat, lon: E.gps.lon, prec: E.gps.prec, origen: 'gps' }); ub(); };
  $('#nPick').onclick = () => {
    guardarBorrador(); E.seleccion = null;
    E.pick = ll => { Object.assign(b, { lat: ll.lat, lon: ll.lon, prec: null, origen: 'mapa' }); ir('nuevo', {}, false); };
    ir('mapa'); pintarBanda();
  };
  $('#fn').onsubmit = async e => {
    e.preventDefault(); guardarBorrador();
    $('#cnComun').classList.toggle('falta', !b.comun); $('#nUb').classList.toggle('falta', !b.lat);
    if (!b.comun || !b.lat) { toast('Falta el nombre común o la ubicación.'); return; }
    const nuevo = { id: b.id, estadoMapa: 'NUEVO', comun: b.comun, cientifico: b.cientifico, nEspecie: null, area: b.area, latTxt: latTxt(b.lat), lonTxt: lonTxt(b.lon),
      lat: b.lat, lon: b.lon, servicios: '', obs: b.obs, orden: null, creado: new Date().toISOString(), responsable: E.responsable, ubicacion: b.origen === 'gps' ? `GPS ±${Math.round(b.prec)} m` : 'Elegida en el mapa' };
    await DB.poner('arboles', nuevo); await cargar(); E.borradorNuevo = null;
    toast(`Árbol ${nuevo.id} creado.`); E.pila = [{ vista: 'mapa', params: {} }]; ir('visita', { id: nuevo.id }, false);
  };
}

/* ------------------------------------------------------------------ RESUMEN */
function vResumen(v) {
  titulo('Resumen MMV-1');
  const todos = arboles(); const ult = todos.map(a => ultimoCampana(a.id)).filter(Boolean);
  const reg = ult.length, tot = todos.length;
  const cuenta = f => ult.filter(f).length;
  const sanos = cuenta(r => ['Óptimo', 'Bueno'].includes(r.estado));
  const eval_ = cuenta(r => !['Caído', 'No encontrado'].includes(r.estado));
  const S = INV.arboles.filter(a => a.id.startsWith('A')).length, N = INV.arboles.reduce((s, a) => s + (a.nEspecie || 0), 0);
  const conAlerta = todos.map(a => ({ a, r: ultimoCampana(a.id) })).filter(x => x.r && (alertasDe(x.r).length || (x.r.accion && x.r.accion !== 'Ninguna')));
  v.innerHTML = `
    <div class="tarjeta">
      <label class="campo"><span>Campaña de seguimiento desde</span><input type="date" id="rCamp" value="${esc(E.campana)}">
        <small>Un árbol queda «Registrado» si tiene una visita desde esta fecha.</small></label>
      <b>${reg} de ${tot} árboles registrados</b><div class="barra-prog"><div style="width:${tot ? reg / tot * 100 : 0}%"></div></div>
    </div>
    <h3>Indicadores de la campaña</h3>
    <div class="kpis">
      <div class="kpi"><b>${eval_ ? Math.round(sanos / eval_ * 100) + '%' : '—'}</b><small>ISA · sanos / evaluados en pie</small></div>
      <div class="kpi"><b>${sanos}</b><small>Sanos (Óptimo o Bueno)</small></div>
      <div class="kpi"><b>${eval_}</b><small>Evaluados en pie</small></div>
      <div class="kpi"><b>${cuenta(r => r.erca === 'Bajo')}</b><small>ERCA bajo</small></div>
      <div class="kpi naranja"><b>${cuenta(r => r.erca === 'Medio')}</b><small>ERCA medio</small></div>
      <div class="kpi rojo"><b>${cuenta(r => r.erca === 'Alto')}</b><small>ERCA alto</small></div>
      <div class="kpi rojo"><b>${cuenta(r => r.distLinea != null && r.distLinea < INV.parametros.distMinLinea)}</b><small>Bajo ${n1(INV.parametros.distMinLinea)} m de la línea</small></div>
      <div class="kpi"><b>${cuenta(r => ['Caído', 'Muerto en pie'].includes(r.estado))}</b><small>Caídos o muertos en pie</small></div>
      <div class="kpi"><b>${cuenta(r => r.estado === 'No encontrado')}</b><small>No encontrados</small></div>
    </div>
    <h3>Requieren atención (${conAlerta.length})</h3>
    ${conAlerta.length ? conAlerta.map(({ a, r }) => `<button class="fila" data-id="${esc(a.id)}"><span class="id">${esc(a.id)}</span><span class="txt"><b>${esc(a.comun)}</b>
      <small>${esc([...alertasDe(r), r.accion !== 'Ninguna' ? 'Acción: ' + r.accion : ''].filter(Boolean).join(' · '))}</small></span></button>`).join('') : '<p class="suave">Ningún árbol con alerta o acción pendiente en esta campaña.</p>'}
    <h3>Línea base (Documento técnico 2025)</h3>
    <table class="tabla"><tr><th>Indicador</th><th>Valor</th></tr>
      <tr><td>S – especies registradas</td><td>${S}</td></tr>
      <tr><td>N – individuos inventariados (suma de la tabla de especies)</td><td>${N.toLocaleString('es-CO')}</td></tr>
      <tr><td>IDV – índice de diversidad (S / N)</td><td>${(S / N).toFixed(4).replace('.', ',')}</td></tr>
      <tr><td>Árboles nuevos agregados en la app</td><td>${E.nuevos.length}</td></tr></table>`;
  $('#rCamp').onchange = e => { E.campana = e.target.value || hoyISO(); localStorage.setItem('inv_campana', E.campana); ir('resumen', {}, false); };
  v.querySelectorAll('.fila').forEach(f => f.onclick = () => ir('ficha', { id: f.dataset.id }));
}

/* ------------------------------------------------------------------ EXPORTAR */
function nombreFoto(r, i) { return `${r.fecha.replace(/-/g, '')}_${r.id}_${String(i + 1).padStart(2, '0')}.jpg`; }
function csv(filas) { return '﻿' + filas.map(f => f.map(c => { const s = String(c ?? ''); return /[;"\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; }).join(';')).join('\r\n'); }
function descargar(nombre, contenido, tipo = 'text/csv;charset=utf-8') {
  const bl = contenido instanceof Blob ? contenido : new Blob([contenido], { type: tipo });
  const a = document.createElement('a'); a.href = URL.createObjectURL(bl); a.download = nombre; document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1500);
}
const dec = v => v == null ? '' : String(Math.round(v * 100) / 100).replace('.', ',');
const pl = (n, uno, varios) => `${n} ${n === 1 ? uno : varios}`;
const sinEnviar = () => E.registros.filter(r => !r.enviado);
const nuevosSinEnviar = () => E.nuevos.filter(a => !a.enviado);
const ordenFecha = l => l.slice().sort((a, b) => a.fecha < b.fecha ? -1 : a.fecha > b.fecha ? 1 : a.id.localeCompare(b.id));
const sinTildes = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '').toUpperCase();

function csvSeguimiento(regs) {
  const filas = [['ID', 'Fecha', 'Nombre común', 'Nombre científico', 'Área', 'DAP (cm)', 'Cambio de DAP vs. anterior (cm)', 'Altura aprox. (m)', 'Estado fitosanitario',
    'Afectación principal', 'Vigor del follaje', 'Distancia follaje – línea eléctrica (m)', 'Riesgo de caída (ERCA)', 'Acción requerida', 'Registro fotográfico (archivo)',
    'Responsable', 'Fuente', 'Observaciones', 'Latitud GPS', 'Longitud GPS', 'Precisión GPS (m)', 'Código del registro', 'Corrección de un envío anterior']];
  for (const r of ordenFecha(regs)) {
    const a = arbol(r.id) || {}; const an = r.dap != null ? dapAnterior(r.id, r.fecha, r.uid) : null;
    filas.push([r.id, fechaTxt(r.fecha), a.comun, a.cientifico, a.area, dec(r.dap), an ? dec(r.dap - an.dap) : '', dec(r.altura), r.estado, r.afectacion, r.vigor,
      dec(r.distLinea), r.erca, r.accion, r.fotos.map((_, i) => nombreFoto(r, i)).join(', '), r.responsable, 'App inventario forestal', r.obs,
      r.lat ? latTxt(r.lat) : '', r.lon ? lonTxt(r.lon) : '', r.prec ? Math.round(r.prec) : '', r.uid, r.reenviar ? 'Sí' : '']);
  }
  return csv(filas);
}
function csvNuevos(lista) {
  const filas = [['ID', 'ESTADO_MAPA', 'NOMBRE_COMUN', 'NOMBRE_CIENTIFICO', 'N_INDIVIDUOS_ESPECIE_2025', 'AREA', 'LATITUD', 'LONGITUD', 'DAP_2025_CM', 'DAP_2026_CM',
    'ESTADO_FITOSANITARIO', 'VIGOR_FOLLAJE', 'SERVICIOS_ECOSISTEMICOS', 'FECHA_ULTIMO_REGISTRO', 'OBSERVACIONES']];
  for (const a of lista) {
    const u = registrosDe(a.id).filter(r => r.origen === 'app').pop();
    filas.push([a.id, 'NUEVO', a.comun, a.cientifico, '', a.area, a.latTxt, a.lonTxt, '', '', u ? u.estado : '', u ? u.vigor : '', '', u ? fechaTxt(u.fecha) : '',
      [a.obs, `Ubicación: ${a.ubicacion}`, u && u.dap != null ? `DAP ${dec(u.dap)} cm (${fechaTxt(u.fecha)})` : '', a.responsable ? `Registró: ${a.responsable}` : ''].filter(Boolean).join('. ')]);
  }
  return csv(filas);
}
function leeme(regs, nuevos, nFotos, base) {
  return [`PAQUETE DE ENTREGA · INVENTARIO FORESTAL ECOPLANTA (ficha MMV-1)`,
    `Generado: ${new Date().toLocaleString('es-CO')} · Responsable: ${E.responsable || '(sin nombre)'} · App ${VERSION_APP} · datos base del ${INV.generado}`,
    ``, `Contenido`,
    `- ${base}_SEGUIMIENTO.csv: ${regs.length} registros. Columnas A a R = hoja SEGUIMIENTO del Excel 202612_SEGUIMIENTO_INVENTARIO_FORESTAL.xlsx;`,
    `  después vienen latitud, longitud y precisión GPS, el código del registro y si es una corrección de un envío anterior.`,
    nuevos.length ? `- ${base}_ARBOLES_NUEVOS.csv: ${nuevos.length} árboles nuevos con el formato de BASE_ARBOLES_INVENTARIO.csv (estado NUEVO).` : `- Sin árboles nuevos.`,
    `- FOTOS\\: ${nFotos} fotos con el nombre AAAAMMDD_ID_NN.jpg (el de la columna «Registro fotográfico»).`,
    ``, `Cómo cargarlo`,
    `1. Abra el CSV de seguimiento en Excel, copie las filas de datos (columnas A a R) y péguelas como valores en la primera fila vacía de SEGUIMIENTO.`,
    `2. Si una fila dice «Corrección de un envío anterior = Sí», reemplace la fila que tenga el mismo código del registro.`,
    `3. Copie las fotos a la carpeta de registro fotográfico del informe.`,
    `4. Agregue los árboles nuevos al final de BASE_ARBOLES_INVENTARIO.csv y vuelva a generar el mapa (KMZ) y los datos de la app.`,
    `   Si dos celulares crearon el mismo código N##, renumere uno de ellos antes de agregarlo.`].join('\r\n');
}
const aDataUrl = b => new Promise(ok => { const fr = new FileReader(); fr.onload = () => ok(fr.result); fr.readAsDataURL(b); });
function actualizarChip() {
  const n = sinEnviar().length + nuevosSinEnviar().length; const c = $('#chipPend');
  c.hidden = !n; c.textContent = `${n} por enviar`;
}

function vExportar(v) {
  titulo('Enviar datos');
  const pend = sinEnviar(), pendN = nuevosSinEnviar();
  const nFotosP = pend.reduce((s, r) => s + r.fotos.length, 0);
  const ult = localStorage.getItem('inv_ultimo_envio');
  const puedeCompartir = !!(navigator.canShare && navigator.canShare({ files: [new File(['x'], 'x.zip', { type: 'application/zip' })] }));
  v.innerHTML = `
    <div class="tarjeta">Sin enviar: <b>${pl(pend.length, 'registro', 'registros')}</b>, <b>${pl(pendN.length, 'árbol nuevo', 'árboles nuevos')}</b> y <b>${pl(nFotosP, 'foto', 'fotos')}</b>
      <p class="suave" style="font-size:13px">Total en este celular: ${pl(E.registros.length, 'registro', 'registros')} y ${pl(E.nuevos.length, 'árbol nuevo', 'árboles nuevos')}.${ult ? ' Último envío: ' + esc(new Date(ult).toLocaleString('es-CO')) : ''}</p></div>
    <div class="tarjeta"><b>📦 Paquete de entrega</b>
      <p class="suave" style="font-size:14px">Un solo archivo ZIP con el CSV para la hoja SEGUIMIENTO del Excel, los árboles nuevos, las fotos y las instrucciones. Envíelo por WhatsApp, correo o Drive a quien consolida el Excel.</p>
      <label class="campo"><span>Incluir</span><select id="xRango">
        <option value="pend">Solo lo que no se ha enviado</option><option value="camp">Toda la campaña desde ${fechaTxt(E.campana)}</option><option value="todos">Todo lo de este celular</option></select></label>
      <div class="botones">${puedeCompartir ? '<button class="btn prim" id="xCompartir">Compartir paquete</button>' : ''}
        <button class="btn ${puedeCompartir ? '' : 'prim'}" id="xBajar">Descargar paquete</button></div>
      <p class="suave" style="font-size:13px">Al compartirlo o descargarlo, esos registros quedan marcados como enviados. Si luego corrige uno, vuelve a salir en el siguiente paquete marcado como corrección.</p></div>
    <div class="tarjeta"><b>💾 Copia de seguridad</b>
      <p class="suave" style="font-size:14px">Guarda TODO lo de este celular (registros, fotos y árboles nuevos) en un archivo. Sirve para cambiar de celular o si se borra el navegador. Hágala al terminar cada campaña.</p>
      <div class="botones"><button class="btn" id="xResp">Hacer copia</button><button class="btn" id="xRest">Restaurar copia</button></div>
      <input type="file" id="xArch" accept=".json,application/json" hidden></div>
    <details class="tarjeta"><summary><b>Archivos sueltos</b></summary>
      <div class="botones" style="margin-top:10px"><button class="btn peq" id="x1">CSV de seguimiento</button><button class="btn peq" id="x2" ${E.nuevos.length ? '' : 'disabled'}>CSV de árboles nuevos</button></div>
      <p class="suave" style="font-size:13px">Usan la misma selección de «Incluir» y no marcan nada como enviado.</p></details>
    <details class="tarjeta"><summary><b>Avanzado</b></summary>
      <p class="suave" style="font-size:13px">App ${VERSION_APP} · datos base del ${esc(INV.generado)} · ${INV.arboles.length} árboles en la base.</p>
      <button class="btn rojo" id="xBorrar">Borrar todos los datos de este celular</button></details>`;
  const sel = () => { const k = $('#xRango').value; return k === 'todos' ? E.registros : k === 'camp' ? E.registros.filter(enCampana) : pend; };
  const selN = () => { const k = $('#xRango').value; return k === 'pend' ? pendN : E.nuevos; };
  const base = () => `${hoyISO().replace(/-/g, '')}_INVENTARIO_${sinTildes(E.responsable) || 'CELULAR'}`;
  async function armar() {
    const regs = sel(), nuevos = selN();
    if (!regs.length && !nuevos.length) { toast('No hay nada para enviar con esa selección.'); return null; }
    toast('Armando el paquete…', 8000);
    const b = base(); const arch = [];
    let nF = 0;
    for (const r of ordenFecha(regs)) r.fotos.forEach((f, i) => { arch.push({ nombre: `FOTOS/${nombreFoto(r, i)}`, datos: f }); nF++; });
    arch.unshift({ nombre: `${b}_LEEME.txt`, datos: '﻿' + leeme(regs, nuevos, nF, b) });
    if (nuevos.length) arch.unshift({ nombre: `${b}_ARBOLES_NUEVOS.csv`, datos: csvNuevos(nuevos) });
    arch.unshift({ nombre: `${b}_SEGUIMIENTO.csv`, datos: csvSeguimiento(regs) });
    const zip = await ZIP.crear(arch);
    return { archivo: new File([zip], `${b}.zip`, { type: 'application/zip' }), regs, nuevos };
  }
  async function marcar(p) {
    const ahora = new Date().toISOString();
    for (const r of p.regs) { r.enviado = ahora; r.reenviar = false; await DB.poner('registros', r); }
    for (const a of p.nuevos) { a.enviado = ahora; await DB.poner('arboles', a); }
    localStorage.setItem('inv_ultimo_envio', ahora); await cargar();
  }
  if (puedeCompartir) $('#xCompartir').onclick = async () => {
    const p = await armar(); if (!p) return;
    try {
      await navigator.share({ files: [p.archivo], title: p.archivo.name, text: `Inventario forestal · ${p.regs.length} registros, ${p.nuevos.length} árboles nuevos` });
      await marcar(p); toast('Paquete compartido y marcado como enviado.'); ir('exportar', {}, false);
    } catch (e) { toast(e.name === 'AbortError' ? 'Envío cancelado: nada se marcó como enviado.' : 'No se pudo compartir: use «Descargar paquete».'); }
  };
  $('#xBajar').onclick = async () => {
    const p = await armar(); if (!p) return;
    descargar(p.archivo.name, p.archivo);
    await marcar(p); toast(`Descargado ${p.archivo.name} (${Math.round(p.archivo.size / 1024)} KB).`, 4000); ir('exportar', {}, false);
  };
  $('#x1').onclick = () => { const r = sel(); if (!r.length) { toast('No hay registros con esa selección.'); return; } descargar(`${base()}_SEGUIMIENTO.csv`, csvSeguimiento(r)); };
  $('#x2').onclick = () => descargar(`${base()}_ARBOLES_NUEVOS.csv`, csvNuevos(selN().length ? selN() : E.nuevos));
  $('#xResp').onclick = async () => {
    toast('Preparando la copia…', 8000);
    const regs = [];
    for (const r of E.registros) regs.push(Object.assign({}, r, { fotos: await Promise.all(r.fotos.map(aDataUrl)) }));
    const copia = { tipo: 'respaldo_inventario_forestal', version: 1, app: VERSION_APP, creado: new Date().toISOString(), responsable: E.responsable,
      campana: E.campana, registros: regs, arboles: E.nuevos };
    descargar(`${base()}_COPIA_SEGURIDAD.json`, JSON.stringify(copia), 'application/json');
    localStorage.setItem('inv_ultima_copia', copia.creado); toast('Copia de seguridad descargada.');
  };
  $('#xRest').onclick = () => $('#xArch').click();
  $('#xArch').onchange = async e => {
    const f = e.target.files[0]; if (!f) return;
    let c; try { c = JSON.parse(await f.text()); } catch { toast('El archivo no es una copia válida.'); return; }
    if (c.tipo !== 'respaldo_inventario_forestal') { toast('El archivo no es una copia de esta app.'); return; }
    const yaR = new Set(E.registros.map(r => r.uid)), yaA = new Set(E.nuevos.map(a => a.id));
    const nR = c.registros.filter(r => !yaR.has(r.uid)).length, nA = c.arboles.filter(a => !yaA.has(a.id)).length;
    if (!confirm(`La copia del ${new Date(c.creado).toLocaleString('es-CO')} (${c.responsable || 'sin nombre'}) tiene ${c.registros.length} registros y ${c.arboles.length} árboles nuevos.\n` +
      `Se agregarán ${nR} registros y ${nA} árboles que no están en este celular; los que ya están no se tocan. ¿Continuar?`)) return;
    for (const r of c.registros) if (!yaR.has(r.uid)) {
      r.fotos = await Promise.all((r.fotos || []).map(u => fetch(u).then(x => x.blob()))); await DB.poner('registros', r);
    }
    for (const a of c.arboles) if (!yaA.has(a.id)) await DB.poner('arboles', a);
    await cargar(); toast(`Restaurados ${nR} registros y ${nA} árboles nuevos.`, 4000); ir('exportar', {}, false);
  };
  $('#xBorrar').onclick = async () => {
    const n = sinEnviar().length + nuevosSinEnviar().length;
    const t = prompt(`Se borrarán TODOS los registros, fotos y árboles nuevos de este celular${n ? `, incluidos ${n} que NO se han enviado` : ''}. No se puede deshacer.\nEscriba BORRAR para confirmar.`);
    if ((t || '').trim().toUpperCase() !== 'BORRAR') { toast('No se borró nada.'); return; }
    await DB.limpiar('registros'); await DB.limpiar('arboles'); await cargar(); toast('Datos borrados.'); ir('exportar', {}, false);
  };
}

/* ------------------------------------------------------------------ arranque */
async function cargar() { E.registros = await DB.todos('registros'); E.nuevos = (await DB.todos('arboles')).sort((a, b) => a.id.localeCompare(b.id)); actualizarChip(); }
(async () => {
  await DB.abrir(); await cargar();
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});   // que el celular no borre los datos por falta de espacio
  $('#chipPend').onclick = () => ir('exportar');
  iniciarGps();
  ir('mapa', {}, false);
  window.addEventListener('resize', () => { if (E.vista === 'mapa') aplicarTransform(); });
})();

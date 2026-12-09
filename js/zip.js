/* ZIP mínimo (sin compresión, método «store») para armar el paquete de entrega en el celular.
   Las fotos JPEG ya vienen comprimidas, así que no se pierde tamaño. Nombres en UTF-8. */
'use strict';
const ZIP = (() => {
  const T = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; T[n] = c >>> 0; }
  const crc32 = b => { let c = 0xFFFFFFFF; for (let i = 0; i < b.length; i++) c = T[(c ^ b[i]) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
  const fechaDos = d => ({
    t: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
    f: ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  });
  /* archivos: [{nombre, datos: string | Blob | Uint8Array}] → Blob application/zip */
  async function crear(archivos) {
    const enc = new TextEncoder(); const partes = []; const central = []; let off = 0; const { t, f } = fechaDos(new Date());
    for (const a of archivos) {
      const datos = typeof a.datos === 'string' ? enc.encode(a.datos) : a.datos instanceof Uint8Array ? a.datos : new Uint8Array(await a.datos.arrayBuffer());
      const nom = enc.encode(a.nombre); const crc = crc32(datos);
      const lh = new DataView(new ArrayBuffer(30));
      lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true); lh.setUint16(8, 0, true);
      lh.setUint16(10, t, true); lh.setUint16(12, f, true); lh.setUint32(14, crc, true); lh.setUint32(18, datos.length, true);
      lh.setUint32(22, datos.length, true); lh.setUint16(26, nom.length, true); lh.setUint16(28, 0, true);
      partes.push(lh.buffer, nom, datos);
      const ch = new DataView(new ArrayBuffer(46));
      ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(8, 0x0800, true); ch.setUint16(10, 0, true);
      ch.setUint16(12, t, true); ch.setUint16(14, f, true); ch.setUint32(16, crc, true); ch.setUint32(20, datos.length, true); ch.setUint32(24, datos.length, true);
      ch.setUint16(28, nom.length, true); ch.setUint32(42, off, true);
      central.push(ch.buffer, nom);
      off += 30 + nom.length + datos.length;
    }
    const tamC = central.reduce((s, p) => s + p.byteLength, 0);
    const fin = new DataView(new ArrayBuffer(22));
    fin.setUint32(0, 0x06054b50, true); fin.setUint16(8, archivos.length, true); fin.setUint16(10, archivos.length, true);
    fin.setUint32(12, tamC, true); fin.setUint32(16, off, true);
    return new Blob([...partes, ...central, fin.buffer], { type: 'application/zip' });
  }
  return { crear, crc32 };
})();

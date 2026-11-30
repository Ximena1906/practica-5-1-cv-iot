/**
 * Interfaz: indicadores, estado, lectura de manos, cadena gesto → solicitud → evento,
 * leyenda, consola y dibujo de los 21 puntos sobre el Canvas.
 * Todo texto que viene de la red se inserta con textContent (nunca innerHTML).
 */
import { CONFIG, GESTOS, TIPO_COMANDO } from './config.js';
import { CONEXIONES_MANO } from './hand-tracker.js';

const $ = (id) => document.getElementById(id);
const hora = () => {
  const d = new Date();
  return `${d.toLocaleTimeString('es-MX', { hour12: false })}.${String(d.getMilliseconds()).padStart(3, '0')}`;
};

// ------------------------------------------------------------------ indicadores
const TEXTOS = {
  camara: { inactivo: ['inactivo', 'Apagada'], cargando: ['espera', 'Cargando modelo'], activa: ['ok', 'Activa'], error: ['mal', 'Error'] },
  wss: { inactivo: ['inactivo', 'Sin sesión'], conectando: ['espera', 'Conectando'], en_linea: ['ok', 'En línea'], reconectando: ['espera', 'Reconectando'],
    desconectado: ['mal', 'Desconectado'], rechazado: ['mal', 'Rechazado'] },
  api: { sin_verificar: ['sin_verificar', 'Sin verificar'], comprobando: ['espera', 'Comprobando'], ok: ['ok', 'Disponible'], mal: ['mal', 'No disponible'] },
  rds: { sin_verificar: ['sin_verificar', 'Sin verificar'], comprobando: ['espera', 'Comprobando'], ok: ['ok', 'Disponible'], mal: ['mal', 'No disponible'] },
};

export function indicador(nombre, clave, extra = '') {
  const el = $(`ind-${nombre}`);
  const [estado, texto] = TEXTOS[nombre][clave] || ['inactivo', clave];
  el.dataset.estado = estado;
  el.querySelector('.ind-valor').textContent = extra ? `${texto} · ${extra}` : texto;
  el.title = extra || texto;
}

// ------------------------------------------------------------------ estado de control
const MOTIVOS = {
  DESARMADO: 'Sin envío. Inicia la cámara para trabajar en modo local.',
  LOCAL: 'Modo local: los gestos se interpretan y se muestran, pero NO se envían.',
  ARMADO: 'Envío habilitado: los gestos estables se envían a la API de AWS.',
  ENVIANDO: 'Solicitud en curso…',
  ERROR: 'Se desarmó por un fallo. Revisa la consola y vuelve a habilitar el envío.',
};
export function estadoControl(estado, motivo) {
  const el = $('estado-control');
  el.dataset.estado = estado;
  el.textContent = estado;
  $('estado-motivo').textContent = motivo ? `${MOTIVOS[estado] || ''} (${motivo})` : (MOTIVOS[estado] || '');
}

// ------------------------------------------------------------------ manos
const NOMBRE_GESTO = (lado, gesto) => GESTOS[lado]?.[gesto]?.descripcion || (gesto === 'AMBIGUO' ? 'Gesto ambiguo (no se usa)' : gesto);

export function mostrarManos(interp, estables = {}) {
  for (const lado of ['izquierda', 'derecha']) {
    const caja = $(`mano-${lado}`);
    const m = interp?.manos?.find((x) => x.lado === lado);
    caja.dataset.activa = String(Boolean(m?.comando));
    caja.querySelector('.mano-gesto').textContent = m ? `${m.gesto}${estables[lado] === m.gesto ? ' ✓' : ''}` : '—';
    caja.querySelector('.mano-comando').textContent = m ? (m.comando || 'Sin comando') : 'Sin comando';
    caja.querySelector('.mano-detalle').title = caja.querySelector('.mano-detalle').textContent = m
      ? `${NOMBRE_GESTO(lado, m.gesto)} · ${m.anguloGrados}° · pinza ${m.pinza} · puntuación heurística ${m.puntuacionHeuristica} · modelo: ${m.lateralidad.etiqueta} ${Math.round(m.lateralidad.score * 100)}%${m.lateralidad.metodo === 'posicion' ? ' (lado por posición)' : ''}`
      : 'No detectada';
  }
}

// ------------------------------------------------------------------ cadena
export function cadena(campo, texto, estado = '') {
  const el = $(`cad-${campo}`);
  el.textContent = texto;
  el.title = texto;                                      // el texto completo si se recorta a dos líneas
  if (estado) el.dataset.estado = estado; else delete el.dataset.estado;
}

// ------------------------------------------------------------------ leyenda
export function leyenda(catalogo) {
  const porNombre = new Map((catalogo || []).map((c) => [c.nombre, c]));
  const filas = [];
  for (const [lado, grupo] of Object.entries(GESTOS)) {
    for (const [gesto, info] of Object.entries(grupo)) {
      const c = info.comando ? porNombre.get(info.comando) : null;
      const tr = document.createElement('tr');
      tr.dataset.disponible = String(!info.comando || !catalogo || Boolean(c && c.activo !== false));   // sin sesión aún no se tacha nada
      const tdImg = document.createElement('td');
      tdImg.className = 'celda-img';
      const img = document.createElement('img');
      img.src = `assets/gestos/${lado}-${gesto}.svg`;
      img.alt = '';                                        // la descripción ya está en la fila
      img.loading = 'lazy';
      img.width = lado === 'ambas' ? 80 : 50;
      img.height = 50;
      tdImg.append(img);
      tr.append(tdImg);
      const celdas = [
        lado === 'ambas' ? 'Ambas' : lado === 'izquierda' ? 'Izquierda' : 'Derecha',
        info.descripcion,
        info.comando || '— (sin comando)',
        info.comando ? (c ? String(c.codigo) : catalogo ? 'inactivo' : '—') : '—',
        info.comando ? TIPO_COMANDO[info.comando] : 'neutral',
      ];
      celdas.forEach((texto, i) => {
        const td = document.createElement('td');
        if (i === 2 && info.comando) { const code = document.createElement('code'); code.textContent = texto; td.append(code); } else td.textContent = texto;
        tr.append(td);
      });
      filas.push(tr);
    }
  }
  $('leyenda-cuerpo').replaceChildren(...filas);
}

// ------------------------------------------------------------------ consola acotada
export function log(texto, tipo = '') {
  const ol = $('consola');
  const li = document.createElement('li');
  if (tipo) li.dataset.tipo = tipo;
  const t = document.createElement('time');
  t.textContent = hora();
  li.append(t, document.createTextNode(String(texto)));
  ol.append(li);
  while (ol.children.length > CONFIG.LINEAS_CONSOLA) ol.firstElementChild.remove();
  ol.scrollTop = ol.scrollHeight;
}
export const limpiarConsola = () => $('consola').replaceChildren();

// ------------------------------------------------------------------ dibujo
const COLOR = { izquierda: '#ff4fa3', derecha: '#a855f7' };

/**
 * Dibuja puntos y conexiones. El video se muestra espejado por CSS; aquí las x se
 * espejan (1 − x) para que el Canvas coincida y las etiquetas se lean al derecho.
 */
export function dibujar(lienzo, resultado, interp, { espejo = true } = {}) {
  const ctx = lienzo.getContext('2d');
  ctx.clearRect(0, 0, lienzo.width, lienzo.height);
  if (!resultado?.landmarks?.length) return;
  const W = lienzo.width;
  const H = lienzo.height;
  const escala = Math.max(1, W / 640);
  const ocupadas = [];                                   // etiquetas ya dibujadas: no se encimen
  resultado.landmarks.forEach((lm, i) => {
    const m = interp?.manos?.find((x) => x.indice === i);
    const color = COLOR[m?.lado] || '#ffffff';
    const px = (p) => (espejo ? 1 - p.x : p.x) * W;
    ctx.lineWidth = 3 * escala;
    ctx.strokeStyle = color;
    ctx.beginPath();
    for (const [a, b] of CONEXIONES_MANO) { ctx.moveTo(px(lm[a]), lm[a].y * H); ctx.lineTo(px(lm[b]), lm[b].y * H); }
    ctx.stroke();
    lm.forEach((p, k) => {
      ctx.beginPath();
      ctx.fillStyle = k === 0 || k === 9 ? '#fbbf24' : '#ffffff';
      ctx.arc(px(p), p.y * H, (k === 0 ? 6 : 4) * escala, 0, Math.PI * 2);
      ctx.fill();
    });
    // Vector de inclinación 0 → 9
    ctx.strokeStyle = '#fbbf24'; ctx.lineWidth = 2 * escala; ctx.setLineDash([6 * escala, 4 * escala]);
    ctx.beginPath(); ctx.moveTo(px(lm[0]), lm[0].y * H); ctx.lineTo(px(lm[9]), lm[9].y * H); ctx.stroke(); ctx.setLineDash([]);
    // Etiqueta
    const etiqueta = m ? `${m.lado === 'izquierda' ? 'IZQUIERDA' : 'DERECHA'} · ${m.gesto}${m.comando ? ` → ${m.comando}` : ''}` : 'mano';
    ctx.font = `800 ${14 * escala}px system-ui, sans-serif`;
    const x = px(lm[0]);
    let y = Math.min(H - 8 * escala, lm[0].y * H + 26 * escala);
    const ancho = ctx.measureText(etiqueta).width + 14 * escala;
    const x0 = Math.min(Math.max(4, x - ancho / 2), W - ancho - 4);
    const choca = (yy) => ocupadas.some((r) => x0 < r.x + r.w && r.x < x0 + ancho && Math.abs(yy - r.y) < 26 * escala);
    for (let n = 0; n < 3 && choca(y); n += 1) y = y + 28 * escala > H - 8 * escala ? y - 28 * escala : y + 28 * escala;
    ocupadas.push({ x: x0, y, w: ancho });
    ctx.fillStyle = 'rgba(14, 11, 18, .85)'; ctx.fillRect(x0, y - 18 * escala, ancho, 24 * escala);
    ctx.fillStyle = color; ctx.fillText(etiqueta, x0 + 7 * escala, y);
  });
}

export function limpiarLienzo(lienzo) {
  lienzo.getContext('2d').clearRect(0, 0, lienzo.width, lienzo.height);
}

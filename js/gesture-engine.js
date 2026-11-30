/**
 * Motor de gestos PURO (sin DOM, sin red, sin cámara).
 * Recibe los 21 puntos anatómicos de cada mano (formato de MediaPipe Hand Landmarker),
 * la lateralidad, la calibración y los umbrales, y devuelve un gesto candidato por mano.
 * Se puede reutilizar tal cual en CONTROL y probar con landmarks sintéticos.
 *
 * Puntos: 0 muñeca · 1–4 pulgar · 5–8 índice · 9–12 medio · 13–16 anular · 17–20 meñique
 * (en cada dedo: MCP, PIP, DIP, punta; en el pulgar: CMC, MCP, IP, punta).
 *
 * Geometría usada:
 *  - Inclinación: ángulo del vector muñeca(0) → MCP medio(9) en la vista del usuario
 *    (0° = dedos hacia arriba, + = hacia su derecha, ±180° = hacia abajo), menos el
 *    desplazamiento de la calibración neutral.
 *  - Estado de cada dedo: ángulo en la articulación media (MCP–PIP–punta) y si la punta
 *    está más lejos de la muñeca que la PIP.
 *  - Pinza: distancia pulgar(4)–índice(8) dividida por la longitud de palma 0–9.
 *  - x se multiplica por el aspecto del video (ancho/alto) para no deformar ángulos.
 */
import { GESTOS, UMBRALES } from './config.js';

export const DEDOS = Object.freeze({
  pulgar: [1, 2, 3, 4], indice: [5, 6, 7, 8], medio: [9, 10, 11, 12], anular: [13, 14, 15, 16], menique: [17, 18, 19, 20],
});
export const AMBIGUO = 'AMBIGUO';

// ------------------------------------------------------------------ geometría básica
const resta = (a, b) => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const norma = (v) => Math.hypot(v.x, v.y, v.z);
export const distancia = (a, b) => norma(resta(a, b));

/** Ángulo en el vértice b del trío a–b–c, en grados (180 = recto). */
export function anguloEn(a, b, c) {
  const u = resta(a, b);
  const v = resta(c, b);
  const den = norma(u) * norma(v);
  if (!den) return 0;
  const cos = Math.min(1, Math.max(-1, (u.x * v.x + u.y * v.y + u.z * v.z) / den));
  return (Math.acos(cos) * 180) / Math.PI;
}

/** Normaliza un ángulo a (-180, 180]. */
export function normalizarAngulo(a) {
  let r = ((a + 180) % 360 + 360) % 360 - 180;
  if (r === -180) r = 180;
  return r;
}

/** Ángulo de un vector en la vista del usuario: 0° arriba, + derecha, ±180° abajo. */
export function anguloVista(desde, hasta) {
  const dx = hasta.x - desde.x;
  const arriba = desde.y - hasta.y;          // en imagen y crece hacia abajo
  return (Math.atan2(dx, arriba) * 180) / Math.PI;
}

/**
 * Lleva los landmarks normalizados de MediaPipe a la «vista del usuario»:
 *  - espejo=true (cámara frontal sin espejar): x' = 1 − x, así «derecha» es la derecha del usuario.
 *  - x y z se escalan por el aspecto del video para que los ángulos no se deformen.
 */
export function aVistaUsuario(landmarks, { espejo = true, aspecto = 4 / 3 } = {}) {
  if (!Array.isArray(landmarks) || landmarks.length !== 21) throw new Error('Se esperan 21 landmarks por mano');
  return landmarks.map((p) => {
    if (![p?.x, p?.y].every(Number.isFinite)) throw new Error('Landmark inválido');
    const x = espejo ? 1 - p.x : p.x;
    return { x: x * aspecto, y: p.y, z: (Number.isFinite(p.z) ? p.z : 0) * aspecto };
  });
}

// ------------------------------------------------------------------ rasgos de la mano
/**
 * Calcula los rasgos geométricos de una mano ya en vista del usuario.
 * @returns {{palma:number, anguloBruto:number, dedos:Object<string,'extendido'|'doblado'|'incierto'>,
 *            pinza:number, pulgarAngulo:number, indiceAngulo:number}}
 */
export function rasgosMano(p, u = UMBRALES) {
  const palma = distancia(p[0], p[9]);
  const dedos = {};
  for (const [nombre, [mcp, pip, , punta]] of Object.entries(DEDOS)) {
    if (nombre === 'pulgar') continue;
    const recto = anguloEn(p[mcp], p[pip], p[punta]);
    const lejos = distancia(p[0], p[punta]) > distancia(p[0], p[pip]);
    dedos[nombre] = recto >= u.dedoRectoGrados && lejos ? 'extendido'
      : (recto <= u.dedoDobladoGrados || !lejos) ? 'doblado' : 'incierto';
  }
  // Pulgar: recto en la IP y alejado del lado de la palma (respecto al MCP del índice).
  const rectoPulgar = anguloEn(p[2], p[3], p[4]);
  const separado = palma > 0 && distancia(p[4], p[5]) / palma > 0.55;
  dedos.pulgar = rectoPulgar >= 145 && separado ? 'extendido' : (rectoPulgar < 125 || !separado ? 'doblado' : 'incierto');
  return {
    palma,
    anguloBruto: anguloVista(p[0], p[9]),
    dedos,
    pinza: palma > 0 ? distancia(p[4], p[8]) / palma : Infinity,
    pulgarAngulo: anguloVista(p[2], p[4]),
    indiceAngulo: anguloVista(p[5], p[8]),
  };
}

const CUATRO = ['indice', 'medio', 'anular', 'menique'];
const todos = (r, nombres, estado) => nombres.every((n) => r.dedos[n] === estado);

// ------------------------------------------------------------------ clasificación
/** Sectores de la mano izquierda (desplazamiento) sobre el ángulo relativo a la calibración. */
function sectoresIzquierda(u) {
  return [
    ['PALMA_ARRIBA', -u.avanzarMax, u.avanzarMax],
    ['INCLINADA_DERECHA', u.giroMin, u.giroMax],
    ['INCLINADA_IZQUIERDA', -u.giroMax, -u.giroMin],
    ['PALMA_ABAJO', u.retrocederMin, 180],
    ['PALMA_ABAJO', -180, -u.retrocederMin],
  ];
}

/** Sectores del índice de la mano izquierda (solo el índice extendido): desplazamiento lateral. */
function sectoresSenalar(u) {
  return [
    ['INDICE_DERECHA', u.senalarMin, u.senalarMax],
    ['INDICE_IZQUIERDA', -u.senalarMax, -u.senalarMin],
  ];
}

function sectorPara(angulo, previo, u, sectores = sectoresIzquierda(u)) {
  // Histéresis: el sector anterior se conserva mientras no se salga de él más el margen.
  if (previo) {
    const h = u.histeresisGrados;
    if (sectores.some(([g, min, max]) => g === previo && angulo >= min - h && angulo <= max + h)) return previo;
  }
  const dentro = sectores.find(([, min, max]) => angulo >= min && angulo <= max);
  return dentro ? dentro[0] : AMBIGUO;                  // zona muerta entre sectores
}

/**
 * Clasifica una mano. `lado`: 'izquierda' | 'derecha'. `previo`: gesto anterior de esa mano
 * (para histéresis). Devuelve { gesto, puntuacion } donde la puntuación es HEURÍSTICA
 * (proporción de dedos con estado claro), no una probabilidad del modelo.
 */
export function clasificarMano(lado, r, { previo = null, offsetGrados = 0, umbrales = UMBRALES } = {}) {
  const u = umbrales;
  const claros = Object.values(r.dedos).filter((e) => e !== 'incierto').length / 5;
  const res = (gesto) => ({ gesto, puntuacion: Math.round(claros * 100) / 100 });

  if (lado === 'izquierda') {
    if (todos(r, CUATRO, 'doblado')) return res('PUNO');
    if (todos(r, CUATRO, 'extendido')) {
      const angulo = normalizarAngulo(r.anguloBruto - offsetGrados);
      return res(sectorPara(angulo, previo, u));
    }
    if (r.dedos.indice === 'extendido' && todos(r, ['medio', 'anular', 'menique'], 'doblado')) {
      const angulo = normalizarAngulo(r.indiceAngulo - offsetGrados);
      return res(sectorPara(angulo, previo, u, sectoresSenalar(u)));
    }
    return res(AMBIGUO);
  }

  // Mano derecha: mecanismos por forma de la mano.
  if (todos(r, CUATRO, 'doblado')) {
    if (r.dedos.pulgar === 'extendido' && Math.abs(r.pulgarAngulo) <= u.pulgarArribaGrados) return res('PULGAR_ARRIBA');
    return res('PUNO');
  }
  const limitePinza = previo === 'PINZA_OK' ? u.pinzaSalir : u.pinzaEntrar;
  if (r.pinza < limitePinza && todos(r, ['medio', 'anular', 'menique'], 'extendido')) return res('PINZA_OK');
  if (todos(r, CUATRO, 'extendido')) return res('PALMA_ABIERTA');
  if (todos(r, ['indice', 'medio'], 'extendido') && todos(r, ['anular', 'menique'], 'doblado')) return res('VICTORIA');
  if (r.dedos.indice === 'extendido' && todos(r, ['medio', 'anular', 'menique'], 'doblado')) {
    const a = Math.abs(r.indiceAngulo);
    if (a <= u.indiceVerticalGrados) return res('INDICE_ARRIBA');
    if (a >= 180 - u.indiceVerticalGrados) return res('INDICE_ABAJO');
    return res(AMBIGUO);
  }
  return res(AMBIGUO);
}

/** Comando del catálogo para un gesto (o null si no mueve nada / es ambiguo). */
export function comandoDeGesto(lado, gesto) {
  return GESTOS[lado]?.[gesto]?.comando ?? null;
}

// ------------------------------------------------------------------ lateralidad
/**
 * Lado de la persona a partir de la etiqueta de MediaPipe. Según la documentación de
 * Tasks Vision, con video SIN espejar 'Left'/'Right' ya corresponden a la persona; la
 * calibración comprueba esto y, si la cámara invierte la imagen, activa `invertir`.
 */
export function ladoDeEtiqueta(etiqueta, invertir = false) {
  const izquierda = String(etiqueta).toLowerCase() === 'left';
  return (izquierda !== Boolean(invertir)) ? 'izquierda' : 'derecha';
}

// ------------------------------------------------------------------ interpretación de un fotograma
/**
 * Interpreta un resultado de detectForVideo.
 * @param {{landmarks: Array, handedness: Array}} resultado
 * @param {{calibracion?:{offsetGrados:number, invertirLateralidad:boolean}, espejo?:boolean, aspecto?:number,
 *          previos?:{izquierda?:string, derecha?:string}, umbrales?:Object}} ctx
 * @returns {{manos: Array, ambosPunos: boolean, conflictoLateralidad: boolean}}
 */
export function interpretarFotograma(resultado, ctx = {}) {
  const { calibracion = { offsetGrados: 0, invertirLateralidad: false }, espejo = true, aspecto = 4 / 3, previos = {}, umbrales = UMBRALES } = ctx;
  const lista = (resultado?.landmarks || []).slice(0, 2).map((lm, i) => {
    const cat = resultado.handedness?.[i]?.[0] || {};
    const puntos = aVistaUsuario(lm, { espejo, aspecto });
    return { puntos, etiqueta: cat.categoryName || cat.displayName || '?', scoreLateralidad: Number(cat.score) || 0,
      lado: ladoDeEtiqueta(cat.categoryName, calibracion.invertirLateralidad), metodo: 'modelo', indice: i };
  });

  // Dos manos con la misma etiqueta: se resuelve por posición (la de la izquierda en la vista del usuario es su izquierda).
  let conflictoLateralidad = false;
  if (lista.length === 2 && lista[0].lado === lista[1].lado) {
    conflictoLateralidad = true;
    const [a, b] = lista[0].puntos[0].x <= lista[1].puntos[0].x ? [lista[0], lista[1]] : [lista[1], lista[0]];
    a.lado = 'izquierda'; b.lado = 'derecha'; a.metodo = b.metodo = 'posicion';
  }

  const manos = lista.map((m) => {
    const r = rasgosMano(m.puntos, umbrales);
    const offset = m.lado === 'izquierda' ? calibracion.offsetGrados || 0 : 0;
    const { gesto, puntuacion } = clasificarMano(m.lado, r, { previo: previos[m.lado], offsetGrados: offset, umbrales });
    return {
      lado: m.lado, gesto, comando: comandoDeGesto(m.lado, gesto), puntuacionHeuristica: puntuacion,
      anguloGrados: Math.round(normalizarAngulo(r.anguloBruto - offset)), pinza: Math.round(r.pinza * 100) / 100,
      dedos: r.dedos, lateralidad: { etiqueta: m.etiqueta, score: m.scoreLateralidad, metodo: m.metodo }, indice: m.indice,
    };
  });
  const ambosPunos = manos.length === 2 && manos.every((m) => m.gesto === 'PUNO');
  return { manos, ambosPunos, conflictoLateralidad };
}

// ------------------------------------------------------------------ calibración
/**
 * Calibra con muestras de la mano IZQUIERDA abierta y con los dedos hacia arriba (una sola mano en cámara).
 * @param {Array<{landmarks:Array, etiqueta:string}>} muestras  fotogramas con exactamente una mano
 * @returns {{ok:boolean, mensaje:string, calibracion?:{offsetGrados:number, invertirLateralidad:boolean, palmaRef:number, muestras:number}}}
 */
export function calibrar(muestras, { espejo = true, aspecto = 4 / 3, umbrales = UMBRALES } = {}) {
  const validas = [];
  for (const m of muestras || []) {
    try {
      const r = rasgosMano(aVistaUsuario(m.landmarks, { espejo, aspecto }), umbrales);
      if (todos(r, CUATRO, 'extendido')) validas.push({ r, etiqueta: m.etiqueta });
    } catch { /* muestra inválida */ }
  }
  if (validas.length < 10) return { ok: false, mensaje: 'Muestra tu mano IZQUIERDA abierta, dedos hacia arriba, durante 3 s.' };
  const angulos = validas.map((v) => v.r.anguloBruto).sort((a, b) => a - b);
  const mediana = angulos[Math.floor(angulos.length / 2)];
  if (Math.abs(mediana) > 30) return { ok: false, mensaje: `La mano está muy inclinada (${Math.round(mediana)}°). Ponla vertical.` };
  const izquierdas = validas.filter((v) => String(v.etiqueta).toLowerCase() === 'left').length;
  const invertir = izquierdas < validas.length / 2;      // si el modelo la llama 'Right', la cámara está invirtiendo
  const palmas = validas.map((v) => v.r.palma).sort((a, b) => a - b);
  return {
    ok: true,
    mensaje: `Calibrado: neutral ${Math.round(mediana)}°, lateralidad ${invertir ? 'invertida por la cámara' : 'directa'}.`,
    calibracion: { offsetGrados: Math.round(mediana * 10) / 10, invertirLateralidad: invertir, palmaRef: palmas[Math.floor(palmas.length / 2)], muestras: validas.length },
  };
}

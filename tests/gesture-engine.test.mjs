/** Pruebas unitarias del motor de gestos con landmarks sintéticos: node --test tests/ */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { interpretarFotograma, calibrar, aVistaUsuario, anguloEn, normalizarAngulo, ladoDeEtiqueta, AMBIGUO } from '../js/gesture-engine.js';
import { mano, resultado, izquierda, derecha } from './manos-sinteticas.mjs';

const gestoDe = (res, lado) => interpretarFotograma(res).manos.find((m) => m.lado === lado);
const CERRADA = { indice: 'd', medio: 'd', anular: 'd', menique: 'd', pulgar: 'd' };

test('geometría básica: ángulo recto y normalización', () => {
  assert.equal(Math.round(anguloEn({ x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, { x: 0, y: 1, z: 0 })), 90);
  assert.equal(normalizarAngulo(190), -170);
  assert.equal(normalizarAngulo(-180), 180);
});

test('se rechazan landmarks incompletos o inválidos', () => {
  assert.throws(() => aVistaUsuario(new Array(20).fill({ x: 0, y: 0, z: 0 })));
  assert.throws(() => aVistaUsuario(new Array(21).fill({ x: NaN, y: 0 })));
});

const SOLO_INDICE = { medio: 'd', anular: 'd', menique: 'd', pulgar: 'd' };

test('mano izquierda: los seis desplazamientos (palma ladeada para girar, índice señalando para mover)', () => {
  const casos = [[0, {}, 'PALMA_ARRIBA', 'AVANZAR'], [180, {}, 'PALMA_ABAJO', 'RETROCEDER'], [-48, {}, 'INCLINADA_IZQUIERDA', 'GIRAR_IZQUIERDA'],
    [48, {}, 'INCLINADA_DERECHA', 'GIRAR_DERECHA'], [-90, SOLO_INDICE, 'INDICE_IZQUIERDA', 'MOVER_IZQUIERDA'], [90, SOLO_INDICE, 'INDICE_DERECHA', 'MOVER_DERECHA']];
  for (const [angulo, dedos, gesto, comando] of casos) {
    const m = gestoDe(resultado(izquierda({ angulo, dedos })), 'izquierda');
    assert.equal(m.gesto, gesto, `ángulo ${angulo}`);
    assert.equal(m.comando, comando);
  }
});

test('mano izquierda: girar y mover no se confunden aunque el ángulo sea parecido', () => {
  for (const angulo of [35, 60, 80]) {
    assert.equal(gestoDe(resultado(izquierda({ angulo })), 'izquierda').gesto, 'INCLINADA_DERECHA', `palma a ${angulo}°`);
    assert.equal(gestoDe(resultado(izquierda({ angulo: -angulo })), 'izquierda').gesto, 'INCLINADA_IZQUIERDA', `palma a -${angulo}°`);
  }
  for (const angulo of [60, 90, 120]) {
    assert.equal(gestoDe(resultado(izquierda({ angulo, dedos: SOLO_INDICE })), 'izquierda').gesto, 'INDICE_DERECHA', `índice a ${angulo}°`);
  }
  assert.equal(gestoDe(resultado(izquierda({ angulo: 110 })), 'izquierda').gesto, 'AMBIGUO', 'palma acostada ya no es un gesto');
  assert.equal(gestoDe(resultado(izquierda({ angulo: 0, dedos: SOLO_INDICE })), 'izquierda').gesto, 'AMBIGUO', 'índice hacia arriba con la izquierda no mueve');
});

test('mano izquierda en puño: sin desplazamiento', () => {
  const m = gestoDe(resultado(izquierda({ dedos: CERRADA })), 'izquierda');
  assert.equal(m.gesto, 'PUNO');
  assert.equal(m.comando, null);
});

test('mano derecha: mecanismos', () => {
  const casos = [
    [{ angulo: 0, dedos: { medio: 'd', anular: 'd', menique: 'd', pulgar: 'd' } }, 'INDICE_ARRIBA', 'SUBIR_BRAZO'],
    [{ angulo: 180, dedos: { medio: 'd', anular: 'd', menique: 'd', pulgar: 'd' } }, 'INDICE_ABAJO', 'BAJAR_BRAZO'],
    [{ dedos: { pulgar: 'pinza' } }, 'PINZA_OK', 'LUCES'],
    [{ dedos: { anular: 'd', menique: 'd', pulgar: 'd' } }, 'VICTORIA', 'BOCINA'],
    [{ angulo: 90, dedos: { ...CERRADA, pulgar: 'arriba' } }, 'PULGAR_ARRIBA', 'VELOCIDAD'],
    [{}, 'PALMA_ABIERTA', null],
    [{ dedos: CERRADA }, 'PUNO', null],
  ];
  for (const [opts, gesto, comando] of casos) {
    const m = gestoDe(resultado(derecha(opts)), 'derecha');
    assert.equal(m.gesto, gesto, JSON.stringify(opts));
    assert.equal(m.comando, comando);
  }
});

test('ambos puños se detectan como prioridad', () => {
  const r = interpretarFotograma(resultado(izquierda({ dedos: CERRADA }), derecha({ dedos: CERRADA })));
  assert.equal(r.ambosPunos, true);
});

test('zonas muertas entre sectores son ambiguas (sin comando)', () => {
  for (const angulo of [26, -26, 100, -100, 125, -125]) {
    const m = gestoDe(resultado(izquierda({ angulo })), 'izquierda');
    assert.equal(m.gesto, AMBIGUO, `ángulo ${angulo}`);
    assert.equal(m.comando, null);
  }
});

test('histéresis: el sector se conserva cerca del borde', () => {
  const r = resultado(izquierda({ angulo: 27 }));
  assert.equal(interpretarFotograma(r).manos[0].gesto, AMBIGUO);
  assert.equal(interpretarFotograma(r, { previos: { izquierda: 'PALMA_ARRIBA' } }).manos[0].gesto, 'PALMA_ARRIBA');
  const lejos = resultado(izquierda({ angulo: 33 }));
  assert.equal(interpretarFotograma(lejos, { previos: { izquierda: 'PALMA_ARRIBA' } }).manos[0].gesto, 'INCLINADA_DERECHA');
});

test('forma ambigua (dos dedos a medias) no produce comando', () => {
  const m = gestoDe(resultado(izquierda({ dedos: { indice: 'e', medio: 'e', anular: 'd', menique: 'd' } })), 'izquierda');
  assert.equal(m.gesto, AMBIGUO);
});

test('la calibración compensa una mano neutral algo inclinada', () => {
  const r = resultado(izquierda({ angulo: 20 }));
  assert.equal(interpretarFotograma(r).manos[0].gesto, 'PALMA_ARRIBA');
  const cal = { offsetGrados: 20, invertirLateralidad: false };
  assert.equal(interpretarFotograma(resultado(izquierda({ angulo: 68 })), { calibracion: cal }).manos[0].gesto, 'INCLINADA_DERECHA');
});

test('calibrar: neutral, lateralidad directa e invertida y rechazo', () => {
  const muestras = Array.from({ length: 15 }, (_, i) => ({ landmarks: mano({ angulo: 8 + (i % 3) }), etiqueta: 'Left' }));
  const ok = calibrar(muestras);
  assert.equal(ok.ok, true);
  assert.ok(Math.abs(ok.calibracion.offsetGrados - 9) <= 1);
  assert.equal(ok.calibracion.invertirLateralidad, false);
  const invertida = calibrar(muestras.map((m) => ({ ...m, etiqueta: 'Right' })));
  assert.equal(invertida.calibracion.invertirLateralidad, true);
  assert.equal(calibrar(muestras.slice(0, 4)).ok, false);
  assert.equal(calibrar(Array.from({ length: 15 }, () => ({ landmarks: mano({ angulo: 60 }), etiqueta: 'Left' }))).ok, false);
});

test('lateralidad: etiqueta del modelo, inversión y conflicto resuelto por posición', () => {
  assert.equal(ladoDeEtiqueta('Left'), 'izquierda');
  assert.equal(ladoDeEtiqueta('Left', true), 'derecha');
  // Cámara que invierte: el modelo dice 'Right' para la izquierda; con la calibración se corrige.
  const r = resultado(izquierda({ etiqueta: 'Right' }));
  assert.equal(interpretarFotograma(r).manos[0].lado, 'derecha');
  assert.equal(interpretarFotograma(r, { calibracion: { offsetGrados: 0, invertirLateralidad: true } }).manos[0].lado, 'izquierda');
  const mismo = interpretarFotograma(resultado(izquierda({ etiqueta: 'Left' }), derecha({ etiqueta: 'Left' })));
  assert.equal(mismo.conflictoLateralidad, true);
  assert.deepEqual(mismo.manos.map((m) => m.lado).sort(), ['derecha', 'izquierda']);
  assert.ok(mismo.manos.every((m) => m.lateralidad.metodo === 'posicion'));
});

test('el aspecto del video no cambia el gesto', () => {
  for (const aspecto of [4 / 3, 16 / 9, 3 / 4]) {
    const m = interpretarFotograma(resultado({ puntos: mano({ angulo: 48, aspecto }), etiqueta: 'Left' }), { aspecto }).manos[0];
    assert.equal(m.gesto, 'INCLINADA_DERECHA', `aspecto ${aspecto}`);
  }
});

test('mano más cerca o más lejos de la cámara (escala) da el mismo gesto', () => {
  for (const palma of [0.08, 0.2, 0.35]) {
    assert.equal(gestoDe(resultado(izquierda({ angulo: -90, palma, dedos: SOLO_INDICE })), 'izquierda').gesto, 'INDICE_IZQUIERDA');
    assert.equal(gestoDe(resultado(derecha({ dedos: { pulgar: 'pinza' }, palma })), 'derecha').gesto, 'PINZA_OK');
  }
});

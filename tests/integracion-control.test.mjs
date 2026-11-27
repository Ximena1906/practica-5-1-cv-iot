/**
 * Prueba local de la integración futura con CONTROL (punto 9.5).
 * CONTROL no se modifica: aquí se simula su joystick y su cliente REST con un adaptador falso
 * y se comprueba la selección EXCLUSIVA de fuente con DETENER al cambiar (docs/INTEGRACION_CONTROL.md).
 *   node --test tests/*.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { crearControlador, ESTADOS } from '../js/command-controller.js';
import { interpretarFotograma } from '../js/gesture-engine.js';
import { resultado, izquierda, derecha } from './manos-sinteticas.mjs';

const CATALOGO = [['AVANZAR', 1], ['GIRAR_DERECHA', 4], ['DETENER', 9], ['LUCES', 10]].map(([nombre, codigo]) => ({ nombre, codigo, activo: true }));
const vaciar = () => new Promise((r) => setImmediate(r));

/** Mismo selector que propone la guía: una sola fuente activa; DETENER al cambiar; CV siempre vuelve a LOCAL. */
function crearSelectorFuente({ rest, cv }) {
  let fuente = 'JOYSTICK';
  return {
    get fuente() { return fuente; },
    async cambiar(nueva) {
      if (nueva === fuente) return;
      if (fuente === 'CV') cv.desarmar('cambio de fuente a JOYSTICK');
      await rest.enviar({ comando: 'DETENER', codigo: 9, duracion_ms: 100, origen: 'SELECTOR' });
      fuente = nueva;
      if (nueva === 'CV') cv.iniciar({ modo: ESTADOS.LOCAL });   // el armado sigue siendo manual
    },
    /** El joystick de CONTROL solo envía si es la fuente activa. */
    async joystick(comando, codigo) {
      if (fuente !== 'JOYSTICK') return false;
      await rest.enviar({ comando, codigo, duracion_ms: 1000, origen: 'WEB' });
      return true;
    },
  };
}

function escenario() {
  const llamadas = [];
  const rest = { enviar: async (s) => { llamadas.push(s); return { ok: true, status: 200, datos: { estado: 'aceptado' } }; } };
  const cv = crearControlador({ adaptador: rest });
  cv.configurarCatalogo(CATALOGO);
  const selector = crearSelectorFuente({ rest, cv });
  const fotograma = (manos) => interpretarFotograma(resultado(...manos));
  return { llamadas, cv, selector, fotograma };
}

test('integración: con JOYSTICK activo los gestos no envían nada', async () => {
  const { llamadas, cv, selector, fotograma } = escenario();
  assert.equal(await selector.joystick('AVANZAR', 1), true);
  for (let t = 0; t <= 600; t += 33) cv.actualizar(fotograma([izquierda({ angulo: 0 }), derecha()]), t);
  await vaciar();
  assert.deepEqual(llamadas.map((l) => l.origen), ['WEB']);
  assert.equal(cv.estado, ESTADOS.DESARMADO);
});

test('integración: cambiar a CV envía DETENER y deja CV en LOCAL hasta armarlo a mano', async () => {
  const { llamadas, cv, selector, fotograma } = escenario();
  await selector.cambiar('CV');
  assert.equal(llamadas.at(-1).comando, 'DETENER');
  assert.equal(cv.estado, ESTADOS.LOCAL);
  for (let t = 0; t <= 600; t += 33) cv.actualizar(fotograma([izquierda({ angulo: 0 }), derecha()]), t);
  await vaciar();
  assert.equal(llamadas.length, 1, 'en LOCAL no se envía');
  assert.equal(await selector.joystick('AVANZAR', 1), false, 'el joystick queda bloqueado');
  cv.iniciar({ modo: ESTADOS.ARMADO });
  for (let t = 700; t <= 1300; t += 33) cv.actualizar(fotograma([izquierda({ angulo: 0 }), derecha()]), t);
  await vaciar();
  assert.equal(llamadas.at(-1).comando, 'AVANZAR');
  assert.equal(llamadas.at(-1).codigo, 1);
});

test('integración: volver a JOYSTICK detiene el movimiento de CV y lo desarma', async () => {
  const { llamadas, cv, selector, fotograma } = escenario();
  await selector.cambiar('CV');
  cv.iniciar({ modo: ESTADOS.ARMADO });
  for (let t = 0; t <= 600; t += 33) cv.actualizar(fotograma([izquierda({ angulo: 0 }), derecha()]), t);
  await vaciar();
  const antes = llamadas.length;
  await selector.cambiar('JOYSTICK');
  await vaciar();
  const nuevas = llamadas.slice(antes).map((l) => l.comando);
  assert.ok(nuevas.includes('DETENER'));
  assert.ok(!nuevas.includes('AVANZAR'));
  assert.equal(cv.estado, ESTADOS.DESARMADO);
  for (let t = 700; t <= 2000; t += 33) cv.actualizar(fotograma([izquierda({ angulo: 0 }), derecha()]), t);
  await vaciar();
  assert.ok(!llamadas.slice(antes).some((l) => l.comando === 'AVANZAR'), 'CV ya no envía');
  assert.equal(await selector.joystick('GIRAR_DERECHA', 4), true);
});

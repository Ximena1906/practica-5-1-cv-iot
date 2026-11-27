/** Pruebas del controlador (filtro, arbitraje, seguridad) con reloj simulado: node --test tests/ */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { crearControlador, ESTADOS } from '../js/command-controller.js';
import { GESTOS } from '../js/config.js';

const CATALOGO = [['AVANZAR', 1], ['RETROCEDER', 2], ['GIRAR_IZQUIERDA', 3], ['GIRAR_DERECHA', 4], ['SUBIR_BRAZO', 5], ['BAJAR_BRAZO', 6],
  ['MOVER_IZQUIERDA', 7], ['MOVER_DERECHA', 8], ['DETENER', 9], ['LUCES', 10], ['BOCINA', 11], ['VELOCIDAD', 12]]
  .map(([nombre, codigo]) => ({ nombre, codigo, activo: true }));
const vaciar = () => new Promise((r) => setImmediate(r));

/** Adaptador falso: registra solicitudes; respuesta inmediata o controlada. */
function adaptadorFalso({ responder = () => ({ ok: true, status: 200, datos: { estado: 'aceptado' } }), manual = false } = {}) {
  const llamadas = [];
  const esperando = [];
  return {
    llamadas, esperando,
    enviar(sol) {
      llamadas.push(sol);
      if (manual) return new Promise((res) => esperando.push(() => res(responder(sol))));
      return Promise.resolve(responder(sol));
    },
  };
}

const frame = ({ izq, der } = {}) => {
  const manos = [];
  if (izq) manos.push({ lado: 'izquierda', gesto: izq, comando: GESTOS.izquierda[izq]?.comando ?? null });
  if (der) manos.push({ lado: 'derecha', gesto: der, comando: GESTOS.derecha[der]?.comando ?? null });
  return { manos, ambosPunos: izq === 'PUNO' && der === 'PUNO' };
};

/** Reproduce gestos fotograma a fotograma (30 fps) entre [t0, t1). */
async function correr(c, t0, t1, gestos, paso = 33) {
  for (let t = t0; t < t1; t += paso) { c.actualizar(frame(gestos), t); await vaciar(); }
  return t1;
}

function nuevo(opciones = {}) {
  const eventos = [];
  const adaptador = adaptadorFalso(opciones);
  const c = crearControlador({ adaptador, alEvento: (e) => eventos.push(e) });
  c.configurarCatalogo(opciones.catalogo || CATALOGO);
  return { c, adaptador, eventos, acciones: () => eventos.filter((e) => e.tipo === 'accion') };
}

test('inicia DESARMADO e ignora gestos', async () => {
  const { c, acciones } = nuevo();
  assert.equal(c.estado, ESTADOS.DESARMADO);
  await correr(c, 0, 1000, { izq: 'PALMA_ARRIBA' });
  assert.equal(acciones().length, 0);
});

test('modo LOCAL: interpreta pero no envía', async () => {
  const { c, adaptador, acciones } = nuevo();
  c.iniciar({ modo: ESTADOS.LOCAL });
  await correr(c, 0, 600, { izq: 'PALMA_ARRIBA' });
  assert.equal(adaptador.llamadas.length, 0);
  assert.equal(acciones()[0].comando, 'AVANZAR');
  assert.equal(acciones()[0].simulado, true);
});

test('filtro de 250 ms: un gesto breve no se envía', async () => {
  const { c, adaptador } = nuevo();
  c.iniciar({ modo: ESTADOS.ARMADO });
  let t = await correr(c, 0, 150, { izq: 'PALMA_ARRIBA' });
  t = await correr(c, t, 600, { izq: 'PUNO' });
  assert.equal(adaptador.llamadas.length, 0);
});

test('envío por transición estable y renovación sin ráfagas (≈1 por segundo)', async () => {
  const { c, adaptador } = nuevo();
  c.iniciar({ modo: ESTADOS.ARMADO });
  await correr(c, 0, 3300, { izq: 'PALMA_ARRIBA' });   // ~100 fotogramas
  const avanzar = adaptador.llamadas.filter((l) => l.comando === 'AVANZAR');
  assert.ok(avanzar.length >= 3 && avanzar.length <= 4, `envíos: ${avanzar.length}`);
  assert.ok(avanzar.every((l) => l.codigo === 1 && l.duracion_ms === 1500));
});

test('pérdida de la mano: DETENER a los ~200 ms y sin reanudar', async () => {
  const { c, adaptador } = nuevo();
  c.iniciar({ modo: ESTADOS.ARMADO });
  let t = await correr(c, 0, 600, { izq: 'PALMA_ARRIBA' });
  const antes = adaptador.llamadas.length;
  t = await correr(c, t, t + 180, {});
  assert.equal(adaptador.llamadas.length, antes, 'aún dentro del margen de 200 ms');
  t = await correr(c, t, t + 600, {});
  const nuevas = adaptador.llamadas.slice(antes).map((l) => l.comando);
  assert.deepEqual(nuevas, ['DETENER']);
  assert.equal(c.activo, null);
});

test('gesto ambiguo breve se tolera; ambiguo sostenido detiene', async () => {
  const { c, adaptador } = nuevo();
  c.iniciar({ modo: ESTADOS.ARMADO });
  let t = await correr(c, 0, 600, { izq: 'PALMA_ARRIBA' });
  t = await correr(c, t, t + 120, { izq: 'AMBIGUO' });
  t = await correr(c, t, t + 300, { izq: 'PALMA_ARRIBA' });
  assert.ok(!adaptador.llamadas.some((l) => l.comando === 'DETENER'));
  t = await correr(c, t, t + 400, { izq: 'AMBIGUO' });
  assert.equal(adaptador.llamadas.at(-1).comando, 'DETENER');
});

test('ambos puños: DETENER inmediato y una sola vez', async () => {
  const { c, adaptador } = nuevo();
  c.iniciar({ modo: ESTADOS.ARMADO });
  let t = await correr(c, 0, 600, { izq: 'PALMA_ARRIBA' });
  c.actualizar(frame({ izq: 'PUNO', der: 'PUNO' }), t); await vaciar();
  assert.equal(adaptador.llamadas.at(-1).comando, 'DETENER', 'en el mismo fotograma');
  t = await correr(c, t + 33, t + 1500, { izq: 'PUNO', der: 'PUNO' });
  assert.equal(adaptador.llamadas.filter((l) => l.comando === 'DETENER').length, 1);
});

test('conflicto entre manos: DETENER y ningún movimiento mientras dure', async () => {
  const { c, adaptador, eventos } = nuevo();
  c.iniciar({ modo: ESTADOS.ARMADO });
  let t = await correr(c, 0, 600, { izq: 'PALMA_ARRIBA' });
  t = await correr(c, t, t + 1500, { izq: 'PALMA_ARRIBA', der: 'INDICE_ARRIBA' });
  const despues = adaptador.llamadas.map((l) => l.comando);
  assert.equal(despues.at(-1), 'DETENER');
  assert.ok(!despues.includes('SUBIR_BRAZO'));
  assert.ok(eventos.some((e) => e.tipo === 'aviso' && /Conflicto/.test(e.mensaje)));
  assert.equal(c.conflicto, true);
});

test('cambio de dirección: DETENER y luego el nuevo movimiento', async () => {
  const { c, adaptador } = nuevo();
  c.iniciar({ modo: ESTADOS.ARMADO });
  let t = await correr(c, 0, 600, { izq: 'PALMA_ARRIBA' });
  t = await correr(c, t, t + 600, { izq: 'INCLINADA_DERECHA' });
  const seq = adaptador.llamadas.map((l) => l.comando);
  const i = seq.lastIndexOf('DETENER');
  assert.ok(i > 0 && seq[i + 1] === 'GIRAR_DERECHA', seq.join(','));
});

test('pulso por flanco: uno por gesto, no por fotograma', async () => {
  const { c, adaptador } = nuevo();
  c.iniciar({ modo: ESTADOS.ARMADO });
  let t = await correr(c, 0, 2000, { der: 'PINZA_OK' });
  assert.equal(adaptador.llamadas.filter((l) => l.comando === 'LUCES').length, 1);
  t = await correr(c, t, t + 600, { der: 'PALMA_ABIERTA' });
  t = await correr(c, t, t + 600, { der: 'PINZA_OK' });
  assert.equal(adaptador.llamadas.filter((l) => l.comando === 'LUCES').length, 2);
});

test('error HTTP: desarma (ERROR), intenta DETENER y exige rearme', async () => {
  const { c, adaptador, eventos } = nuevo({ responder: (s) => (s.comando === 'DETENER' ? { ok: true, status: 200 } : { ok: false, status: 500, error: 'Error interno' }) });
  c.iniciar({ modo: ESTADOS.ARMADO });
  await correr(c, 0, 2500, { izq: 'PALMA_ARRIBA' });
  assert.equal(c.estado, ESTADOS.ERROR);
  assert.deepEqual(adaptador.llamadas.map((l) => l.comando), ['AVANZAR', 'DETENER']);
  assert.ok(eventos.some((e) => e.tipo === 'error'));
  c.iniciar({ modo: ESTADOS.ARMADO });
  assert.equal(c.estado, ESTADOS.ARMADO);
});

test('sin red: desarma y NO promete un DETENER remoto', async () => {
  const { c, adaptador } = nuevo({ responder: () => ({ ok: false, status: 0, error: 'sin red' }) });
  c.iniciar({ modo: ESTADOS.ARMADO });
  await correr(c, 0, 1500, { izq: 'PALMA_ARRIBA' });
  assert.equal(c.estado, ESTADOS.ERROR);
  assert.deepEqual(adaptador.llamadas.map((l) => l.comando), ['AVANZAR']);
});

test('tras DETENER se ignoran respuestas tardías y no se reanuda', async () => {
  const { c, adaptador, eventos } = nuevo({ manual: true });
  c.iniciar({ modo: ESTADOS.ARMADO });
  let t = await correr(c, 0, 400, { izq: 'PALMA_ARRIBA' });
  assert.equal(adaptador.llamadas.length, 1);
  c.detener('botón DETENER');
  await vaciar();
  adaptador.esperando.forEach((f) => f());                  // llega la respuesta de AVANZAR (tardía) y la de DETENER
  await vaciar(); await vaciar();
  const tardia = eventos.find((e) => e.tipo === 'respuesta' && e.comando === 'AVANZAR');
  assert.equal(tardia.tardia, true);
  assert.equal(c.activo, null);
  assert.equal(c.estado, ESTADOS.ARMADO);
});

test('sin duplicados en vuelo: una solicitud lenta no se repite', async () => {
  const { c, adaptador } = nuevo({ manual: true });
  c.iniciar({ modo: ESTADOS.ARMADO });
  await correr(c, 0, 3000, { izq: 'PALMA_ARRIBA' });
  assert.equal(adaptador.llamadas.length, 1, 'mientras la primera no responde no se reenvía');
  assert.equal(c.estado, ESTADOS.ENVIANDO);
});

test('comando fuera del catálogo habilitado: no se envía', async () => {
  const { c, adaptador, eventos } = nuevo({ catalogo: CATALOGO.filter((x) => x.nombre !== 'VELOCIDAD') });
  c.iniciar({ modo: ESTADOS.ARMADO });
  await correr(c, 0, 800, { der: 'PULGAR_ARRIBA' });
  assert.equal(adaptador.llamadas.length, 0);
  assert.ok(eventos.some((e) => e.tipo === 'aviso' && /VELOCIDAD/.test(e.mensaje)));
});

test('WSS caído sin red: desarma en ERROR sin enviar', () => {
  const { c, adaptador } = nuevo();
  c.iniciar({ modo: ESTADOS.ARMADO });
  c.detener('WSS desconectado', { desarmar: true, enviar: false, error: true });
  assert.equal(c.estado, ESTADOS.ERROR);
  assert.equal(adaptador.llamadas.length, 0);
});

test('no se puede armar sin DETENER en el catálogo', () => {
  const { c } = nuevo({ catalogo: CATALOGO.filter((x) => x.nombre !== 'DETENER') });
  assert.throws(() => c.iniciar({ modo: ESTADOS.ARMADO }), /DETENER/);
});

/**
 * Controlador de comandos: filtro temporal, arbitraje y estados de seguridad.
 * SIN DOM y SIN red: el envío lo hace un ADAPTADOR inyectado (aquí, api-client.js;
 * en CONTROL, su propio cliente REST). Expone iniciar, detener y actualizar.
 *
 * Estados: DESARMADO → (iniciar LOCAL) LOCAL → (armar) ARMADO ⇄ ENVIANDO → ERROR.
 *  - LOCAL: interpreta y muestra las órdenes, pero NO envía nada.
 *  - ARMADO: envía órdenes a la API; ENVIANDO mientras hay una solicitud en curso.
 *  - ERROR: un fallo HTTP/red/WSS desarmó el envío; se exige rearme manual.
 *
 * Reglas:
 *  - Un gesto se usa solo si se mantiene `estableMs` (250 ms).
 *  - Mano perdida o gesto ambiguo durante `perdidaMs` (200 ms) con un movimiento activo → DETENER.
 *  - Ambos puños → DETENER inmediato (sin esperar el filtro).
 *  - Un solo movimiento activo; si ambas manos piden movimientos distintos → conflicto → DETENER.
 *  - Envío por TRANSICIÓN estable; mientras sigue igual se renueva cada `renovarCadaMs`
 *    con una duración corta (nunca por fotograma). Sin duplicados en vuelo.
 *  - Tras DETENER se ignoran respuestas tardías y no se reanuda solo.
 */
import { UMBRALES, TIPO_COMANDO } from './config.js';
import { AMBIGUO } from './gesture-engine.js';

export const ESTADOS = Object.freeze({ DESARMADO: 'DESARMADO', LOCAL: 'LOCAL', ARMADO: 'ARMADO', ENVIANDO: 'ENVIANDO', ERROR: 'ERROR' });
const AUSENTE = 'AUSENTE';
const LADOS = ['izquierda', 'derecha'];

export function crearControlador({ umbrales = UMBRALES, adaptador = null, alEvento = () => {} } = {}) {
  let estado = ESTADOS.DESARMADO;
  let catalogo = new Map();          // nombre → { codigo, activo }
  let activo = null;                 // comando de movimiento vigente
  let ultimaRenovacion = -Infinity;
  let conflicto = false;
  let epoca = 0;                     // cambia en cada DETENER: invalida respuestas tardías
  let enVuelo = null;                // { comando, epoca }
  let pendiente = null;              // última orden de movimiento esperando turno (reemplaza a la anterior)
  let ambosPunosPrevio = false;
  const manos = Object.fromEntries(LADOS.map((l) => [l, { candidato: AUSENTE, desde: 0, estable: AUSENTE, comandoEstable: null }]));
  const ultimoPulso = new Map();

  const emitir = (ev) => { try { alEvento(ev); } catch { /* la UI nunca rompe el control */ } };
  const cambiarEstado = (nuevo, motivo) => {
    if (estado === nuevo) return;
    const anterior = estado;
    estado = nuevo;
    emitir({ tipo: 'estado', estado, anterior, motivo });
  };
  const armado = () => estado === ESTADOS.ARMADO || estado === ESTADOS.ENVIANDO;
  const disponible = (nombre) => {
    const c = catalogo.get(nombre);
    return c && c.activo !== false && Number.isInteger(c.codigo) ? c : null;
  };

  // ---------------------------------------------------------------- envío
  async function enviar(orden) {
    const c = disponible(orden.comando);
    const sinCatalogo = catalogo.size === 0;             // sin sesión todavía: el modo local simula igual
    if (!c && !(sinCatalogo && !armado())) { emitir({ tipo: 'aviso', mensaje: `${orden.comando} no está en el catálogo habilitado; no se envía.` }); return; }
    const solicitud = { comando: orden.comando, codigo: c ? c.codigo : null, duracion_ms: orden.duracion_ms };
    if (!armado() || !adaptador) {                       // modo LOCAL: solo se muestra
      emitir({ ...orden, ...solicitud, tipo: 'accion', tipo_orden: orden.tipo, simulado: true });
      return;
    }
    if (orden.tipo !== 'DETENER' && enVuelo) {           // un movimiento en vuelo: se guarda solo el último
      if (enVuelo.comando !== orden.comando || orden.tipo === 'PULSO') pendiente = orden;
      return;
    }
    const miEpoca = epoca;
    enVuelo = { comando: orden.comando, epoca: miEpoca };
    cambiarEstado(ESTADOS.ENVIANDO);
    emitir({ ...orden, ...solicitud, tipo: 'accion', tipo_orden: orden.tipo, simulado: false });
    let r;
    try {
      r = await adaptador.enviar(solicitud);
    } catch (e) {
      r = { ok: false, status: 0, error: e?.message || 'Error de red' };
    }
    if (enVuelo && enVuelo.epoca === miEpoca && enVuelo.comando === orden.comando) enVuelo = null;
    const tardia = miEpoca !== epoca && orden.tipo !== 'DETENER';
    emitir({ tipo: 'respuesta', comando: orden.comando, ok: r.ok, status: r.status, datos: r.datos, error: r.error, tardia });
    if (tardia) return;                                   // llegó después de un DETENER: se ignora
    if (!r.ok) {
      if (orden.tipo === 'DETENER') { fallo(`DETENER no fue aceptado (${r.status || 'sin red'})`, false); return; }
      fallo(`${orden.comando} rechazado (${r.status || 'sin red'}): ${r.error || ''}`.trim(), r.status > 0);
      return;
    }
    if (armado()) cambiarEstado(ESTADOS.ARMADO);
    if (pendiente && armado()) { const p = pendiente; pendiente = null; enviar(p); }
  }

  /** Fallo: se desarma, se invalidan pendientes y, si la API respondió, se intenta DETENER. */
  function fallo(motivo, apiAccesible) {
    epoca += 1;
    pendiente = null;
    enVuelo = null;
    activo = null;
    cambiarEstado(ESTADOS.ERROR, motivo);
    emitir({ tipo: 'error', mensaje: motivo });
    if (apiAccesible) detenerDirecto('seguridad tras error');
  }

  /** DETENER fuera del flujo normal (tras un error): se intenta una vez, sin reintentos ni reanudación. */
  function detenerDirecto(motivo) {
    const c = disponible('DETENER');
    if (!c || !adaptador) return;
    emitir({ tipo: 'accion', tipo_orden: 'DETENER', comando: 'DETENER', codigo: c.codigo, duracion_ms: 500, motivo, simulado: false });
    Promise.resolve()
      .then(() => adaptador.enviar({ comando: 'DETENER', codigo: c.codigo, duracion_ms: 500 }))
      .then((r) => emitir({ tipo: 'respuesta', comando: 'DETENER', ok: r?.ok, status: r?.status, datos: r?.datos, error: r?.error, tardia: false }))
      .catch(() => emitir({ tipo: 'respuesta', comando: 'DETENER', ok: false, status: 0, error: 'sin red', tardia: false }));
  }

  function ordenDetener(motivo) {
    epoca += 1;                                           // las respuestas anteriores ya no cuentan
    pendiente = null;
    activo = null;
    ultimaRenovacion = -Infinity;
    enviar({ tipo: 'DETENER', comando: 'DETENER', duracion_ms: 500, motivo });
  }

  // ---------------------------------------------------------------- API pública
  return {
    get estado() { return estado; },
    get activo() { return activo; },
    get conflicto() { return conflicto; },
    estables: () => Object.fromEntries(LADOS.map((l) => [l, manos[l].estable])),

    configurarCatalogo(lista) {
      catalogo = new Map((lista || []).filter((c) => c && typeof c.nombre === 'string').map((c) => [c.nombre, { codigo: Number(c.codigo), activo: c.activo !== false }]));
    },
    tieneComando: (nombre) => Boolean(disponible(nombre)),

    /** Inicia en LOCAL (simulación) o ARMADO (envío real). El rearme es siempre explícito. */
    iniciar({ modo = ESTADOS.LOCAL } = {}) {
      if (modo === ESTADOS.ARMADO && !adaptador) throw new Error('No hay adaptador de envío');
      if (modo === ESTADOS.ARMADO && !disponible('DETENER')) throw new Error('El catálogo no tiene DETENER');
      epoca += 1;
      activo = null; pendiente = null; enVuelo = null; conflicto = false;
      for (const l of LADOS) Object.assign(manos[l], { candidato: AUSENTE, desde: 0, estable: AUSENTE, comandoEstable: null });
      cambiarEstado(modo === ESTADOS.ARMADO ? ESTADOS.ARMADO : ESTADOS.LOCAL, 'inicio manual');
    },

    /**
     * DETENER prioritario (botón, ambos puños, cámara cerrada, página oculta, WSS caído).
     * @param {string} motivo
     * @param {{desarmar?: boolean, enviar?: boolean, error?: boolean}} opciones
     *   enviar=false si no hay canal (sin red: no se promete un STOP remoto);
     *   error=true deja el estado en ERROR (WSS/HTTP); si no, en DESARMADO.
     */
    detener(motivo = 'DETENER manual', { desarmar = false, enviar: mandar = true, error = false } = {}) {
      if (mandar) ordenDetener(motivo);
      else { epoca += 1; pendiente = null; activo = null; enVuelo = null; emitir({ tipo: 'aviso', mensaje: `${motivo}: sin canal para enviar DETENER` }); }
      if (desarmar && estado !== ESTADOS.DESARMADO) {
        cambiarEstado(error && armado() ? ESTADOS.ERROR : ESTADOS.DESARMADO, motivo);
        if (error) emitir({ tipo: 'error', mensaje: motivo });
      }
    },

    /** Desarma sin error (el usuario apaga el envío o cierra todo). */
    desarmar(motivo = 'desarmado por el usuario') {
      if (activo) ordenDetener(motivo);
      epoca += 1; pendiente = null;
      cambiarEstado(ESTADOS.DESARMADO, motivo);
    },

    /**
     * Procesa un fotograma ya interpretado por el motor de gestos.
     * @param {{manos: Array<{lado, gesto, comando}>, ambosPunos: boolean}} interp
     * @param {number} t  tiempo monotónico en ms (performance.now())
     */
    actualizar(interp, t) {
      if (estado === ESTADOS.DESARMADO || estado === ESTADOS.ERROR) return;
      const vistos = new Map((interp?.manos || []).map((m) => [m.lado, m]));

      // 1) Ambos puños: prioridad inmediata (una sola orden al entrar al gesto, no por fotograma).
      if (interp?.ambosPunos) {
        if (!ambosPunosPrevio) ordenDetener('ambos puños');
        ambosPunosPrevio = true;
        for (const l of LADOS) Object.assign(manos[l], { candidato: 'PUNO', desde: t, estable: 'PUNO', comandoEstable: null });
        conflicto = false;
        return;
      }
      ambosPunosPrevio = false;

      // 2) Filtro temporal por mano.
      const transiciones = {};
      for (const l of LADOS) {
        const h = manos[l];
        const m = vistos.get(l);
        const g = m ? m.gesto : AUSENTE;
        if (g !== h.candidato) { h.candidato = g; h.desde = t; }
        const espera = (g === AUSENTE || g === AMBIGUO) ? umbrales.perdidaMs : umbrales.estableMs;
        if (h.estable !== h.candidato && t - h.desde >= espera) {
          transiciones[l] = { de: h.estable, a: h.candidato };
          h.estable = h.candidato;
          h.comandoEstable = m && h.estable === g ? m.comando : null;
        }
      }

      // 3) Pulsos (mecanismos de un toque) por flanco de entrada al gesto estable.
      for (const l of LADOS) {
        const cmd = manos[l].comandoEstable;
        if (transiciones[l] && cmd && TIPO_COMANDO[cmd] === 'pulso') {
          const ultimo = ultimoPulso.get(cmd) ?? -Infinity;
          if (t - ultimo >= umbrales.pulsoEsperaMs) {
            ultimoPulso.set(cmd, t);
            enviar({ tipo: 'PULSO', comando: cmd, duracion_ms: 500, motivo: `gesto ${manos[l].estable}` });
          }
        }
      }

      // 4) Movimiento deseado (uno solo).
      const sostenido = (l) => {
        const c = manos[l].comandoEstable;
        return c && TIPO_COMANDO[c] === 'sostenido' ? c : null;
      };
      const izq = sostenido('izquierda');
      const der = sostenido('derecha');
      const nuevoConflicto = Boolean(izq && der && izq !== der);
      if (nuevoConflicto && !conflicto) emitir({ tipo: 'aviso', mensaje: `Conflicto: ${izq} y ${der} a la vez → DETENER` });
      conflicto = nuevoConflicto;
      const deseado = conflicto ? null : (izq || der);

      // ¿El movimiento activo sigue sostenido por un gesto estable y visible?
      if (activo) {
        const duena = LADOS.find((l) => manos[l].comandoEstable === activo);
        const perdido = !duena;
        if (perdido || conflicto) {
          ordenDetener(conflicto ? 'conflicto entre manos' : deseado ? 'cambio de gesto' : 'gesto perdido, ambiguo o neutral');
          return;
        }
      }
      if (deseado && deseado !== activo) {
        activo = deseado;
        ultimaRenovacion = t;
        enviar({ tipo: 'MOVER', comando: deseado, duracion_ms: umbrales.duracionMovimientoMs, motivo: 'gesto estable' });
      } else if (deseado && deseado === activo) {
        const duena = LADOS.find((l) => manos[l].comandoEstable === activo);
        const firme = duena && manos[duena].candidato === manos[duena].estable;
        if (firme && t - ultimaRenovacion >= umbrales.renovarCadaMs) {
          ultimaRenovacion = t;
          enviar({ tipo: 'MOVER', comando: deseado, duracion_ms: umbrales.duracionMovimientoMs, motivo: 'renovación' });
        }
      }
    },
  };
}

/**
 * Orquestación del laboratorio CV: une cámara, detector, motor de gestos, controlador,
 * REST, WSS e interfaz. Las reglas de negocio viven en gesture-engine.js y
 * command-controller.js; aquí solo se conectan y se aplican las salvaguardas.
 */
import { CONFIG } from './config.js';
import { iniciarCamara, detenerCamara, mensajeCamara } from './camera.js';
import { crearRastreador } from './hand-tracker.js';
import { interpretarFotograma, calibrar } from './gesture-engine.js';
import { crearControlador, ESTADOS } from './command-controller.js';
import { crearClienteApi } from './api-client.js';
import { crearClienteWs } from './ws-client.js';
import * as ui from './ui.js';

const $ = (id) => document.getElementById(id);
const video = $('video');
const lienzo = $('lienzo');
const swEnvio = $('sw-envio');
const CLAVE_SESION = 'cv51_sesion';
const CLAVE_CALIBRACION = 'cv51_calibracion';

const S = {
  sesion: null,              // { tipo, usuario, token, expira, idVehiculo }
  catalogo: null,
  apiOk: false,
  camara: false,
  raf: 0,
  previos: {},
  establesAnteriores: {},
  calibracion: leerCalibracion(),
  calibrando: null,
  ultimoHttp: null,          // { id_evento, comando, codigo }
  fps: { cuadros: 0, desde: performance.now(), ms: 0 },
};

// ------------------------------------------------------------------ servicios
const api = crearClienteApi({
  token: () => (S.sesion && S.sesion.expira > Date.now() ? S.sesion.token : null),
  alNoAutorizado: () => cerrarSesion('La sesión expiró o ya no es válida.', { remoto: false }),
});
const tracker = crearRastreador();
const controlador = crearControlador({
  adaptador: { enviar: (sol) => (S.sesion ? api.adaptadorComandos(S.sesion.idVehiculo).enviar(sol) : Promise.resolve({ ok: false, status: 401, error: 'Sin sesión' })) },
  alEvento: eventoControl,
});
const ws = crearClienteWs({ alEvento: eventoWs, alEstado: estadoWs });
const armado = () => controlador.estado === ESTADOS.ARMADO || controlador.estado === ESTADOS.ENVIANDO;

// ------------------------------------------------------------------ eventos del controlador
function eventoControl(ev) {
  switch (ev.tipo) {
    case 'estado':
      ui.estadoControl(ev.estado, ev.motivo);
      swEnvio.checked = ev.estado === ESTADOS.ARMADO || ev.estado === ESTADOS.ENVIANDO;
      ui.log(`Estado: ${ev.anterior} → ${ev.estado}${ev.motivo ? ` (${ev.motivo})` : ''}`, ev.estado === ESTADOS.ERROR ? 'error' : '');
      actualizarControles();
      break;
    case 'accion': {
      const texto = `${ev.comando} · código ${ev.codigo ?? "(sin sesión)"} · ${ev.duracion_ms} ms`;
      ui.cadena('solicitud', `${texto} · ${ev.motivo || ''}${ev.simulado ? ' · SIMULADO (modo local)' : ''}`);
      ui.log(`${ev.simulado ? 'LOCAL' : 'POST'} ${texto} (${ev.motivo || ev.tipo_orden})`, ev.simulado ? 'local' : '');
      if (!ev.simulado) { ui.cadena('http', 'Esperando respuesta…'); ui.cadena('correlacion', '—'); }
      break;
    }
    case 'respuesta':
      if (ev.tardia) { ui.log(`Respuesta tardía de ${ev.comando} ignorada (llegó después de DETENER)`, 'aviso'); break; }
      if (ev.ok) {
        S.ultimoHttp = { id_evento: ev.datos?.id_evento, comando: ev.datos?.comando, codigo: ev.datos?.codigo };
        ui.cadena('http', `HTTP ${ev.status} · ${ev.datos?.estado || 'aceptado'} · ${ev.comando} · evento ${String(ev.datos?.id_evento || '').slice(0, 8)} · ${ev.datos?.clientes_notificados ?? '?'} suscriptores`, 'ok');
        ui.log(`HTTP ${ev.status} aceptado: ${ev.comando} (id_evento ${String(ev.datos?.id_evento || '').slice(0, 8)})`, 'ok');
      } else {
        ui.cadena('http', `${ev.status ? `HTTP ${ev.status}` : 'Sin red'} · ${ev.error || 'rechazado'}`, 'mal');
        ui.log(`${ev.comando} no aceptado: ${ev.status ? `HTTP ${ev.status}` : 'sin red'} ${ev.error || ''}`, 'error');
      }
      break;
    case 'error': ui.log(ev.mensaje, 'error'); break;
    case 'aviso': ui.log(ev.mensaje, 'aviso'); break;
    default: break;
  }
}

// ------------------------------------------------------------------ WSS
function eventoWs(ev) {
  const partes = [ev.tipo, ev.comando, ev.codigo !== undefined ? `código ${ev.codigo}` : '', ev.origen ? `origen ${ev.origen}` : '',
    ev.timestamp ? new Date(ev.timestamp).toLocaleTimeString('es-MX', { hour12: false }) : ''].filter(Boolean);
  ui.cadena('wss', partes.join(' · '));
  ui.log(`WSS ← ${partes.join(' · ')}${ev.id_evento ? ` (evento ${String(ev.id_evento).slice(0, 8)})` : ''}`, 'wss');
  if (ev.tipo === 'movimiento' && S.ultimoHttp) {
    const mismo = ev.id_evento && ev.id_evento === S.ultimoHttp.id_evento;
    const codigo = Number(ev.codigo) === Number(S.ultimoHttp.codigo);
    ui.cadena('correlacion', mismo
      ? `✓ Mismo id_evento (${String(ev.id_evento).slice(0, 8)}), comando ${ev.comando} y código ${ev.codigo}`
      : `Evento de otra solicitud (${ev.origen || '¿?'}: ${ev.comando}); ${codigo ? 'mismo código' : 'código distinto'}`, mismo ? 'ok' : '');
  }
  if (ev.tipo === 'acceso_revocado' || (ev.tipo === 'sesion_invitado' && ev.estado === 'finalizada')) {
    cerrarSesion(ev.tipo === 'acceso_revocado' ? 'El servidor revocó el acceso a la unidad.' : `La prueba de Invitado terminó (${ev.motivo || 'fin'}).`, { remoto: false });
  }
}

function estadoWs(estado, detalle) {
  ui.indicador('wss', estado, estado === 'en_linea' ? '' : detalle);
  if (estado === 'en_linea') ui.log('WSS conectado (sesión real del navegador)', 'wss');
  else if (estado !== 'conectando' && estado !== 'inactivo') ui.log(`WSS ${estado}${detalle ? `: ${detalle}` : ''}`, 'aviso');
  if (armado() && estado !== 'en_linea' && estado !== 'conectando') {
    controlador.detener(`WSS ${estado}`, { desarmar: true, enviar: S.apiOk && navigator.onLine, error: true });
  }
  if (estado === 'rechazado') cerrarSesion('El servidor rechazó la conexión WSS (sesión o permiso).', { remoto: false });
  actualizarControles();
}

// ------------------------------------------------------------------ salud de la API y de RDS
async function verificarSalud() {
  try {
    const r = await api.salud();
    S.apiOk = true;
    ui.indicador('api', 'ok', `${r.ms} ms`);
  } catch (e) {
    S.apiOk = false;
    ui.indicador('api', 'mal', e.message);
    if (armado()) controlador.detener('API no disponible', { desarmar: true, enviar: false, error: true });
  }
  if (!S.apiOk) { ui.indicador('rds', 'sin_verificar'); actualizarControles(); return; }
  try {
    const r = await api.saludBD();
    ui.indicador('rds', 'ok', r.datos?.latencia_ms !== undefined ? `${r.datos.latencia_ms} ms` : '');
  } catch (e) {
    ui.indicador('rds', e.status ? 'mal' : 'sin_verificar', e.message);
  }
  actualizarControles();
}

// ------------------------------------------------------------------ sesión
function leerSesion() {
  try {
    const s = JSON.parse(sessionStorage.getItem(CLAVE_SESION) || 'null');
    return s && typeof s.token === 'string' && Number.isInteger(s.idVehiculo) && s.expira > Date.now() ? s : null;
  } catch { return null; }
}

async function iniciarSesion(sesion) {
  S.sesion = sesion;
  try { sessionStorage.setItem(CLAVE_SESION, JSON.stringify(sesion)); } catch { /* sin almacenamiento */ }
  $('sesion-chip').hidden = false;
  $('sesion-texto').textContent = `${sesion.tipo === 'invitado' ? 'Invitado' : sesion.usuario} · unidad ${sesion.idVehiculo}`;
  $('btn-sesion').querySelector('span').textContent = sesion.tipo === 'invitado' ? 'Terminar prueba' : 'Salir';
  ui.log(`Sesión iniciada como ${sesion.tipo} (unidad ${sesion.idVehiculo})`, 'ok');
  await cargarCatalogo();
  ws.conectar(sesion.idVehiculo, sesion.token);
  actualizarControles();
}

async function cargarCatalogo() {
  try {
    const lista = await api.catalogo(S.sesion.idVehiculo);
    S.catalogo = lista;
    controlador.configurarCatalogo(lista);
    ui.leyenda(lista);
    const activos = lista.filter((c) => c.activo !== false).map((c) => `${c.nombre}=${c.codigo}`);
    ui.log(`Catálogo real: ${activos.join(', ')}`, 'ok');
  } catch (e) {
    S.catalogo = null;
    ui.leyenda(null);
    ui.log(`No se pudo leer el catálogo: ${e.message}`, 'error');
  }
}

async function cerrarSesion(motivo, { remoto = true } = {}) {
  if (armado()) controlador.detener('cierre de sesión', { desarmar: true, enviar: Boolean(S.sesion) && S.apiOk });
  const anterior = S.sesion;
  ws.cerrar();
  if (remoto && anterior) {
    try { anterior.tipo === 'invitado' ? await api.terminarInvitado() : await api.logout(); } catch { /* el token vence solo */ }
  }
  S.sesion = null; S.catalogo = null; S.ultimoHttp = null;
  try { sessionStorage.removeItem(CLAVE_SESION); } catch { /* sin almacenamiento */ }
  controlador.configurarCatalogo([]);
  ui.leyenda(null);
  $('sesion-chip').hidden = true;
  $('btn-sesion').querySelector('span').textContent = 'Iniciar sesión';
  if (motivo) ui.log(motivo, 'aviso');
  if (S.camara && controlador.estado !== ESTADOS.LOCAL) controlador.iniciar({ modo: ESTADOS.LOCAL });
  actualizarControles();
}

function prepararDialogo() {
  const dialogo = $('dialogo-sesion');
  const form = $('form-sesion');
  const error = $('sesion-error');
  const abrir = () => { error.textContent = ''; form.password.value = ''; dialogo.showModal(); form.username.focus(); };
  const cerrar = () => dialogo.close();
  $('btn-sesion').addEventListener('click', () => (S.sesion ? cerrarSesion('Sesión cerrada.') : abrir()));
  $('btn-sesion-cancelar').addEventListener('click', cerrar);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const usuario = form.username.value.trim();
    const clave = form.password.value;
    if (!usuario || !clave) { error.textContent = 'Escribe usuario y contraseña.'; return; }
    $('btn-sesion-entrar').disabled = true;
    try {
      const r = await api.login(usuario, clave);
      cerrar();
      await iniciarSesion({ tipo: r.rol, usuario: r.usuario || usuario, token: r.access_token,
        expira: Date.now() + (Number(r.expira_en_segundos) || 3600) * 1000 - 30000, idVehiculo: CONFIG.VEHICULO_ID });
    } catch (err) {
      error.textContent = err.status === 401 ? 'Usuario o contraseña incorrectos.' : err.message;
    } finally {
      form.password.value = '';
      $('btn-sesion-entrar').disabled = false;
    }
  });
  $('btn-invitado').addEventListener('click', async () => {
    try {
      const r = await api.iniciarInvitado(CONFIG.VEHICULO_ID);
      cerrar();
      await iniciarSesion({ tipo: 'invitado', usuario: 'invitado', token: r.access_token,
        expira: Date.now() + Number(r.expira_en_segundos) * 1000, idVehiculo: r.id_vehiculo });
      ui.log(`Prueba de Invitado: ${Math.round(r.expira_en_segundos)} s, máximo ${r.duracion_max_ms} ms por movimiento`, 'aviso');
    } catch (err) {
      error.textContent = err.status === 409 ? 'La unidad está ocupada por otra prueba. Intenta en unos minutos.' : err.message;
    }
  });
}

// ------------------------------------------------------------------ cámara y ciclo de detección
async function encenderCamara() {
  const boton = $('btn-camara');
  boton.disabled = true;
  ui.indicador('camara', 'cargando');
  try {
    if (!tracker.listo) {
      ui.log(`Cargando MediaPipe Hand Landmarker ${CONFIG.MEDIAPIPE_VERSION} (WASM + modelo oficial)…`);
      await tracker.cargar();
      ui.log('Modelo de manos listo', 'ok');
    }
  } catch (e) {
    ui.indicador('camara', 'error', 'modelo');
    ui.log(`No se pudo cargar el modelo de manos: ${e.message || e}`, 'error');
    boton.disabled = false;
    return;
  }
  try {
    const { ancho, alto } = await iniciarCamara(video);
    lienzo.width = ancho; lienzo.height = alto;
    $('escenario').style.aspectRatio = `${ancho} / ${alto}`;
    $('escenario-aviso').hidden = true;
    S.camara = true;
    ui.indicador('camara', 'activa', `${ancho}×${alto}`);
    ui.log(`Cámara activa ${ancho}×${alto} (no se graba ni se transmite)`, 'ok');
    boton.querySelector('span').textContent = 'Cerrar cámara';
    if (controlador.estado === ESTADOS.DESARMADO || controlador.estado === ESTADOS.ERROR) controlador.iniciar({ modo: ESTADOS.LOCAL });
    tracker.reiniciar();
    S.raf = requestAnimationFrame(ciclo);
  } catch (e) {
    ui.indicador('camara', 'error');
    $('escenario-texto').textContent = mensajeCamara(e);
    ui.log(mensajeCamara(e), 'error');
  } finally {
    boton.disabled = false;
    actualizarControles();
  }
}

function apagarCamara(motivo = 'cámara cerrada') {
  if (!S.camara) return;
  controlador.detener(motivo, { desarmar: true, enviar: armado() && S.apiOk });
  cancelAnimationFrame(S.raf);
  S.raf = 0;
  S.camara = false;
  S.calibrando = null;
  detenerCamara(video);
  ui.limpiarLienzo(lienzo);
  ui.mostrarManos(null);
  $('escenario-aviso').hidden = false;
  $('escenario-texto').textContent = 'Cámara cerrada. Los tracks se liberaron.';
  ui.indicador('camara', 'inactivo');
  $('btn-camara').querySelector('span').textContent = 'Iniciar cámara';
  ui.log(`Cámara cerrada (${motivo})`, 'aviso');
  actualizarControles();
}

function ciclo() {
  S.raf = requestAnimationFrame(ciclo);
  const r = tracker.detectar(video);
  if (!r) return;                                         // mismo fotograma: no se repite la inferencia
  const interp = interpretarFotograma(r.resultado, {
    calibracion: S.calibracion, espejo: true, aspecto: video.videoWidth / video.videoHeight, previos: S.previos,
  });
  S.previos = Object.fromEntries(interp.manos.map((m) => [m.lado, m.gesto]));
  if (S.calibrando) recolectarCalibracion(r.resultado);
  ui.dibujar(lienzo, r.resultado, interp);
  controlador.actualizar(interp, r.ts);
  const estables = controlador.estables();
  ui.mostrarManos(interp, estables);
  for (const lado of ['izquierda', 'derecha']) {
    if (estables[lado] !== S.establesAnteriores[lado] && estables[lado] !== 'AUSENTE') ui.log(`Mano ${lado}: gesto estable ${estables[lado]}`);
  }
  S.establesAnteriores = estables;
  // FPS y latencia de inferencia
  S.fps.cuadros += 1;
  S.fps.ms = S.fps.ms * 0.9 + r.milisegundos * 0.1;
  const ahora = performance.now();
  if (ahora - S.fps.desde >= 1000) {
    $('fps').textContent = `${Math.round((S.fps.cuadros * 1000) / (ahora - S.fps.desde))} fps · inferencia ${Math.round(S.fps.ms)} ms`;
    S.fps.cuadros = 0; S.fps.desde = ahora;
  }
}

// ------------------------------------------------------------------ calibración
function leerCalibracion() {
  try {
    const c = JSON.parse(localStorage.getItem(CLAVE_CALIBRACION) || 'null');
    if (c && Number.isFinite(c.offsetGrados) && typeof c.invertirLateralidad === 'boolean') return c;
  } catch { /* sin almacenamiento */ }
  return { offsetGrados: 0, invertirLateralidad: false };
}

function iniciarCalibracion() {
  if (!S.camara) return;
  if (armado()) { controlador.desarmar('calibración'); controlador.iniciar({ modo: ESTADOS.LOCAL }); }
  S.calibrando = { muestras: [], hasta: performance.now() + 3000 };
  ui.log('Calibración: muestra SOLO tu mano IZQUIERDA abierta, dedos hacia arriba, durante 3 s…', 'aviso');
  $('btn-calibrar').disabled = true;
}

function recolectarCalibracion(resultado) {
  const c = S.calibrando;
  if (resultado.landmarks?.length === 1) {
    c.muestras.push({ landmarks: resultado.landmarks[0], etiqueta: resultado.handedness?.[0]?.[0]?.categoryName });
  }
  if (performance.now() < c.hasta) return;
  S.calibrando = null;
  const r = calibrar(c.muestras, { espejo: true, aspecto: video.videoWidth / video.videoHeight });
  if (r.ok) {
    S.calibracion = r.calibracion;
    try { localStorage.setItem(CLAVE_CALIBRACION, JSON.stringify(r.calibracion)); } catch { /* sin almacenamiento */ }
    ui.log(`${r.mensaje} (${r.calibracion.muestras} muestras)`, 'ok');
  } else {
    ui.log(`Calibración no válida: ${r.mensaje}`, 'aviso');
  }
  actualizarControles();
}

// ------------------------------------------------------------------ armado y controles
function armar() {
  const faltan = [];
  if (!S.camara) faltan.push('cámara activa');
  if (!S.sesion) faltan.push('sesión');
  if (!S.catalogo) faltan.push('catálogo');
  if (!S.apiOk) faltan.push('API AWS disponible');
  if (ws.estado !== 'en_linea') faltan.push('WSS en línea');
  if (faltan.length) {
    swEnvio.checked = false;
    ui.log(`No se puede habilitar el envío; falta: ${faltan.join(', ')}`, 'aviso');
    // Desde ERROR se vuelve al modo local (sin envío) para seguir probando gestos.
    if (controlador.estado === ESTADOS.ERROR && S.camara) controlador.iniciar({ modo: ESTADOS.LOCAL });
    return;
  }
  try {
    controlador.iniciar({ modo: ESTADOS.ARMADO });
    ui.log('Envío HABILITADO: los gestos estables se envían a la API', 'ok');
  } catch (e) {
    swEnvio.checked = false;
    ui.log(e.message, 'error');
  }
}

function actualizarControles() {
  swEnvio.disabled = !(S.camara && S.sesion && S.catalogo);
  $('btn-calibrar').disabled = !S.camara || Boolean(S.calibrando);
  $('btn-caida-wss').disabled = ws.estado !== 'en_linea';
}

function detenerManual(motivo) {
  controlador.detener(motivo);
  ui.log(`DETENER prioritario (${motivo})`, 'aviso');
}

// ------------------------------------------------------------------ arranque
prepararDialogo();
ui.leyenda(null);
ui.estadoControl(controlador.estado);
$('btn-camara').addEventListener('click', () => (S.camara ? apagarCamara() : encenderCamara()));
$('btn-calibrar').addEventListener('click', iniciarCalibracion);
$('btn-detener').addEventListener('click', () => detenerManual('botón DETENER'));
$('btn-limpiar').addEventListener('click', ui.limpiarConsola);
$('btn-caida-wss').addEventListener('click', () => { ui.log('Prueba D: se cierra el WSS a propósito', 'aviso'); ws.simularCaida(); });
swEnvio.addEventListener('change', () => {
  if (swEnvio.checked) armar();
  else if (armado()) { controlador.desarmar('envío deshabilitado'); if (S.camara) controlador.iniciar({ modo: ESTADOS.LOCAL }); }
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !$('dialogo-sesion').open) { e.preventDefault(); detenerManual('tecla Esc'); }
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden && armado()) {
    controlador.detener('página oculta', { desarmar: true, enviar: S.apiOk });
    controlador.iniciar({ modo: ESTADOS.LOCAL });
  }
});
window.addEventListener('pagehide', () => { apagarCamara('página cerrada'); tracker.cerrar(); });
window.addEventListener('offline', () => {
  ui.indicador('api', 'mal', 'sin red');
  if (armado()) controlador.detener('sin red', { desarmar: true, enviar: false, error: true });
});
window.addEventListener('online', () => { ui.log('Red recuperada: el envío sigue desarmado hasta que lo habilites', 'aviso'); verificarSalud(); ws.reintentar(); });

ui.log(`Laboratorio CV listo · API ${CONFIG.API_BASE_URL} · unidad ${CONFIG.VEHICULO_ID} · modo local predeterminado`);
if (S.calibracion.muestras) ui.log(`Calibración guardada: neutral ${S.calibracion.offsetGrados}°, lateralidad ${S.calibracion.invertirLateralidad ? 'invertida' : 'directa'}`);
verificarSalud();
setInterval(verificarSalud, CONFIG.SALUD_CADA_MS);
const guardada = leerSesion();
if (guardada) iniciarSesion(guardada);
actualizarControles();

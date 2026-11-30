/**
 * Configuración pública del laboratorio de visión por computadora (práctica 5.1).
 * NO contiene secretos: las contraseñas se escriben en el formulario y el token
 * solo vive en sessionStorage mientras la pestaña está abierta.
 *
 * Contratos reales tomados del Swagger de la API (https://carrito-ximena.duckdns.org/docs):
 *   POST /auth/login                       form username/password → { access_token, rol, expira_en_segundos }
 *   POST /invitados/sesiones               { id_vehiculo } → { access_token, id_vehiculo, expira_en_segundos, duracion_max_ms }
 *   GET  /vehiculos/{id}/comandos          (Bearer) → [{ id_comando, nombre, codigo, activo }]
 *   POST /vehiculos/{id}/movimientos       (Bearer) { codigo, duracion_ms, origen } → { estado: "aceptado", id_historial, … }
 *   GET  /health · GET /health/db          → disponibilidad de la API y de Amazon RDS
 *   WSS  /ws/vehiculos/{id}?token=<JWT>    → estado_inicial, movimiento, error, acceso_revocado, sesion_invitado, pong
 */
export const CONFIG = Object.freeze({
  API_BASE_URL: 'https://carrito-ximena.duckdns.org',
  WS_BASE_URL: 'wss://carrito-ximena.duckdns.org',
  VEHICULO_ID: 1,                // UNI-0001, unidad de exhibición (no se conecta el carrito físico en esta práctica)
  ORIGEN: 'CV',                  // así aparecen los comandos en MONITOREO y en el historial
  DESARROLLADORA: 'Ximena Nava Escamilla',

  // MediaPipe Tasks Vision: versión fijada con su WASM y el modelo oficial.
  MEDIAPIPE_VERSION: '1.2.3',
  MEDIAPIPE_BUNDLE: 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.2.3/vision_bundle.mjs',
  MEDIAPIPE_WASM: 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.2.3/wasm',
  MODELO_MANOS: 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task',

  TIEMPO_ESPERA_MS: 8000,        // timeout de cada solicitud REST
  SALUD_CADA_MS: 15000,          // consulta de /health y /health/db
  WS_PING_MS: 20000,
  WS_REINTENTOS_MAX: 6,
  WS_ESPERA_MIN_MS: 1000,
  WS_ESPERA_MAX_MS: 15000,
  LINEAS_CONSOLA: 60,
});

/** Umbrales del motor de gestos y del controlador (valores iniciales ajustables). */
export const UMBRALES = Object.freeze({
  // Mano izquierda: ángulo del vector muñeca(0) → MCP medio(9), en grados respecto a la posición neutral calibrada.
  // Palma abierta (4 dedos extendidos):
  avanzarMax: 22,                // |a| ≤ 22° → AVANZAR (dedos hacia arriba)
  giroMin: 30, giroMax: 85,      // 30°–85° → GIRAR_IZQUIERDA / GIRAR_DERECHA (sector amplio: basta con ladear la mano)
  retrocederMin: 140,            // |a| ≥ 140° → RETROCEDER (dedos hacia abajo)
  // Solo el índice extendido (otra FORMA de mano, no otro ángulo: así no se confunde con girar):
  senalarMin: 45, senalarMax: 135, // índice señalando a un lado (45°–135°) → MOVER_IZQUIERDA / MOVER_DERECHA
  histeresisGrados: 7,           // un sector ya elegido se conserva hasta salir de él más este margen
  // Forma de la mano
  dedoRectoGrados: 150,          // ángulo en la articulación media para considerar un dedo extendido
  dedoDobladoGrados: 120,        // por debajo de este ángulo el dedo cuenta como doblado (entre ambos: incierto)
  pinzaEntrar: 0.33,             // distancia 4–8 / longitud de palma 0–9 para «pinza» (con histéresis)
  pinzaSalir: 0.45,
  indiceVerticalGrados: 50,      // índice hacia arriba (|a| ≤ 50) o hacia abajo (|a| ≥ 130)
  pulgarArribaGrados: 40,
  // Controlador
  estableMs: 250,                // un gesto debe mantenerse este tiempo para usarse
  perdidaMs: 200,                // mano perdida o gesto ambiguo durante este tiempo → DETENER
  duracionMovimientoMs: 1500,    // duración enviada por cada orden de movimiento
  renovarCadaMs: 1000,           // mientras el gesto sigue estable se renueva (no por fotograma)
  pulsoEsperaMs: 1200,           // separación mínima entre dos pulsos iguales
});

/** Correspondencia gesto → comando del catálogo real (nombre en la tabla comandos). */
export const GESTOS = Object.freeze({
  izquierda: {
    PALMA_ARRIBA: { comando: 'AVANZAR', descripcion: 'Palma abierta, dedos hacia arriba' },
    PALMA_ABAJO: { comando: 'RETROCEDER', descripcion: 'Palma abierta, dedos hacia abajo' },
    INCLINADA_IZQUIERDA: { comando: 'GIRAR_IZQUIERDA', descripcion: 'Palma abierta ladeada hacia tu izquierda' },
    INCLINADA_DERECHA: { comando: 'GIRAR_DERECHA', descripcion: 'Palma abierta ladeada hacia tu derecha' },
    INDICE_IZQUIERDA: { comando: 'MOVER_IZQUIERDA', descripcion: 'Solo el índice, señalando a tu izquierda' },
    INDICE_DERECHA: { comando: 'MOVER_DERECHA', descripcion: 'Solo el índice, señalando a tu derecha' },
    PUNO: { comando: null, descripcion: 'Puño: sin desplazamiento (detiene el movimiento de esta mano)' },
  },
  derecha: {
    INDICE_ARRIBA: { comando: 'SUBIR_BRAZO', descripcion: 'Solo el índice, apuntando hacia arriba' },
    INDICE_ABAJO: { comando: 'BAJAR_BRAZO', descripcion: 'Solo el índice, apuntando hacia abajo' },
    PINZA_OK: { comando: 'LUCES', descripcion: 'Seña OK: pulgar e índice juntos, demás dedos extendidos' },
    VICTORIA: { comando: 'BOCINA', descripcion: 'Seña V: índice y medio extendidos' },
    PULGAR_ARRIBA: { comando: 'VELOCIDAD', descripcion: 'Pulgar arriba, demás dedos doblados' },
    PALMA_ABIERTA: { comando: null, descripcion: 'Palma abierta: sin mecanismo' },
    PUNO: { comando: null, descripcion: 'Puño: sin mecanismo' },
  },
  ambas: {
    AMBOS_PUNOS: { comando: 'DETENER', descripcion: 'Ambos puños: DETENER inmediato (prioridad)' },
  },
});

/** Tipo de cada comando (coincide con las capacidades del modelo en la API). */
export const TIPO_COMANDO = Object.freeze({
  AVANZAR: 'sostenido', RETROCEDER: 'sostenido', GIRAR_IZQUIERDA: 'sostenido', GIRAR_DERECHA: 'sostenido',
  MOVER_IZQUIERDA: 'sostenido', MOVER_DERECHA: 'sostenido', SUBIR_BRAZO: 'sostenido', BAJAR_BRAZO: 'sostenido',
  LUCES: 'pulso', BOCINA: 'pulso', VELOCIDAD: 'pulso', DETENER: 'detener',
});

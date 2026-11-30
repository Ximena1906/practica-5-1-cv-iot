# Visión IoT · Práctica 5.1 — Visión por computadora para IoT

Aplicación web **independiente** que detecta **ambas manos** con MediaPipe Hand Landmarker (21 puntos por mano),
interpreta gestos y, solo cuando el usuario lo habilita, envía comandos reales a la API del Carrito IoT en AWS.
La validación termina en el **evento WSS**: no se conecta hardware ni se modifica la aplicación CONTROL.

- Alumna: **Ximena Nava Escamilla** · Ingeniería en Sistemas Computacionales · TecNM Campus Pachuca
- Asignatura: Implementación de soluciones IoT · Docente: M.C. Víctor Manuel Pinedo Fernández
- API existente: `https://carrito-ximena.duckdns.org` (FastAPI en EC2 + RDS MySQL `carrito_iot`)

## Arquitectura y flujo

```
Cámara (getUserMedia, solo local)
   └─► hand-tracker.js   MediaPipe Hand Landmarker (VIDEO, numHands 2) → 21 landmarks + lateralidad por mano
         └─► gesture-engine.js   función pura: landmarks → gesto candidato por mano (izquierda / derecha)
               └─► command-controller.js   filtro 250 ms, pérdida 200 ms, arbitraje, DETENER prioritario
                     └─► adaptador (api-client.js)  POST /vehiculos/1/movimientos {codigo, duracion_ms, origen:"CV"}
                                                          │ API registra en RDS y publica
                     ws-client.js  ◄── WSS /ws/vehiculos/1 ── evento "movimiento" con el mismo id_evento
ui.js: indicadores Cámara · WSS · API AWS · RDS, Canvas con los puntos, cadena gesto → solicitud → evento, consola
```

El video **nunca sale del navegador**: solo viajan códigos de comando. Los textos que llegan de la red se insertan con
`textContent` (no hay `innerHTML` con datos remotos).

## Árbol de archivos

```
practica-5-1-cv-iot/
├── index.html                 interfaz (Bootstrap 5.3.3 con SRI); en escritorio ocupa la ventana sin desplazarse
├── assets/gestos/             imagen de cada gesto (generada con el mismo modelo de mano de las pruebas)
├── css/styles.css             tema y diseño responsivo (escritorio y celular)
├── js/
│   ├── config.js              URLs, versión de MediaPipe, UMBRALES y tabla de gestos (todo ajustable)
│   ├── camera.js              permisos, contexto seguro y errores de cámara
│   ├── hand-tracker.js        carga de MediaPipe (GPU con respaldo CPU) y detección por fotograma
│   ├── gesture-engine.js      motor puro de gestos y calibración (sin DOM)
│   ├── command-controller.js  estados DESARMADO/LOCAL/ARMADO/ENVIANDO/ERROR, filtro y arbitraje (sin DOM)
│   ├── api-client.js          REST con tiempo de espera y adaptador de comandos
│   ├── ws-client.js           WSS con reconexión exponencial limitada y ping
│   ├── ui.js                  indicadores, Canvas, consola
│   └── app.js                 orquestación
├── tests/                     pruebas unitarias (node --test) y funcionales (Playwright)
├── docs/INTEGRACION_CONTROL.md  guía para integrar el módulo en CONTROL más adelante
├── vercel.json                encabezados de seguridad (CSP, Permissions-Policy camera=(self))
└── .gitignore
```

## Gestos (tabla con umbrales de `js/config.js`)

Con la palma abierta, el ángulo se mide en el vector muñeca (0) → base del dedo medio (9); con solo el índice, en el
vector 5 → 8. Ambos en la vista del usuario y restando la posición neutral calibrada. Girar y mover lateral usan
**formas de mano distintas** (palma ladeada vs. índice señalando) para que no dependan de unos pocos grados.
Entre sectores hay huecos: ahí el gesto es **ambiguo** y no se envía nada. Cada fila de la tabla de la app muestra
la imagen de la mano (`assets/gestos/`).

| Mano | Gesto | Regla | Comando | Código | Tipo |
|---|---|---|---|---|---|
| Izquierda | Palma abierta, dedos arriba | \|a\| ≤ 22° | AVANZAR | 1 | sostenido |
| Izquierda | Palma abierta, dedos abajo | \|a\| ≥ 140° | RETROCEDER | 2 | sostenido |
| Izquierda | Palma abierta ladeada a tu izquierda / derecha | 30°–85° | GIRAR_IZQUIERDA / GIRAR_DERECHA | 3 / 4 | sostenido |
| Izquierda | Solo el índice señalando a tu izquierda / derecha | 45°–135° | MOVER_IZQUIERDA / MOVER_DERECHA | 7 / 8 | sostenido |
| Derecha | Solo índice hacia arriba / abajo | \|a\| ≤ 50° / ≥ 130° | SUBIR_BRAZO / BAJAR_BRAZO | 5 / 6 | pulso |
| Derecha | Seña OK (pinza pulgar-índice) | distancia 4–8 / palma < 0.33 (sale > 0.45) | LUCES | 10 | pulso |
| Derecha | Seña V (índice y medio) | dos dedos extendidos | BOCINA | 11 | pulso |
| Derecha | Pulgar arriba | pulgar extendido ≤ 40° de la vertical, resto doblado | VELOCIDAD | 12 | pulso |
| Ambas | Dos puños | ambos puños a la vez | DETENER | 9 | inmediato |
| — | Botón DETENER o tecla **Esc** | siempre disponible | DETENER | 9 | inmediato |

Palma abierta o puño en una sola mano = **neutral** (no envía). `DEMO_CONTROL` (13) no se asigna a ningún gesto.

**Reglas de seguridad del controlador**

- Un gesto se usa solo si se mantiene **250 ms**; mano perdida o gesto ambiguo durante **200 ms** → DETENER.
- Movimiento: se envía con `duracion_ms` 1500 y se **renueva cada 1000 ms** mientras se sostiene (no por fotograma).
- Pulsos: uno por flanco de entrada al gesto, con 1200 ms mínimos entre pulsos iguales.
- Cambio de dirección → DETENER y luego la nueva orden. Dos órdenes distintas a la vez (conflicto) → DETENER.
- Una sola solicitud en vuelo; las respuestas que llegan después de un DETENER se descartan (época).
- Error HTTP → estado ERROR e intento de DETENER. Sin red o WSS caído → ERROR; sin red no se promete un DETENER remoto.
- Cerrar cámara, ocultar la página o cerrar sesión → DETENER y desarme. **El rearme siempre es manual.**

## Calibración

Botón **Calibrar**: 3 s con la **mano izquierda abierta, dedos hacia arriba**. Guarda la inclinación neutral y verifica
la lateralidad (si la cámara entrega la imagen espejada y MediaPipe reporta *Right* para tu mano izquierda, se invierte).
Se guarda en `localStorage` del navegador.

## Instalación y prueba local

Requisitos: navegador Chromium o Firefox reciente, cámara, y servir los archivos por **HTTP local o HTTPS**
(la cámara exige contexto seguro; `localhost` cuenta como seguro).

```bash
# servir la carpeta (cualquier servidor estático)
python -m http.server 5500
# abrir http://localhost:5500
```

1. **Iniciar cámara** → modo LOCAL: los gestos se interpretan y se muestran como `LOCAL …` en la consola, sin enviar.
2. **Iniciar sesión** (usuario de la API o sesión de invitado de 3 min) → se carga el catálogo real y se abre el WSS.
3. Activar **Habilitar envío a AWS** → ARMADO. Solo entonces se envían solicitudes.

> Para probar desde `localhost` contra la API real, el origen `http://localhost:5500` debe estar en `CORS_ORIGENES`
> del backend. Es configuración, no autenticación: la API sigue exigiendo el token.

## Pruebas

```bash
node --test tests/*.test.mjs           # 35 pruebas unitarias: motor de gestos, controlador e integración con CONTROL
```

Pruebas funcionales A–E (`tests/funcionales/pruebas_funcionales.py`): ejecutan la app real con la cámara falsa de
Chrome y sustituyen solo `hand-tracker.js` por un rastreador con landmarks sintéticos. Un cliente WSS independiente
(equivalente a Postman) compara el `id_evento` de cada respuesta HTTP con el evento recibido. Usarlas solo contra un
entorno de pruebas, nunca con el vehículo conectado:

```bash
pip install playwright httpx websockets && playwright install chromium
APP_URL=http://localhost:5500/ API_URL=http://localhost:8000 USUARIO=... CLAVE=... python tests/funcionales/pruebas_funcionales.py
```

La detección con manos y modelo reales se prueba manualmente con la cámara (evidencias 2 y 3).

## Despliegue en Vercel

1. Subir este repositorio a GitHub (`practica-5-1-cv-iot`).
2. Vercel → **Add New → Project** → importar el repositorio → Framework Preset **Other**, sin comando de build,
   Output Directory vacío (raíz).
3. Abrir la URL `https://….vercel.app`, autorizar la cámara y comprobar que no hay *mixed content*.
4. En el servidor de la API, agregar el origen exacto de Vercel a `CORS_ORIGENES` del `.env` y reiniciar el servicio.

## Checklist de seguridad

- [x] HTTPS (Vercel) y WSS hacia la API; sin URLs `http://` en producción.
- [x] Sin claves AWS/RDS, contraseñas ni tokens en el repositorio (`.gitignore` excluye `.env`).
- [x] El token de sesión vive solo en `sessionStorage` de la pestaña y se envía por `Authorization: Bearer`.
- [x] Sin acceso directo a MySQL: RDS se diagnostica solo por `/health/db`; si no responde se muestra «Sin verificar».
- [x] El video no se graba ni se envía; solo códigos de comando.
- [x] Sin `innerHTML` con datos remotos; CSP en `vercel.json`; `Permissions-Policy: camera=(self)`.
- [x] Envío deshabilitado por defecto y rearme manual después de cualquier fallo.
- [x] Errores visibles en la interfaz y la consola; nunca se simula un éxito.

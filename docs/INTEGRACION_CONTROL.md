# Guía de integración futura con CONTROL

En esta práctica **no se modifica CONTROL**. Este documento describe cómo incorporar después el módulo de visión
a `carrito-iot-control` **sin duplicar lógica ni contratos**, y la prueba local que respalda el diseño
(`tests/integracion-control.test.mjs`).

## 1. Qué se reutiliza tal cual

| Módulo | Depende de | Se copia a CONTROL como |
|---|---|---|
| `gesture-engine.js` | solo `config.js` (UMBRALES, GESTOS) | `assets/js/cv/gesture-engine.js` |
| `command-controller.js` | solo `config.js` | `assets/js/cv/command-controller.js` |
| `hand-tracker.js`, `camera.js` | navegador (MediaPipe, getUserMedia) | `assets/js/cv/` |
| `UMBRALES`, `GESTOS`, `TIPO_COMANDO` de `config.js` | — | `assets/js/cv/cv-config.js` (sin URLs) |

**No se copian** `api-client.js` ni `ws-client.js`: CONTROL ya tiene su cliente REST, su sesión y su WSS. El único
punto de unión es el **adaptador**.

Los dos módulos centrales no usan DOM: exponen `iniciar`, `detener`, `desarmar` y `actualizar`, por eso se pueden
probar con `node --test` y montar en cualquier página.

## 2. El adaptador: único punto de unión

`crearControlador({ adaptador })` solo necesita un objeto con `enviar(solicitud)` que devuelva
`{ ok, status, datos, error }`. En CONTROL se envuelve la función que ya usa el joystick:

```js
// En CONTROL (futuro). Su cliente real es assets/js/api/cliente.js:
//   api.ejecutarMovimiento(comando, duracionMs, senal) → POST /vehiculos/{id}/movimientos
//   { comando, duracion_ms, origen: 'WEB' }
// Único cambio previsto ahí: un 4.º parámetro opcional `origen = 'WEB'` para poder mandar 'CV'.
import { api } from '../api/cliente.js';

const adaptadorCV = {
  async enviar({ comando, duracion_ms }) {
    try {
      const datos = await api.ejecutarMovimiento(comando, duracion_ms, undefined, 'CV');
      return { ok: true, status: 200, datos };
    } catch (e) {
      return { ok: false, status: e.status ?? 0, error: e.message };
    }
  },
};
const cv = crearControlador({ adaptador: adaptadorCV, alEvento: mostrarEnPanelCV });
cv.configurarCatalogo(await api.comandos());   // mismo catálogo que ya carga CONTROL
```

Así el token, el manejo de 401, el `version_token` y la autorización por unidad siguen siendo los de CONTROL.
El campo `origen` distingue en el historial los comandos por gesto (`CV`) de los del joystick (`WEB`); la API ya lo
acepta como texto libre (`^[A-Za-z0-9_-]{1,30}$`), así que **no cambia el backend ni RDS**.

## 3. Selección exclusiva de la fuente de control

Solo **una** fuente puede mover el vehículo a la vez: `JOYSTICK` o `CV`.

```js
function crearSelectorFuente({ rest, cv }) {
  let fuente = 'JOYSTICK';
  return {
    get fuente() { return fuente; },
    async cambiar(nueva) {
      if (nueva === fuente) return;
      if (fuente === 'CV') cv.desarmar('cambio de fuente a JOYSTICK');
      await rest.enviar({ comando: 'DETENER', codigo: 9, duracion_ms: 100 });   // STOP al cambiar, siempre
      fuente = nueva;
      if (nueva === 'CV') cv.iniciar({ modo: 'LOCAL' });   // el armado de CV sigue siendo manual
    },
    async joystick(comando, codigo) {
      if (fuente !== 'JOYSTICK') return false;             // joystick bloqueado mientras CV es la fuente
      await rest.enviar({ comando, codigo, duracion_ms: 1000 });
      return true;
    },
  };
}
```

Reglas:

1. Cambiar de fuente envía **DETENER** antes de entregar el control.
2. Al pasar a CV se entra en **LOCAL**: el usuario ve los gestos y habilita el envío a mano.
3. Al volver al joystick, CV se **desarma**; los fotogramas siguientes ya no envían nada.
4. Mientras CV es la fuente, los botones del joystick se deshabilitan visualmente y su función `joystick()` no envía.
5. El botón DETENER de CONTROL sigue funcionando con cualquier fuente.

## 4. Prueba local (sin tocar CONTROL)

`tests/integracion-control.test.mjs` usa el motor y el controlador reales con manos sintéticas y un REST falso:

| Caso | Resultado esperado |
|---|---|
| JOYSTICK activo + gesto AVANZAR | solo envía el joystick; CV queda DESARMADO |
| Cambio a CV | DETENER, CV en LOCAL, joystick bloqueado; al armar, AVANZAR con código 1 |
| Regreso a JOYSTICK con CV avanzando | DETENER, CV DESARMADO, sin más AVANZAR; el joystick vuelve a enviar |

```bash
node --test tests/*.test.mjs
```

## 5. Pasos cuando se integre (práctica posterior)

1. Copiar los módulos de la sección 1 a `assets/js/cv/` sin cambiar su lógica.
2. Agregar en la vista de manejo un selector `Joystick | Gestos` y el panel de cámara (video + Canvas).
3. Agregar a `api.ejecutarMovimiento` el parámetro opcional `origen` y crear el adaptador de la sección 2.
4. Conectar el WSS existente a la correlación por `id_evento` (CONTROL ya recibe los eventos `movimiento`).
5. Repetir las pruebas A–E de esta práctica dentro de CONTROL.
6. No cambiar la API ni RDS: el contrato `{codigo, duracion_ms, origen}` ya acepta `origen: "CV"`.

// Se sirve en lugar de /js/hand-tracker.js, por eso la importación es absoluta.
/**
 * Rastreador SIMULADO para las pruebas funcionales automáticas (no forma parte de la app).
 * Sustituye a js/hand-tracker.js solo durante la prueba: entrega landmarks sintéticos
 * que la prueba define en window.__gestos, con el mismo formato que MediaPipe.
 */
import { mano } from '/tests/manos-sinteticas.mjs';

export const CONEXIONES_MANO = Object.freeze([
  [0, 1], [1, 2], [2, 3], [3, 4], [0, 5], [5, 6], [6, 7], [7, 8], [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16], [13, 17], [0, 17], [17, 18], [18, 19], [19, 20],
]);

export function crearRastreador() {
  let ultimo = -1;
  let ts = 0;
  return {
    get listo() { return true; },
    async cargar() {},
    detectar(video) {
      if (video.readyState < 2 || video.currentTime === ultimo) return null;
      ultimo = video.currentTime;
      ts = Math.max(performance.now(), ts + 1);
      const specs = window.__gestos || [];
      const aspecto = video.videoWidth / video.videoHeight;
      return {
        resultado: {
          landmarks: specs.map((s) => mano({ ...s, aspecto })),
          handedness: specs.map((s) => [{ categoryName: s.etiqueta || (s.lado === 'izquierda' ? 'Left' : 'Right'), score: 0.98 }]),
        },
        milisegundos: 1,
        ts,
      };
    },
    reiniciar() { ultimo = -1; },
    cerrar() {},
  };
}

/**
 * Detector de manos con MediaPipe Tasks Vision · Hand Landmarker (modo VIDEO, 2 manos).
 * Versión del paquete, del WASM y del modelo fijadas en config.js.
 * Solo procesa fotogramas NUEVOS y con tiempo monotónico creciente.
 */
import { CONFIG } from './config.js';

/** Conexiones entre los 21 puntos (igual a HandLandmarker.HAND_CONNECTIONS). */
export const CONEXIONES_MANO = Object.freeze([
  [0, 1], [1, 2], [2, 3], [3, 4], [0, 5], [5, 6], [6, 7], [7, 8], [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16], [13, 17], [0, 17], [17, 18], [18, 19], [19, 20],
]);

export function crearRastreador() {
  let detector = null;
  let ultimoTiempoVideo = -1;
  let ultimoTs = 0;

  return {
    get listo() { return Boolean(detector); },

    /** Carga el WASM y el modelo (GPU y, si falla, CPU). */
    async cargar() {
      if (detector) return;
      const { FilesetResolver, HandLandmarker } = await import(CONFIG.MEDIAPIPE_BUNDLE);
      const archivos = await FilesetResolver.forVisionTasks(CONFIG.MEDIAPIPE_WASM);
      const opciones = (delegate) => ({
        baseOptions: { modelAssetPath: CONFIG.MODELO_MANOS, delegate },
        runningMode: 'VIDEO',
        numHands: 2,
        minHandDetectionConfidence: 0.6,
        minHandPresenceConfidence: 0.6,
        minTrackingConfidence: 0.5,
      });
      try {
        detector = await HandLandmarker.createFromOptions(archivos, opciones('GPU'));
      } catch {
        detector = await HandLandmarker.createFromOptions(archivos, opciones('CPU'));
      }
    },

    /**
     * Detecta manos en el fotograma actual. Devuelve null si el fotograma no es nuevo
     * (evita inferencias duplicadas del mismo cuadro).
     */
    detectar(video) {
      if (!detector || video.readyState < 2) return null;
      if (video.currentTime === ultimoTiempoVideo) return null;
      ultimoTiempoVideo = video.currentTime;
      const ts = Math.max(performance.now(), ultimoTs + 1);     // estrictamente creciente
      ultimoTs = ts;
      const inicio = performance.now();
      const resultado = detector.detectForVideo(video, ts);
      return { resultado, milisegundos: performance.now() - inicio, ts };
    },

    reiniciar() { ultimoTiempoVideo = -1; },

    cerrar() {
      try { detector?.close(); } catch { /* ya cerrado */ }
      detector = null;
      ultimoTiempoVideo = -1;
    },
  };
}

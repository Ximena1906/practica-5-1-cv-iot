/**
 * Cámara: solicita permiso explícito, vincula el MediaStream al <video> y libera los tracks.
 * El video NUNCA se graba ni se transmite: solo se procesa en este navegador.
 */
let flujo = null;

const MENSAJES = {
  NotAllowedError: 'Permiso de cámara denegado. Autorízalo en el candado de la barra de direcciones.',
  SecurityError: 'El navegador bloqueó la cámara (se requiere HTTPS o localhost).',
  NotFoundError: 'No se encontró ninguna cámara.',
  OverconstrainedError: 'La cámara no admite la resolución solicitada.',
  NotReadableError: 'La cámara está en uso por otra aplicación.',
  AbortError: 'Se canceló el acceso a la cámara.',
};

/** Traduce un error de getUserMedia a un mensaje claro. */
export function mensajeCamara(error) {
  return MENSAJES[error?.name] || `No se pudo abrir la cámara (${error?.name || 'error'}).`;
}

/** ¿El navegador y el contexto permiten usar la cámara? */
export function camaraCompatible() {
  if (!window.isSecureContext) return { ok: false, mensaje: 'Abre la página con HTTPS o desde localhost para usar la cámara.' };
  if (!navigator.mediaDevices?.getUserMedia) return { ok: false, mensaje: 'Este navegador no permite acceder a la cámara.' };
  return { ok: true };
}

/**
 * Abre la cámara frontal y espera los metadatos del video.
 * @returns {Promise<{ancho:number, alto:number}>}
 */
export async function iniciarCamara(video) {
  const compat = camaraCompatible();
  if (!compat.ok) throw Object.assign(new Error(compat.mensaje), { name: 'SecurityError' });
  detenerCamara(video);
  flujo = await navigator.mediaDevices.getUserMedia({
    video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 } },
    audio: false,
  });
  video.srcObject = flujo;
  video.muted = true;
  video.playsInline = true;
  if (video.readyState < 1) {
    await new Promise((resolver, rechazar) => {
      video.addEventListener('loadedmetadata', resolver, { once: true });
      video.addEventListener('error', () => rechazar(new Error('El video no cargó')), { once: true });
    });
  }
  await video.play();
  return { ancho: video.videoWidth, alto: video.videoHeight };
}

/** Detiene todos los tracks y desvincula el video. */
export function detenerCamara(video) {
  if (flujo) flujo.getTracks().forEach((t) => t.stop());
  flujo = null;
  if (video) { video.pause?.(); video.srcObject = null; }
}

export const camaraActiva = () => Boolean(flujo && flujo.getVideoTracks().some((t) => t.readyState === 'live'));

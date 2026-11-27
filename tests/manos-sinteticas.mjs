/**
 * Generador de manos SINTÉTICAS para las pruebas (no usa cámara ni modelo).
 * Construye los 21 landmarks en la vista del usuario y los devuelve como los entrega
 * MediaPipe para una cámara frontal sin espejar (x = 1 − x_usuario, normalizado por ancho).
 *
 * mano({ lado, angulo, dedos, centro, palma, aspecto })
 *   lado:   'izquierda' | 'derecha' (de la persona)
 *   angulo: inclinación del vector muñeca→MCP medio en la vista del usuario (0° arriba, + derecha)
 *   dedos:  { pulgar: 'e'|'d'|'arriba'|'pinza', indice/medio/anular/menique: 'e'|'d' }
 */
const rad = (g) => (g * Math.PI) / 180;

export function mano({ lado = 'izquierda', angulo = 0, dedos = {}, centro = { x: 0.5, y: 0.75 }, palma = 0.2, aspecto = 4 / 3 } = {}) {
  const D = { pulgar: 'e', indice: 'e', medio: 'e', anular: 'e', menique: 'e', ...dedos };
  const L = palma;
  const s = lado === 'izquierda' ? 1 : -1;               // lado del pulgar en la vista del usuario
  const d = { x: Math.sin(rad(angulo)), y: -Math.cos(rad(angulo)) };   // eje de la mano (imagen: y hacia abajo)
  const p = { x: Math.cos(rad(angulo)), y: Math.sin(rad(angulo)) };    // perpendicular (derecha del usuario si angulo=0)
  const W = { x: centro.x * aspecto, y: centro.y, z: 0 };
  const en = (base, kd, kp, z = 0) => ({ x: base.x + (d.x * kd + p.x * kp) * L, y: base.y + (d.y * kd + p.y * kp) * L, z: base.z + z * L });

  const pts = new Array(21);
  pts[0] = W;
  const columnas = { indice: [5, 0.95, 0.35], medio: [9, 1.0, 0], anular: [13, 0.95, -0.3], menique: [17, 0.85, -0.55] };
  for (const [nombre, [i, kd, kp]] of Object.entries(columnas)) {
    const mcp = en(W, kd, kp * s);
    pts[i] = mcp;
    if (D[nombre] === 'e') {
      pts[i + 1] = en(mcp, 0.45, 0, -0.02);
      pts[i + 2] = en(mcp, 0.73, 0, -0.03);
      pts[i + 3] = en(mcp, 0.98, 0, -0.04);
    } else {                                              // doblado: la punta regresa hacia la palma
      pts[i + 1] = en(mcp, 0.32, 0, -0.08);
      pts[i + 2] = en(mcp, 0.18, 0, -0.22);
      pts[i + 3] = en(mcp, 0.04, 0, -0.18);
    }
  }
  // Pulgar
  pts[1] = en(W, 0.22, 0.28 * s);
  pts[2] = en(W, 0.42, 0.55 * s);
  const mcp2 = pts[2];
  if (D.pulgar === 'e') {
    pts[3] = en(mcp2, 0.15, 0.27 * s);
    pts[4] = en(mcp2, 0.3, 0.55 * s);
  } else if (D.pulgar === 'arriba') {                     // pulgar apuntando hacia ARRIBA en la imagen
    pts[3] = { x: mcp2.x, y: mcp2.y - 0.3 * L, z: mcp2.z };
    pts[4] = { x: mcp2.x, y: mcp2.y - 0.6 * L, z: mcp2.z };
  } else if (D.pulgar === 'pinza') {                      // punta del pulgar junto a la punta del índice
    const t8 = pts[8];
    pts[4] = { x: t8.x + p.x * 0.05 * L * s, y: t8.y + p.y * 0.05 * L * s, z: t8.z };
    pts[3] = { x: (mcp2.x + pts[4].x) / 2 + p.x * 0.12 * L * s, y: (mcp2.y + pts[4].y) / 2 + p.y * 0.12 * L * s, z: mcp2.z };
  } else {                                                // doblado sobre la palma
    pts[3] = en(mcp2, 0.25, -0.1 * s, -0.05);
    pts[4] = en(mcp2, 0.45, -0.32 * s, -0.08);
  }
  // A coordenadas de MediaPipe (cámara frontal sin espejar)
  return pts.map((q) => ({ x: 1 - q.x / aspecto, y: q.y, z: q.z / aspecto }));
}

/** Resultado con la forma de HandLandmarkerResult. etiquetas: la de la persona por defecto. */
export function resultado(...manos) {
  return {
    landmarks: manos.map((m) => m.puntos),
    handedness: manos.map((m) => [{ categoryName: m.etiqueta, displayName: m.etiqueta, score: m.score ?? 0.97, index: 0 }]),
  };
}

export const izquierda = (opts = {}) => ({ puntos: mano({ ...opts, lado: 'izquierda', centro: opts.centro || { x: 0.3, y: 0.75 } }), etiqueta: opts.etiqueta || 'Left' });
export const derecha = (opts = {}) => ({ puntos: mano({ ...opts, lado: 'derecha', centro: opts.centro || { x: 0.7, y: 0.75 } }), etiqueta: opts.etiqueta || 'Right' });

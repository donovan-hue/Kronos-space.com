import { api } from "./apiClient";

/**
 * Lugares para las historias y las publicaciones.
 *
 * El servidor habla con OpenStreetMap (sin clave) y devuelve nombres reales con
 * sus coordenadas y su enlace a Google Maps. Si la búsqueda falla se devuelve
 * una lista vacía **con el motivo**, nunca un lugar inventado.
 */

export async function buscarLugares(consulta, { lat, lon } = {}) {
  const texto = String(consulta || "").trim();
  if (texto.length < 2) return { lugares: [], motivo: "" };

  try {
    const { data } = await api.get("/places/search", {
      params: { q: texto, ...(Number.isFinite(lat) && Number.isFinite(lon) ? { lat, lon } : {}) }
    });
    return { lugares: Array.isArray(data?.lugares) ? data.lugares : [], motivo: "" };
  } catch {
    return { lugares: [], motivo: "No se pudo buscar el lugar. Inténtalo otra vez." };
  }
}

/** Dónde estás ahora, con el nombre del sitio y los pueblos de alrededor. */
export async function lugarAqui(lat, lon) {
  try {
    const { data } = await api.get("/places/aqui", { params: { lat, lon } });
    return { lugar: data?.lugar || null, motivo: "" };
  } catch {
    return { lugar: null, motivo: "No se pudo leer tu ubicación. Inténtalo otra vez." };
  }
}

/** El enlace que abre el lugar en Google Maps, como en la captura. */
export function enlaceMapa(lugar) {
  if (!lugar) return "";
  if (lugar.googleUrl) return lugar.googleUrl;
  if (Number.isFinite(lugar.lat) && Number.isFinite(lugar.lon)) {
    return `https://www.google.com/maps/search/?api=1&query=${lugar.lat}%2C${lugar.lon}`;
  }
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(lugar.text || "")}`;
}

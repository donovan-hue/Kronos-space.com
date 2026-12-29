"use strict";

/**
 * Lugares para las historias y las publicaciones.
 *
 * El pendiente: «el icono de ubicación tiene que servir para poner una
 * dirección, un domicilio o un lugar que aparezca en el mapa».
 *
 * Se resuelve con OpenStreetMap (Nominatim): no pide clave ni tarjeta, y lo que
 * devuelve son nombres reales con coordenadas. Nada se inventa: si el servicio
 * no contesta, se responde con error y la persona lo ve.
 *
 * Dos reglas de convivencia con Nominatim, que es un servicio público:
 * - Un User-Agent que identifica la app, como piden sus términos.
 * - Caché en memoria de diez minutos, para no repetir la misma búsqueda.
 */

const express = require("express");

const auth = require("../../middleware/auth");
const { requireUser } = require("../../middleware/permissions");

const router = express.Router();

const NOMINATIM = "https://nominatim.openstreetmap.org";
const USER_AGENT = "Kronos/1.0 (+https://kronos.space; contacto@kronos.space)";
const TTL_MS = 10 * 60 * 1000;
const MAX_CACHE = 200;
const MAX_RESULTADOS = 8;
const MIN_CONSULTA = 2;
const MAX_CONSULTA = 80;
const TIEMPO_LIMITE_MS = 7000;

/** Caché mínima: misma búsqueda, misma respuesta, sin volver a molestar. */
const cache = new Map();

function leerCache(clave) {
  const entrada = cache.get(clave);
  if (!entrada) return null;
  if (Date.now() - entrada.guardado > TTL_MS) {
    cache.delete(clave);
    return null;
  }
  return entrada.valor;
}

function guardarCache(clave, valor) {
  if (cache.size >= MAX_CACHE) {
    const masVieja = cache.keys().next().value;
    cache.delete(masVieja);
  }
  cache.set(clave, { valor, guardado: Date.now() });
}

function texto(valor) {
  return typeof valor === "string" ? valor.trim() : "";
}

/**
 * De la respuesta cruda de Nominatim a lo que pinta la app: nombre corto,
 * la cadena de sitio (pueblo, ciudad, estado, país) y el enlace a Google Maps,
 * que es donde la persona espera verlo.
 */
function construirLugar(fila) {
  if (!fila || typeof fila !== "object") return null;

  const lat = Number(fila.lat);
  const lon = Number(fila.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;

  const direccion = fila.address && typeof fila.address === "object" ? fila.address : {};
  const partes = String(fila.display_name || "")
    .split(",")
    .map((parte) => parte.trim())
    .filter(Boolean);

  const nombre = texto(fila.name) || partes[0] || "";
  if (!nombre) return null;

  // Los pueblos de alrededor, en orden: colonia, ciudad, estado, país.
  const cadena = [
    direccion.suburb || direccion.neighbourhood || direccion.hamlet || direccion.village,
    direccion.town || direccion.city || direccion.municipality,
    direccion.state,
    direccion.country
  ]
    .map(texto)
    .filter(Boolean)
    .filter((parte, indice, lista) => lista.indexOf(parte) === indice);

  return {
    id: texto(fila.osm_id) ? `${texto(fila.osm_type) || "n"}${texto(fila.osm_id)}` : `${lat},${lon}`,
    nombre: nombre.slice(0, 120),
    direccion: partes.join(", ").slice(0, 240),
    cadena: cadena.slice(0, 4),
    lat,
    lon,
    tipo: texto(fila.type) || texto(fila.category) || "lugar",
    googleUrl: `https://www.google.com/maps/search/?api=1&query=${lat}%2C${lon}`
  };
}

function coordenadas(valor, limite) {
  const numero = Number(valor);
  if (!Number.isFinite(numero) || Math.abs(numero) > limite) return null;
  return numero;
}

async function pedirNominatim(ruta, parametros) {
  const url = new URL(`${NOMINATIM}${ruta}`);
  Object.entries(parametros).forEach(([clave, valor]) => {
    if (valor !== undefined && valor !== null && valor !== "") url.searchParams.set(clave, String(valor));
  });

  const respuesta = await fetch(url, {
    headers: { "User-Agent": USER_AGENT, "Accept-Language": "es", Accept: "application/json" },
    signal: AbortSignal.timeout(TIEMPO_LIMITE_MS)
  });

  if (!respuesta.ok) throw new Error(`Nominatim respondió ${respuesta.status}`);
  return respuesta.json();
}

/**
 * GET /api/places/search?q=…&lat=&lon= — buscar una dirección o un lugar.
 * Las coordenadas, si vienen, solo ayudan a ordenar cerca de ti.
 */
router.get("/search", auth, requireUser, async (req, res) => {
  const consulta = texto(req.query.q).slice(0, MAX_CONSULTA);
  if (consulta.length < MIN_CONSULTA) {
    return res.status(400).json({ error: `Escribe al menos ${MIN_CONSULTA} letras.` });
  }

  const lat = coordenadas(req.query.lat, 90);
  const lon = coordenadas(req.query.lon, 180);
  const clave = `q:${consulta.toLowerCase()}:${lat ?? ""}:${lon ?? ""}`;

  const enCache = leerCache(clave);
  if (enCache) return res.json({ lugares: enCache, cacheado: true });

  try {
    const filas = await pedirNominatim("/search", {
      q: consulta,
      format: "jsonv2",
      addressdetails: 1,
      limit: MAX_RESULTADOS,
      "accept-language": "es",
      ...(lat !== null && lon !== null ? { viewbox: `${lon - 1},${lat + 1},${lon + 1},${lat - 1}`, bounded: 0 } : {})
    });

    const lugares = (Array.isArray(filas) ? filas : []).map(construirLugar).filter(Boolean);
    guardarCache(clave, lugares);
    return res.json({ lugares, cacheado: false });
  } catch (error) {
    console.error("PLACES_SEARCH_ERROR:", error.message);
    return res.status(503).json({ error: "No se pudo buscar el lugar. Inténtalo otra vez." });
  }
});

/**
 * GET /api/places/aqui?lat=&lon= — dónde estás ahora, con el nombre del lugar
 * y los pueblos de alrededor. Es lo que pinta el botón «Activar».
 */
router.get("/aqui", auth, requireUser, async (req, res) => {
  const lat = coordenadas(req.query.lat, 90);
  const lon = coordenadas(req.query.lon, 180);
  if (lat === null || lon === null) {
    return res.status(400).json({ error: "Faltan las coordenadas." });
  }

  const clave = `aqui:${lat.toFixed(3)}:${lon.toFixed(3)}`;
  const enCache = leerCache(clave);
  if (enCache) return res.json({ lugar: enCache, cacheado: true });

  try {
    const fila = await pedirNominatim("/reverse", {
      lat,
      lon,
      format: "jsonv2",
      addressdetails: 1,
      zoom: 16,
      "accept-language": "es"
    });

    const lugar = construirLugar(fila);
    if (!lugar) return res.status(404).json({ error: "Ahí no hay un lugar con nombre." });

    guardarCache(clave, lugar);
    return res.json({ lugar, cacheado: false });
  } catch (error) {
    console.error("PLACES_AQUI_ERROR:", error.message);
    return res.status(503).json({ error: "No se pudo leer tu ubicación. Inténtalo otra vez." });
  }
});

module.exports = router;
module.exports.construirLugar = construirLugar;
module.exports.parseConsulta = (valor) => texto(valor).slice(0, MAX_CONSULTA);
module.exports.limpiarCache = () => cache.clear();

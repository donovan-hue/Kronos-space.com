const express = require("express");
const mongoose = require("mongoose");
const { mediaUrlsOf, purgeUnreferencedMedia } = require("../../config/mediaLifecycle");

const Post = require("./Post");
const User = require("../users/User");
const Circle = require("../circles/Circle");
const auth = require("../../middleware/auth");
const { requireUser } = require("../../middleware/permissions");
const requireFeatureFlag = require("../../middleware/featureFlag");
const { handleMediaUpload } = require("../../middleware/upload");
const { saveBuffer, respondUploadError } = require("../../config/storage");
const { findUnauthorizedUpload } = require("../../middleware/mediaAcl");
const { notifySafely } = require("../notifications/notification.service");
const {
  Block,
  canInteract,
  feedConstraints,
  isGloballyHidden,
  isModerator
} = require("../moderation/moderation.service");
const {
  AUDIENCE_TYPES,
  normalizeAudience,
  loadViewerScope,
  withAudienceFilter,
  canViewPost
} = require("./audience.service");
const { hydrateVisibleReposts } = require("./repostHydration");
const { extractHashtags, normalizeHashtagQuery } = require("./hashtag.service");

const { validId, parsePagination } = require("../../utils/queryHelpers");

const router = express.Router();
const profilePostFilter = require("./profilePostFilter");
const { exigeCorreoVerificado, decidirPublicacion } = require("../../config/postingPolicy");

const FEED_LIMIT = 50;
const DEFAULT_PAGE_LIMIT = 20;
const MAX_POST_LENGTH = 5000;
const MAX_COMMENT_LENGTH = 1000;
const MAX_ALT_LENGTH = 500;
const MAX_CAROUSEL_ITEMS = 4;
const MAX_POLL_OPTIONS = 6;
const MAX_POLL_DURATION_DAYS = 30;
const MAX_EVENT_TITLE = 160;
const MAX_EVENT_DESCRIPTION = 1000;
const MAX_EVENT_LOCATION = 300;
// Fase 7 — linaje creativo. "remix" solo puede fijarlo el endpoint de
// remix (atribución verificada); los flujos de Kairos declaran su tool.
const LINEAGE_TOOLS = ["remix", "kairos-image", "kairos-video", "kairos-script"];
const EMPTY_MEDIA = { url: "", type: "", mimeType: "", size: 0, alt: "", posterUrl: "", width: 0, height: 0, orientation: "", focalPoint: { x: 0.5, y: 0.5 }, music: null, edit: null };

// FASE 2 (restos) — punto focal persistente: coordenadas relativas 0..1
// que dicen qué parte de la imagen debe verse al recortar por CSS.
function parseFocalPoint(raw) {
  if (!raw || typeof raw !== "object") return { x: 0.5, y: 0.5 };
  const clamp = (value) => {
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) return 0.5;
    return Math.min(1, Math.max(0, parsed));
  };
  return { x: clamp(raw.x), y: clamp(raw.y) };
}

const AUTHOR_FIELDS = "username displayName avatar";
const COMMENT_USER_FIELDS = "username displayName avatar";

/**
 * Preferencias de feed del espectador.
 *
 * FASE 7 — acepta el documento que ya leyó `loadViewerScope` (`scope.viewer`)
 * para no repetir `User.findById` dentro de la misma petición. Sin argumento
 * mantiene el comportamiento histórico.
 */
/**
 * `?mode=` del cliente: cambio de vista puntual sin tocar la preferencia
 * guardada. Se valida contra la misma lista que la preferencia para que no
 * exista una segunda forma (sin validar) de elegir el modo del feed.
 */
const FEED_MODES = ["latest", "following", "interests"];

function requestedFeedMode(query = {}) {
  const raw = typeof query.mode === "string" ? query.mode.trim().toLowerCase() : "";
  return FEED_MODES.includes(raw) ? raw : "";
}

async function getFeedPreferences(viewerId, prefetchedViewer = undefined, requestedMode = "") {
  const fallback = { mode: requestedMode || "latest", interests: [], following: [] };
  if (prefetchedViewer === undefined && mongoose.connection.readyState !== 1) return fallback;
  const user = prefetchedViewer !== undefined
    ? prefetchedViewer
    : await User.findById(viewerId).select("following preferences.feed").lean();
  const feed = user?.preferences?.feed || {};
  return {
    // El modo pedido por la URL manda sobre la preferencia guardada: cambiar
    // de pestaña es una acción de la sesión, no una reescritura del perfil.
    mode: requestedMode || (FEED_MODES.includes(feed.mode) ? feed.mode : "latest"),
    interests: Array.isArray(feed.interests) ? feed.interests : [],
    following: Array.isArray(user?.following) ? user.following : []
  };
}

function applyFeedPreferences(filter, viewerId, preferences) {
  if (preferences.mode === "following") {
    const excluded = new Set(
      (Array.isArray(filter.author?.$nin) ? filter.author.$nin : []).map((id) => String(id))
    );
    const allowed = [viewerId, ...preferences.following].filter(
      (id) => String(id) === String(viewerId) || !excluded.has(String(id))
    );
    return { ...filter, author: { $in: allowed } };
  }
  if (preferences.mode === "interests" && preferences.interests.length) {
    if (Object.prototype.hasOwnProperty.call(filter, "hashtags")) {
      return {
        ...filter,
        $and: [...(Array.isArray(filter.$and) ? filter.$and : []), { hashtags: { $in: preferences.interests } }]
      };
    }
    return { ...filter, hashtags: { $in: preferences.interests } };
  }
  return filter;
}

function recommendationReason(post, viewerId, preferences) {
  const authorId = String(post.author?._id || post.author || "");
  if (authorId === String(viewerId)) return "Tu publicación";
  const tags = Array.isArray(post.hashtags) ? post.hashtags : [];
  const matchingInterest = preferences.interests.find((interest) => tags.includes(interest));
  if (matchingInterest) return `Relacionado con #${matchingInterest}`;
  if (preferences.mode === "following") return "De las personas que sigues";
  return "Reciente en tu red";
}

function normalizeFeedPosts(posts, viewerId, preferences) {
  return posts.map((post) => ({
    ...normalizePost(post, viewerId),
    recommendationReason: recommendationReason(post, viewerId, preferences)
  }));
}

function validMediaUrl(url) {
  return url.startsWith("/uploads/") || /^https?:\/\//i.test(url);
}

const MAX_SUBTITLE_VTT_LENGTH = 100000;

function parseVideoVariants(rawVariants) {
  if (!Array.isArray(rawVariants)) return [];
  const validResolutions = ["1080p", "720p", "480p", "original"];
  return rawVariants
    .filter((v) => {
      if (!v || typeof v !== "object" || !validResolutions.includes(v.resolution)) return false;
      const url = typeof v.url === "string" ? v.url.trim() : "";
      return Boolean(url) && url.length <= 2000 && validMediaUrl(url);
    })
    .map((v) => ({
      resolution: v.resolution,
      url: String(v.url).trim(),
      mimeType: String(v.mimeType || "video/mp4").trim(),
      size: Number(v.size) || 0,
      bitrate: Number(v.bitrate) || 0
    }));
}

function parseSubtitles(rawSubtitles) {
  if (!Array.isArray(rawSubtitles)) return [];
  return rawSubtitles
    .map((s) => {
      if (!s || typeof s !== "object") return null;
      const rawUrl = typeof s.url === "string" ? s.url.trim() : "";
      const url = rawUrl && rawUrl.length <= 2000 && validMediaUrl(rawUrl) ? rawUrl : "";
      const vttContent = typeof s.vttContent === "string"
        ? s.vttContent.trim().slice(0, MAX_SUBTITLE_VTT_LENGTH)
        : "";
      if (!url && !vttContent) return null;
      return {
        lang: String(s.lang || "es-MX").trim().slice(0, 10),
        label: String(s.label || "Español (México)").trim().slice(0, 60),
        url,
        autoGenerated: Boolean(s.autoGenerated !== false),
        approved: Boolean(s.approved),
        vttContent
      };
    })
    .filter(Boolean);
}

/* ---------- Subtítulos desde texto ----------
   `PATCH /:postId/subtitles` aceptaba pistas ya hechas (url o vttContent),
   pero nada las producía: el compositor mandaba `subtitles: []` y el `<track>`
   del reproductor nunca aparecía. Este generador evita que el autor tenga que
   escribir WebVTT a mano y, sobre todo, evita que se cuele un archivo que el
   navegador descarta entero por un `<` suelto. */

const VTT_MAX_LINEAS = 60;
const VTT_MAX_CARACTERES = 4000;
const VTT_MAX_LINEA = 90;

function vttMarca(segundos) {
  const totalMs = Math.round(Math.max(0, Number(segundos) || 0) * 1000);
  const dos = (n) => String(n).padStart(2, "0");
  return `${dos(Math.floor(totalMs / 3600000))}:${dos(Math.floor((totalMs % 3600000) / 60000))}:${dos(Math.floor((totalMs % 60000) / 1000))}.${String(totalMs % 1000).padStart(3, "0")}`;
}

function vttEscapar(texto) {
  return String(texto || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function lineasDeSubtitulo(texto, maximo = VTT_MAX_LINEA) {
  const lineas = String(texto || "").split(/\r?\n+/).map((l) => l.trim()).filter(Boolean);
  const salida = [];
  for (const linea of lineas) {
    if (linea.length <= maximo) { salida.push(linea); continue; }
    let actual = "";
    for (const palabra of linea.split(/\s+/)) {
      if (!actual) { actual = palabra; continue; }
      if (`${actual} ${palabra}`.length <= maximo) { actual = `${actual} ${palabra}`; continue; }
      salida.push(actual);
      actual = palabra;
    }
    if (actual) salida.push(actual);
  }
  return salida.slice(0, VTT_MAX_LINEAS);
}

/**
 * Texto del autor → WebVTT. Devuelve `""` si no hay nada que subtitular.
 * Reparte la duración del video en proporción al largo de cada línea, con un
 * mínimo legible por subtítulo.
 */
function vttDesdeTexto(texto, duracion = 0) {
  const lineas = lineasDeSubtitulo(String(texto || "").slice(0, VTT_MAX_CARACTERES));
  if (!lineas.length) return "";

  const total = Number(duracion) > 0 ? Number(duracion) : lineas.length * 3;
  const largoTotal = lineas.reduce((suma, linea) => suma + Math.max(10, linea.length), 0);
  let cursor = 0;

  const bloques = lineas.map((linea, indice) => {
    const peso = Math.max(10, linea.length) / largoTotal;
    const bruto = Math.max(1.2, Math.min(total, total * peso));
    const inicio = Math.min(cursor, total);
    const fin = indice === lineas.length - 1 ? total : Math.min(total, inicio + bruto);
    cursor = Math.max(inicio + 0.5, fin);
    const seguro = Math.min(total, Math.max(cursor, inicio + 0.5));
    return `${indice + 1}\n${vttMarca(inicio)} --> ${vttMarca(seguro)}\n${vttEscapar(linea)}`;
  });

  return `WEBVTT\n\n${bloques.join("\n\n")}\n`;
}

function parseTrim(rawTrim) {
  if (!rawTrim || typeof rawTrim !== "object") return { start: 0, end: 0, muted: false };
  const start = Math.max(0, Number(rawTrim.start) || 0);
  const end = Math.max(0, Number(rawTrim.end) || 0);
  const muted = Boolean(rawTrim.muted);
  return { start, end, muted };
}

/* ---------- Música y receta del estudio ----------
   Hasta ahora la lista blanca de `parseMedia` reconstruía el objeto media y
   tiraba `music` y `edit` en silencio: el usuario elegía pista y ajustes, y
   al guardar no quedaba nada. Estas dos funciones los validan y los dejan
   pasar, con los mismos topes que el motor del estudio (src/lib/mediaStudio.js). */

const MEDIDAS_ESTUDIO = ["original", "1:1", "4:5", "9:16", "16:9", "3:1"];
const POSICIONES_TEXTO = ["arriba", "centro", "abajo"];
const LIMITES_AJUSTE = {
  brillo: [0.5, 1.5],
  contraste: [0.5, 1.5],
  saturacion: [0, 2],
  calidez: [-0.3, 0.3],
  exposicion: [-0.4, 0.4],
  desenfoque: [0, 4],
  vineta: [0, 1],
  grano: [0, 1]
};
const AJUSTES_BASE = {
  brillo: 1,
  contraste: 1,
  saturacion: 1,
  calidez: 0,
  exposicion: 0,
  desenfoque: 0,
  vineta: 0,
  grano: 0
};

function limitar(valor, [minimo, maximo], porDefecto) {
  const numero = Number(valor);
  if (!Number.isFinite(numero)) return porDefecto;
  return Math.min(maximo, Math.max(minimo, numero));
}

function esUrlDeMusica(url) {
  // La música se sirve del almacén del sitio (catálogo o pista propia).
  // Nunca se acepta un archivo de un servidor de terceros pegado a mano.
  return typeof url === "string" && url.trim().startsWith("/uploads/music/");
}

function parseMusic(raw) {
  if (raw === undefined || raw === null) return { music: null };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { error: "La música no es válida" };

  const trackId = typeof raw.trackId === "string" ? raw.trackId.trim().slice(0, 64) : "";
  const url = typeof raw.url === "string" ? raw.url.trim() : "";
  if (url && (url.length > 2000 || !esUrlDeMusica(url))) {
    return { error: "La música debe ser un archivo del propio sitio (/uploads/music/)" };
  }
  // Sin pista ni archivo no hay música: ausente, no un objeto vacío.
  if (!trackId && !url) return { music: null };

  const inicio = Math.max(0, Number(raw.inicio) || 0);
  const finBruto = Number(raw.fin);
  const fin = Number.isFinite(finBruto) && finBruto > 0 ? Math.max(inicio, finBruto) : 0;
  const volumen = limitar(raw.volumen, [0, 1], 0.8);
  // Los fundidos no rebasan la mitad del corte (misma regla que el motor del
  // estudio): un fundido más largo que la mitad se comería la pista entera.
  const largo = fin > inicio ? fin - inicio : 0;
  const topeFundido = largo > 0 ? largo / 2 : 5;
  const fundidoEntrada = limitar(raw.fundidoEntrada, [0, topeFundido], 0);
  const fundidoSalida = limitar(raw.fundidoSalida, [0, topeFundido], 0);

  return {
    music: {
      trackId,
      titulo: typeof raw.titulo === "string" ? raw.titulo.trim().slice(0, 160) : "",
      autor: typeof raw.autor === "string" ? raw.autor.trim().slice(0, 160) : "",
      url,
      tipo: raw.tipo === "catalogo" || raw.tipo === "propia" ? raw.tipo : (trackId && !url ? "catalogo" : "propia"),
      inicio: Number(inicio.toFixed(2)),
      fin: Number(fin.toFixed(2)),
      volumen: Number(volumen.toFixed(2)),
      fundidoEntrada: Number(fundidoEntrada.toFixed(2)),
      fundidoSalida: Number(fundidoSalida.toFixed(2))
    }
  };
}

/* Voz en off de la pieza: una toma de voz subida por el usuario
   (/uploads/voices/...) que suena sobre el video, con su volumen, su punto
   de entrada en la pieza y fundidos. También acepta una voz del catálogo
   (con trackId), igual que la música propia o del catálogo. */
function parseVoz(raw) {
  if (raw === undefined || raw === null) return { voz: null };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { error: "La voz en off no es válida" };

  const voiceId = typeof raw.voiceId === "string" ? raw.voiceId.trim().slice(0, 60) : "";
  const url = typeof raw.url === "string" ? raw.url.trim() : "";
  if (!voiceId && !url) return { voz: null };
  if (url.length > 2000 || (url && !validMediaUrl(url))) return { error: "URL de voz no válida" };

  const inicio = Math.max(0, Number(raw.inicio) || 0);
  const finBruto = Number(raw.fin);
  const fin = Number.isFinite(finBruto) && finBruto > 0 ? Math.max(inicio, finBruto) : 0;
  const volumen = limitar(raw.volumen, [0, 1], 1);
  // Los fundidos no rebasan la mitad de la toma, igual que en la música: un
  // fundido más largo se comería la voz entera.
  const largo = fin > inicio ? fin - inicio : 0;
  const topeFundido = largo > 0 ? largo / 2 : 5;
  const fundidoEntrada = limitar(raw.fundidoEntrada, [0, topeFundido], 0);
  const fundidoSalida = limitar(raw.fundidoSalida, [0, topeFundido], 0);

  return {
    voz: {
      voiceId,
      nombre: typeof raw.nombre === "string" ? raw.nombre.trim().slice(0, 160) : "",
      url,
      tipo: raw.tipo === "catalogo" || raw.tipo === "propia" ? raw.tipo : (voiceId && !url ? "catalogo" : "propia"),
      inicio: Number(inicio.toFixed(2)),
      fin: Number(fin.toFixed(2)),
      volumen: Number(volumen.toFixed(2)),
      fundidoEntrada: Number(fundidoEntrada.toFixed(2)),
      fundidoSalida: Number(fundidoSalida.toFixed(2))
    }
  };
}

const LIMITE_CLIPS = 12;
const TIPOS_CLIP = ["video", "image"];
// La velocidad abarca la cámara lenta (0.25x y 0.5x) y el avance rápido.
const VELOCIDAD_MINIMA = 0.25;
const VELOCIDAD_MAXIMA = 4;
const TRANSICIONES_CLIP = ["corte", "fundido", "negro", "blanco", "barrido", "acercar"];

/* Línea de tiempo del estudio: los clips en orden, cada uno con su archivo
   y su tramo. Solo se aceptan archivos del propio sitio, como en el resto
   del media. */
function parseClips(raw) {
  if (raw === undefined || raw === null) return { clips: [] };
  if (!Array.isArray(raw)) return { error: "La línea de tiempo debe enviarse como lista" };
  if (raw.length > LIMITE_CLIPS) return { error: `La línea de tiempo no puede pasar de ${LIMITE_CLIPS} clips` };

  const clips = [];
  for (const pieza of raw) {
    if (!pieza || typeof pieza !== "object") return { error: "Un clip de la línea de tiempo no es válido" };
    const url = typeof pieza.url === "string" ? pieza.url.trim() : "";
    if (!url) return { error: "Cada clip de la línea de tiempo necesita su archivo" };
    if (url.length > 2000 || !validMediaUrl(url)) return { error: "URL de clip no válida" };
    const duracion = Math.max(0, Number(pieza.duracion) || 0);
    if (!Number.isFinite(duracion) || (pieza.tipo === "image" && duracion < 0.1)) return { error: "Cada imagen de la línea de tiempo necesita una duración positiva" };
    const inicioBruto = Math.max(0, Number(pieza.inicio) || 0);
    const finBruto = Number(pieza.fin);
    // El tramo invertido se rechaza antes de acotar: si el usuario puso el fin
    // antes del inicio, esto es un error suyo, no algo que se arregle solo.
    if (Number.isFinite(finBruto) && finBruto > 0 && finBruto < inicioBruto) {
      return { error: "Un clip de la línea de tiempo termina antes de empezar" };
    }
    const inicio = Math.min(inicioBruto, duracion || Infinity);
    const fin = Number.isFinite(finBruto) && finBruto > 0
      ? Math.min(Math.max(inicio, finBruto), duracion || Infinity)
      : duracion;
    const velocidad = Number(limitar(pieza.velocidad, [VELOCIDAD_MINIMA, VELOCIDAD_MAXIMA], 1).toFixed(3));
    const transicionRaw = pieza.transicion && typeof pieza.transicion === "object" ? pieza.transicion : {};
    const tipoTransicion = TRANSICIONES_CLIP.includes(transicionRaw.tipo) ? transicionRaw.tipo : "corte";
    // Una transición no puede comerse las tomas que une: el tope es la mitad
    // de la más corta de las dos, medido en tiempo ya montado.
    const largoPrevio = clips.length
      ? Math.max(0, clips[clips.length - 1].fin - clips[clips.length - 1].inicio) / clips[clips.length - 1].velocidad
      : 0;
    const largoSiguiente = Math.max(0, (fin || duracion) - inicio) / velocidad;
    const topeTransicion = clips.length ? Math.min(largoPrevio, largoSiguiente) / 2 : 0;
    const duracionTransicion = tipoTransicion === "corte"
      ? 0
      : limitar(transicionRaw.duracion, [0, topeTransicion], 0);

    clips.push({
      url,
      tipo: TIPOS_CLIP.includes(pieza.tipo) ? pieza.tipo : "video",
      duracion: Number(duracion.toFixed(2)),
      inicio: Number(inicio.toFixed(2)),
      fin: Number((fin || duracion).toFixed(2)),
      velocidad,
      transicion: {
        tipo: tipoTransicion,
        duracion: Number(duracionTransicion.toFixed(2))
      }
    });
  }
  return { clips };
}

function parseEdit(raw) {
  if (raw === undefined || raw === null) return { edit: null };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { error: "La receta de edición no es válida" };

  const medida = MEDIDAS_ESTUDIO.includes(raw.medida) ? raw.medida : "original";
  const corte = raw.corte && typeof raw.corte === "object" ? raw.corte : {};
  const inicio = Math.max(0, Number(corte.inicio) || 0);
  const finBruto = Number(corte.fin);
  const fin = Number.isFinite(finBruto) && finBruto > 0 ? finBruto : 0;
  if (fin && fin < inicio) return { error: "El fin del corte va antes del inicio" };

  const filtro = raw.filtro && typeof raw.filtro === "object" ? raw.filtro : {};
  const ajustesRaw = raw.ajustes && typeof raw.ajustes === "object" ? raw.ajustes : {};
  const ajustes = {};
  for (const clave of Object.keys(AJUSTES_BASE)) {
    ajustes[clave] = Number(limitar(ajustesRaw[clave], LIMITES_AJUSTE[clave], AJUSTES_BASE[clave]).toFixed(3));
  }

  const textoRaw = raw.texto && typeof raw.texto === "object" ? raw.texto : {};
  const contenido = typeof textoRaw.contenido === "string" ? textoRaw.contenido.trim().slice(0, 140) : "";
  const color = /^#[0-9a-fA-F]{6}$/.test(String(textoRaw.color || "")) ? textoRaw.color : "#ffffff";

  // Una toma única con velocidad editada conserva la misma estructura de
  // clips; la toma normal sigue usando el formato anterior.
  const conLinea = Array.isArray(raw.clips) && (raw.clips.length > 1 || (raw.clips.length === 1 && Number(raw.clips[0]?.velocidad ?? 1) !== 1));
  const linea = parseClips(conLinea ? raw.clips : null);
  if (linea.error) return linea;

  const voz = parseVoz(raw.voz);
  if (voz.error) return voz;
  // La duración total es la de la pieza ya montada: el tramo repartido entre
  // la velocidad, así que una toma a 0.5x cuenta el doble y a 2x la mitad.
  const duracionTotal = linea.clips.length > 0
    ? Number(
        linea.clips
          .reduce((suma, clip) => suma + (clip.tipo === "image" ? clip.duracion : Math.max(0, clip.fin - clip.inicio) / clip.velocidad), 0)
          .toFixed(2)
      )
    : 0;

  return {
    edit: {
      version: Math.min(10, Math.max(1, Math.trunc(Number(raw.version) || 1))),
      medida,
      corte: {
        inicio: Number(inicio.toFixed(2)),
        fin: Number(fin.toFixed(2)),
        silenciar: Boolean(corte.silenciar)
      },
      filtro: {
        id: typeof filtro.id === "string" ? filtro.id.trim().slice(0, 40) : "",
        intensidad: Number(limitar(filtro.intensidad, [0, 1], 1).toFixed(3)),
        // El CSS combinado lo produce el estudio; aquí solo se acota para que
        // no entre una hoja de estilos por este campo.
        css: typeof filtro.css === "string" ? filtro.css.trim().slice(0, 300) : ""
      },
      ajustes,
      texto: {
        contenido,
        posicion: POSICIONES_TEXTO.includes(textoRaw.posicion) ? textoRaw.posicion : contenido ? "abajo" : "",
        tamano: Number(limitar(textoRaw.tamano, [0.6, 2], 1).toFixed(2)),
        color,
        fondo: textoRaw.fondo === undefined ? true : Boolean(textoRaw.fondo)
      },
      // Incluye también la toma única con velocidad propia.
      ...(linea.clips.length > 0 ? { clips: linea.clips, duracionTotal } : {}),
      // La voz en off sí se guarda con una sola toma: es una pista más.
      ...(voz.voz ? { voz: voz.voz } : {})
    }
  };
}

function parseMedia(raw, { allowVideo = true } = {}) {
  if (!raw || typeof raw !== "object") return { media: { ...EMPTY_MEDIA } };
  const url = typeof raw.url === "string" ? raw.url.trim() : "";
  if (!url) return { media: { ...EMPTY_MEDIA } };
  if (url.length > 2000) return { error: "URL de media demasiado larga" };
  if (!validMediaUrl(url)) return { error: "URL de media no válida" };

  const mimeType = typeof raw.mimeType === "string" ? raw.mimeType.slice(0, 100) : "";
  const isVideo = raw.type === "video" || mimeType.startsWith("video/");
  if (!allowVideo && isVideo) return { error: "El carrusel solo acepta imágenes" };
  const mediaType = allowVideo && isVideo ? "video" : "image";
  const posterUrl = typeof raw.posterUrl === "string" ? raw.posterUrl.trim() : "";
  if (posterUrl && mediaType !== "video") return { error: "Solo los videos pueden tener portada" };
  if (posterUrl && (posterUrl.length > 2000 || !validMediaUrl(posterUrl))) {
    return { error: "URL de portada no válida" };
  }
  const rawSize = Number(raw.size);
  const maxSize = mediaType === "video" ? 50 * 1024 * 1024 : 10 * 1024 * 1024;
  const rawWidth = Math.trunc(Number(raw.width));
  const rawHeight = Math.trunc(Number(raw.height));
  const width = Number.isFinite(rawWidth) && rawWidth > 0 && rawWidth <= 100000 ? rawWidth : 0;
  const height = Number.isFinite(rawHeight) && rawHeight > 0 && rawHeight <= 100000 ? rawHeight : 0;
  const orientation = width && height
    ? width > height ? "horizontal" : height > width ? "vertical" : "square"
    : "";

  // No se fabrican variantes 720p/480p a partir de la misma URL. Solo un
  // transcodificador real puede publicar esas salidas; hasta que exista esa
  // integración el reproductor usa `media.url` como original y `variants`
  // permanece vacío.
  const variants = [];
  const subtitles = mediaType === "video" ? parseSubtitles(raw.subtitles) : [];
  const trim = mediaType === "video" ? parseTrim(raw.trim) : { start: 0, end: 0, muted: false };
  const duration = mediaType === "video" ? Math.max(0, Number(raw.duration) || 0) : 0;
  const processingStatus = mediaType === "video" ? "ready" : "ready";

  // La música y la receta son del medio principal (la foto o el video de la
  // publicación), no de cada elemento del carrusel.
  const musica = allowVideo ? parseMusic(raw.music) : { music: null };
  if (musica.error) return musica;
  const receta = allowVideo ? parseEdit(raw.edit) : { edit: null };
  if (receta.error) return receta;

  return {
    media: {
      url,
      type: mediaType,
      mimeType,
      size: Number.isFinite(rawSize) ? Math.min(rawSize, maxSize) : 0,
      alt: typeof raw.alt === "string" ? raw.alt.trim().slice(0, MAX_ALT_LENGTH) : "",
      posterUrl: mediaType === "video" ? posterUrl : "",
      width,
      height,
      orientation,
      focalPoint: parseFocalPoint(raw.focalPoint),
      variants,
      subtitles,
      trim,
      duration,
      processingStatus,
      music: musica.music,
      edit: receta.edit
    }
  };
}

function parseMediaItems(rawItems) {
  if (rawItems === undefined) return { mediaItems: [] };
  if (!Array.isArray(rawItems)) return { error: "El carrusel debe enviarse como lista" };
  const items = rawItems.filter(Boolean);
  if (items.length > MAX_CAROUSEL_ITEMS) return { error: `El carrusel no puede superar ${MAX_CAROUSEL_ITEMS} imágenes` };

  const mediaItems = [];
  for (const raw of items) {
    const parsed = parseMedia(raw, { allowVideo: false });
    if (parsed.error) return parsed;
    if (parsed.media.url) mediaItems.push({ ...parsed.media, type: "image" });
  }
  return { mediaItems };
}

function parsePoll(raw) {
  if (raw === undefined || raw === null) return { poll: null };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { error: "La encuesta no es válida" };
  const question = typeof raw.question === "string" ? raw.question.trim() : "";
  const options = Array.isArray(raw.options)
    ? [...new Set(raw.options.map((item) => {
      if (typeof item === "string") return item.trim();
      return typeof item?.text === "string" ? item.text.trim() : "";
    }).filter(Boolean))]
    : [];
  if (!question) return { error: "La pregunta de la encuesta es obligatoria" };
  if (question.length > 200) return { error: "La pregunta no puede superar 200 caracteres" };
  if (options.length < 2 || options.length > MAX_POLL_OPTIONS) return { error: "La encuesta debe tener entre 2 y 6 opciones" };
  if (options.some((option) => option.length > 120)) return { error: "Cada opción no puede superar 120 caracteres" };
  let closesAt = null;
  if (raw.closesAt) {
    closesAt = new Date(raw.closesAt);
    if (Number.isNaN(closesAt.getTime())) return { error: "La fecha de cierre de la encuesta no es válida" };
    if (closesAt.getTime() <= Date.now()) return { error: "La encuesta debe cerrar en el futuro" };
    if (closesAt.getTime() > Date.now() + MAX_POLL_DURATION_DAYS * 24 * 60 * 60 * 1000) return { error: "La encuesta puede durar como máximo 30 días" };
  }
  return { poll: { question, options: options.map((text) => ({ text })), closesAt } };
}

function parseEvent(raw) {
  if (raw === undefined || raw === null) return { event: null };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { error: "El evento no es válido" };
  const title = typeof raw.title === "string" ? raw.title.trim() : "";
  const description = typeof raw.description === "string" ? raw.description.trim() : "";
  const timezone = typeof raw.timezone === "string" && raw.timezone.trim() ? raw.timezone.trim().slice(0, 64) : "UTC";
  const locationType = raw.locationType === "in_person" ? "in_person" : raw.locationType === "online" ? "online" : "";
  const location = typeof raw.location === "string" ? raw.location.trim() : "";
  if (!title || title.length > MAX_EVENT_TITLE) return { error: "El evento necesita un título de hasta 160 caracteres" };
  if (description.length > MAX_EVENT_DESCRIPTION) return { error: "La descripción del evento no puede superar 1000 caracteres" };
  if (!locationType) return { error: "El tipo de ubicación del evento no es válido" };
  if (location.length > MAX_EVENT_LOCATION) return { error: "La ubicación no puede superar 300 caracteres" };
  if (locationType === "in_person" && !location) return { error: "Indica la ubicación del evento presencial" };

  const startsAt = new Date(raw.startsAt);
  if (!raw.startsAt || Number.isNaN(startsAt.getTime()) || startsAt.getTime() <= Date.now()) {
    return { error: "El evento debe comenzar en una fecha futura" };
  }
  let endsAt = null;
  if (raw.endsAt) {
    endsAt = new Date(raw.endsAt);
    if (Number.isNaN(endsAt.getTime()) || endsAt.getTime() <= startsAt.getTime()) {
      return { error: "El cierre del evento debe ser posterior al inicio" };
    }
  }
  return { event: { title, description, startsAt, endsAt, timezone, locationType, location } };
}

function parsePostPayload(body = {}) {
  const content = typeof body.content === "string" ? body.content.trim() : "";
  if (content.length > MAX_POST_LENGTH) {
    return { error: "La publicación no puede superar 5000 caracteres" };
  }
  const audience = normalizeAudience(body.audience || "public");
  if (!audience) {
    return { error: `Audiencia no válida. Usa: ${AUDIENCE_TYPES.join(", ")}` };
  }
  const hashtags = extractHashtags(content);
  const parsedPoll = parsePoll(body.poll);
  if (parsedPoll.error) return parsedPoll;
  const parsedEvent = parseEvent(body.event);
  if (parsedEvent.error) return parsedEvent;

  const parsedItems = parseMediaItems(body.mediaItems);
  if (parsedItems.error) return parsedItems;
  let media = { ...EMPTY_MEDIA };
  const mediaItems = parsedItems.mediaItems;

  if (mediaItems.length) {
    media = mediaItems[0];
  } else if (body.media && typeof body.media === "object") {
    const parsed = parseMedia(body.media);
    if (parsed.error) return parsed;
    media = parsed.media;
  } else if (typeof body.mediaUrl === "string" && body.mediaUrl.trim()) {
    const parsed = parseMedia({ url: body.mediaUrl, alt: body.mediaAlt, type: "image" }, { allowVideo: false });
    if (parsed.error) return parsed;
    media = parsed.media;
  }

  const lineage = parseLineage(body.lineage);
  if (lineage.error) return lineage;

  return { content, media, mediaItems, audience, hashtags, poll: parsedPoll.poll, event: parsedEvent.event, lineage: lineage.value };
}

/**
 * Fase 7 — linaje creativo. La creación genérica solo acepta la
 * herramienta de procedencia y el etiquetado IA; `derivedFrom` se
 * reserva al endpoint de remix para que la atribución sea verificada.
 */
function parseLineage(raw) {
  if (!raw || typeof raw !== "object") return { value: { derivedFrom: null, tool: "", aiGenerated: false } };
  const tool = typeof raw.tool === "string" ? raw.tool.trim() : "";
  if (tool && !LINEAGE_TOOLS.includes(tool)) {
    return { error: "Herramienta de linaje no válida" };
  }
  if (tool === "remix") {
    return { error: "El linaje de remix se crea con el endpoint de remix" };
  }
  const aiGenerated = raw.aiGenerated === true;
  if (tool === "" && !aiGenerated) return { value: { derivedFrom: null, tool: "", aiGenerated: false } };
  return { value: { derivedFrom: null, tool, aiGenerated } };
}


const normalizePost = require("./normalizePost");

/**
 * Hidrata el repost/remix de UNA publicación.
 *
 * Delega en `hydrateVisibleReposts` para que exista una sola implementación
 * de las reglas de redacción (original ausente, oculto, fuera de audiencia o
 * bloqueado). Acepta un ámbito precargado para no repetir consultas.
 */
async function hydrateVisibleRepost(post, currentUserId, scope = null) {
  if (!post) return;
  await hydrateVisibleReposts([post], currentUserId, { Post, Block, scope });
}

async function populatePost(postId, currentUserId) {
  const post = await Post.findById(postId)
    .populate("author", AUTHOR_FIELDS)
    .populate("comments.user", COMMENT_USER_FIELDS)
    .populate("repostOf")
    .populate({ path: "lineage.derivedFrom", select: "author", populate: { path: "author", select: "username displayName" } })
    .lean();
  if (!post) return null;
  await hydrateVisibleRepost(post, currentUserId);
  return normalizePost(post, currentUserId);
}

// ---------- MEDIA UPLOAD ----------
/**
 * POST /api/posts/media/upload
 * Upload single image/video (field: media) — AUDIT-005 KRONOS-UI-009/013
 * Returns { url, type, mimeType, size }
 */
router.post("/media/upload", auth, requireUser, handleMediaUpload("media"), async (req, res) => {
  try {
    if (!req.file || !req.file.buffer) {
      return res.status(400).json({ error: "No se recibió ningún archivo" });
    }
    const { url, size } = await saveBuffer({
      buffer: req.file.buffer,
      mimetype: req.file.mimetype,
      originalname: req.file.originalname,
      subdir: "media",
      ownerId: req.user.id
    });
    return res.status(201).json({
      url,
      type: req.file.mimetype.startsWith("video/") ? "video" : "image",
      mimeType: req.file.mimetype,
      size
    });
  } catch (error) {
    console.error("UPLOAD_MEDIA_ERROR:", error);
    return respondUploadError(res, error, "Error subiendo media");
  }
});

// ---------- SAVED ----------
/**
 * GET /api/posts/saved
 * Lista posts guardados por el usuario actual — KRONOS-UI-012
 */
router.get("/saved", auth, requireUser, async (req, res) => {
  try {
    const { page, limit, skip } = parsePagination(req.query, { defaultLimit: DEFAULT_PAGE_LIMIT, maxLimit: FEED_LIMIT });
    const scope = await loadViewerScope(req.user.id);
    const constraints = await feedConstraints(req.user.id);
    const filter = await withAudienceFilter(
      {
        ...constraints,
        savedBy: new mongoose.Types.ObjectId(req.user.id)
      },
      req.user.id,
      scope
    );
    const [posts, total] = await Promise.all([
      Post.find(filter)
        .populate("author", AUTHOR_FIELDS)
        .populate("comments.user", COMMENT_USER_FIELDS)
        .populate("repostOf")
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      Post.countDocuments(filter)
    ]);
    await hydrateVisibleReposts(posts, req.user.id, { Post, Block, scope });
    const normalized = posts.map((p) => normalizePost(p, req.user.id));
    return res.json({ posts: normalized, total, page, limit, hasMore: skip + posts.length < total });
  } catch (error) {
    console.error("GET_SAVED_ERROR:", error);
    return res.status(500).json({ error: "Error obteniendo guardados" });
  }
});

/**
 * POST /api/posts/:postId/save
 * Toggle save/bookmark — KRONOS-UI-012
 */
router.post("/:postId/save", auth, requireUser, async (req, res) => {
  try {
    const { postId } = req.params;
    if (!validId(postId)) return res.status(400).json({ error: "ID de publicación inválido" });
    const existing = await Post.findById(postId).select("author audience moderation savedBy").lean();
    if (!existing) return res.status(404).json({ error: "Publicación no encontrada" });
    if (isGloballyHidden(existing) || !(await canViewPost(existing, req.user.id))) {
      return res.status(404).json({ error: "Publicación no encontrada" });
    }
    const alreadySaved = Array.isArray(existing.savedBy) && existing.savedBy.some((id) => String(id) === String(req.user.id));
    if (!alreadySaved) {
      const relation = await canInteract(req.user.id, existing.author);
      if (!relation.allowed) {
        return res.status(403).json({ error: relation.message, code: relation.code });
      }
    }
    const userId = new mongoose.Types.ObjectId(req.user.id);
    const updated = await Post.findByIdAndUpdate(
      postId,
      [
        {
          $set: {
            savedBy: {
              $cond: [
                { $in: [userId, { $ifNull: ["$savedBy", []] }] },
                { $filter: { input: { $ifNull: ["$savedBy", []] }, as: "id", cond: { $ne: ["$$id", userId] } } },
                { $concatArrays: [{ $ifNull: ["$savedBy", []] }, [userId]] }
              ]
            }
          }
        }
      ],
      // Mongoose 9 prohíbe las actualizaciones por pipeline salvo que se pidan
      // explícitamente: sin esto, guardar una publicación devolvía 500.
      { new: true, updatePipeline: true }
    )
      .select("_id savedBy")
      .lean();
    if (!updated) return res.status(404).json({ error: "Publicación no encontrada" });
    const saved = Array.isArray(updated.savedBy) && updated.savedBy.some((id) => String(id) === String(userId));
    // Solo al guardar: quitar un guardado no es una noticia para nadie, y la
    // ruta es un toggle. El destinatario sale de la lectura previa porque el
    // `findByIdAndUpdate` con pipeline solo devuelve `_id` y `savedBy`.
    if (saved) {
      await notifySafely({
        recipient: existing.author,
        actor: req.user.id,
        type: "save",
        post: updated._id,
        io: req.app.get("io")
      });
    }
    return res.json({ postId: String(updated._id), saved, savedCount: Array.isArray(updated.savedBy) ? updated.savedBy.length : 0 });
  } catch (error) {
    console.error("TOGGLE_SAVE_ERROR:", error);
    return res.status(500).json({ error: "Error actualizando guardado" });
  }
});

/**
 * POST /api/posts/:postId/repost
 * Crea repost — KRONOS-UI-012
 * Body opcional: { content }
 */
router.post("/:postId/repost", auth, requireUser, async (req, res) => {
  try {
    const { postId } = req.params;
    if (!validId(postId)) return res.status(400).json({ error: "ID de publicación inválido" });
    // KRONOS-POLÍTICA — correo verificado como requisito de publicación. La
    // cuenta solo se lee si la guarda está encendida: apagada, el camino
    // caliente no paga una consulta extra.
    if (exigeCorreoVerificado()) {
      const cuenta = await User.findById(req.user.id).select("emailVerified").lean();
      const decision = decidirPublicacion({ usuario: cuenta, exigible: true });
      if (!decision.permitido) {
        return res.status(decision.estado).json({ error: decision.error, code: decision.code });
      }
    }
    const original = await Post.findById(postId).select("_id author content media mediaItems audience moderation").lean();
    if (!original) return res.status(404).json({ error: "Publicación no encontrada" });
    if (!(await canViewPost(original, req.user.id))) return res.status(404).json({ error: "Publicación no encontrada" });
    if (isGloballyHidden(original) || (original.audience?.type || "public") !== "public") {
      return res.status(403).json({ error: "Solo puedes republicar publicaciones públicas disponibles" });
    }
    const content = typeof req.body?.content === "string" ? req.body.content.trim() : "";
    if (content.length > MAX_POST_LENGTH) return res.status(400).json({ error: "La publicación no puede superar 5000 caracteres" });
    const repostRelation = await canInteract(req.user.id, original.author);
    if (!repostRelation.allowed) {
      return res.status(403).json({ error: repostRelation.message, code: repostRelation.code });
    }
    // prevent duplicate repost? allow multiple but optionally check existing repost by same user
    const existingRepost = await Post.findOne({ author: req.user.id, repostOf: postId }).lean();
    if (existingRepost) return res.status(409).json({ error: "Ya has republicado esta publicación" });

    const post = await Post.create({
      // Keep the source only by reference. Copying its content/media here
      // would turn a later privacy or moderation change into a public leak.
      content,
      author: req.user.id,
      likes: [],
      comments: [],
      media: { ...EMPTY_MEDIA },
      mediaItems: [],
      repostOf: original._id
    });
    await post.populate("author", AUTHOR_FIELDS);
    if (post.repostOf) {
      await post.populate({ path: "repostOf", populate: { path: "author", select: AUTHOR_FIELDS } });
    }
    const normalized = normalizePost(post.toObject(), req.user.id);
    // notify original author if different
    if (String(original.author) !== String(req.user.id)) {
      await notifySafely({ recipient: original.author, actor: req.user.id, type: "repost", post: post._id, io: req.app.get("io") });
    }
    return res.status(201).json({ post: normalized });
  } catch (error) {
    console.error("REPOST_ERROR:", error);
    return res.status(500).json({ error: "Error creando repost" });
  }
});

// ---------- POLLS ----------
/**
 * POST /api/posts/:postId/poll/vote
 * Registra o cambia el voto del usuario autenticado.
 */
router.post("/:postId/poll/vote", auth, requireUser, async (req, res) => {
  try {
    const { postId } = req.params;
    const optionId = typeof req.body?.optionId === "string" ? req.body.optionId.trim() : "";
    if (!validId(postId) || !validId(optionId)) return res.status(400).json({ error: "Publicación u opción inválida" });
    const post = await Post.findById(postId);
    if (!post || !post.poll) return res.status(404).json({ error: "Encuesta no encontrada" });
    if (isGloballyHidden(post) || !(await canViewPost(post, req.user.id))) {
      return res.status(404).json({ error: "Publicación no encontrada" });
    }
    const relation = await canInteract(req.user.id, post.author);
    if (!relation.allowed) return res.status(403).json({ error: relation.message, code: relation.code });
    // `closed` (cierre manual del autor) y `closesAt` (vence solo) cierran por
    // igual: la UI ya leía los dos y el servidor solo miraba la fecha, así que
    // una encuesta cerrada a mano seguía aceptando votos por la API.
    if (post.poll.closed) {
      return res.status(400).json({ error: "La encuesta ya está cerrada", code: "POLL_CLOSED" });
    }
    if (post.poll.closesAt && new Date(post.poll.closesAt).getTime() <= Date.now()) {
      return res.status(400).json({ error: "La encuesta ya está cerrada", code: "POLL_CLOSED" });
    }
    if (!post.poll.options.some((option) => String(option._id) === optionId)) return res.status(400).json({ error: "Opción de encuesta inválida" });
    const existingVote = post.poll.votes.find((vote) => String(vote.user) === String(req.user.id));
    if (existingVote) existingVote.optionId = optionId;
    else post.poll.votes.push({ user: req.user.id, optionId });
    await post.save();
    const normalized = await populatePost(postId, req.user.id);
    return res.json({ post: normalized, selectedOptionId: optionId });
  } catch (error) {
    console.error("VOTE_POLL_ERROR:", error);
    return res.status(500).json({ error: "Error registrando el voto" });
  }
});

/**
 * PATCH /api/posts/:postId/poll/close
 * Cierra la encuesta antes de su fecha. Solo el autor; es irreversible.
 */
router.patch("/:postId/poll/close", auth, requireUser, async (req, res) => {
  try {
    const { postId } = req.params;
    if (!validId(postId)) return res.status(400).json({ error: "ID de publicación inválido" });
    const post = await Post.findById(postId).select("author poll").lean();
    if (!post) return res.status(404).json({ error: "Publicación no encontrada" });
    if (!post.poll) return res.status(404).json({ error: "Publicación sin encuesta" });
    if (String(post.author) !== String(req.user.id)) {
      return res.status(403).json({ error: "Solo quien creó la encuesta puede cerrarla" });
    }
    if (post.poll.closed) {
      return res.status(409).json({ error: "La encuesta ya estaba cerrada", code: "POLL_CLOSED" });
    }

    const closedAt = new Date();
    await Post.updateOne(
      { _id: postId, "poll.closed": { $ne: true } },
      { $set: { "poll.closed": true, "poll.closedAt": closedAt } }
    );

    const normalized = await populatePost(postId, req.user.id);
    return res.json({ post: normalized, closedAt });
  } catch (error) {
    console.error("CLOSE_POLL_ERROR:", error);
    return res.status(500).json({ error: "Error cerrando la encuesta" });
  }
});

// ---------- EVENTS ----------
/**
 * POST /api/posts/:postId/event/rsvp
 * Registra, cambia o elimina la respuesta del usuario a un evento.
 */
router.post("/:postId/event/rsvp", auth, requireUser, async (req, res) => {
  try {
    const { postId } = req.params;
    const status = typeof req.body?.status === "string" ? req.body.status.trim() : "";
    if (!validId(postId)) return res.status(400).json({ error: "ID de publicación inválido" });
    if (!["interested", "going", "none"].includes(status)) return res.status(400).json({ error: "Respuesta de evento no válida" });

    const post = await Post.findById(postId);
    if (!post || !post.event) return res.status(404).json({ error: "Evento no encontrado" });
    if (isGloballyHidden(post) || !(await canViewPost(post, req.user.id))) {
      return res.status(404).json({ error: "Publicación no encontrada" });
    }
    const relation = await canInteract(req.user.id, post.author);
    if (!relation.allowed) return res.status(403).json({ error: relation.message, code: relation.code });
    if (post.event.endsAt && new Date(post.event.endsAt).getTime() <= Date.now()) {
      return res.status(400).json({ error: "El evento ya terminó" });
    }

    const existing = post.event.rsvps.find((rsvp) => String(rsvp.user) === String(req.user.id));
    const previousStatus = existing?.status || null;
    if (status === "none") {
      post.event.rsvps = post.event.rsvps.filter((rsvp) => String(rsvp.user) !== String(req.user.id));
    } else if (existing) {
      existing.status = status;
    } else {
      post.event.rsvps.push({ user: req.user.id, status });
    }
    await post.save();
    // El autor se entera de una confirmación nueva o de un cambio de
    // respuesta, no de un "ya no voy" ni de repetir el mismo estado: esa
    // ruta es un toggle y sin este filtro cada clic mandaba un aviso.
    if (status !== "none" && previousStatus !== status) {
      await notifySafely({
        recipient: post.author,
        actor: req.user.id,
        type: "event",
        post: post._id,
        io: req.app.get("io")
      });
    }
    const normalized = await populatePost(postId, req.user.id);
    return res.json({ post: normalized, response: status === "none" ? null : status });
  } catch (error) {
    console.error("RSVP_EVENT_ERROR:", error);
    return res.status(500).json({ error: "Error actualizando la respuesta al evento" });
  }
});

// ---------- USER POSTS ----------
/**
 * GET /api/posts/user/:userId
 * Paginado: ?page=1&limit=20
 */
router.get("/user/:userId", auth, requireUser, async (req, res) => {
  try {
    const { userId } = req.params;
    if (!validId(userId)) {
      return res.status(400).json({ error: "ID de usuario inválido" });
    }
    const relation = await canInteract(req.user.id, userId);
    if (!relation.allowed) {
      return res.status(403).json({ error: relation.message, code: relation.code });
    }
    const tabFilter = profilePostFilter(userId, req.query.tab);
    if (!tabFilter) return res.status(400).json({ error: "Pestaña de perfil no válida." });

    // El filtro del perfil siempre debe conservar el autor objetivo. Las
    // restricciones de moderación también pueden traer `author` (por
    // ejemplo, `$nin` para bloqueos/silencios); mezclar objetos con spread
    // hacía que esa clave reemplazara al autor del perfil y devolvía posts
    // de otros usuarios o un perfil vacío. Las claves en conflicto quedan
    // en `$and`, mientras las demás conservan el contrato de consulta.
    const moderationFilter = await feedConstraints(req.user.id);
    const filter = { ...tabFilter };
    const andClauses = Array.isArray(filter.$and) ? [...filter.$and] : [];
    delete filter.$and;
    for (const [key, value] of Object.entries(moderationFilter)) {
      if (Object.prototype.hasOwnProperty.call(filter, key)) {
        andClauses.push({ [key]: value });
      } else {
        filter[key] = value;
      }
    }
    if (andClauses.length) filter.$and = andClauses;
    const scope = await loadViewerScope(req.user.id);
    const visibleFilter = await withAudienceFilter(filter, req.user.id, scope);
    const { page, limit, skip } = parsePagination(req.query, { defaultLimit: DEFAULT_PAGE_LIMIT, maxLimit: FEED_LIMIT });
    const [posts, totalPosts] = await Promise.all([
      Post.find(visibleFilter)
        .populate("author", AUTHOR_FIELDS)
        .populate("comments.user", COMMENT_USER_FIELDS)
        .populate("repostOf")
        .populate({ path: "lineage.derivedFrom", select: "author", populate: { path: "author", select: "username displayName" } })
        .sort({ createdAt: -1, _id: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      Post.countDocuments(visibleFilter)
    ]);
    await hydrateVisibleReposts(posts, req.user.id, { Post, Block, scope });
    const normalized = posts.map((post) => normalizePost(post, req.user.id));
    const hasMore = skip + posts.length < totalPosts;
    return res.status(200).json({
      posts: normalized,
      totalPosts,
      total: totalPosts,
      page,
      limit,
      hasMore
    });
  } catch (error) {
    console.error("GET_USER_POSTS_ERROR:", error);
    return res.status(500).json({ error: "Error obteniendo publicaciones del usuario" });
  }
});

/**
 * GET /api/posts/feed
 * Paginado: ?page=1&limit=20
 */
router.get("/feed", auth, requireUser, async (req, res) => {
  try {
    const { page, limit, skip } = parsePagination(req.query, { defaultLimit: DEFAULT_PAGE_LIMIT, maxLimit: FEED_LIMIT });
    const scope = await loadViewerScope(req.user.id);
    const preferences = await getFeedPreferences(req.user.id, scope.viewer, requestedFeedMode(req.query));
    const configured = applyFeedPreferences(await feedConstraints(req.user.id), req.user.id, preferences);
    const filter = await withAudienceFilter(configured, req.user.id, scope);
    const [posts, total] = await Promise.all([
      Post.find(filter)
        .populate("author", AUTHOR_FIELDS)
        .populate("comments.user", COMMENT_USER_FIELDS)
        .populate("repostOf")
        .populate({ path: "lineage.derivedFrom", select: "author", populate: { path: "author", select: "username displayName" } })
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      Post.countDocuments(filter)
    ]);
    await hydrateVisibleReposts(posts, req.user.id, { Post, Block, scope });
    const normalizedPosts = normalizeFeedPosts(posts, req.user.id, preferences);
    return res.status(200).json({
      posts: normalizedPosts,
      total,
      page,
      limit,
      hasMore: skip + posts.length < total
    });
  } catch (error) {
    console.error("GET_FEED_ERROR:", error);
    return res.status(500).json({ error: "Error obteniendo feed" });
  }
});

// VERTICAL — video vertical como feed opcional. Nunca
// sustituye a Inicio: es otra superficie de consumo. Solo videos; los
// marcadamente horizontales quedan fuera y los de orientación desconocida
// (posts anteriores a las dimensiones) siguen entrando para que el feed
// no nazca vacío.
function verticalFeedFilter(constraints) {
  return {
    ...constraints,
    "media.type": "video",
    "media.orientation": { $ne: "horizontal" }
  };
}

router.get("/vertical", auth, requireUser, requireFeatureFlag("vertical"), async (req, res) => {
  try {
    const { page, limit, skip } = parsePagination(req.query, { defaultLimit: DEFAULT_PAGE_LIMIT, maxLimit: FEED_LIMIT });
    const scope = await loadViewerScope(req.user.id);
    const preferences = await getFeedPreferences(req.user.id, scope.viewer);
    const base = verticalFeedFilter(await feedConstraints(req.user.id));
    const filter = await withAudienceFilter(base, req.user.id, scope);
    const [posts, total] = await Promise.all([
      Post.find(filter)
        .populate("author", AUTHOR_FIELDS)
        .populate("comments.user", COMMENT_USER_FIELDS)
        .populate("repostOf")
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      Post.countDocuments(filter)
    ]);
    await hydrateVisibleReposts(posts, req.user.id, { Post, Block, scope });
    return res.status(200).json({
      posts: normalizeFeedPosts(posts, req.user.id, preferences),
      total,
      page,
      limit,
      hasMore: skip + posts.length < total
    });
  } catch (error) {
    console.error("GET_VERTICAL_FEED_ERROR:", error);
    return res.status(500).json({ error: "Error obteniendo el feed vertical" });
  }
});

/**
 * GET /api/posts
 * Feed principal paginado.
 */
router.get("/", auth, requireUser, async (req, res) => {
  try {
    const { page, limit, skip } = parsePagination(req.query, { defaultLimit: DEFAULT_PAGE_LIMIT, maxLimit: FEED_LIMIT });
    const scope = await loadViewerScope(req.user.id);
    const preferences = await getFeedPreferences(req.user.id, scope.viewer, requestedFeedMode(req.query));
    const configured = applyFeedPreferences(await feedConstraints(req.user.id), req.user.id, preferences);
    const filter = await withAudienceFilter(configured, req.user.id, scope);
    const [posts, total] = await Promise.all([
      Post.find(filter)
        .populate("author", AUTHOR_FIELDS)
        .populate("comments.user", COMMENT_USER_FIELDS)
        .populate("repostOf")
        .populate({ path: "lineage.derivedFrom", select: "author", populate: { path: "author", select: "username displayName" } })
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      Post.countDocuments(filter)
    ]);
    await hydrateVisibleReposts(posts, req.user.id, { Post, Block, scope });
    const normalizedPosts = normalizeFeedPosts(posts, req.user.id, preferences);
    return res.status(200).json({
      posts: normalizedPosts,
      total,
      page,
      limit,
      hasMore: skip + posts.length < total
    });
  } catch (error) {
    console.error("GET_POSTS_ERROR:", error);
    return res.status(500).json({ error: "Error obteniendo publicaciones" });
  }
});

/**
 * GET /api/posts/topic/:tag
 * Feed público de un hashtag normalizado. Respeta moderación y audiencia.
 */
router.get("/topic/:tag", auth, requireUser, async (req, res) => {
  try {
    const tag = normalizeHashtagQuery(req.params.tag);
    if (!tag) return res.status(400).json({ error: "Hashtag no válido" });
    const { page, limit, skip } = parsePagination(req.query, { defaultLimit: DEFAULT_PAGE_LIMIT, maxLimit: FEED_LIMIT });
    const scope = await loadViewerScope(req.user.id);
    const filter = await withAudienceFilter(
      { ...(await feedConstraints(req.user.id)), hashtags: tag },
      req.user.id,
      scope
    );
    const [posts, total] = await Promise.all([
      Post.find(filter)
        .populate("author", AUTHOR_FIELDS)
        .populate("comments.user", COMMENT_USER_FIELDS)
        .populate("repostOf")
        .sort({ createdAt: -1, _id: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      Post.countDocuments(filter)
    ]);
    await hydrateVisibleReposts(posts, req.user.id, { Post, Block, scope });
    return res.status(200).json({
      tag,
      posts: posts.map((post) => normalizePost(post, req.user.id)),
      total,
      page,
      limit,
      hasMore: skip + posts.length < total
    });
  } catch (error) {
    console.error("GET_TOPIC_POSTS_ERROR:", error);
    return res.status(500).json({ error: "Error obteniendo publicaciones del tema" });
  }
});

/**
 * GET /api/posts/:postId
 */
router.get("/:postId", auth, requireUser, async (req, res) => {
  try {
    const { postId } = req.params;
    if (!validId(postId)) {
      return res.status(400).json({ error: "ID de publicación inválido" });
    }
    const post = await Post.findById(postId)
      .populate("author", AUTHOR_FIELDS)
      .populate("comments.user", COMMENT_USER_FIELDS)
      .populate("repostOf")
      .populate({ path: "lineage.derivedFrom", select: "author", populate: { path: "author", select: "username displayName" } })
      .lean();
    if (!post) {
      return res.status(404).json({ error: "Publicación no encontrada" });
    }
    if (isGloballyHidden(post)) {
      const viewer = await User.findById(req.user.id).select("role").lean();
      const isAuthor = String(post.author?._id || post.author) === String(req.user.id);
      if (!isAuthor && !isModerator(viewer)) {
        return res.status(404).json({ error: "Publicación no encontrada" });
      }
    }
    if (!(await canViewPost(post, req.user.id))) {
      return res.status(404).json({ error: "Publicación no encontrada" });
    }
    const relation = await canInteract(req.user.id, post.author?._id || post.author);
    if (!relation.allowed) {
      return res.status(403).json({ error: relation.message, code: relation.code });
    }
    await hydrateVisibleRepost(post, req.user.id);
    return res.status(200).json({ post: normalizePost(post, req.user.id) });
  } catch (error) {
    console.error("GET_POST_ERROR:", error);
    return res.status(500).json({ error: "Error obteniendo publicación" });
  }
});

/**
 * POST /api/posts
 * Crea una publicación. Soporta texto, video único o carrusel de hasta 4 imágenes.
 */
router.post("/", auth, requireUser, async (req, res) => {
  try {
    if (Object.prototype.hasOwnProperty.call(req.body || {}, "repostOf")) {
      return res.status(400).json({ error: "Usa el endpoint de republicación para crear un repost" });
    }
    const parsed = parsePostPayload(req.body);
    if (parsed.error) {
      return res.status(400).json({ error: parsed.error });
    }
    if (!validId(req.user.id)) {
      return res.status(401).json({ error: "Usuario autenticado inválido" });
    }
    // KRONOS-POLÍTICA — correo verificado como requisito de publicación. La
    // cuenta solo se lee si la guarda está encendida: apagada, el camino
    // caliente no paga una consulta extra.
    if (exigeCorreoVerificado()) {
      const cuenta = await User.findById(req.user.id).select("emailVerified").lean();
      const decision = decidirPublicacion({ usuario: cuenta, exigible: true });
      if (!decision.permitido) {
        return res.status(decision.estado).json({ error: decision.error, code: decision.code });
      }
    }
    if (parsed.audience.type === "circle") {
      const ownsCircle = await Circle.exists({ _id: parsed.audience.circleId, owner: req.user.id });
      if (!ownsCircle) {
        return res.status(403).json({ error: "Solo puedes publicar en tus propios círculos" });
      }
    }

    if (!parsed.content && !parsed.media.url && !parsed.mediaItems.length && !parsed.poll && !parsed.event) {
      return res.status(400).json({ error: "La publicación está vacía" });
    }

    const referencedUrls = [
      ...mediaUrlsOf({ media: parsed.media, mediaItems: parsed.mediaItems }),
      ...(Array.isArray(parsed.media?.edit?.clips) ? parsed.media.edit.clips.map((c) => c?.url) : []),
      ...(Array.isArray(parsed.media?.subtitles) ? parsed.media.subtitles.map((s) => s?.url) : []),
      ...(Array.isArray(parsed.media?.variants) ? parsed.media.variants.map((v) => v?.url) : []),
      parsed.media?.music?.url,
      parsed.media?.edit?.voz?.url
    ];
    const unauthorizedUrl = await findUnauthorizedUpload(referencedUrls, req.user.id);
    if (unauthorizedUrl) {
      return res.status(403).json({ error: "No tienes permiso para usar un archivo ajeno", code: "MEDIA_FORBIDDEN" });
    }

    const doc = {
      content: parsed.content,
      author: req.user.id,
      likes: [],
      comments: [],
      media: parsed.media,
      mediaItems: parsed.mediaItems,
      audience: parsed.audience,
      poll: parsed.poll,
      event: parsed.event,
      hashtags: parsed.hashtags,
      lineage: parsed.lineage,
      savedBy: []
    };
    const post = await Post.create(doc);
    await post.populate("author", AUTHOR_FIELDS);
    const postObject = post.toObject();
    return res.status(201).json({
      post: normalizePost(postObject, req.user.id)
    });
  } catch (error) {
    console.error("CREATE_POST_ERROR:", error);
    return res.status(500).json({ error: "Error creando publicación" });
  }
});

/**
 * PATCH /api/posts/:postId
 * Edita una publicación propia. Permite actualizar content y alt de media — AUDIT-005
 */
router.patch("/:postId", auth, requireUser, async (req, res) => {
  try {
    const { postId } = req.params;
    if (!validId(postId)) {
      return res.status(400).json({ error: "ID de publicación inválido" });
    }
    const hasContentField = typeof req.body?.content === "string";
    const content = hasContentField ? req.body.content.trim() : "";
    if (content.length > MAX_POST_LENGTH) {
      return res.status(400).json({ error: "La publicación no puede superar 5000 caracteres" });
    }
    const existing = await Post.findById(postId).select("author content media mediaItems").lean();
    if (!existing) {
      return res.status(404).json({ error: "Publicación no encontrada" });
    }
    if (String(existing.author) !== String(req.user.id)) {
      return res.status(403).json({ error: "No tienes permisos para editar esta publicación" });
    }
    const resultingContent = hasContentField ? content : existing.content;
    const keepsMedia = Boolean(existing.media?.url) || (Array.isArray(existing.mediaItems) && existing.mediaItems.length > 0);
    if (!resultingContent && !keepsMedia) {
      return res.status(400).json({ error: "La publicación está vacía" });
    }

    const updates = {};
    if (hasContentField) {
      updates.content = content;
      updates.hashtags = extractHashtags(content);
    }
    if (req.body?.audience !== undefined) {
      const audience = normalizeAudience(req.body.audience);
      if (!audience) {
        return res.status(400).json({ error: `Audiencia no válida. Usa: ${AUDIENCE_TYPES.join(", ")}` });
      }
      if (audience.type === "circle") {
        const ownsCircle = await Circle.exists({ _id: audience.circleId, owner: req.user.id });
        if (!ownsCircle) return res.status(403).json({ error: "Solo puedes publicar en tus propios círculos" });
      }
      updates.audience = audience;
    }
    if (typeof req.body?.mediaAlt === "string" || (req.body?.media && typeof req.body.media.alt === "string")) {
      const alt = (req.body.mediaAlt ?? req.body.media.alt ?? "").toString().trim().slice(0, MAX_ALT_LENGTH);
      updates["media.alt"] = alt;
    }
    if (typeof req.body?.mediaPosterUrl === "string" || (req.body?.media && typeof req.body.media.posterUrl === "string")) {
      const posterUrl = (req.body.mediaPosterUrl ?? req.body.media.posterUrl ?? "").toString().trim();
      if (posterUrl && existing.media?.type !== "video") return res.status(400).json({ error: "Solo los videos pueden tener portada" });
      if (posterUrl && (posterUrl.length > 2000 || !validMediaUrl(posterUrl))) return res.status(400).json({ error: "URL de portada no válida" });
      updates["media.posterUrl"] = posterUrl;
    }
    if (Array.isArray(req.body?.mediaItems)) {
      const parsedItems = parseMediaItems(req.body.mediaItems);
      if (parsedItems.error) return res.status(400).json({ error: parsedItems.error });
      if (!resultingContent && !parsedItems.mediaItems.length) {
        return res.status(400).json({ error: "La publicación está vacía" });
      }
      updates.mediaItems = parsedItems.mediaItems;
      updates.media = parsedItems.mediaItems[0] || { ...EMPTY_MEDIA };
    }

    const patchUrls = [
      updates["media.posterUrl"],
      ...(Array.isArray(updates.mediaItems) ? updates.mediaItems.map((item) => item?.url) : [])
    ].filter(Boolean);
    if (patchUrls.length) {
      const unauthorizedUrl = await findUnauthorizedUpload(patchUrls, req.user.id);
      if (unauthorizedUrl) {
        return res.status(403).json({ error: "No tienes permiso para usar un archivo ajeno", code: "MEDIA_FORBIDDEN" });
      }
    }

    const updated = await Post.findByIdAndUpdate(
      postId,
      { $set: updates },
      { new: true, runValidators: true }
    )
      .populate("author", AUTHOR_FIELDS)
      .populate("comments.user", COMMENT_USER_FIELDS)
      .populate("repostOf");
    const postObject = updated.toObject();
    return res.status(200).json({
      post: normalizePost(postObject, req.user.id)
    });
  } catch (error) {
    console.error("UPDATE_POST_ERROR:", error);
    return res.status(500).json({ error: "Error actualizando publicación" });
  }
});

/**
 * PATCH /api/posts/:postId/subtitles
 * Actualiza o aprueba subtítulos de un video propio.
 */
router.patch("/:postId/subtitles", auth, requireUser, async (req, res) => {
  try {
    const { postId } = req.params;
    if (!validId(postId)) return res.status(400).json({ error: "ID de publicación inválido" });
    const existing = await Post.findById(postId).select("author media").lean();
    if (!existing) return res.status(404).json({ error: "Publicación no encontrada" });
    if (String(existing.author) !== String(req.user.id)) {
      return res.status(403).json({ error: "No tienes permisos para editar esta publicación" });
    }
    if (existing.media?.type !== "video") {
      return res.status(400).json({ error: "La publicación no contiene video" });
    }

    // Dos caminos: pistas ya hechas (`subtitles`) o el texto del autor
    // (`texto`), que se convierte en WebVTT aquí. El texto existe para que
    // publicar subtítulos no obligue a escribir el formato a mano.
    let subtitles;
    if (typeof req.body?.texto === "string" && req.body.texto.trim()) {
      const vtt = vttDesdeTexto(req.body.texto, existing.media?.duration || 0);
      if (!vtt) return res.status(400).json({ error: "El texto de los subtítulos está vacío" });
      subtitles = [{
        lang: String(req.body?.lang || "es-MX").trim().slice(0, 10),
        label: String(req.body?.label || "Español (México)").trim().slice(0, 60),
        url: "",
        vttContent: vtt,
        autoGenerated: false,
        approved: req.body?.approved !== false
      }];
    } else {
      subtitles = parseSubtitles(req.body?.subtitles);
    }
    const subtitleUrls = subtitles.map((s) => s.url).filter(Boolean);
    if (subtitleUrls.length) {
      const unauthorizedUrl = await findUnauthorizedUpload(subtitleUrls, req.user.id);
      if (unauthorizedUrl) {
        return res.status(403).json({ error: "No tienes permiso para usar un archivo ajeno", code: "MEDIA_FORBIDDEN" });
      }
    }
    const updated = await Post.findByIdAndUpdate(
      postId,
      { $set: { "media.subtitles": subtitles } },
      { new: true }
    )
      .populate("author", AUTHOR_FIELDS)
      .populate("comments.user", COMMENT_USER_FIELDS);

    return res.status(200).json({ post: normalizePost(updated.toObject(), req.user.id) });
  } catch (error) {
    console.error("UPDATE_SUBTITLES_ERROR:", error);
    return res.status(500).json({ error: "Error actualizando subtítulos" });
  }
});

/**
 * PATCH /api/posts/:postId/video-trim
 * Actualiza recorte temporal y mute de un video propio.
 */
router.patch("/:postId/video-trim", auth, requireUser, async (req, res) => {
  try {
    const { postId } = req.params;
    if (!validId(postId)) return res.status(400).json({ error: "ID de publicación inválido" });
    const existing = await Post.findById(postId).select("author media").lean();
    if (!existing) return res.status(404).json({ error: "Publicación no encontrada" });
    if (String(existing.author) !== String(req.user.id)) {
      return res.status(403).json({ error: "No tienes permisos para editar esta publicación" });
    }
    if (existing.media?.type !== "video") {
      return res.status(400).json({ error: "La publicación no contiene video" });
    }

    const trim = parseTrim(req.body?.trim);
    const updateSet = {
      "media.trim": trim,
      "media.edit.corte": {
        inicio: trim.start,
        fin: trim.end,
        silenciar: trim.muted
      }
    };
    const updated = await Post.findByIdAndUpdate(
      postId,
      { $set: updateSet },
      { new: true }
    )
      .populate("author", AUTHOR_FIELDS)
      .populate("comments.user", COMMENT_USER_FIELDS);

    return res.status(200).json({ post: normalizePost(updated.toObject(), req.user.id) });
  } catch (error) {
    console.error("UPDATE_VIDEO_TRIM_ERROR:", error);
    return res.status(500).json({ error: "Error actualizando recorte de video" });
  }
});

/**
 * DELETE /api/posts/:postId
 * Elimina una publicación propia.
 */
router.delete("/:postId", auth, requireUser, async (req, res) => {
  try {
    const { postId } = req.params;
    if (!validId(postId)) {
      return res.status(400).json({ error: "ID de publicación inválido" });
    }
    const existing = await Post.findById(postId).select("author media mediaItems").lean();
    if (!existing) {
      return res.status(404).json({ error: "Publicación no encontrada" });
    }
    if (String(existing.author) !== String(req.user.id)) {
      return res.status(403).json({ error: "No tienes permisos para eliminar esta publicación" });
    }
    await Post.findByIdAndDelete(postId);
    // La media de la publicación deja de servirse si ningún otro contenido la usa.
    // Se purga DESPUÉS del borrado: la propia publicación ya no cuenta como referencia.
    try {
      await purgeUnreferencedMedia(mediaUrlsOf(existing));
    } catch (purgeError) {
      console.error("MEDIA_PURGE_ERROR", { postId: String(postId), message: purgeError?.message || "error" });
    }
    return res.status(200).json({ ok: true, postId: String(postId) });
  } catch (error) {
    console.error("DELETE_POST_ERROR:", error);
    return res.status(500).json({ error: "Error eliminando publicación" });
  }
});

/**
 * POST /api/posts/:postId/comments
 * Crea un comentario dentro de una publicación.
 */
router.post("/:postId/comments", auth, requireUser, async (req, res) => {
  try {
    const { postId } = req.params;
    if (!validId(postId)) {
      return res.status(400).json({ error: "ID de publicación inválido" });
    }
    if (!validId(req.user.id)) {
      return res.status(401).json({ error: "Usuario autenticado inválido" });
    }
    const content = typeof req.body?.content === "string" ? req.body.content.trim() : "";
    if (!content) {
      return res.status(400).json({ error: "El comentario está vacío" });
    }
    if (content.length > MAX_COMMENT_LENGTH) {
      return res.status(400).json({ error: "El comentario no puede superar 1000 caracteres" });
    }
    const postOwner = await Post.findById(postId).select("author audience moderation comments").lean();
    if (!postOwner) {
      return res.status(404).json({ error: "Publicación no encontrada" });
    }
    if (isGloballyHidden(postOwner) || !(await canViewPost(postOwner, req.user.id))) {
      return res.status(404).json({ error: "Publicación no encontrada" });
    }
    const rawParentId = req.body?.parentCommentId;
    let parentComment = null;
    if (rawParentId !== undefined && rawParentId !== null && rawParentId !== "") {
      if (!validId(rawParentId)) {
        return res.status(400).json({ error: "Comentario padre inválido" });
      }
      parentComment = Array.isArray(postOwner.comments)
        ? postOwner.comments.find((comment) => String(comment._id) === String(rawParentId))
        : null;
      if (!parentComment) {
        return res.status(404).json({ error: "Comentario padre no encontrado" });
      }
    }
    const commentRelation = await canInteract(req.user.id, postOwner.author);
    if (!commentRelation.allowed) {
      return res.status(403).json({ error: commentRelation.message, code: commentRelation.code });
    }
    const post = await Post.findByIdAndUpdate(
      postId,
      {
        $push: {
          comments: {
            user: req.user.id,
            content,
            parentComment: parentComment ? parentComment._id : null
          }
        }
      },
      { new: true, runValidators: true }
    )
      .populate("author", AUTHOR_FIELDS)
      .populate("comments.user", COMMENT_USER_FIELDS)
      .populate({ path: "lineage.derivedFrom", select: "author", populate: { path: "author", select: "username displayName" } });

    if (!post) {
      return res.status(404).json({ error: "Publicación no encontrada" });
    }
    const postObject = post.toObject();
    await hydrateVisibleRepost(postObject, req.user.id);
    await notifySafely({
      recipient: post.author._id,
      actor: req.user.id,
      type: "comment",
      post: post._id,
      io: req.app.get("io")
    });
    return res.status(201).json({
      post: normalizePost(postObject, req.user.id)
    });
  } catch (error) {
    console.error("CREATE_COMMENT_ERROR:", error);
    return res.status(500).json({ error: "Error creando comentario" });
  }
});

/**
 * PATCH /api/posts/:postId/comments/:commentId
 * Edita el texto de un comentario propio.
 *
 * Solo el autor. Marca `editedAt` y avisa en la respuesta (`edited: true`)
 * para que la interfaz lo diga: cambiar lo que alguien ya respondió sin
 * dejarlo ver descontextualiza las respuestas.
 */
router.patch("/:postId/comments/:commentId", auth, requireUser, async (req, res) => {
  try {
    const { postId, commentId } = req.params;
    if (!validId(postId) || !validId(commentId)) {
      return res.status(400).json({ error: "ID inválido" });
    }
    const content = typeof req.body?.content === "string" ? req.body.content.trim() : "";
    if (!content) return res.status(400).json({ error: "El comentario está vacío" });
    if (content.length > MAX_COMMENT_LENGTH) {
      return res.status(400).json({ error: "El comentario no puede superar 1000 caracteres" });
    }

    const post = await Post.findById(postId).select("author audience moderation comments").lean();
    if (!post) return res.status(404).json({ error: "Publicación no encontrada" });
    if (isGloballyHidden(post) || !(await canViewPost(post, req.user.id))) {
      return res.status(404).json({ error: "Publicación no encontrada" });
    }
    const postRelation = await canInteract(req.user.id, post.author);
    if (!postRelation.allowed) {
      return res.status(403).json({ error: postRelation.message, code: postRelation.code });
    }
    const comment = (post.comments || []).find((c) => String(c._id) === String(commentId));
    if (!comment) return res.status(404).json({ error: "Comentario no encontrado" });
    if (String(comment.user) !== String(req.user.id)) {
      return res.status(403).json({ error: "Solo puedes editar tus comentarios", code: "NOT_COMMENT_AUTHOR" });
    }

    const updated = await Post.findOneAndUpdate(
      { _id: postId, "comments._id": commentId },
      { $set: { "comments.$.content": content, "comments.$.editedAt": new Date() } },
      { new: true, runValidators: true }
    )
      .populate("author", AUTHOR_FIELDS)
      .populate("comments.user", COMMENT_USER_FIELDS)
      .populate({ path: "lineage.derivedFrom", select: "author", populate: { path: "author", select: "username displayName" } });

    if (!updated) return res.status(404).json({ error: "Comentario no encontrado" });
    const updatedObject = updated.toObject();
    await hydrateVisibleRepost(updatedObject, req.user.id);
    return res.status(200).json({ post: normalizePost(updatedObject, req.user.id) });
  } catch (error) {
    console.error("UPDATE_COMMENT_ERROR:", error);
    return res.status(500).json({ error: "Error editando comentario" });
  }
});

/**
 * POST /api/posts/:postId/comments/:commentId/like
 * Me gusta de un comentario. Alterna (like/unlike) y es idempotente por usuario.
 */
router.post("/:postId/comments/:commentId/like", auth, requireUser, async (req, res) => {
  try {
    const { postId, commentId } = req.params;
    if (!validId(postId) || !validId(commentId)) {
      return res.status(400).json({ error: "ID inválido" });
    }
    const post = await Post.findById(postId).select("author audience moderation comments").lean();
    if (!post) return res.status(404).json({ error: "Publicación no encontrada" });
    if (isGloballyHidden(post) || !(await canViewPost(post, req.user.id))) {
      return res.status(404).json({ error: "Publicación no encontrada" });
    }
    const comment = (post.comments || []).find((c) => String(c._id) === String(commentId));
    if (!comment) return res.status(404).json({ error: "Comentario no encontrado" });

    // Reaccionar exige la misma relación que comentar: un bloqueo corta las dos.
    const postRelation = await canInteract(req.user.id, post.author);
    if (!postRelation.allowed) {
      return res.status(403).json({ error: postRelation.message, code: postRelation.code });
    }
    const relation = await canInteract(req.user.id, comment.user);
    if (!relation.allowed) {
      return res.status(403).json({ error: relation.message, code: relation.code });
    }

    const yaVoto = (comment.likes || []).some((id) => String(id) === String(req.user.id));
    const updated = await Post.findOneAndUpdate(
      { _id: postId, "comments._id": commentId },
      yaVoto
        ? { $pull: { "comments.$.likes": req.user.id } }
        : { $addToSet: { "comments.$.likes": req.user.id } },
      { new: true }
    )
      .populate("author", AUTHOR_FIELDS)
      .populate("comments.user", COMMENT_USER_FIELDS)
      .populate({ path: "lineage.derivedFrom", select: "author", populate: { path: "author", select: "username displayName" } });

    if (!updated) return res.status(404).json({ error: "Comentario no encontrado" });
    const updatedObject = updated.toObject();
    await hydrateVisibleRepost(updatedObject, req.user.id);
    return res.status(200).json({ post: normalizePost(updatedObject, req.user.id), liked: !yaVoto });
  } catch (error) {
    console.error("LIKE_COMMENT_ERROR:", error);
    return res.status(500).json({ error: "Error reaccionando al comentario" });
  }
});

/**
 * DELETE /api/posts/:postId/comments/:commentId
 * Elimina un comentario (autor del comentario o autor del post).
 */
router.delete("/:postId/comments/:commentId", auth, requireUser, async (req, res) => {
  try {
    const { postId, commentId } = req.params;
    if (!validId(postId) || !validId(commentId)) {
      return res.status(400).json({ error: "ID inválido" });
    }
    const post = await Post.findById(postId).select("author audience moderation comments").lean();
    if (!post) {
      return res.status(404).json({ error: "Publicación no encontrada" });
    }
    if (isGloballyHidden(post) || !(await canViewPost(post, req.user.id))) {
      return res.status(404).json({ error: "Publicación no encontrada" });
    }
    const comment = Array.isArray(post.comments) ? post.comments.find((c) => String(c._id) === String(commentId)) : null;
    if (!comment) {
      return res.status(404).json({ error: "Comentario no encontrado" });
    }
    const isCommentAuthor = String(comment.user) === String(req.user.id);
    const isPostAuthor = String(post.author) === String(req.user.id);
    if (!isCommentAuthor && !isPostAuthor) {
      return res.status(403).json({ error: "No tienes permisos para eliminar este comentario" });
    }
    const updated = await Post.findByIdAndUpdate(
      postId,
      { $pull: { comments: { _id: commentId } } },
      { new: true }
    )
      .populate("author", AUTHOR_FIELDS)
      .populate("comments.user", COMMENT_USER_FIELDS);
    const updatedObject = updated.toObject();
    await hydrateVisibleRepost(updatedObject, req.user.id);
    return res.status(200).json({ post: normalizePost(updatedObject, req.user.id) });
  } catch (error) {
    console.error("DELETE_COMMENT_ERROR:", error);
    return res.status(500).json({ error: "Error eliminando comentario" });
  }
});

/**
 * POST /api/posts/:postId/reaction
 * Selecciona o quita una reacción persistente. Cada usuario mantiene como
 * máximo una reacción por publicación; `like` conserva la semántica histórica.
 */
router.post("/:postId/reaction", auth, requireUser, async (req, res) => {
  try {
    const { postId } = req.params;
    const type = typeof req.body?.type === "string" ? req.body.type.trim().toLowerCase() : "";
    const reactionTypes = Post.REACTION_TYPES || ["like", "love", "laugh", "wow", "sad", "angry"];
    if (!validId(postId)) {
      return res.status(400).json({ error: "ID de publicación inválido" });
    }
    if (!reactionTypes.includes(type)) {
      return res.status(400).json({ error: "Tipo de reacción no válido", allowedTypes: reactionTypes });
    }
    if (!validId(req.user.id)) {
      return res.status(401).json({ error: "Usuario autenticado inválido" });
    }

    const postOwner = await Post.findById(postId).select("author audience moderation").lean();
    if (!postOwner) {
      return res.status(404).json({ error: "Publicación no encontrada" });
    }
    if (isGloballyHidden(postOwner) || !(await canViewPost(postOwner, req.user.id))) {
      return res.status(404).json({ error: "Publicación no encontrada" });
    }
    const relation = await canInteract(req.user.id, postOwner.author);
    if (!relation.allowed) {
      return res.status(403).json({ error: relation.message, code: relation.code });
    }

    const post = await Post.findById(postId).select("_id author likes reactions");
    if (!post) {
      return res.status(404).json({ error: "Publicación no encontrada" });
    }

    const userId = String(req.user.id);
    const explicitReactions = Array.isArray(post.reactions) ? post.reactions : [];
    const existing = explicitReactions.find((item) => String(item.user) === userId);
    const legacyLiked = Array.isArray(post.likes) && post.likes.some((id) => String(id) === userId);
    const currentType = existing?.type || (legacyLiked ? "like" : null);
    const nextType = currentType === type ? null : type;

    // Rebuild the small array to enforce the one-reaction-per-user invariant,
    // and synchronize legacy likes so old clients and new clients agree.
    const reactions = explicitReactions.filter((item) => String(item.user) !== userId);
    if (nextType) reactions.push({ user: req.user.id, type: nextType });
    const likes = (Array.isArray(post.likes) ? post.likes : []).filter((id) => String(id) !== userId);
    if (nextType === "like") likes.push(req.user.id);

    const updatedPost = await Post.findByIdAndUpdate(
      postId,
      { $set: { reactions, likes } },
      { new: true, runValidators: true }
    )
      .select("_id author likes reactions")
      .lean();
    if (!updatedPost) {
      return res.status(404).json({ error: "Publicación no encontrada" });
    }

    const summary = normalizePost(updatedPost, req.user.id);
    if (nextType) {
      await notifySafely({
        recipient: updatedPost.author,
        actor: req.user.id,
        type: "like",
        post: updatedPost._id,
        io: req.app.get("io")
      });
    }
    return res.status(200).json({
      postId: String(updatedPost._id),
      reaction: summary.reaction,
      reactionCounts: summary.reactionCounts,
      reactionsCount: summary.reactionsCount,
      liked: summary.liked,
      likesCount: summary.likesCount
    });
  } catch (error) {
    console.error("REACTION_POST_ERROR:", error);
    return res.status(500).json({ error: "Error actualizando reacción" });
  }
});

/**
 * POST /api/posts/:postId/like
 * Toggle atómico de like. Se conserva para clientes anteriores al catálogo
 * de reacciones múltiples.
 */
router.post("/:postId/like", auth, requireUser, async (req, res) => {
  try {
    const { postId } = req.params;
    if (!validId(postId)) {
      return res.status(400).json({ error: "ID de publicación inválido" });
    }
    if (!validId(req.user.id)) {
      return res.status(401).json({ error: "Usuario autenticado inválido" });
    }
    const userId = new mongoose.Types.ObjectId(req.user.id);
    const postOwner = await Post.findById(postId).select("author audience moderation").lean();
    if (!postOwner) {
      return res.status(404).json({ error: "Publicación no encontrada" });
    }
    if (isGloballyHidden(postOwner) || !(await canViewPost(postOwner, req.user.id))) {
      return res.status(404).json({ error: "Publicación no encontrada" });
    }
    const likeRelation = await canInteract(req.user.id, postOwner.author);
    if (!likeRelation.allowed) {
      return res.status(403).json({ error: likeRelation.message, code: likeRelation.code });
    }
    const updatedPost = await Post.findByIdAndUpdate(
      postId,
      [
        {
          $set: {
            likes: {
              $cond: [
                { $in: [userId, { $ifNull: ["$likes", []] }] },
                {
                  $filter: {
                    input: { $ifNull: ["$likes", []] },
                    as: "likeUserId",
                    cond: { $ne: ["$$likeUserId", userId] }
                  }
                },
                { $concatArrays: [{ $ifNull: ["$likes", []] }, [userId]] }
              ]
            },
            reactions: {
              $cond: [
                { $in: [userId, { $ifNull: ["$likes", []] }] },
                {
                  $filter: {
                    input: { $ifNull: ["$reactions", []] },
                    as: "reaction",
                    cond: { $ne: ["$$reaction.user", userId] }
                  }
                },
                {
                  $concatArrays: [
                    {
                      $filter: {
                        input: { $ifNull: ["$reactions", []] },
                        as: "reaction",
                        cond: { $ne: ["$$reaction.user", userId] }
                      }
                    },
                    [{ user: userId, type: "like" }]
                  ]
                }
              ]
            }
          }
        }
      ],
      // Igual que al guardar: Mongoose 9 exige `updatePipeline` para los
      // pipelines, y sin él el «me gusta» devolvía 500 y no avisaba a nadie.
      { new: true, updatePipeline: true }
    )
      .select("_id likes author reactions")
      .lean();
    if (!updatedPost) {
      return res.status(404).json({ error: "Publicación no encontrada" });
    }
    const likes = Array.isArray(updatedPost.likes) ? updatedPost.likes : [];
    const liked = likes.some((likeUserId) => String(likeUserId) === String(userId));
    if (liked) {
      await notifySafely({
        recipient: updatedPost.author,
        actor: req.user.id,
        type: "like",
        post: updatedPost._id,
        io: req.app.get("io")
      });
    }
    return res.status(200).json({
      postId: String(updatedPost._id),
      liked,
      likesCount: likes.length
    });
  } catch (error) {
    console.error("LIKE_POST_ERROR:", error);
    return res.status(500).json({ error: "Error actualizando like" });
  }
});

// REMIX — Fase 7: derivación con atribución. La publicación nueva nace
// con linaje derivFrom verificado por el servidor (nunca declarado por el
// cliente) y la media de la original.
router.post("/:postId/remix", auth, requireUser, async (req, res) => {
  try {
    if (!validId(req.params.postId)) return res.status(400).json({ error: "ID de publicación inválido" });
    const original = await Post.findById(req.params.postId)
      .populate("author", AUTHOR_FIELDS)
      .lean();
    if (!original) return res.status(404).json({ error: "La publicación original no existe" });

    const relation = await canInteract(req.user.id, original.author?._id || original.author);
    if (!relation.allowed) return res.status(403).json({ error: relation.message });
    const visible = await canViewPost(original, req.user.id);
    if (!visible) return res.status(403).json({ error: "No puedes remezclar una publicación que no ves" });
    if (isGloballyHidden(original)) {
      return res.status(403).json({ error: "No puedes remezclar una publicación moderada" });
    }
    const originalAuthorId = String(original.author?._id || original.author || "");
    const originalAudienceType = original.audience?.type || "public";
    if (originalAudienceType !== "public" && originalAuthorId !== String(req.user.id)) {
      return res.status(403).json({
        error: "Solo puedes remezclar publicaciones públicas o propias"
      });
    }
    if (!original.media?.url) {
      return res.status(409).json({ error: "Solo se puede remezclar una publicación con media" });
    }

    const content = typeof req.body?.content === "string" ? req.body.content.trim() : "";
    if (content.length > MAX_POST_LENGTH) {
      return res.status(400).json({ error: "La publicación no puede superar 5000 caracteres" });
    }

    const post = await Post.create({
      content,
      author: req.user.id,
      likes: [],
      comments: [],
      media: {
        url: original.media.url,
        type: original.media.type,
        mimeType: original.media.mimeType || "",
        size: original.media.size || 0,
        alt: original.media.alt || ""
      },
      mediaItems: [],
      // Un remix nunca puede ampliar la audiencia de la publicación fuente.
      audience: {
        type: original.audience?.type || "public",
        ...(original.audience?.type === "circle" && original.audience?.circleId
          ? { circleId: original.audience.circleId }
          : {})
      },
      hashtags: extractHashtags(content),
      lineage: {
        derivedFrom: original._id,
        tool: "remix",
        aiGenerated: Boolean(original.lineage?.aiGenerated)
      },
      savedBy: []
    });
    await post.populate("author", AUTHOR_FIELDS);
    await post.populate({ path: "lineage.derivedFrom", select: "author", populate: { path: "author", select: "username displayName" } });
    return res.status(201).json({ post: normalizePost(post.toObject(), req.user.id) });
  } catch (error) {
    console.error("REMIX_POST_ERROR:", error);
    return res.status(500).json({ error: "Error creando el remix" });
  }
});

module.exports = router;
module.exports.parseMedia = parseMedia;
module.exports.parseMediaItems = parseMediaItems;
module.exports.verticalFeedFilter = verticalFeedFilter;
module.exports.getFeedPreferences = getFeedPreferences;
module.exports.applyFeedPreferences = applyFeedPreferences;
module.exports.recommendationReason = recommendationReason;
module.exports.normalizeFeedPosts = normalizeFeedPosts;
module.exports.parseLineage = parseLineage;
module.exports.parseFocalPoint = parseFocalPoint;
module.exports.parseSubtitles = parseSubtitles;
module.exports.parseTrim = parseTrim;
module.exports.vttDesdeTexto = vttDesdeTexto;
module.exports.parseMusic = parseMusic;
module.exports.parseEdit = parseEdit;
module.exports.parseClips = parseClips;
module.exports.parseVoz = parseVoz;
module.exports.LIMITE_CLIPS = LIMITE_CLIPS;
module.exports.VELOCIDAD_MINIMA = VELOCIDAD_MINIMA;
module.exports.VELOCIDAD_MAXIMA = VELOCIDAD_MAXIMA;
module.exports.TRANSICIONES_CLIP = TRANSICIONES_CLIP;
module.exports.parseVideoVariants = parseVideoVariants;
module.exports.LINEAGE_TOOLS = LINEAGE_TOOLS;

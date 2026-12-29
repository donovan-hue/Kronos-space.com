import { createPortal } from "react-dom";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AtSign, ChevronDown, ChevronUp, Globe2, Hash, HelpCircle, ImagePlus, MapPin, Music, Smile, Type, X } from "lucide-react";
import { uploadMedia } from "../../../services/postsService";
import { createStory } from "../../../services/storiesService";
import { getCircles } from "../../../services/circlesService";
import { obtenerCatalogoMusica } from "../../../services/musicService";
import { storySchema, STORY_AUDIENCE_TYPES } from "../../../schemas";
import { searchUsers } from "../../../services/usersService";
import { getTendencias } from "../../../services/discoveryService";
import { buscarLugares, lugarAqui } from "../../../services/placesService";
import MediaFraming from "../../../components/media/MediaFraming";
import IconoCromo from "../../../components/ui/IconoCromo";
import { ENCUADRE_INICIAL, enfoqueDesdeEncuadre } from "../../../lib/encuadre";

// Stickers (bloque 1.3). No se suben imágenes: se guardan datos y la historia
// los pinta con sus estilos, así una mención es un enlace de verdad y una
// encuesta se puede votar.
// Cada icono del raíl abre lo suyo y nada más. `panel` es justo eso: el que
// está abierto, sin botones de otras secciones dentro.
const PANELES_STICKER = ["emojis", "mencion", "etiqueta", "ubicacion", "pregunta", "texto"];
// Los que se escriben sobre la imagen: al pulsarlos aparece el cursor (sin
// barra ni caja) y el teclado.
const PANELES_TEXTO = ["texto", "pregunta"];
const TIPO_POR_PANEL = { texto: "texto", etiqueta: "hashtag", ubicacion: "location", pregunta: "question" };
const NOMBRE_EDITOR = {
  texto: "Texto sobre la imagen",
  etiqueta: "Etiqueta para la historia",
  ubicacion: "Ubicación de la historia",
  pregunta: "Pregunta de la historia"
};

// Tipos de letra del texto: lo que se elige aquí es lo que se guarda y lo que
// se ve en el visor.
const FUENTES_TEXTO = [
  { id: "clasica", etiqueta: "Clásica", familia: "system-ui, -apple-system, 'Segoe UI', sans-serif", peso: 700, estilo: "normal" },
  { id: "manuscrita", etiqueta: "Manuscrita", familia: "'Segoe Script', 'Bradley Hand', cursive", peso: 600, estilo: "normal" },
  { id: "gruesa", etiqueta: "Gruesa", familia: "Impact, 'Arial Black', sans-serif", peso: 900, estilo: "normal" },
  { id: "ancha", etiqueta: "Ancha", familia: "Georgia, 'Times New Roman', serif", peso: 700, estilo: "italic" }
];

function estiloFuente(id) {
  const fuente = FUENTES_TEXTO.find((item) => item.id === id) || FUENTES_TEXTO[0];
  return { fontFamily: fuente.familia, fontWeight: fuente.peso, fontStyle: fuente.estilo };
}

// Respaldo del icono # cuando la semana aún no tiene temas: son sugerencias,
// sin cifras inventadas. Si hay tendencias reales, mandan las reales.
const SUGERENCIAS_HASHTAG = ["Kronos", "Tlaquepaque", "música", "noche", "viaje", "comida", "arte", "lluvia", "memes", "fútbol"];

const EMOJIS = [
  "😀", "😂", "🥰", "😎", "🤩", "😴", "🤔", "😭", "😡", "🥳",
  "🔥", "✨", "💫", "⭐", "🌈", "☀️", "🌙", "⚡", "💥", "🎉",
  "❤️", "🧡", "💛", "💚", "💙", "💜", "🖤", "🤍", "💯", "👏",
  "👍", "🙌", "🤝", "✌️", "🫶", "💪", "🙏", "👀", "🧠", "🎧",
  "📸", "🎬", "🎵", "🍕", "☕", "🌮", "🍻", "🏆"
];


// El servidor solo acepta tres franjas (`position`), no coordenadas libres: así
// un sticker nunca queda fuera del marco en una pantalla pequeña.
const FRANJAS = ["arriba", "centro", "abajo"];
const CLASES_FRANJA = { arriba: "is-top", centro: "is-middle", abajo: "is-bottom" };

const AUDIENCE_OPTIONS = [
  ["public", "Todo el mundo"],
  ["followers", "Tus amigos"],
  ["circle", "Un círculo"]
];

const ETIQUETA_AUDIENCIA = Object.fromEntries(AUDIENCE_OPTIONS);

function franjaDesdeProporcion(proporcion) {
  if (proporcion < 1 / 3) return "arriba";
  if (proporcion < 2 / 3) return "centro";
  return "abajo";
}

function textoSticker(sticker) {
  if (sticker.type === "mention") return `@${sticker.text}`;
  if (sticker.type === "hashtag") return `#${sticker.text}`;
  if (sticker.type === "location") return `⌖ ${sticker.text}`;
  return sticker.text;
}

/** Botón del raíl: icono cromo y nada más, con su nombre accesible. */
function BotonRail({ etiqueta, Icono, onClick, activo = false }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={etiqueta}
      aria-pressed={activo}
      title={etiqueta}
      style={{
        width: 46,
        height: 46,
        display: "grid",
        placeItems: "center",
        borderRadius: "50%",
        border: "1px solid rgba(255, 255, 255, 0.28)",
        background: activo ? "rgba(255, 255, 255, 0.18)" : "rgba(0, 0, 0, 0.45)",
        color: "#fff",
        backdropFilter: "blur(6px)",
        cursor: "pointer"
      }}
    >
      <IconoCromo Icono={Icono} size={22} />
    </button>
  );
}

/**
 * STORIES — creador a pantalla completa.
 *
 * La foto ocupa toda la pantalla, como en TikTok: lo que se ve es lo que se
 * publica. Antes era una tarjeta con un cuadrito, y encima la vista previa
 * *era* el selector de archivos, así que tocarla volvía a abrir la galería.
 *
 * Dos pasos: 1) medio —mirar, mover, colocar stickers— y 2) detalles —textos,
 * audiencia, reacciones y música—. Los iconos viven en un raíl a la derecha.
 */
export default function StoryCreator({ open, onClose, onCreated }) {
  const [paso, setPaso] = useState(1);
  const [file, setFile] = useState(null);
  const [previewUrl, setPreviewUrl] = useState("");
  const [encuadre, setEncuadre] = useState(ENCUADRE_INICIAL);
  const [focalPoint, setFocalPoint] = useState(null);
  const [alt, setAlt] = useState("");
  const [caption, setCaption] = useState("");
  const [audienceType, setAudienceType] = useState("public");
  const [interactionsType, setInteractionsType] = useState("everyone");
  const [circles, setCircles] = useState([]);
  const [circleId, setCircleId] = useState("");
  const [errors, setErrors] = useState({});
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState("");
  // Stickers y música (bloque 1.3).
  const [stickers, setStickers] = useState([]);
  const [stickerTexto, setStickerTexto] = useState("");
  const [fuenteTexto, setFuenteTexto] = useState("clasica");
  const [catalogo, setCatalogo] = useState([]);
  const [busquedaMusica, setBusquedaMusica] = useState("");
  const [musicaId, setMusicaId] = useState("");
  const [musicaInicio, setMusicaInicio] = useState(0);
  const [audienciaAbierta, setAudienciaAbierta] = useState(false);
  const [busquedaAmigo, setBusquedaAmigo] = useState("");
  const [tendencias, setTendencias] = useState([]);
  const [busquedaLugar, setBusquedaLugar] = useState("");
  const [lugares, setLugares] = useState([]);
  const [buscandoLugares, setBuscandoLugares] = useState(false);
  const [errorLugar, setErrorLugar] = useState("");
  const [miUbicacion, setMiUbicacion] = useState(null);
  const [leyendoUbicacion, setLeyendoUbicacion] = useState(false);
  const [lugarElegido, setLugarElegido] = useState("");
  const [cargandoTendencias, setCargandoTendencias] = useState(false);
  const [amigos, setAmigos] = useState([]);
  const [buscandoAmigos, setBuscandoAmigos] = useState(false);
  const [panel, setPanel] = useState("");
  const textoRef = useRef(null);
  const lugarRef = useRef(null);
  const inputRef = useRef(null);
  const objectUrlRef = useRef("");
  const lienzoRef = useRef(null);
  const arrastreRef = useRef(null);
  const franjaTocadaRef = useRef("");
  const capturaRef = useRef(null);
  const musicaRef = useRef(null);

  const isVideo = useMemo(() => Boolean(file && file.type.startsWith("video/")), [file]);

  useEffect(() => {
    if (!open) return undefined;
    setPaso(1);
    setFile(null);
    setPreviewUrl("");
    setEncuadre(ENCUADRE_INICIAL);
    setFocalPoint(null);
    setAlt("");
    setCaption("");
    setAudienceType("public");
    setInteractionsType("everyone");
    setCircleId("");
    setErrors({});
    setError("");
    setUploading(false);
    setStickers([]);
    setStickerTexto("");
    setBusquedaAmigo("");
    setAmigos([]);
    setBuscandoAmigos(false);
    setMusicaId("");
    setMusicaInicio(0);
    setBusquedaMusica("");
    setAudienciaAbierta(false);
    setPanel("");
    let cancelled = false;
    // El catálogo es opcional: si falla, se publica la historia sin música y
    // la pantalla lo dice, en vez de bloquear la publicación.
    obtenerCatalogoMusica()
      .then(({ pistas }) => {
        if (!cancelled) setCatalogo(Array.isArray(pistas) ? pistas : []);
      })
      .catch(() => {
        if (!cancelled) setCatalogo([]);
      });
    getCircles()
      .then((list) => {
        if (!cancelled) setCircles(Array.isArray(list) ? list : []);
      })
      .catch(() => {
        if (!cancelled) setCircles([]);
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  // Mencionar como en Facebook/TikTok: escribes y eliges de la lista, no hay
  // que saberse el usuario de memoria.
  useEffect(() => {
    if (panel !== "mencion") return undefined;
    const termino = busquedaAmigo.trim();
    if (termino.length < 2) {
      setAmigos([]);
      setBuscandoAmigos(false);
      return undefined;
    }
    let cancelado = false;
    setBuscandoAmigos(true);
    const temporizador = setTimeout(async () => {
      try {
        const data = await searchUsers(termino);
        if (!cancelado) setAmigos((Array.isArray(data?.users) ? data.users : []).slice(0, 8));
      } catch {
        if (!cancelado) setAmigos([]);
      } finally {
        if (!cancelado) setBuscandoAmigos(false);
      }
    }, 250);
    return () => {
      cancelado = true;
      clearTimeout(temporizador);
    };
  }, [panel, busquedaAmigo]);

  // Al pulsar un icono de texto, el cursor aparece sobre la imagen y el teclado
  // se abre solo: nada de barras ni cajas. Con «#» la barra va en el panel.
  useEffect(() => {
    if (![...PANELES_TEXTO, "etiqueta", "ubicacion"].includes(panel)) return undefined;
    const temporizador = setTimeout(() => (panel === "ubicacion" ? lugarRef.current : textoRef.current)?.focus(), 40);
    return () => clearTimeout(temporizador);
  }, [panel]);

  // Buscar el lugar o la dirección. Se puede pedir con el botón «Buscar» o
  // dejando de teclear; ambos caminos usan la misma función.
  const correrBusquedaLugar = useCallback(
    (consulta) => {
      const limpia = String(consulta || "").trim();
      if (limpia.length < 2) {
        setLugares([]);
        return Promise.resolve();
      }

      setBuscandoLugares(true);
      return buscarLugares(limpia, miUbicacion ? { lat: miUbicacion.lat, lon: miUbicacion.lon } : {})
        .then(({ lugares: filas, motivo }) => {
          setLugares(Array.isArray(filas) ? filas : []);
          setErrorLugar(motivo || "");
        })
        .finally(() => setBuscandoLugares(false));
    },
    [miUbicacion]
  );

  useEffect(() => {
    if (panel !== "ubicacion") return undefined;
    if (busquedaLugar.trim().length < 2) {
      setLugares([]);
      setBuscandoLugares(false);
      return undefined;
    }

    let vivo = true;
    const temporizador = setTimeout(() => {
      if (vivo) correrBusquedaLugar(busquedaLugar);
    }, 350);

    return () => {
      vivo = false;
      clearTimeout(temporizador);
    };
  }, [panel, busquedaLugar, correrBusquedaLugar]);

  // Etiquetas por alcance real: personas distintas y publicaciones de los
  // últimos siete días. Sin datos, se ofrecen sugerencias sin cifras.
  useEffect(() => {
    if (panel !== "etiqueta") return undefined;
    let vivo = true;
    setCargandoTendencias(true);
    getTendencias({ dias: 7, limite: 10 })
      .then(({ tendencias: filas }) => {
        if (vivo) setTendencias(Array.isArray(filas) ? filas : []);
      })
      .catch(() => {
        if (vivo) setTendencias([]);
      })
      .finally(() => {
        if (vivo) setCargandoTendencias(false);
      });
    return () => {
      vivo = false;
    };
  }, [panel]);

  useEffect(() => {
    return () => {
      if (objectUrlRef.current && typeof URL.revokeObjectURL === "function") {
        URL.revokeObjectURL(objectUrlRef.current);
      }
    };
  }, []);

  function handleFileChange(event) {
    const selected = event.target.files?.[0];
    setError("");
    if (!selected) {
      setFile(null);
      setPreviewUrl("");
      return;
    }
    if (objectUrlRef.current && typeof URL.revokeObjectURL === "function") {
      URL.revokeObjectURL(objectUrlRef.current);
    }
    setFile(selected);
    setEncuadre(ENCUADRE_INICIAL);
    setFocalPoint(null);
    setStickers((actual) => actual.map((sticker) => ({ ...sticker, position: "centro" })));
    if (typeof URL.createObjectURL === "function") {
      const url = URL.createObjectURL(selected);
      objectUrlRef.current = url;
      setPreviewUrl(url);
    } else {
      setPreviewUrl("");
    }
  }

  function quitarArchivo() {
    if (objectUrlRef.current && typeof URL.revokeObjectURL === "function") {
      URL.revokeObjectURL(objectUrlRef.current);
    }
    objectUrlRef.current = "";
    setFile(null);
    setPreviewUrl("");
    setEncuadre(ENCUADRE_INICIAL);
    setFocalPoint(null);
    setPaso(1);
    if (inputRef.current) inputRef.current.value = "";
  }

  function agregarSticker() {
    if (stickers.length >= 12) return;
    const limpio = stickerTexto.trim().replace(/^[@#]+/, "");
    if (!limpio) return;
    const tipo = TIPO_POR_PANEL[panel] || "question";
    const sticker = { type: tipo, text: limpio, position: "centro" };
    if (tipo === "texto") sticker.fuente = fuenteTexto;
    setStickers((actual) => [...actual, sticker]);
    setStickerTexto("");
    setError("");
  }

  function agregarEmoji(emoji) {
    if (stickers.length >= 12) return;
    setStickers((actual) => [...actual, { type: "emoji", text: emoji, position: "centro" }]);
    setError("");
  }

  function agregarLugar(lugar) {
    if (!lugar || stickers.length >= 12) return;
    const cadena = Array.isArray(lugar.cadena) ? lugar.cadena : [];
    const pueblo = cadena[1] || cadena[0] || "";
    const nombre = lugar.nombre || "";
    if (!nombre) return;
    const texto = (pueblo && pueblo !== nombre ? `${nombre}, ${pueblo}` : nombre).slice(0, 120);

    setStickers((actual) => [
      ...actual,
      {
        type: "location",
        text: texto,
        position: "centro",
        ...(Number.isFinite(lugar.lat) && Number.isFinite(lugar.lon) ? { lat: lugar.lat, lon: lugar.lon } : {})
      }
    ]);
    setBusquedaLugar("");
    setLugares([]);
    setError("");
    // Que se vea que sí quedó elegido, aunque no haya foto.
    setLugarElegido(texto);
  }

  /** «Activar»: pide permiso y busca el sitio donde está la persona. */
  function usarMiUbicacion() {
    setErrorLugar("");
    if (!navigator.geolocation) {
      setErrorLugar("Este navegador no sabe dónde estás.");
      return;
    }

    setLeyendoUbicacion(true);
    navigator.geolocation.getCurrentPosition(
      (posicion) => {
        const lat = posicion.coords.latitude;
        const lon = posicion.coords.longitude;
        setMiUbicacion({ lat, lon });
        lugarAqui(lat, lon)
          .then(({ lugar, motivo }) => {
            if (lugar) {
              setLugares([lugar]);
              setErrorLugar("");
            } else {
              setErrorLugar(motivo || "Ahí no hay un lugar con nombre.");
            }
          })
          .finally(() => setLeyendoUbicacion(false));
      },
      () => {
        setLeyendoUbicacion(false);
        setErrorLugar("Sin permiso de ubicación: busca el lugar por su nombre.");
      },
      { enableHighAccuracy: true, timeout: 10000 }
    );
  }

  function agregarEtiqueta(tema) {
    if (stickers.length >= 12) return;
    const limpio = String(tema || "").trim().replace(/^[@#]+/, "").slice(0, 120);
    if (!limpio) return;
    setStickers((actual) => [...actual, { type: "hashtag", text: limpio, position: "centro" }]);
    setStickerTexto("");
    setError("");
  }

  function agregarMencion(username) {
    if (stickers.length >= 12 || !username) return;
    setStickers((actual) => [...actual, { type: "mention", text: username, position: "centro" }]);
    setBusquedaAmigo("");
    setAmigos([]);
    setError("");
  }

  function quitarSticker(indice) {
    setStickers((actual) => actual.filter((_, posicion) => posicion !== indice));
  }

  /** Mueve un sticker una franja arriba o abajo (alternativa con teclado al arrastre). */
  function moverSticker(indice, salto) {
    setStickers((actual) =>
      actual.map((sticker, posicion) => {
        if (posicion !== indice) return sticker;
        const actualFranja = FRANJAS.indexOf(sticker.position || "centro");
        const destino = Math.min(FRANJAS.length - 1, Math.max(0, actualFranja + salto));

        return { ...sticker, position: FRANJAS[destino] };
      })
    );
  }

  function alPresionarSticker(event, indice) {
    if (uploading) return;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    arrastreRef.current = { indice };
    franjaTocadaRef.current = "";
  }

  function alMoverSticker(event) {
    if (!arrastreRef.current || !lienzoRef.current) return;
    const caja = lienzoRef.current.getBoundingClientRect();

    if (!caja.height) return;

    const franja = franjaDesdeProporcion((event.clientY - caja.top) / caja.height);

    if (franja === franjaTocadaRef.current) return;

    franjaTocadaRef.current = franja;
    const indice = arrastreRef.current.indice;
    setStickers((actual) => actual.map((sticker, posicion) => (posicion === indice ? { ...sticker, position: franja } : sticker)));
  }

  function alSoltarSticker(event) {
    arrastreRef.current = null;
    franjaTocadaRef.current = "";
    event.currentTarget.releasePointerCapture?.(event.pointerId);
  }

  function alCambiarEncuadre(siguiente, enfoque) {
    setEncuadre(siguiente);
    setFocalPoint(enfoque || null);
  }

  function irADetalles() {
    if (!file) {
      setError("Elige una imagen o un video para tu historia.");
      return;
    }
    setError("");
    setErrors({});
    setPaso(2);
  }

  async function publish(event) {
    event.preventDefault();
    if (uploading) return;
    if (!file) {
      setError("Elige una imagen o un video para tu historia.");
      setPaso(1);
      return;
    }
    const parsed = storySchema.safeParse({ caption, alt, audienceType });
    if (!parsed.success) {
      const fieldErrors = {};
      for (const issue of parsed.error.issues) {
        const key = issue.path[0];
        if (key && !fieldErrors[key]) fieldErrors[key] = issue.message;
      }
      setErrors(fieldErrors);
      return;
    }
    if (audienceType === "circle" && !circleId) {
      setErrors({ audienceType: "Elige en qué círculo contarás la historia." });
      return;
    }
    setErrors({});
    setUploading(true);
    setError("");
    try {
      const uploaded = await uploadMedia(file);
      const enfoqueFinal = focalPoint || enfoqueDesdeEncuadre(encuadre, {
        ancho: uploaded.width || 0,
        alto: uploaded.height || 0,
        anchoMarco: 0,
        altoMarco: 0
      });
      const story = await createStory({
        media: {
          url: uploaded.url,
          type: uploaded.type,
          mimeType: uploaded.mimeType || file.type || "",
          size: uploaded.size || file.size || 0,
          alt: parsed.data.alt,
          // Solo viaja si la persona movió el encuadre: el centro (0.5, 0.5)
          // es lo que el servidor pone por defecto.
          ...(focalPoint && enfoqueFinal ? { focalPoint: enfoqueFinal } : {})
        },
        caption: parsed.data.caption,
        stickers,
        ...(musicaId ? { music: { trackId: musicaId, inicio: Number(musicaInicio) || 0 } } : {}),
        audience: audienceType === "circle" ? { type: "circle", circleId } : { type: audienceType },
        interactions: interactionsType
      });
      onCreated?.(story);
      onClose?.();
    } catch (requestError) {
      setError(requestError?.response?.data?.error || requestError?.message || "No se pudo publicar la historia.");
    } finally {
      setUploading(false);
    }
  }

  if (!open) return null;

  const etiquetaAudiencia = ETIQUETA_AUDIENCIA[audienceType] || "Todo el mundo";

  // El bloque de stickers sirve en los dos pasos: en el 1 para colocarlo sobre
  // la foto, en el 2 para repasar la lista.
  const panelAbierto = PANELES_STICKER.includes(panel);
  const listaStickers = stickers.length > 0 && (
    <ul className="k-story-sticker-list" style={{ marginTop: 8 }}>
      {stickers.map((sticker, indice) => (
        <li key={`${sticker.type}-${indice}`}>
          <span>{textoSticker(sticker)}<small className="k-muted"> · {sticker.position || "centro"}</small></span>
          <span style={{ display: "inline-flex", gap: 2 }}>
            <button
              type="button"
              className="k-button k-button-ghost"
              onClick={() => moverSticker(indice, -1)}
              aria-label={`Subir sticker ${sticker.text}`}
              disabled={(sticker.position || "centro") === "arriba"}
            >
              <ChevronUp size={14} />
            </button>
            <button
              type="button"
              className="k-button k-button-ghost"
              onClick={() => moverSticker(indice, 1)}
              aria-label={`Bajar sticker ${sticker.text}`}
              disabled={(sticker.position || "centro") === "abajo"}
            >
              <ChevronDown size={14} />
            </button>
            <button type="button" className="k-comment-delete" onClick={() => quitarSticker(indice)} aria-label={`Quitar sticker ${sticker.text}`}>
              ×
            </button>
          </span>
        </li>
      ))}
    </ul>
  );

  // Lo que sale al pulsar cada icono: solo eso, sin textos ni botones de otras
  // secciones.
  const contenidoPanel = (
    <div style={{ display: "grid", gap: 8, minWidth: 0 }}>
      {panel === "emojis" && (
        <div
          role="group"
          aria-label="Banco de emojis"
          style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(42px, 1fr))", gap: 6, width: "100%", maxHeight: "46vh", overflowY: "auto" }}
        >
          {EMOJIS.map((emoji) => (
            <button
              key={emoji}
              type="button"
              onClick={() => agregarEmoji(emoji)}
              aria-label={`Añadir emoji ${emoji}`}
              style={{ fontSize: "1.3rem", lineHeight: 1, padding: "8px 0", borderRadius: 12, border: "1px solid rgba(255,255,255,0.12)", background: "rgba(255,255,255,0.06)", cursor: "pointer" }}
            >
              {emoji}
            </button>
          ))}
        </div>
      )}

      {panel === "mencion" && (
        <div style={{ display: "grid", gap: 6 }}>
          <input
            value={busquedaAmigo}
            onChange={(event) => setBusquedaAmigo(event.target.value)}
            maxLength={40}
            placeholder="Busca a quién mencionar"
            aria-label="Buscar amigo para mencionar"
          />
          {buscandoAmigos && <small className="k-muted">Buscando…</small>}
          {!buscandoAmigos && busquedaAmigo.trim().length >= 2 && amigos.length === 0 && (
            <small className="k-muted">Nadie con ese nombre.</small>
          )}
          {amigos.length > 0 && (
            <ul role="list" style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 4, maxHeight: 150, overflowY: "auto" }}>
              {amigos.map((amigo) => (
                <li key={amigo._id || amigo.username}>
                  <button
                    type="button"
                    className="k-button k-button-ghost"
                    onClick={() => agregarMencion(amigo.username)}
                    aria-label={`Mencionar a ${amigo.username}`}
                    style={{ width: "100%", justifyContent: "flex-start" }}
                  >
                    @{amigo.username}{amigo.displayName ? ` · ${amigo.displayName}` : ""}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {panel === "etiqueta" && (
        <div style={{ display: "grid", gap: 8 }}>
          {/* La barra es para escribir la etiqueta que quiera la persona. */}
          <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
            <input
              ref={textoRef}
              value={stickerTexto}
              onChange={(event) => setStickerTexto(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  agregarSticker();
                }
              }}
              maxLength={120}
              autoFocus
              spellCheck={false}
              aria-label="Escribir etiqueta"
              style={{ flex: 1, minWidth: 0 }}
            />
            <button
              type="button"
              className="k-button k-button-secondary"
              onClick={agregarSticker}
              disabled={!stickerTexto.trim() || stickers.length >= 12}
              aria-label="Añadir la etiqueta escrita"
            >
              Añadir
            </button>
          </div>

          {cargandoTendencias && <small className="k-muted">Buscando las etiquetas con más alcance…</small>}

          {!cargandoTendencias && tendencias.length > 0 && (
            <div role="group" aria-label="Etiquetas recomendadas por alcance" style={{ display: "grid", gap: 4 }}>
              {tendencias.map((tema) => (
                <button
                  key={tema.tag}
                  type="button"
                  className="k-button k-button-ghost"
                  onClick={() => agregarEtiqueta(tema.tag)}
                  aria-label={`Añadir etiqueta ${tema.tag}`}
                  style={{ width: "100%", justifyContent: "space-between", gap: 8, padding: "6px 10px" }}
                >
                  <span>#{tema.tag}</span>
                  <small className="k-muted">
                    {Number(tema.autores) || 0} {Number(tema.autores) === 1 ? "persona" : "personas"} · {Number(tema.publicaciones) || 0}{" "}
                    {Number(tema.publicaciones) === 1 ? "publicación" : "publicaciones"}
                  </small>
                </button>
              ))}
            </div>
          )}

          {!cargandoTendencias && tendencias.length === 0 && (
            <div role="group" aria-label="Etiquetas sugeridas" style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
              {SUGERENCIAS_HASHTAG.map((tema) => (
                <button
                  key={tema}
                  type="button"
                  className="k-button k-button-ghost"
                  onClick={() => agregarEtiqueta(tema)}
                  aria-label={`Añadir etiqueta ${tema}`}
                  style={{ padding: "4px 10px", borderRadius: 999 }}
                >
                  #{tema}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {panel === "ubicacion" && (
        <div style={{ display: "grid", gap: 8 }}>
          <div style={{ display: "flex", gap: 6 }}>
            <input
              ref={lugarRef}
              value={busquedaLugar}
              onChange={(event) => setBusquedaLugar(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && lugares.length > 0) {
                  event.preventDefault();
                  agregarLugar(lugares[0]);
                }
              }}
              maxLength={80}
              autoFocus
              spellCheck={false}
              placeholder="Dirección, domicilio o lugar"
              aria-label="Buscar lugar o dirección"
              style={{ flex: 1, minWidth: 0 }}
            />
            <button
              type="button"
              className="k-button k-button-secondary"
              onClick={() => correrBusquedaLugar(busquedaLugar)}
              disabled={buscandoLugares || busquedaLugar.trim().length < 2}
              aria-label="Buscar el lugar escrito"
            >
              Buscar
            </button>
          </div>

          {buscandoLugares && <small className="k-muted">Buscando lugares…</small>}
          {errorLugar && <small style={{ color: "#ff9b9b" }}>{errorLugar}</small>}

          {lugarElegido && (
            <small role="status" style={{ color: "#9ef0b8" }}>
              Añadido: 📍 {lugarElegido}
            </small>
          )}

          {lugares.length > 0 && (
            <ul
              role="list"
              aria-label="Lugares encontrados"
              style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 4, maxHeight: 170, overflowY: "auto" }}
            >
              {lugares.map((lugar) => (
                <li key={lugar.id || `${lugar.lat},${lugar.lon}`}>
                  <button
                    type="button"
                    className="k-button k-button-ghost"
                    onClick={() => agregarLugar(lugar)}
                    aria-label={`Elegir lugar ${lugar.nombre}`}
                    style={{ width: "100%", display: "grid", gap: 2, justifyItems: "start", textAlign: "left", padding: "6px 8px" }}
                  >
                    <strong style={{ fontSize: "0.95rem" }}>{lugar.nombre}</strong>
                    {Array.isArray(lugar.cadena) && lugar.cadena.length > 0 && (
                      <small className="k-muted">{lugar.cadena.join(" · ")}</small>
                    )}
                  </button>
                </li>
              ))}
            </ul>
          )}

          {/* La ubicación del celular es el respaldo, no el botón de la barra. */}
          <button
            type="button"
            className="k-button k-button-ghost"
            onClick={usarMiUbicacion}
            disabled={leyendoUbicacion}
            aria-label="Usar la ubicación de mi celular"
            style={{ justifySelf: "start", padding: "4px 8px" }}
          >
            📍 {leyendoUbicacion ? "Leyendo tu ubicación…" : "Usar la ubicación de mi celular"}
          </button>
        </div>
      )}

      {panel === "texto" && (
        <div role="group" aria-label="Tipo de letra" style={{ display: "flex", gap: 6, overflowX: "auto" }}>
          {FUENTES_TEXTO.map((fuente) => (
            <button
              key={fuente.id}
              type="button"
              onClick={() => setFuenteTexto(fuente.id)}
              aria-pressed={fuenteTexto === fuente.id}
              aria-label={`Letra ${fuente.etiqueta}`}
              style={{
                padding: "6px 12px",
                borderRadius: 999,
                whiteSpace: "nowrap",
                border: fuenteTexto === fuente.id ? "1px solid rgba(255,255,255,0.85)" : "1px solid rgba(255,255,255,0.18)",
                background: fuenteTexto === fuente.id ? "rgba(255,255,255,0.18)" : "rgba(255,255,255,0.05)",
                color: "#fff",
                cursor: "pointer",
                ...estiloFuente(fuente.id)
              }}
            >
              {fuente.etiqueta}
            </button>
          ))}
        </div>
      )}

      {listaStickers}
    </div>
  );

  return createPortal(
    <div
      className="k-story-creator"
      role="dialog"
      aria-modal="true"
      aria-label="Crear historia"
      style={{ padding: 0, placeItems: "stretch", background: "#000" }}
    >
      <div
        className="k-story-creator-card"
        style={{
          position: "relative",
          width: "100%",
          height: "100%",
          maxHeight: "none",
          padding: 0,
          borderRadius: 0,
          border: 0,
          overflow: "hidden",
          background: "#000"
        }}
      >
        {/* Capa 1: el medio ocupa toda la pantalla. */}
        <div ref={lienzoRef} style={{ position: "absolute", inset: 0, background: "#000" }}>
          {previewUrl && PANELES_TEXTO.includes(panel) && (
            <textarea
              ref={textoRef}
              value={stickerTexto}
              onChange={(event) => setStickerTexto(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey) {
                  event.preventDefault();
                  agregarSticker();
                }
              }}
              maxLength={120}
              rows={1}
              autoFocus
              spellCheck={false}
              aria-label={NOMBRE_EDITOR[panel] || "Texto sobre la imagen"}
              style={{
                position: "absolute",
                left: "8%",
                right: "8%",
                top: "44%",
                zIndex: 20,
                transform: "translateY(-50%)",
                background: "transparent",
                border: 0,
                outline: "none",
                boxShadow: "none",
                resize: "none",
                textAlign: "center",
                color: "#fff",
                caretColor: "#fff",
                padding: 0,
                fontSize: panel === "texto" ? "2rem" : "1.5rem",
                lineHeight: 1.2,
                textShadow: "0 2px 12px rgba(0, 0, 0, 0.9)",
                ...estiloFuente(panel === "texto" ? fuenteTexto : "clasica")
              }}
            />
          )}

          {previewUrl ? (
            <MediaFraming
              pantallaCompleta
              src={previewUrl}
              tipo={isVideo ? "video" : "image"}
              alt="Vista previa de la historia"
              encuadre={encuadre}
              onCambio={alCambiarEncuadre}
              aviso="Así se verá a pantalla completa. Ver completa solo sirve para revisarla."
            />
          ) : (
            <label
              className="k-story-file-label"
              style={{
                position: "absolute",
                inset: 0,
                display: "grid",
                placeItems: "center",
                alignContent: "center",
                padding: 24,
                border: 0,
                borderRadius: 0,
                background: "radial-gradient(circle at 50% 40%, #16161f 0%, #05050a 70%)"
              }}
            >
              <span className="k-story-creator-empty">
                <strong>Elige una imagen o video</strong>
                <small className="k-muted">JPG, PNG, WebP · MP4, WebM, MOV</small>
              </span>
              <input
                ref={inputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp,video/mp4,video/webm,video/quicktime"
                onChange={handleFileChange}
                aria-label="Imagen o video de la historia"
              />
            </label>
          )}

          {/* Stickers sobre su franja: también sin foto, para que se vea lo que
              ya se eligió. */}
          {FRANJAS.map((franja) => {
              const enFranja = stickers
                .map((sticker, indice) => ({ sticker, indice }))
                .filter(({ sticker }) => (sticker.position || "centro") === franja);

              if (enFranja.length === 0) return null;

              return (
                <div key={franja} className={`k-story-sticker-slot ${CLASES_FRANJA[franja]}`} style={{ zIndex: 15 }}>
                  {enFranja.map(({ sticker, indice }) => (
                    <button
                      key={`${sticker.type}-${franja}-${indice}`}
                      type="button"
                      className="k-story-sticker"
                      aria-label={`Mover sticker ${sticker.text}`}
                      title="Arrastra para cambiar de franja"
                      onPointerDown={(event) => alPresionarSticker(event, indice)}
                      onPointerMove={alMoverSticker}
                      onPointerUp={alSoltarSticker}
                      onPointerCancel={alSoltarSticker}
                      style={{
                        cursor: "grab",
                        touchAction: "none",
                        ...(sticker.type === "texto"
                          ? { ...estiloFuente(sticker.fuente), background: "transparent", fontSize: "1.4rem", textShadow: "0 2px 12px rgba(0, 0, 0, 0.9)" }
                          : sticker.type === "location"
                            ? { background: "#fff", color: "#111", borderRadius: 10, padding: "6px 12px", fontWeight: 800, textTransform: "uppercase", letterSpacing: "0.02em", fontSize: "0.85rem" }
                            : { background: "rgba(0, 0, 0, 0.72)" })
                      }}
                    >
                      {sticker.type === "location" ? `📍 ${sticker.text}` : textoSticker(sticker)}
                    </button>
                  ))}
                </div>
              );
            })}
        </div>

        {/* Capa 2: cabecera flotante. */}
        <header
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            right: 0,
            zIndex: 25,
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
            padding: "10px 12px 18px",
            background: "linear-gradient(to bottom, rgba(0, 0, 0, 0.72), rgba(0, 0, 0, 0))"
          }}
        >
          <div style={{ display: "grid", gap: 2 }}>
            <strong style={{ fontSize: "1rem" }}>Crear historia</strong>
            <small className="k-muted" role="status">
              {paso === 1 ? "Paso 1 de 2 · imagen o video" : "Paso 2 de 2 · detalles"}
            </small>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar creador de historias"
            style={{
              width: 40,
              height: 40,
              display: "grid",
              placeItems: "center",
              borderRadius: "50%",
              border: "1px solid rgba(255, 255, 255, 0.28)",
              background: "rgba(0, 0, 0, 0.5)",
              color: "#fff",
              cursor: "pointer"
            }}
          >
            <X size={20} />
          </button>
        </header>

        {/* Capa 3: raíl de herramientas. */}
        <nav
          aria-label="Herramientas de la historia"
          style={{
            position: "absolute",
            right: 10,
            top: "50%",
            transform: "translateY(-50%)",
            zIndex: 25,
            display: "grid",
            gap: 8,
            justifyItems: "center",
            maxHeight: "72vh",
            overflowY: "auto",
            paddingRight: 2
          }}
        >
          {previewUrl && (
            <label
              title="Cambiar imagen o video"
              style={{
                width: 46,
                height: 46,
                display: "grid",
                placeItems: "center",
                borderRadius: "50%",
                border: "1px solid rgba(255, 255, 255, 0.28)",
                background: "rgba(0, 0, 0, 0.45)",
                cursor: "pointer"
              }}
            >
              <IconoCromo Icono={ImagePlus} size={22} />
              <input
                ref={inputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp,video/mp4,video/webm,video/quicktime"
                onChange={handleFileChange}
                aria-label="Imagen o video de la historia"
                style={{ display: "none" }}
              />
              <span className="k-muted" style={{ position: "absolute", width: 1, height: 1, overflow: "hidden" }}>
                Cambiar imagen o video
              </span>
            </label>
          )}
          {[
            { panel: "emojis", etiqueta: "Emojis", Icono: Smile },
            { panel: "mencion", etiqueta: "Mención", Icono: AtSign },
            { panel: "etiqueta", etiqueta: "Etiqueta", Icono: Hash },
            { panel: "ubicacion", etiqueta: "Ubicación", Icono: MapPin },
            { panel: "pregunta", etiqueta: "Pregunta", Icono: HelpCircle }
          ].map(({ panel: id, etiqueta, Icono }) => (
            <BotonRail
              key={id}
              etiqueta={etiqueta}
              Icono={Icono}
              activo={panel === id}
              onClick={() => {
                setPaso(1);
                setPanel((actual) => (actual === id ? "" : id));
              }}
            />
          ))}
          <BotonRail
            etiqueta="Texto"
            Icono={Type}
            activo={panel === "texto"}
            onClick={() => {
              setPaso(1);
              setPanel((actual) => (actual === "texto" ? "" : "texto"));
            }}
          />
          <BotonRail
            etiqueta="Música"
            Icono={Music}
            activo={panel === "musica"}
            onClick={() => {
              setPaso(2);
              setPanel("musica");
              setTimeout(() => musicaRef.current?.focus(), 0);
            }}
          />
          <BotonRail
            etiqueta={`Audiencia (${etiquetaAudiencia})`}
            Icono={Globe2}
            activo={audienciaAbierta}
            onClick={() => {
              setPaso(2);
              setPanel("");
              setAudienciaAbierta((abierta) => !abierta);
            }}
          />
        </nav>

        {/* Capa 4: pie. Paso 1 = acciones; paso 2 = hoja de detalles. */}
        {paso === 1 ? (
          <div
            style={{
              position: "absolute",
              left: 0,
              right: 0,
              bottom: 62,
              zIndex: 26,
              display: "flex",
              justifyContent: "flex-end",
              alignItems: "center",
              gap: 8,
              padding: "0 12px"
            }}
          >
            {panelAbierto && (
              <div
                style={{
                  position: "absolute",
                  left: 12,
                  right: 68,
                  bottom: 56,
                  padding: 10,
                  borderRadius: 14,
                  background: "rgba(8, 8, 12, 0.94)",
                  border: "1px solid rgba(255,255,255,0.14)"
                }}
              >
                {contenidoPanel}
              </div>
            )}
            {previewUrl && (
              <button type="button" className="k-button k-button-ghost" onClick={quitarArchivo} disabled={uploading}>
                Quitar
              </button>
            )}
            <button type="button" className="k-button k-button-primary" onClick={irADetalles} disabled={uploading}>
              Siguiente
            </button>
          </div>
        ) : (
          <form
            onSubmit={publish}
            noValidate
            style={{
              position: "absolute",
              left: 0,
              right: 0,
              bottom: 0,
              zIndex: 26,
              display: "grid",
              gap: 10,
              maxHeight: "64%",
              overflowY: "auto",
              padding: "14px 14px 18px",
              borderTopLeftRadius: 18,
              borderTopRightRadius: 18,
              borderTop: "1px solid rgba(255,255,255,0.12)",
              background: "rgba(8, 8, 12, 0.94)",
              backdropFilter: "blur(10px)"
            }}
          >
            <label className="k-story-field">
              Texto alternativo
              <input
                value={alt}
                onChange={(event) => setAlt(event.target.value)}
                maxLength={500}
                placeholder="Describe la imagen para lectores de pantalla"
              />
              {errors.alt && <small className="k-story-error" role="alert">{errors.alt}</small>}
            </label>

            <label className="k-story-field">
              Texto de la historia
              <textarea
                ref={capturaRef}
                value={caption}
                onChange={(event) => setCaption(event.target.value)}
                maxLength={500}
                rows={2}
                placeholder="Opcional: escribe algo sobre tu historia"
              />
              {errors.caption && <small className="k-story-error" role="alert">{errors.caption}</small>}
            </label>

            <div className="k-story-field" style={{ position: "relative" }}>
              <span>Audiencia</span>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <button
                  type="button"
                  className="k-story-icon-button"
                  aria-label={`Audiencia: ${etiquetaAudiencia}`}
                  aria-expanded={audienciaAbierta}
                  onClick={() => setAudienciaAbierta((abierta) => !abierta)}
                  title={etiquetaAudiencia}
                >
                  <IconoCromo Icono={Globe2} size={20} />
                </button>
                {audienciaAbierta && (
                  <div
                    role="group"
                    aria-label="Elige la audiencia"
                    style={{
                      position: "absolute",
                      top: 34,
                      left: 0,
                      zIndex: 30,
                      display: "grid",
                      gap: 4,
                      padding: 8,
                      borderRadius: 12,
                      border: "1px solid var(--k-border)",
                      background: "var(--k-surface)",
                      boxShadow: "0 12px 28px rgba(0, 0, 0, 0.35)"
                    }}
                  >
                    {AUDIENCE_OPTIONS.filter(([value]) => STORY_AUDIENCE_TYPES.includes(value)).map(([value, label]) => (
                      <button
                        key={value}
                        type="button"
                        className="k-button k-button-ghost"
                        aria-pressed={audienceType === value}
                        onClick={() => {
                          setAudienceType(value);
                          setAudienciaAbierta(false);
                        }}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                )}
              </div>
              {errors.audienceType && <small className="k-story-error" role="alert">{errors.audienceType}</small>}
            </div>

            {audienceType === "circle" && (
              <label className="k-story-field">
                Círculo
                <select value={circleId} onChange={(event) => setCircleId(event.target.value)} aria-label="Círculo de la historia">
                  <option value="">Elige un círculo</option>
                  {circles.map((circle) => (
                    <option key={circle._id} value={circle._id}>{circle.name}</option>
                  ))}
                </select>
                {circles.length === 0 && <small className="k-muted">Aún no tienes círculos. Créalos en Círculos.</small>}
              </label>
            )}

            <label className="k-story-field">
              Quién puede reaccionar y comentar
              <select value={interactionsType} onChange={(event) => setInteractionsType(event.target.value)} aria-label="Quién puede reaccionar y comentar">
                <option value="friends">Tus amigos</option>
                <option value="everyone">Todo el mundo</option>
                <option value="none">Nadie</option>
              </select>
            </label>

            {panelAbierto && contenidoPanel}

            <fieldset className="k-story-music" style={{ borderColor: "rgba(255,255,255,0.16)" }}>
              <legend>Música</legend>
              {catalogo.length === 0 ? (
                <p className="k-muted">No hay música disponible en el catálogo.</p>
              ) : (
                <div className="k-story-music-picker">
                  <input
                    ref={musicaRef}
                    value={busquedaMusica}
                    onChange={(event) => setBusquedaMusica(event.target.value)}
                    placeholder="Buscar en el catálogo"
                    aria-label="Buscar música"
                  />
                  <select value={musicaId} onChange={(event) => setMusicaId(event.target.value)} aria-label="Pista de música">
                    <option value="">Sin música</option>
                    {catalogo
                      .filter((pista) => {
                        const texto = busquedaMusica.trim().toLowerCase();
                        if (!texto) return true;
                        return `${pista.titulo} ${pista.autor}`.toLowerCase().includes(texto);
                      })
                      .slice(0, 40)
                      .map((pista) => (
                        <option key={pista._id} value={pista._id}>
                          {pista.titulo}{pista.autor ? ` · ${pista.autor}` : ""}
                        </option>
                      ))}
                  </select>
                  {musicaId && (
                    <label className="k-story-music-start">
                      Empieza en el segundo
                      <input
                        type="number"
                        min="0"
                        max="600"
                        value={musicaInicio}
                        onChange={(event) => setMusicaInicio(Math.max(0, Math.min(600, Number(event.target.value) || 0)))}
                      />
                    </label>
                  )}
                </div>
              )}
            </fieldset>

            {error && <p className="k-story-error" role="alert">{error}</p>}

            <div className="k-story-creator-actions">
              <button type="button" className="k-button k-button-ghost" onClick={() => setPaso(1)} disabled={uploading}>
                Atrás
              </button>
              <button type="submit" className="k-button k-button-primary" disabled={uploading}>
                {uploading ? "Publicando..." : "Publicar historia"}
              </button>
            </div>
          </form>
        )}

        {error && paso === 1 && (
          <p
            className="k-story-error"
            role="alert"
            style={{ position: "absolute", left: 12, right: 12, bottom: 112, zIndex: 27, margin: 0 }}
          >
            {error}
          </p>
        )}
      </div>
    </div>,
    document.body
  );
}

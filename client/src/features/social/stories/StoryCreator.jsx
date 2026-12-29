import { createPortal } from "react-dom";
import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronUp, Globe2, X } from "lucide-react";
import { uploadMedia } from "../../../services/postsService";
import { createStory } from "../../../services/storiesService";
import { getCircles } from "../../../services/circlesService";
import { obtenerCatalogoMusica } from "../../../services/musicService";
import { storySchema, STORY_AUDIENCE_TYPES } from "../../../schemas";
import MediaFraming from "../../../components/media/MediaFraming";
import IconoCromo from "../../../components/ui/IconoCromo";
import { ENCUADRE_INICIAL } from "../../../lib/encuadre";

// Stickers (bloque 1.3). No se suben imágenes: se guardan datos y la historia
// los pinta con sus estilos, así una mención es un enlace de verdad y una
// encuesta se puede votar.
const STICKER_TIPOS = [
  { id: "mention", label: "Mención", placeholder: "usuario" },
  { id: "hashtag", label: "Etiqueta", placeholder: "tema" },
  { id: "location", label: "Ubicación", placeholder: "Tlaquepaque" },
  { id: "question", label: "Pregunta", placeholder: "¿Qué te parece?" }
];

// El servidor solo acepta tres franjas (`position`), no coordenadas libres: así
// un sticker nunca queda fuera del marco en una pantalla pequeña. El creador
// arrastra entre esas tres franjas y manda la que toca; antes no mandaba
// ninguna y todos caían en «centro».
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

/**
 * STORIES — creador.
 *
 * Sube el archivo con el endpoint de media existente y crea la historia
 * referenciando la URL ya alojada en Kronos. La expiración (24 h) la
 * decide el servidor; aquí solo se elige media, textos y audiencia.
 *
 * Dos pasos: primero el medio (donde se mira, se mueve y se colocan los
 * stickers), después los detalles. Antes era un formulario largo y la foto de
 * vista previa *era* el selector de archivos: tocarla volvía a abrir la
 * galería, así que no se podía ni mirar.
 */
export default function StoryCreator({ open, onClose, onCreated }) {
  const [paso, setPaso] = useState(1);
  const [file, setFile] = useState(null);
  const [previewUrl, setPreviewUrl] = useState("");
  const [encuadre, setEncuadre] = useState(ENCUADRE_INICIAL);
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
  const [stickerTipo, setStickerTipo] = useState("mention");
  const [stickerTexto, setStickerTexto] = useState("");
  const [encuestaPregunta, setEncuestaPregunta] = useState("");
  const [encuestaOpciones, setEncuestaOpciones] = useState(["", ""]);
  const [catalogo, setCatalogo] = useState([]);
  const [busquedaMusica, setBusquedaMusica] = useState("");
  const [musicaId, setMusicaId] = useState("");
  const [musicaInicio, setMusicaInicio] = useState(0);
  const [audienciaAbierta, setAudienciaAbierta] = useState(false);
  const inputRef = useRef(null);
  const objectUrlRef = useRef("");
  const lienzoRef = useRef(null);
  const arrastreRef = useRef(null);
  const franjaTocadaRef = useRef("");

  const isVideo = useMemo(() => Boolean(file && file.type.startsWith("video/")), [file]);

  useEffect(() => {
    if (!open) return undefined;
    setPaso(1);
    setFile(null);
    setPreviewUrl("");
    setEncuadre(ENCUADRE_INICIAL);
    setAlt("");
    setCaption("");
    setAudienceType("public");
    setInteractionsType("everyone");
    setCircleId("");
    setErrors({});
    setError("");
    setUploading(false);
    setStickers([]);
    setStickerTipo("mention");
    setStickerTexto("");
    setEncuestaPregunta("");
    setEncuestaOpciones(["", ""]);
    setMusicaId("");
    setMusicaInicio(0);
    setBusquedaMusica("");
    setAudienciaAbierta(false);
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
    setPaso(1);
    if (inputRef.current) inputRef.current.value = "";
  }

  function agregarSticker() {
    if (stickers.length >= 12) return;
    if (stickerTipo === "poll") {
      const opciones = encuestaOpciones.map((opcion) => opcion.trim()).filter(Boolean).slice(0, 4);
      if (!encuestaPregunta.trim() || opciones.length < 2) {
        setError("Una encuesta necesita una pregunta y al menos dos opciones.");
        return;
      }
      setStickers((actual) => [...actual, { type: "poll", text: encuestaPregunta.trim(), options: opciones, position: "centro" }]);
      setEncuestaPregunta("");
      setEncuestaOpciones(["", ""]);
      setError("");
      return;
    }
    const limpio = stickerTexto.trim().replace(/^[@#]+/, "");
    if (!limpio) return;
    setStickers((actual) => [...actual, { type: stickerTipo, text: limpio, position: "centro" }]);
    setStickerTexto("");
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
      const story = await createStory({
        media: {
          url: uploaded.url,
          type: uploaded.type,
          mimeType: uploaded.mimeType || file.type || "",
          size: uploaded.size || file.size || 0,
          alt: parsed.data.alt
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

  // El botón de «añadir sticker» se repite en los dos pasos: en el 1 para
  // colocarlo sobre la foto, en el 2 para repasar la lista.
  const constructorStickers = (
    <fieldset className="k-story-stickers">
      <legend>Stickers</legend>
      <p className="k-muted">
        Se pintan sobre la historia en tres franjas —arriba, centro, abajo—: arrástralos sobre la foto o muévelos con las flechas.
      </p>
      <div className="k-story-sticker-add">
        <select value={stickerTipo} onChange={(event) => setStickerTipo(event.target.value)} aria-label="Tipo de sticker">
          {STICKER_TIPOS.map((tipo) => (
            <option key={tipo.id} value={tipo.id}>{tipo.label}</option>
          ))}
          <option value="poll">Encuesta</option>
        </select>

        {stickerTipo === "poll" ? (
          <div className="k-story-poll-builder">
            <input
              value={encuestaPregunta}
              onChange={(event) => setEncuestaPregunta(event.target.value)}
              maxLength={120}
              placeholder="Pregunta"
              aria-label="Pregunta de la encuesta"
            />
            {encuestaOpciones.map((opcion, indice) => (
              <input
                key={indice}
                value={opcion}
                onChange={(event) => setEncuestaOpciones((actual) => actual.map((item, posicion) => (posicion === indice ? event.target.value : item)))}
                maxLength={40}
                placeholder={`Opción ${indice + 1}`}
                aria-label={`Opción ${indice + 1} de la encuesta`}
              />
            ))}
            {encuestaOpciones.length < 4 && (
              <button type="button" className="k-button k-button-ghost" onClick={() => setEncuestaOpciones((actual) => [...actual, ""])}>
                Añadir opción
              </button>
            )}
          </div>
        ) : (
          <input
            value={stickerTexto}
            onChange={(event) => setStickerTexto(event.target.value)}
            maxLength={120}
            placeholder={STICKER_TIPOS.find((tipo) => tipo.id === stickerTipo)?.placeholder || ""}
            aria-label="Texto del sticker"
          />
        )}

        <button type="button" className="k-button k-button-secondary" onClick={agregarSticker} disabled={stickers.length >= 12}>
          Añadir
        </button>
      </div>

      {stickers.length > 0 && (
        <ul className="k-story-sticker-list">
          {stickers.map((sticker, indice) => (
            <li key={`${sticker.type}-${indice}`}>
              <span>
                <strong>{sticker.type === "poll" ? "Encuesta" : sticker.type}</strong>{" "}
                {sticker.text}
                {sticker.type === "poll" ? ` · ${sticker.options.join(" / ")}` : ""}
                <small className="k-muted"> · {sticker.position || "centro"}</small>
              </span>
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
      )}
    </fieldset>
  );

  return createPortal(
    <div className="k-story-creator" role="dialog" aria-modal="true" aria-label="Crear historia">
      <div className="k-story-creator-card">
        <header className="k-story-creator-head">
          <div>
            <h2>Crear historia</h2>
            <small className="k-muted" role="status">{paso === 1 ? "Paso 1 de 2 · imagen o video" : "Paso 2 de 2 · detalles"}</small>
          </div>
          <button type="button" className="k-story-icon-button" onClick={onClose} aria-label="Cerrar creador de historias">
            <X size={20} />
          </button>
        </header>

        {paso === 1 ? (
          <section aria-label="Paso 1: imagen o video">
            <p className="k-muted k-story-creator-hint">
              Las historias duran 24 horas y después pasan a tu archivo personal.
            </p>

            {previewUrl ? (
              <div ref={lienzoRef} style={{ position: "relative" }}>
                <MediaFraming
                  src={previewUrl}
                  tipo={isVideo ? "video" : "image"}
                  alt="Vista previa de la historia"
                  encuadre={encuadre}
                  onCambio={(siguiente) => setEncuadre(siguiente)}
                  alto={360}
                  mostrarModos={false}
                  aviso="La historia se ve completa; arrastra o haz zoom solo para revisarla."
                />
                {FRANJAS.map((franja) => {
                  const enFranja = stickers
                    .map((sticker, indice) => ({ sticker, indice }))
                    .filter(({ sticker }) => (sticker.position || "centro") === franja);

                  if (enFranja.length === 0) return null;

                  return (
                    <div key={franja} className={`k-story-sticker-slot ${CLASES_FRANJA[franja]}`} style={{ zIndex: 5 }}>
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
                          style={{ cursor: "grab", touchAction: "none", background: "rgba(0, 0, 0, 0.72)" }}
                        >
                          {textoSticker(sticker)}
                        </button>
                      ))}
                    </div>
                  );
                })}
              </div>
            ) : (
              <label className="k-story-file-label">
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

            {previewUrl && (
              <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
                <label className="k-button k-button-secondary" style={{ cursor: "pointer" }}>
                  Cambiar imagen o video
                  <input
                    ref={inputRef}
                    type="file"
                    accept="image/jpeg,image/png,image/webp,video/mp4,video/webm,video/quicktime"
                    onChange={handleFileChange}
                    aria-label="Imagen o video de la historia"
                    style={{ display: "none" }}
                  />
                </label>
                <button type="button" className="k-button k-button-ghost" onClick={quitarArchivo} disabled={uploading}>
                  Quitar
                </button>
              </div>
            )}

            {constructorStickers}

            {error && <p className="k-story-error" role="alert">{error}</p>}

            <div className="k-story-creator-actions">
              <button type="button" className="k-button k-button-ghost" onClick={onClose} disabled={uploading}>
                Cancelar
              </button>
              <button type="button" className="k-button k-button-primary" onClick={irADetalles} disabled={uploading}>
                Siguiente
              </button>
            </div>
          </section>
        ) : (
          <form onSubmit={publish} noValidate>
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
                      zIndex: 6,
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

            {constructorStickers}

            <fieldset className="k-story-music">
              <legend>Música</legend>
              {catalogo.length === 0 ? (
                <p className="k-muted">No hay música disponible en el catálogo.</p>
              ) : (
                <div className="k-story-music-picker">
                  <input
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
      </div>
    </div>,
    document.body
  );
}

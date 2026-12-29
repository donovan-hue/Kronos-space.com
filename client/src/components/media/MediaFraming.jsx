import { useCallback, useEffect, useRef, useState } from "react";
import { Maximize2, Minimize2, RotateCcw } from "lucide-react";

import IconoCromo from "../ui/IconoCromo";
import {
  ENCUADRE_INICIAL,
  MODO_COMPLETA,
  MODO_RELLENAR,
  ZOOM_MAX,
  ZOOM_MIN,
  enfoqueDesdeEncuadre,
  limitarEncuadre
} from "../../lib/encuadre";

/**
 * RECUADRO DEL MEDIO — ver completa, rellenar, arrastrar y zoom.
 *
 * Antes, el compositor enseñaba la imagen con `cover` y sin controles: lo que
 * caía fuera del marco se perdía al publicar y nadie se enteraba. Este recuadro
 * da las tres cosas que faltaban —«Ver completa / Rellenar», arrastrar para
 * mover el encuadre y zoom— y devuelve el enfoque (0..1) que el feed ya sabe
 * leer como `object-position`.
 *
 * No inventa clases CSS: el marco, los controles y el halo son estilos en
 * línea, así que `kronos.css` (hoja generada) queda intacta.
 */
export default function MediaFraming({
  src,
  tipo = "image",
  alt = "",
  encuadre = ENCUADRE_INICIAL,
  onCambio,
  alto = 380,
  poster,
  videoRef,
  onVideoMetadata,
  acciones = null,
  disabled = false,
  // En historias la foto se sirve completa (`object-fit: contain`), así que no
  // hay «Ver completa / Rellenar» que valga: solo se revisa con zoom y arrastre.
  mostrarModos = true,
  aviso = "",
  // Ocupa toda la pantalla (historias, estilo TikTok): el marco se pega a los
  // bordes y los controles flotan encima de la foto.
  pantallaCompleta = false
}) {
  const marcoRef = useRef(null);
  const arrastre = useRef(null);
  const [medidas, setMedidas] = useState({ ancho: 0, alto: 0, anchoMarco: 0, altoMarco: 0 });

  const medirMarco = useCallback(() => {
    const marco = marcoRef.current;

    if (!marco) return;

    const caja = marco.getBoundingClientRect();

    setMedidas((actuales) => {
      if (actuales.anchoMarco === caja.width && actuales.altoMarco === caja.height) return actuales;

      return { ...actuales, anchoMarco: caja.width, altoMarco: caja.height };
    });
  }, []);

  useEffect(() => {
    medirMarco();

    if (typeof window === "undefined") return undefined;

    window.addEventListener("resize", medirMarco);

    return () => window.removeEventListener("resize", medirMarco);
  }, [medirMarco]);

  function alCargarMedio(event) {
    const medio = event.currentTarget;
    const ancho = medio.naturalWidth || medio.videoWidth || 0;
    const altoMedio = medio.naturalHeight || medio.videoHeight || 0;

    setMedidas((actuales) => ({ ...actuales, ancho, alto: altoMedio }));
    medirMarco();
    onVideoMetadata?.(event);
  }

  const emitir = useCallback((siguiente) => {
    const saneado = limitarEncuadre(siguiente, medidas);

    onCambio?.(saneado, enfoqueDesdeEncuadre(saneado, medidas));
  }, [medidas, onCambio]);

  function alPresionar(event) {
    if (disabled) return;

    arrastre.current = {
      punteroX: event.clientX,
      punteroY: event.clientY,
      baseX: encuadre.x || 0,
      baseY: encuadre.y || 0
    };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  }

  function alMover(event) {
    if (!arrastre.current) return;

    const desplazoX = event.clientX - arrastre.current.punteroX;
    const desplazoY = event.clientY - arrastre.current.punteroY;

    emitir({ ...encuadre, x: arrastre.current.baseX + desplazoX, y: arrastre.current.baseY + desplazoY });
  }

  function alSoltar(event) {
    arrastre.current = null;
    event.currentTarget.releasePointerCapture?.(event.pointerId);
  }

  const completa = encuadre.modo === MODO_COMPLETA;
  const enfoque = enfoqueDesdeEncuadre(encuadre, medidas);
  const recortando = Boolean(enfoque && (enfoque.x !== 0.5 || enfoque.y !== 0.5));

  const estiloMedio = {
    width: "100%",
    height: "100%",
    objectFit: completa ? "contain" : "cover",
    display: "block",
    background: "#000",
    transform: `translate(${encuadre.x || 0}px, ${encuadre.y || 0}px) scale(${encuadre.zoom || 1})`,
    transformOrigin: "center center",
    touchAction: "none",
    userSelect: "none",
    cursor: disabled ? "default" : "grab",
    transition: arrastre.current ? "none" : "transform 120ms ease-out"
  };

  return (
    <figure
      style={
        pantallaCompleta
          ? { margin: 0, position: "absolute", inset: 0 }
          : { margin: 0, display: "grid", gap: 8 }
      }
    >
      <div
        ref={marcoRef}
        onPointerDown={alPresionar}
        onPointerMove={alMover}
        onPointerUp={alSoltar}
        onPointerCancel={alSoltar}
        data-modo-encuadre={completa ? MODO_COMPLETA : MODO_RELLENAR}
        style={{
          position: "relative",
          overflow: "hidden",
          height: pantallaCompleta ? "100%" : alto,
          borderRadius: pantallaCompleta ? 0 : 12,
          border: pantallaCompleta ? "none" : "1px solid var(--k-border)",
          background: pantallaCompleta ? "#000" : "var(--k-surface-2)",
          touchAction: "none"
        }}
      >
        {tipo === "video" ? (
          <video
            ref={videoRef}
            src={src}
            poster={poster ? poster : undefined}
            muted
            controls
            preload="metadata"
            crossOrigin="anonymous"
            onLoadedMetadata={alCargarMedio}
            aria-label={alt || "Vista previa de video"}
            style={estiloMedio}
          />
        ) : (
          <img
            src={src}
            alt={alt || "Vista previa"}
            onLoad={alCargarMedio}
            draggable={false}
            style={estiloMedio}
          />
        )}
        {acciones ? (
          <div style={{ position: "absolute", top: 8, right: 8, display: "flex", gap: 6 }}>{acciones}</div>
        ) : null}
      </div>

      <div
        style={
          pantallaCompleta
            ? {
              position: "absolute",
              left: 0,
              right: 0,
              bottom: 0,
              zIndex: 10,
              display: "flex",
              alignItems: "center",
              gap: 8,
              flexWrap: "wrap",
              padding: "10px 12px 12px",
              background: "linear-gradient(to top, rgba(0, 0, 0, 0.78), rgba(0, 0, 0, 0))"
            }
            : { display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }
        }
      >
        {mostrarModos && (
          <>
            <button
              className="k-button k-button-ghost"
              type="button"
              onClick={() => emitir({ ...encuadre, modo: MODO_COMPLETA })}
              aria-pressed={completa}
              disabled={disabled}
            >
              <IconoCromo Icono={Maximize2} size={16} /> Ver completa
            </button>
            <button
              className="k-button k-button-ghost"
              type="button"
              onClick={() => emitir({ ...encuadre, modo: MODO_RELLENAR })}
              aria-pressed={!completa}
              disabled={disabled}
            >
              <IconoCromo Icono={Minimize2} size={16} /> Rellenar
            </button>
          </>
        )}
        <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: "0.85rem", color: "var(--k-muted)" }}>
          Zoom
          <input
            type="range"
            min={ZOOM_MIN}
            max={ZOOM_MAX}
            step={0.05}
            value={encuadre.zoom || ZOOM_MIN}
            onChange={(event) => emitir({ ...encuadre, zoom: Number(event.target.value) })}
            aria-label="Zoom de la imagen"
            disabled={disabled}
            style={{ width: 120 }}
          />
        </label>
        <button
          className="k-button k-button-ghost"
          type="button"
          onClick={() => emitir({ ...ENCUADRE_INICIAL, modo: encuadre.modo })}
          aria-label="Centrar y quitar el zoom"
          disabled={disabled}
        >
          <IconoCromo Icono={RotateCcw} size={16} />
        </button>
      </div>

      <small
        className={pantallaCompleta ? undefined : "k-muted"}
        role="status"
        style={
          pantallaCompleta
            ? { position: "absolute", left: 12, right: 12, bottom: 60, zIndex: 10, color: "#e8e8f2", fontSize: "0.78rem", textShadow: "0 1px 6px rgba(0,0,0,0.9)" }
            : undefined
        }
      >
        {aviso
          ? aviso
          : completa
          ? "Se ve la imagen completa: no se recorta nada al publicar."
          : recortando
            ? "Estás recortando: arrastra para elegir qué parte queda en el encuadre."
            : "La imagen rellena el recuadro. Arrástrala o haz zoom si quieres ajustar el encuadre."}
      </small>
    </figure>
  );
}

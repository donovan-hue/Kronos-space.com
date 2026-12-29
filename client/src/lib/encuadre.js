/**
 * ENCUADRE DEL MEDIO — la foto no se recorta sin permiso.
 *
 * El compositor y el creador de historias enseñaban la foto con
 * `object-fit: cover` y sin manera de moverla: lo que quedaba fuera del
 * recuadro se perdía al publicar, sin avisar y sin arreglo. Aquí vive la
 * aritmética del recuadro, separada de React para poder probarla sola:
 *
 *   · `modo`      "rellenar" (cover, recorta) o "completa" (contain, se ve todo)
 *   · `zoom`      1× a 3×
 *   · `x`, `y`    desplazamiento en píxeles del marco (arrastrar)
 *   · enfoque     centro visible en coordenadas 0..1 del medio original. Es lo
 *                 que se manda como `media.focalPoint`, el campo que el feed ya
 *                 sabía leer (`object-position`) y que nadie calculaba.
 *
 * Convención de medidas: `ancho`/`alto` son las del medio original (natural) y
 * `anchoMarco`/`altoMarco` las del recuadro en pantalla.
 */

export const MODO_RELLENAR = "rellenar";
export const MODO_COMPLETA = "completa";
export const ZOOM_MIN = 1;
export const ZOOM_MAX = 3;

export const ENCUADRE_INICIAL = { modo: MODO_RELLENAR, zoom: ZOOM_MIN, x: 0, y: 0 };

const acotar = (valor, minimo, maximo) => Math.min(maximo, Math.max(minimo, valor));
const numero = (valor, respaldo) => (Number.isFinite(Number(valor)) ? Number(valor) : respaldo);
const cuatroDecimales = (valor) => Math.round(valor * 10000) / 10000;

/** Escala con la que el medio cabe (completa) o cubre (rellenar) el marco. */
export function escalaBase({ modo, ancho, alto, anchoMarco, altoMarco }) {
  if (!ancho || !alto || !anchoMarco || !altoMarco) return 1;

  const proporcionAncho = anchoMarco / ancho;
  const proporcionAlto = altoMarco / alto;

  return modo === MODO_COMPLETA
    ? Math.min(proporcionAncho, proporcionAlto)
    : Math.max(proporcionAncho, proporcionAlto);
}

/**
 * Devuelve el encuadre saneado: zoom dentro de rango y desplazamiento que no
 * deja huecos (nunca se puede arrastrar el medio fuera del marco).
 */
export function limitarEncuadre(encuadre, medidas) {
  const modo = encuadre?.modo === MODO_COMPLETA ? MODO_COMPLETA : MODO_RELLENAR;
  const zoom = acotar(numero(encuadre?.zoom, ZOOM_MIN), ZOOM_MIN, ZOOM_MAX);
  const escala = escalaBase({ modo, ...medidas });
  const sobraX = Math.max(0, (numero(medidas?.ancho, 0) * escala * zoom - numero(medidas?.anchoMarco, 0)) / 2);
  const sobraY = Math.max(0, (numero(medidas?.alto, 0) * escala * zoom - numero(medidas?.altoMarco, 0)) / 2);

  return {
    modo,
    zoom,
    x: acotar(numero(encuadre?.x, 0), -sobraX, sobraX),
    y: acotar(numero(encuadre?.y, 0), -sobraY, sobraY)
  };
}

/**
 * Centro visible del medio, en coordenadas 0..1. `null` cuando no hay medidas
 * todavía. En modo "completa" sin zoom no hay recorte: el centro es el medio.
 */
export function enfoqueDesdeEncuadre(encuadre, medidas) {
  const ancho = numero(medidas?.ancho, 0);
  const alto = numero(medidas?.alto, 0);

  if (!ancho || !alto) return null;

  const modo = encuadre?.modo === MODO_COMPLETA ? MODO_COMPLETA : MODO_RELLENAR;
  const zoom = acotar(numero(encuadre?.zoom, ZOOM_MIN), ZOOM_MIN, ZOOM_MAX);

  if (modo === MODO_COMPLETA && zoom <= ZOOM_MIN) return { x: 0.5, y: 0.5 };

  const escala = escalaBase({ modo, ...medidas }) * zoom;
  const visibleX = ancho / 2 - numero(encuadre?.x, 0) / escala;
  const visibleY = alto / 2 - numero(encuadre?.y, 0) / escala;

  return {
    x: cuatroDecimales(acotar(visibleX / ancho, 0, 1)),
    y: cuatroDecimales(acotar(visibleY / alto, 0, 1))
  };
}

/** ¿Hay recorte ahora mismo? (para avisar y para decidir si mandar focalPoint) */
export function hayRecorte(encuadre, medidas) {
  const enfoque = enfoqueDesdeEncuadre(encuadre, medidas);

  if (!enfoque) return false;

  return enfoque.x !== 0.5 || enfoque.y !== 0.5;
}

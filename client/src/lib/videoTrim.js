/**
 * Recorte de un video publicado, en el reproductor del feed.
 *
 * El archivo original no se toca: lo que el usuario ajustó antes de publicar
 * es una receta (`media.edit.corte` o el legado `media.trim`), y el feed la
 * obedece al reproducir. Antes esa receta viajaba con la publicación pero el
 * reproductor la ignoraba, así que un video publicado «de 00:12 a 00:30» se
 * veía entero y el ajuste se perdía al recargar.
 *
 * Reglas deliberadas:
 * - `fin: 0` significa «hasta el final»: es lo que guarda el editor cuando no
 *   se recortó, y no se puede confundir con un corte en el segundo cero.
 * - Si `fin` no es mayor que `inicio`, el recorte es inválido y se descarta
 *   entero en vez de dejar un video que no se puede reproducir.
 * - El silencio (`silenciar`/`muted`) se delega al elemento `<video>`; esta
 *   librería solo decide qué tramo se ve.
 */

function numero(valor, porDefecto = 0) {
  const n = Number(valor);
  return Number.isFinite(n) ? n : porDefecto;
}

/**
 * Tramo a reproducir, o `null` si la publicación no está recortada.
 * Devuelve segundos ya acotados a valores no negativos.
 */
function extraerCorte(corte) {
  if (!corte || typeof corte !== "object") return null;
  const inicio = Math.max(0, numero(corte.inicio ?? corte.start));
  const fin = Math.max(0, numero(corte.fin ?? corte.end));

  // Sin fin declarado no hay recorte (contrato sellado en videoTrim.test.mjs).
  if (fin <= 0) return null;
  if (fin <= inicio) return null;

  return {
    inicio,
    fin,
    silenciado: Boolean(corte.silenciar ?? corte.muted)
  };
}

export function recorteDeVideo(media) {
  if (media?.type !== "video") return null;

  // Cuando hay secuencia de varios clips, VideoSequence controla el reloj.
  if (Array.isArray(media.edit?.clips) && media.edit.clips.length > 1) return null;

  // Un `media.edit.corte` vacío (default `{0,0}` del esquema) no debe opacar
  // un `media.trim` activo guardado mediante PATCH /video-trim.
  return extraerCorte(media.edit?.corte) || extraerCorte(media.trim);
}

/**
 * Qué hacer cuando el reloj del video sale del tramo.
 *
 * Devuelve `"parar"` al llegar al final del recorte, `"saltar"` si el usuario
 * buscó antes del inicio y `null` si está dentro. Se separa del componente para
 * poder probarlo sin DOM.
 */
export function accionDeRecorte(recorte, tiempoActual, tolerancia = 0.05) {
  if (!recorte) return null;
  const t = numero(tiempoActual);

  // `parar` sin margen hacia atrás: cortar antes del final recortaría contenido
  // que el usuario publicó («de 12 a 30» debe mostrar hasta 30, no hasta 29.75).
  // `fin === 0` significa «hasta el final del archivo».
  if (recorte.fin > 0 && t >= recorte.fin) return "parar";
  if (recorte.inicio > 0 && t < recorte.inicio - tolerancia) return "saltar";
  return null;
}

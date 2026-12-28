// ============================================================
// RUTAS HEREDADAS — los alias históricos, en una sola tabla
// ------------------------------------------------------------
// Un alias es una URL que el producto ya no usa pero que sigue viva para
// que un marcador, un enlace compartido o un `history.back()` no terminen
// en la pantalla 404. NO son destinos: no aparecen en `NAV_GROUPS`, no se
// enlazan desde ninguna pantalla y no se anuncian en la ayuda.
//
// POR QUÉ ESTA TABLA EXISTE
//
// Los alias vivían en dos sitios que se contradecían: catorce `<Navigate
// replace>` sueltos dentro de `App.jsx` y una lista `ALIAS_DE_SECCION`
// escrita a mano en `navigation/model.jsx` con solo nueve entradas. Ninguno
// de los dos era el dueño, así que la deriva era cuestión de tiempo y ya
// había ocurrido: `/u/:username` y `/historias` existían en el router y no
// en el modelo, de modo que `getCurrentSection()` devolvía "" y la cabecera
// se quedaba sin sección activa mientras el alias redirigía.
//
// REGLAS
//
//   · `desde`  ruta obsoleta tal cual se declara en el router. Puede llevar
//              parámetros (`:username`): el componente los reenvía al destino.
//   · `hacia`  ruta vigente (o su hash: `/settings#privacy`).
//   · `nota`   por qué se conserva y qué la sustituyó. Es documentación
//              ejecutable: quien lea la tabla sabe si puede retirarla.
//
// La sección activa NO se escribe aquí: `navigation/model.jsx` la resuelve
// preguntando por `hacia`, así que un alias nunca puede apuntar a una sección
// distinta de la de su destino.
//
// Fecha de revisión de la tabla: 2026-12. Un alias sin nota de sustitución
// claro se puede retirar; uno con nota de enlace externo se queda.
// ============================================================

export const RUTAS_HEREDADAS = [
  // ---- la red social cambió de nombre de carpeta ------------------
  {
    desde: "/feed",
    hacia: "/home",
    nota: "Inicio se llamaba Feed; lo usaba la barra inferior anterior."
  },
  {
    desde: "/social",
    hacia: "/home",
    nota: "Carpeta de la red social anterior a /home."
  },
  {
    desde: "/search",
    hacia: "/explore",
    nota: "La búsqueda global acabó siendo Explorar; el modal ⌘K no usa esta ruta."
  },
  {
    desde: "/users",
    hacia: "/explore",
    nota: "El directorio de personas se absorbió en Explorar."
  },
  // ---- historias ---------------------------------------------------
  {
    desde: "/historias",
    hacia: "/stories/archive",
    nota: "Nombre en español del archivo de historias; se mantuvo el enlace del menú viejo."
  },
  // ---- Kairos se llamaba «AI» y colgaba de /ai ---------------------
  {
    desde: "/ai",
    hacia: "/kairos",
    nota: "Centro de IA antes de llamarse Kairos."
  },
  {
    desde: "/ai/image",
    hacia: "/kairos/image",
    nota: "Generador de imágenes: solo cambió el prefijo."
  },
  {
    desde: "/ai/script",
    hacia: "/kairos/script",
    nota: "Generador de guiones: solo cambió el prefijo."
  },
  {
    desde: "/ai/video",
    hacia: "/kairos/video",
    nota: "Generador de vídeo: solo cambió el prefijo."
  },
  {
    desde: "/ai/video/jobs",
    hacia: "/kairos/video/jobs",
    nota: "Bandeja de trabajos de vídeo: solo cambió el prefijo."
  },
  // ---- familias con parámetro (el alias reenvía el valor) ----------
  {
    desde: "/u/:username",
    hacia: "/profile/:username",
    nota: "Perfil corto /u/<nombre>, el que se pegaba en los enlaces compartidos."
  },
  {
    desde: "/users/:id",
    hacia: "/profile/:id",
    nota: "Perfil por identificador: `/users/<id>` era la ficha original."
  },
  // ---- ajustes que se plegaron en una sola pantalla ----------------
  {
    desde: "/settings/profile",
    hacia: "/settings#privacy",
    nota: "La sección de perfil vive dentro de Ajustes; el hash abre Privacidad."
  },
  {
    desde: "/settings/security",
    hacia: "/moderation",
    nota: "Seguridad y moderación son la misma pantalla desde el centro de moderación."
  }
];

/** Nombre del parámetro si la ruta lo declara (`/u/:username`), o `null`. */
export function parametroDeAlias(desde) {
  const coincidencia = String(desde || "").match(/:([A-Za-z0-9_]+)/);
  return coincidencia ? coincidencia[1] : null;
}

/**
 * Prefijo con el que la tabla de secciones reconoce una familia de alias.
 * `/u/:username` → `/u/`; una ruta sin parámetros devuelve `null` porque se
 * registra exacta, palabra por palabra.
 */
export function prefijoDeAlias(desde) {
  const parametro = parametroDeAlias(desde);
  if (!parametro) return null;
  const corte = String(desde).indexOf(`:${parametro}`);
  return String(desde).slice(0, corte);
}

/**
 * Destino real de un alias, con los parámetros de la URL sustituidos.
 * `destinoDeAlias("/profile/:username", { username: "ana" })` → `/profile/ana`.
 * Un parámetro ausente se sustituye por vacío en vez de dejar `:username`
 * literal en la barra de direcciones.
 */
export function destinoDeAlias(hacia, valores = {}) {
  return String(hacia || "").replace(/:([A-Za-z0-9_]+)/g, (token, nombre) => {
    const valor = valores?.[nombre];
    return valor === undefined || valor === null ? "" : String(valor);
  });
}

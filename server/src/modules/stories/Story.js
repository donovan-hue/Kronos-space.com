const mongoose = require("mongoose");

/**
 * STORIES.
 *
 * Historias efímeras con audiencia, vistas y respuestas privadas.
 *
 * Decisiones de este modelo:
 * - La expiración es por consulta (`expiresAt > now`), no por índice TTL de
 *   MongoDB: el TTL borraría el documento y destruiría el archivo personal
 *   del autor ("archivo personal" del plan). Tras 24 h la historia desaparece
 *   de todas las superficies de consumo; solo el autor la conserva en
 *   `/api/stories/me/archive` y puede eliminarla.
 * - `views` y `replies` viven embebidos (la historia muere a las 24 h, no
 *   crece sin límite). Nunca se exponen los usuarios que la vieron ni los
 *   que respondieron fuera de los endpoints exclusivos del autor.
 * - La media solo puede venir de `/uploads/` (subida propia o generación de
 *   Kairos), nunca URLs externas: la historia ocupa toda la pantalla y la
 *   moderación no puede inspeccionar contenido de terceros efímero.
 */

const STORY_MEDIA_TYPES = ["image", "video"];
const STORY_AUDIENCE_TYPES = ["public", "followers", "circle"];
const STORY_TTL_HOURS = 24;
const MAX_ACTIVE_STORIES = 20;
const MAX_CAPTION_LENGTH = 500;
const MAX_ALT_LENGTH = 500;
const MAX_REPLY_LENGTH = 1000;
const MAX_REPLIES = 500;
const MAX_VIEWERS_LISTED = 200;
const ARCHIVE_LIMIT = 50;
// Stickers y música (bloque 1.3).
const MAX_STICKERS = 12;
const STICKER_TYPES = ["location", "mention", "hashtag", "poll", "question", "music", "emoji", "texto"];
const STICKER_POSICIONES = ["abajo", "centro", "arriba"];
// Tipos de letra del texto sobre la imagen.
const STICKER_FUENTES = ["clasica", "manuscrita", "gruesa", "ancha"];
const MAX_STICKER_TEXTO = 120;
const MAX_STICKER_OPCIONES = 4;
const MAX_MUSICA_TITULO = 120;

const storyMediaSchema = new mongoose.Schema(
  {
    url: {
      type: String,
      required: true,
      trim: true,
      maxlength: 2000
    },
    type: {
      type: String,
      enum: STORY_MEDIA_TYPES,
      required: true
    },
    mimeType: {
      type: String,
      default: "",
      trim: true
    },
    size: {
      type: Number,
      default: 0
    },
    alt: {
      type: String,
      default: "",
      trim: true,
      maxlength: MAX_ALT_LENGTH
    },
    // Encuadre elegido al crear la historia: el punto del medio que debe
    // quedar en el centro cuando la historia ocupa toda la pantalla. Sin esto,
    // la vista previa mentía: se veía una cosa y se publicaba otra.
    focalPoint: {
      x: { type: Number, default: 0.5, min: 0, max: 1 },
      y: { type: Number, default: 0.5, min: 0, max: 1 }
    }
  },
  { _id: false }
);

const storyAudienceSchema = new mongoose.Schema(
  {
    type: {
      type: String,
      enum: STORY_AUDIENCE_TYPES,
      default: "public"
    },
    circleId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Circle",
      default: null
    }
  },
  { _id: false }
);

const storyViewSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true
    },
    viewedAt: {
      type: Date,
      default: Date.now
    }
  },
  { _id: false }
);

const storyReplySchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true
    },
    text: {
      type: String,
      required: true,
      trim: true,
      maxlength: MAX_REPLY_LENGTH
    },
    createdAt: {
      type: Date,
      default: Date.now
    }
  },
  { _id: false }
);

/**
 * Sticker de una historia (bloque 1.3).
 *
 * No se sube una imagen: se guardan **datos** (mención, etiqueta, encuesta,
 * pregunta, ubicación) y la capa visual la pinta la app con sus propios
 * estilos. Así un sticker no puede ser un vector de contenido ajeno y la
 * mención se puede convertir en enlace real.
 *
 * La posición es una de tres franjas, no coordenadas libres: así el sticker
 * no se sale del marco en ningún tamaño de pantalla.
 */
const storyStickerSchema = new mongoose.Schema(
  {
    type: {
      type: String,
      enum: STICKER_TYPES,
      required: true
    },
    // @usuario sin la arroba, #etiqueta sin la almohadilla, o el texto libre.
    text: {
      type: String,
      trim: true,
      maxlength: MAX_STICKER_TEXTO,
      default: ""
    },
    // Solo encuestas: las opciones sobre las que se vota.
    options: {
      type: [{
        _id: false,
        label: { type: String, trim: true, maxlength: 40 }
      }],
      default: []
    },
    position: {
      type: String,
      enum: STICKER_POSICIONES,
      default: "centro"
    },
    // Solo el texto libre: con qué letra se pinta.
    fuente: {
      type: String,
      enum: STICKER_FUENTES,
      default: "clasica"
    },
    // Solo la ubicación: dónde está el lugar, para abrirlo en el mapa.
    lat: {
      type: Number,
      min: -90,
      max: 90,
      default: null
    },
    lon: {
      type: Number,
      min: -180,
      max: 180,
      default: null
    },
    // Encuestas: quién votó qué. Se usa para no votar dos veces y para el
    // conteo; nunca se expone la lista de votantes.
    votes: {
      type: [{
        _id: false,
        user: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
        option: { type: Number, default: 0 },
        at: { type: Date, default: Date.now }
      }],
      default: []
    }
  },
  { _id: false }
);

/**
 * Música de la historia (bloque 1.3).
 *
 * Se guarda la referencia a la pista del catálogo **y** su título y autor: si
 * la pista se retira del catálogo, la historia sigue diciendo qué sonaba en
 * lugar de mostrar un hueco. `inicio` permite arrancar en el estribillo.
 */
const storyMusicSchema = new mongoose.Schema(
  {
    trackId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "MusicTrack",
      default: null
    },
    titulo: {
      type: String,
      trim: true,
      maxlength: MAX_MUSICA_TITULO,
      default: ""
    },
    autor: {
      type: String,
      trim: true,
      maxlength: MAX_MUSICA_TITULO,
      default: ""
    },
    url: {
      type: String,
      trim: true,
      maxlength: 2000,
      default: ""
    },
    inicio: {
      type: Number,
      min: 0,
      default: 0
    }
  },
  { _id: false }
);

const storySchema = new mongoose.Schema(
  {
    author: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true
    },
    media: {
      type: storyMediaSchema,
      required: true
    },
    caption: {
      type: String,
      default: "",
      trim: true,
      maxlength: MAX_CAPTION_LENGTH
    },
    audience: {
      type: storyAudienceSchema,
      default: () => ({})
    },
    // Capas extra de la historia (bloque 1.3). Antes solo había `caption`.
    stickers: {
      type: [storyStickerSchema],
      default: []
    },
    music: {
      type: storyMusicSchema,
      default: null
    },
    expiresAt: {
      type: Date,
      required: true,
      index: true
    },

    // --- Retención del archivo personal (bloque 1.3) ---
    // `expiresAt` apaga la historia para todo el mundo; el autor la conserva
    // en su archivo. Sin un límite, ese archivo crece para siempre con
    // archivos que nadie volverá a abrir. La retención NO se aplica con TTL
    // (destruiría el archivo sin avisar): la aplica un barrido que primero
    // marca `archivedUntil` y solo borra cuando esa fecha pasa, de modo que
    // el autor ve «se borra en N días» antes de perder nada.
    archivedUntil: {
      type: Date,
      default: null,
      index: true
    },
    // `false` cuando el barrido la seleccionó: el autor puede reactivarla
    // (ampliar la fecha) antes de que se cumpla.
    retentionFlaggedAt: {
      type: Date,
      default: null
    },

    views: {
      type: [storyViewSchema],
      default: []
    },
    replies: {
      type: [storyReplySchema],
      default: []
    }
  },
  { timestamps: true }
);

const STORY_REACTION_EMOJIS = ["👍", "❤️", "💋", "🔥", "😈", "😱", "🤤", "🤣", "🤬", "👻", "👽"];
const STORY_INTERACTION_TYPES = ["friends", "everyone", "none"];
const MAX_COMMENTS = 300;
const MAX_COMMENT_LENGTH = 500;

const storyReactionSchema = new mongoose.Schema(
  {
    user: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    emoji: { type: String, enum: STORY_REACTION_EMOJIS, required: true },
    createdAt: { type: Date, default: Date.now }
  },
  { _id: false }
);

const storyCommentSchema = new mongoose.Schema(
  {
    user: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    text: { type: String, required: true, trim: true, maxlength: MAX_COMMENT_LENGTH },
    mentions: { type: [String], default: [] },
    createdAt: { type: Date, default: Date.now }
  },
  { _id: false }
);

// Quién puede reaccionar y comentar. Por defecto, cualquiera que pueda verla.
storySchema.add({
  reactions: { type: [storyReactionSchema], default: [] },
  comments: { type: [storyCommentSchema], default: [] },
  interactions: { type: String, enum: STORY_INTERACTION_TYPES, default: "everyone" }
});

storySchema.index({ author: 1, createdAt: -1 });

module.exports = mongoose.model("Story", storySchema);
module.exports.STORY_MEDIA_TYPES = STORY_MEDIA_TYPES;
module.exports.STORY_REACTION_EMOJIS = STORY_REACTION_EMOJIS;
module.exports.STORY_INTERACTION_TYPES = STORY_INTERACTION_TYPES;
module.exports.MAX_COMMENTS = MAX_COMMENTS;
module.exports.MAX_COMMENT_LENGTH = MAX_COMMENT_LENGTH;
module.exports.STORY_AUDIENCE_TYPES = STORY_AUDIENCE_TYPES;
module.exports.STORY_TTL_HOURS = STORY_TTL_HOURS;
// Retención del archivo: 30 días después de publicar se avisa, 60 se borra.
module.exports.ARCHIVE_RETENTION_DAYS = 60;
module.exports.ARCHIVE_WARNING_DAYS = 30;
module.exports.MAX_HIGHLIGHTS = 30;
module.exports.MAX_HIGHLIGHT_STORIES = 50;
module.exports.MAX_ACTIVE_STORIES = MAX_ACTIVE_STORIES;
module.exports.MAX_CAPTION_LENGTH = MAX_CAPTION_LENGTH;
module.exports.MAX_ALT_LENGTH = MAX_ALT_LENGTH;
module.exports.MAX_REPLY_LENGTH = MAX_REPLY_LENGTH;
module.exports.MAX_REPLIES = MAX_REPLIES;
module.exports.MAX_VIEWERS_LISTED = MAX_VIEWERS_LISTED;
module.exports.MAX_STICKERS = MAX_STICKERS;
module.exports.STICKER_TYPES = STICKER_TYPES;
module.exports.STICKER_POSICIONES = STICKER_POSICIONES;
module.exports.STICKER_FUENTES = STICKER_FUENTES;
module.exports.MAX_STICKER_TEXTO = MAX_STICKER_TEXTO;
module.exports.MAX_STICKER_OPCIONES = MAX_STICKER_OPCIONES;
module.exports.MAX_MUSICA_TITULO = MAX_MUSICA_TITULO;
module.exports.ARCHIVE_LIMIT = ARCHIVE_LIMIT;

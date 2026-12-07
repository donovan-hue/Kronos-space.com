const express = require("express");
const mongoose = require("mongoose");
const Message = require("./Message");
const User = require("../users/User");
const auth = require("../../middleware/auth");
const { requireUser } = require("../../middleware/permissions");
const moderation = require("../moderation/moderation.service");
const { handleMessageMediaUpload } = require("../../middleware/upload");
const { saveBuffer, respondUploadError } = require("../../config/storage");
const { findUnauthorizedUpload } = require("../../middleware/mediaAcl");
const { isOnlineAsync } = require("./presence");
const { deleteMessageByAuthor } = require("./deleteMessage");
const {
  parseMessageMedia,
  parseClientMessageId
} = require("./messageMedia");

const router = express.Router();

const MAX_MESSAGE_LENGTH = 5000;

function isValidObjectId(id) {
  return mongoose.Types.ObjectId.isValid(id);
}

async function populateDMMessage(message) {
  await message.populate("sender", "username displayName avatar");
  await message.populate("receiver", "username displayName avatar");
  return message;
}

// ---------------------------------------------------------------
// KRONOS-UI-019 — upload de adjuntos.
// Mismo contrato que POST /api/posts/media/upload (AUDIT-005):
// multipart, campo `media`, respuesta { url, mimeType, size }.
// Desde el bloque 1.4 acepta imagen, video y audio con los mismos límites
// que publicaciones (10/50/15 MB): antes solo entraban fotos y el chat no
// podía mandar ni un clip ni una nota de voz.
// ---------------------------------------------------------------
router.post(
  "/media/upload",
  auth,
  requireUser,
  handleMessageMediaUpload("media"),
  async (req, res) => {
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

      return res.status(201).json({ url, mimeType: req.file.mimetype, size });
    } catch (error) {
      console.error("UPLOAD_MESSAGE_MEDIA_ERROR:", error);
      return respondUploadError(res, error, "Error subiendo el archivo");
    }
  }
);

// ---------------------------------------------------------------
// Lista de conversaciones 1-a-1 (contrato AUDIT-004, extendido).
// Cambios de este bloque: `latestMessage.hasMedia` (019) y
// `user.online` (020).
// ---------------------------------------------------------------
router.get("/", auth, requireUser, async (req, res) => {
  try {
    const currentUserId = new mongoose.Types.ObjectId(req.user.id);

    const conversations = await Message.aggregate([
      {
        // Solo conversaciones 1-a-1: los mensajes de grupo llevan
        // `conversation` y no deben aparecer aquí.
        $match: {
          conversation: null,
          $or: [
            { sender: currentUserId },
            { receiver: currentUserId }
          ]
        }
      },
      {
        $sort: { createdAt: -1 }
      },
      {
        $group: {
          _id: {
            $cond: [
              { $eq: ["$sender", currentUserId] },
              "$receiver",
              "$sender"
            ]
          },
          latestMessage: { $first: "$$ROOT" },
          unreadCount: {
            $sum: {
              $cond: [
                {
                  $and: [
                    { $eq: ["$receiver", currentUserId] },
                    { $eq: ["$read", false] }
                  ]
                },
                1,
                0
              ]
            }
          }
        }
      },
      {
        $sort: { "latestMessage.createdAt": -1 }
      },
      {
        $limit: 100
      },
      {
        $lookup: {
          from: "users",
          localField: "_id",
          foreignField: "_id",
          as: "user"
        }
      },
      {
        $unwind: "$user"
      },
      {
        $project: {
          _id: 0,
          user: {
            _id: "$user._id",
            username: "$user.username",
            displayName: "$user.displayName",
            avatar: "$user.avatar"
          },
          latestMessage: {
            _id: "$latestMessage._id",
            text: "$latestMessage.text",
            sender: "$latestMessage.sender",
            receiver: "$latestMessage.receiver",
            createdAt: "$latestMessage.createdAt",
            read: "$latestMessage.read",
            delivered: "$latestMessage.delivered",
            mediaUrl: "$latestMessage.media.url"
          },
          unreadCount: 1
        }
      }
    ]);

    // 019/020: derivados en JS (sin expresiones exóticas en la agregación).
    for (const item of conversations) {
      // Presencia compartida (bloque 1.4), no solo la de esta instancia.
      item.user.online = await isOnlineAsync(item.user._id);
      item.latestMessage.hasMedia = Boolean(item.latestMessage?.mediaUrl);
      delete item.latestMessage.mediaUrl;
    }

    return res.json({ conversations });
  } catch (error) {
    console.error("GET_CONVERSATIONS_ERROR:", error);
    return res.status(500).json({ error: "Error obteniendo conversaciones" });
  }
});

// ---------------------------------------------------------------
// Mensajes de una conversación 1-a-1 (contrato AUDIT-004).
// Cambio de este bloque: respuesta añade presencia y perfil del interlocutor.
// ---------------------------------------------------------------
router.get("/:userId", auth, requireUser, async (req, res) => {
  try {
    const userId = req.params.userId;

    if (!isValidObjectId(userId)) {
      return res.status(400).json({ error: "ID de usuario inválido" });
    }

    if (userId === req.user.id) {
      return res.status(400).json({
        error: "No puedes abrir una conversación contigo mismo"
      });
    }

    const user = await User.findById(userId)
      .select("_id username displayName avatar")
      .lean();

    if (!user) {
      return res.status(404).json({ error: "Usuario no encontrado" });
    }

    if (await moderation.isBlockedBetween(req.user.id, userId)) {
      return res.status(403).json({
        error: "No puedes ver esta conversación por un bloqueo",
        code: "BLOCKED_RELATION"
      });
    }

    // Antes se pedía `sort({ createdAt: 1 }).limit(200)`: en un hilo largo se
    // devolvían los 200 mensajes **más viejos** y lo recién escrito no
    // aparecía al recargar. Ahora se toman los 200 últimos y se reordenan
    // cronológicamente para pintar.
    const recent = await Message.find({
      $or: [
        { sender: req.user.id, receiver: userId },
        { sender: userId, receiver: req.user.id }
      ]
    })
      .populate("sender", "username displayName avatar")
      .populate("receiver", "username displayName avatar")
      .sort({ createdAt: -1 })
      .limit(200)
      .lean();

    const messages = recent.reverse();

    return res.json({
      messages,
      online: await isOnlineAsync(userId),
      user
    });
  } catch (error) {
    console.error("GET_MESSAGES_ERROR:", error);
    return res.status(500).json({ error: "Error obteniendo mensajes" });
  }
});

// ---------------------------------------------------------------
// Buscar en un hilo 1-a-1 (bloque 1.4).
//   GET /:userId/search?q=...
// Solo entre las dos personas del hilo; un tercero no puede leer por aquí.
// ---------------------------------------------------------------
const MIN_BUSQUEDA_DM = 2;
const MAX_RESULTADOS_DM = 50;

function escaparRegexBusqueda(texto) {
  return String(texto).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

router.get("/:userId/search", auth, requireUser, async (req, res) => {
  try {
    const userId = req.params.userId;
    if (!isValidObjectId(userId)) return res.status(400).json({ error: "ID de usuario inválido" });
    if (userId === req.user.id) return res.status(400).json({ error: "No puedes buscar en un hilo contigo mismo" });

    if (await moderation.isBlockedBetween(req.user.id, userId)) {
      return res.status(403).json({
        error: "No puedes ver esta conversación por un bloqueo",
        code: "BLOCKED_RELATION"
      });
    }

    const q = typeof req.query.q === "string" ? req.query.q.trim() : "";
    if (q.length < MIN_BUSQUEDA_DM) {
      return res.status(400).json({
        error: `Escribe al menos ${MIN_BUSQUEDA_DM} caracteres para buscar`,
        code: "QUERY_TOO_SHORT"
      });
    }

    const pedido = Number(req.query.limit);
    const limit = Number.isFinite(pedido) && pedido > 0
      ? Math.min(Math.trunc(pedido), MAX_RESULTADOS_DM)
      : 20;

    const filtro = {
      $or: [
        { sender: req.user.id, receiver: userId },
        { sender: userId, receiver: req.user.id }
      ],
      text: { $regex: escaparRegexBusqueda(q), $options: "i" },
      // La lápida conserva el documento pero sin texto: no es un resultado.
      $and: [{ $or: [{ deletedAt: null }, { deletedAt: { $exists: false } }] }]
    };

    const [mensajes, total] = await Promise.all([
      Message.find(filtro)
        .populate("sender", "username displayName avatar")
        .sort({ createdAt: -1 })
        .limit(limit)
        .lean(),
      Message.countDocuments(filtro)
    ]);

    return res.json({
      query: q,
      total,
      limit,
      hayMas: total > mensajes.length,
      results: mensajes.map((mensaje) => ({
        _id: mensaje._id,
        text: mensaje.text || "",
        createdAt: mensaje.createdAt,
        sender: mensaje.sender || null
      }))
    });
  } catch (error) {
    console.error("SEARCH_DM_ERROR:", error);
    return res.status(500).json({ error: "Error buscando en los mensajes" });
  }
});

// ---------------------------------------------------------------
// Enviar mensaje 1-a-1 (contrato AUDIT-004, extendido).
// 019: `media` opcional (solo URLs de /uploads/media).
// 021: `clientMessageId` opcional; el mismo reenvío devuelve el
//      mensaje original (200 + deduplicated) sin duplicar.
// ---------------------------------------------------------------
router.post("/:userId", auth, requireUser, async (req, res) => {
  try {
    const userId = req.params.userId;

    if (!isValidObjectId(userId)) {
      return res.status(400).json({ error: "ID de usuario inválido" });
    }

    if (userId === req.user.id) {
      return res.status(400).json({
        error: "No puedes enviarte mensajes a ti mismo"
      });
    }

    const user = await User.exists({ _id: userId });

    if (!user) {
      return res.status(404).json({ error: "Usuario no encontrado" });
    }

    if (await moderation.isBlockedBetween(req.user.id, userId)) {
      return res.status(403).json({
        error: "No puedes enviar mensajes por un bloqueo",
        code: "BLOCKED_RELATION"
      });
    }

    const text = typeof req.body.text === "string" ? req.body.text.trim() : "";

    if (text.length > MAX_MESSAGE_LENGTH) {
      return res.status(400).json({
        error: "El mensaje no puede superar 5000 caracteres"
      });
    }

    const media = parseMessageMedia(req.body);

    if (media.error) {
      return res.status(400).json({ error: media.error });
    }

    const clientId = parseClientMessageId(req.body);

    if (clientId.error) {
      return res.status(400).json({ error: clientId.error });
    }

    if (!text && !media.value) {
      return res.status(400).json({ error: "El mensaje está vacío" });
    }

    if (media.value?.url) {
      const unauthorized = await findUnauthorizedUpload([media.value.url], req.user.id);
      if (unauthorized) {
        return res.status(403).json({ error: "No tienes permiso para usar un archivo ajeno", code: "MEDIA_FORBIDDEN" });
      }
    }

    // 021: reenvío idempotente. Si el cliente ya envió este mismo
    // mensaje (misma clientMessageId), se devuelve el original.
    if (clientId.value) {
      const existing = await Message.findOne({
        sender: req.user.id,
        receiver: userId,
        clientMessageId: clientId.value
      }).lean();

      if (existing) {
        const original = await Message.findById(existing._id).populate(
          "sender",
          "username displayName avatar"
        );
        await original.populate("receiver", "username displayName avatar");
        return res.status(200).json({ message: original, deduplicated: true });
      }
    }

    let message;
    try {
      message = await Message.create({
        sender: req.user.id,
        receiver: userId,
        text,
        media: media.value,
        clientMessageId: clientId.value
      });
    } catch (error) {
      // Two concurrent retries can both miss the read above. The scoped
      // unique index is the arbiter; turn its loser into the same idempotent
      // response instead of leaking E11000 as a 500.
      if (error?.code === 11000 && clientId.value) {
        const existing = await Message.findOne({
          sender: req.user.id,
          receiver: userId,
          clientMessageId: clientId.value
        }).lean();
        if (existing) {
          const original = await Message.findById(existing._id).populate(
            "sender",
            "username displayName avatar"
          );
          await original.populate("receiver", "username displayName avatar");
          return res.status(200).json({ message: original, deduplicated: true });
        }
      }
      throw error;
    }

    await populateDMMessage(message);

    const io = req.app.get("io");

    if (io) {
      io.to(`user:${userId}`).emit("message:new", message);
    }

    return res.status(201).json({ message, deduplicated: false });
  } catch (error) {
    console.error("SEND_MESSAGE_ERROR:", error);
    return res.status(500).json({ error: "Error enviando mensaje" });
  }
});

// ---------------------------------------------------------------
// KRONOS-UI-021 — marcar como entregados los mensajes recibidos de
// `:userId` (el cliente lo invoca al abrir la conversación).
// ---------------------------------------------------------------
router.patch("/:userId/delivered", auth, requireUser, async (req, res) => {
  try {
    const userId = req.params.userId;

    if (!isValidObjectId(userId)) {
      return res.status(400).json({ error: "ID de usuario inválido" });
    }

    if (await moderation.isBlockedBetween(req.user.id, userId)) {
      return res.status(403).json({
        error: "Conversación no disponible por un bloqueo",
        code: "BLOCKED_RELATION"
      });
    }

    const result = await Message.updateMany(
      {
        sender: userId,
        receiver: req.user.id,
        delivered: false
      },
      { $set: { delivered: true } }
    );

    return res.json({ ok: true, marked: result.modifiedCount });
  } catch (error) {
    console.error("MARK_MESSAGES_DELIVERED_ERROR:", error);
    return res.status(500).json({
      error: "Error actualizando mensajes"
    });
  }
});

// ---------------------------------------------------------------
// Marcar como leídos (contrato AUDIT-004).
// Cambio de este bloque: leer implica entregado (021).
// ---------------------------------------------------------------
router.patch(
  "/:userId/read",
  auth,
  requireUser,
  async (req, res) => {
    try {
      const userId = req.params.userId;

      if (!isValidObjectId(userId)) {
        return res.status(400).json({ error: "ID de usuario inválido" });
      }

      if (await moderation.isBlockedBetween(req.user.id, userId)) {
        return res.status(403).json({
          error: "Conversación no disponible por un bloqueo",
          code: "BLOCKED_RELATION"
        });
      }

      await Message.updateMany(
        {
          sender: userId,
          receiver: req.user.id,
          read: false
        },
        { $set: { read: true, delivered: true } }
      );

      return res.json({ ok: true });
    } catch (error) {
      console.error("MARK_MESSAGES_READ_ERROR:", error);
      return res.status(500).json({ error: "Error actualizando mensajes" });
    }
  }
);

// ---------------------------------------------------------------
// Borrar un mensaje propio. Deja lápida (`deletedAt`) y quita texto y
// media; el socket avisa a las dos partes para que desaparezca en vivo.
// ---------------------------------------------------------------
router.delete("/:messageId", auth, requireUser, async (req, res) => {
  try {
    const result = await deleteMessageByAuthor({
      messageId: req.params.messageId,
      userId: req.user.id,
      io: req.app.get("io")
    });
    return res.status(result.status).json(result.body);
  } catch (error) {
    console.error("DELETE_MESSAGE_ERROR:", error);
    return res.status(500).json({ error: "Error eliminando el mensaje" });
  }
});

module.exports = router;

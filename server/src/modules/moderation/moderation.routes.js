const express = require("express");

const User = require("../users/User");
const Post = require("../posts/Post");
// La sala de directo se denuncia desde dentro (`targetType: "live"`).
const LiveRoom = require("../live/LiveRoom");
const auth = require("../../middleware/auth");
const { requireUser } = require("../../middleware/permissions");
const { publicUser } = require("../users/profilePrivacy");
const normalizePost = require("../posts/normalizePost");
const Block = require("./Block");
const Mute = require("./Mute");
const HiddenPost = require("./HiddenPost");
const {
  Report,
  REPORT_REASONS,
  REPORT_STATUSES,
  REPORT_TARGET_TYPES,
  APPEAL_STATUSES
} = require("./Report");
const {
  isModerator,
  getBlockedUserIds,
  getMutedUserIds,
  canInteract,
  isGloballyHidden
} = require("./moderation.service");
const { canViewPost } = require("../posts/audience.service");
const {
  UMBRAL_NUEVA_CUENTA_DIAS,
  evaluarCuentaNueva,
  ordenarPorCuentaNueva
} = require("./newAccountPolicy");
const { notifySafely } = require("../notifications/notification.service");
const requireAdmin = require("../../middleware/requireAdmin");

const { validId, parsePagination } = require("../../utils/queryHelpers");

const router = express.Router();

const MAX_DETAILS_LENGTH = 1000;
const MAX_NOTE_LENGTH = 500;
const DEFAULT_PAGE_LIMIT = 20;
const MAX_PAGE_LIMIT = 50;
const USER_FIELDS = "_id username displayName avatar cover bio profilePrivacy followers following createdAt";

// ---------------------------------------------------------------
// Bloqueos
// ---------------------------------------------------------------

router.get("/blocks", auth, requireUser, async (req, res) => {
  try {
    const blockedIds = await getBlockedUserIds(req.user.id);
    const users = await User.find({ _id: { $in: blockedIds } })
      .select(USER_FIELDS)
      .lean();

    return res.json({
      users: users.map((user) => publicUser(user, req.user.id)),
      total: blockedIds.length
    });
  } catch (error) {
    console.error("LIST_BLOCKS_ERROR:", error);
    return res.status(500).json({ error: "Error obteniendo bloqueos" });
  }
});

router.post("/blocks/:userId", auth, requireUser, async (req, res) => {
  try {
    const { userId } = req.params;

    if (!validId(userId)) {
      return res.status(400).json({ error: "ID de usuario inválido" });
    }

    if (String(userId) === String(req.user.id)) {
      return res.status(400).json({ error: "No puedes bloquearte a ti mismo" });
    }

    const target = await User.findById(userId).select("_id").lean();

    if (!target) {
      return res.status(404).json({ error: "Usuario no encontrado" });
    }

    await Block.updateOne(
      { blocker: req.user.id, blocked: userId },
      { $setOnInsert: { blocker: req.user.id, blocked: userId } },
      { upsert: true }
    );

    // Un bloqueo termina el seguimiento en ambas direcciones para que
    // no queden relaciones incoherentes (seguir a quien bloqueaste).
    await Promise.all([
      User.updateOne(
        { _id: req.user.id },
        { $pull: { following: userId, followers: userId } }
      ),
      User.updateOne(
        { _id: userId },
        { $pull: { following: req.user.id, followers: req.user.id } }
      )
    ]);

    return res.json({ userId: String(userId), blocked: true });
  } catch (error) {
    console.error("BLOCK_USER_ERROR:", error);
    return res.status(500).json({ error: "Error bloqueando usuario" });
  }
});

router.delete("/blocks/:userId", auth, requireUser, async (req, res) => {
  try {
    const { userId } = req.params;

    if (!validId(userId)) {
      return res.status(400).json({ error: "ID de usuario inválido" });
    }

    await Block.deleteOne({
      blocker: req.user.id,
      blocked: userId
    });

    return res.json({ userId: String(userId), blocked: false });
  } catch (error) {
    console.error("UNBLOCK_USER_ERROR:", error);
    return res.status(500).json({ error: "Error desbloqueando usuario" });
  }
});

// ---------------------------------------------------------------
// Silencios
// ---------------------------------------------------------------

router.get("/mutes", auth, requireUser, async (req, res) => {
  try {
    const mutedIds = await getMutedUserIds(req.user.id);
    const users = await User.find({ _id: { $in: mutedIds } })
      .select(USER_FIELDS)
      .lean();

    return res.json({
      users: users.map((user) => publicUser(user, req.user.id)),
      total: mutedIds.length
    });
  } catch (error) {
    console.error("LIST_MUTES_ERROR:", error);
    return res.status(500).json({ error: "Error obteniendo silenciados" });
  }
});

router.post("/mutes/:userId", auth, requireUser, async (req, res) => {
  try {
    const { userId } = req.params;

    if (!validId(userId)) {
      return res.status(400).json({ error: "ID de usuario inválido" });
    }

    if (String(userId) === String(req.user.id)) {
      return res.status(400).json({ error: "No puedes silenciarte a ti mismo" });
    }

    const target = await User.findById(userId).select("_id").lean();

    if (!target) {
      return res.status(404).json({ error: "Usuario no encontrado" });
    }

    await Mute.updateOne(
      { muter: req.user.id, muted: userId },
      { $setOnInsert: { muter: req.user.id, muted: userId } },
      { upsert: true }
    );

    return res.json({ userId: String(userId), muted: true });
  } catch (error) {
    console.error("MUTE_USER_ERROR:", error);
    return res.status(500).json({ error: "Error silenciando usuario" });
  }
});

router.delete("/mutes/:userId", auth, requireUser, async (req, res) => {
  try {
    const { userId } = req.params;

    if (!validId(userId)) {
      return res.status(400).json({ error: "ID de usuario inválido" });
    }

    await Mute.deleteOne({ muter: req.user.id, muted: userId });

    return res.json({ userId: String(userId), muted: false });
  } catch (error) {
    console.error("UNMUTE_USER_ERROR:", error);
    return res.status(500).json({ error: "Error quitando silencio" });
  }
});

// ---------------------------------------------------------------
// Publicaciones ocultas
// ---------------------------------------------------------------

router.get("/hidden", auth, requireUser, async (req, res) => {
  try {
    const { page, limit, skip } = parsePagination(req.query, { defaultLimit: DEFAULT_PAGE_LIMIT, maxLimit: MAX_PAGE_LIMIT });
    const [records, total] = await Promise.all([
      HiddenPost.find({ user: req.user.id })
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      HiddenPost.countDocuments({ user: req.user.id })
    ]);

    const posts = await Post.find({
      _id: { $in: records.map((record) => record.post) }
    })
      .populate("author", "username displayName avatar")
      .select("author audience moderation content likes reactions comments media mediaItems hashtags poll event lineage savedBy createdAt updatedAt")
      .lean();

    const byId = new Map(
      posts.map((post) => [String(post._id), post])
    );

    const visiblePosts = (await Promise.all(
      records.map(async (record) => {
        const post = byId.get(String(record.post));
        if (!post) return null;
        const owner = String(post.author?._id || post.author) === String(req.user.id);
        const [visible, relation] = await Promise.all([
          canViewPost(post, req.user.id),
          canInteract(req.user.id, post.author?._id || post.author)
        ]);
        if (isGloballyHidden(post) && !owner) return null;
        return visible && relation.allowed ? post : null;
      })
    )).filter(Boolean);
    const normalized = visiblePosts.map((post) => normalizePost(post, req.user.id));

    return res.json({
      posts: normalized,
      total,
      page,
      limit,
      hasMore: skip + records.length < total
    });
  } catch (error) {
    console.error("LIST_HIDDEN_ERROR:", error);
    return res.status(500).json({ error: "Error obteniendo ocultas" });
  }
});

router.post("/hidden/:postId", auth, requireUser, async (req, res) => {
  try {
    const { postId } = req.params;

    if (!validId(postId)) {
      return res.status(400).json({ error: "ID de publicación inválido" });
    }

    const post = await Post.findById(postId).select("_id author audience moderation").lean();

    if (!post) {
      return res.status(404).json({ error: "Publicación no encontrada" });
    }
    const isOwner = String(post.author) === String(req.user.id);
    const [visible, relation] = await Promise.all([
      canViewPost(post, req.user.id),
      canInteract(req.user.id, post.author)
    ]);
    if ((isGloballyHidden(post) && !isOwner) || !visible || !relation.allowed) {
      return res.status(404).json({ error: "Publicación no encontrada" });
    }

    await HiddenPost.updateOne(
      { user: req.user.id, post: postId },
      { $setOnInsert: { user: req.user.id, post: postId } },
      { upsert: true }
    );

    return res.json({ postId: String(postId), hidden: true });
  } catch (error) {
    console.error("HIDE_POST_ERROR:", error);
    return res.status(500).json({ error: "Error ocultando publicación" });
  }
});

router.delete("/hidden/:postId", auth, requireUser, async (req, res) => {
  try {
    const { postId } = req.params;

    if (!validId(postId)) {
      return res.status(400).json({ error: "ID de publicación inválido" });
    }

    await HiddenPost.deleteOne({ user: req.user.id, post: postId });

    return res.json({ postId: String(postId), hidden: false });
  } catch (error) {
    console.error("UNHIDE_POST_ERROR:", error);
    return res.status(500).json({ error: "Error restaurando publicación" });
  }
});

// ---------------------------------------------------------------
// Reportes
// ---------------------------------------------------------------

router.post("/reports", auth, requireUser, async (req, res) => {
  try {
    const targetType =
      typeof req.body?.targetType === "string"
        ? req.body.targetType.trim()
        : "";
    const targetId =
      typeof req.body?.targetId === "string"
        ? req.body.targetId.trim()
        : "";
    const reason =
      typeof req.body?.reason === "string"
        ? req.body.reason.trim()
        : "";
    const details =
      typeof req.body?.details === "string"
        ? req.body.details.trim()
        : "";

    if (!REPORT_TARGET_TYPES.includes(targetType)) {
      return res.status(400).json({ error: "Tipo de reporte no válido" });
    }

    if (!validId(targetId)) {
      return res.status(400).json({ error: "ID reportado no válido" });
    }

    if (!REPORT_REASONS.includes(reason)) {
      return res.status(400).json({ error: "Motivo de reporte no válido" });
    }

    if (details.length > MAX_DETAILS_LENGTH) {
      return res.status(400).json({
        error: `Los detalles no pueden superar ${MAX_DETAILS_LENGTH} caracteres`
      });
    }

    let targetOwner = null;

    if (targetType === "user") {
      const user = await User.findById(targetId).select("_id").lean();

      if (!user) {
        return res.status(404).json({ error: "Usuario no encontrado" });
      }

      targetOwner = user._id;
    } else if (targetType === "live") {
      // Solo se puede denunciar una sala que el denunciante puede ver: si no,
      // el reporte serviría para tantear qué salas privadas existen.
      const room = await LiveRoom.findById(targetId)
        .select("host isPublic participants.user status")
        .lean();

      if (!room) {
        return res.status(404).json({ error: "Sala no encontrada" });
      }

      const participantes = (room.participants || []).map((item) => String(item.user));
      const puedeVerla =
        room.isPublic !== false ||
        String(room.host) === String(req.user.id) ||
        participantes.includes(String(req.user.id));

      if (!puedeVerla) {
        return res.status(404).json({ error: "Sala no encontrada" });
      }

      targetOwner = room.host;
    } else if (targetType === "post") {
      const post = await Post.findById(targetId).select("author").lean();

      if (!post) {
        return res.status(404).json({ error: "Publicación no encontrada" });
      }

      targetOwner = post.author;
    } else {
      const post = await Post.findOne({ "comments._id": targetId })
        .select("author comments")
        .lean();

      if (!post) {
        return res.status(404).json({ error: "Comentario no encontrado" });
      }

      const comment = (post.comments || []).find(
        (item) => String(item._id) === String(targetId)
      );

      targetOwner = comment ? comment.user : post.author;
    }

    if (String(targetOwner) === String(req.user.id)) {
      return res.status(400).json({ error: "No puedes reportarte a ti mismo" });
    }

    const existing = await Report.findOne({
      reporter: req.user.id,
      targetType,
      targetId,
      status: { $in: ["pending", "reviewing"] }
    })
      .select("_id")
      .lean();

    if (existing) {
      return res.status(409).json({
        error: "Ya reportaste este contenido y está en revisión",
        code: "REPORT_DUPLICATE",
        reportId: String(existing._id)
      });
    }

    const report = await Report.create({
      reporter: req.user.id,
      targetType,
      targetId,
      targetOwner,
      reason,
      details
    });

    return res.status(201).json({
      report: {
        _id: report._id,
        targetType: report.targetType,
        targetId: report.targetId,
        reason: report.reason,
        status: report.status,
        createdAt: report.createdAt
      }
    });
  } catch (error) {
    console.error("CREATE_REPORT_ERROR:", error);
    return res.status(500).json({ error: "Error enviando el reporte" });
  }
});

router.get("/reports", auth, requireUser, async (req, res) => {
  try {
    const { page, limit, skip } = parsePagination(req.query, { defaultLimit: DEFAULT_PAGE_LIMIT, maxLimit: MAX_PAGE_LIMIT });
    const filter = { reporter: req.user.id };
    const [reports, total] = await Promise.all([
      Report.find(filter)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      Report.countDocuments(filter)
    ]);

    return res.json({
      reports,
      total,
      page,
      limit,
      hasMore: skip + reports.length < total
    });
  } catch (error) {
    console.error("LIST_REPORTS_ERROR:", error);
    return res.status(500).json({ error: "Error obteniendo reportes" });
  }
});

router.get(
  "/reports/queue",
  auth,
  requireUser,
  requireAdmin,
  async (req, res) => {
    try {
      const { page, limit, skip } = parsePagination(req.query, { defaultLimit: DEFAULT_PAGE_LIMIT, maxLimit: MAX_PAGE_LIMIT });
      const status =
        typeof req.query.status === "string" && req.query.status.trim()
          ? req.query.status.trim()
          : "";

      if (status && !REPORT_STATUSES.includes(status)) {
        return res.status(400).json({ error: "Estado no válido" });
      }

      const filter = status ? { status } : {};
      const [pagina, total] = await Promise.all([
        Report.find(filter)
          .sort({ status: 1, createdAt: -1 })
          .skip(skip)
          .limit(limit)
          .populate("reporter", "username displayName avatar")
          // El criterio de cuenta nueva lee `createdAt`, `avatar`, `bio` y
          // `followers`: sin esa proyección el panel no tendría con qué ordenar.
          .populate("targetOwner", "username displayName avatar bio followers createdAt")
          .lean(),
        Report.countDocuments(filter)
      ]);

      // Se anota y se ordena DENTRO de la página. Filtrar por antigüedad
      // sacaría reportes de la cola, y un reporte nunca desaparece por quién
      // sea el dueño: lo que cambia es el turno de revisión.
      const ahora = new Date();
      const reports = ordenarPorCuentaNueva(pagina, { ahora }).map((reporte) => ({
        ...reporte,
        cuentaNueva: evaluarCuentaNueva(reporte.targetOwner, { ahora })
      }));

      return res.json({
        reports,
        total,
        page,
        limit,
        cuentaNuevaUmbralDias: UMBRAL_NUEVA_CUENTA_DIAS,
        hasMore: skip + reports.length < total
      });
    } catch (error) {
      console.error("REPORT_QUEUE_ERROR:", error);
      return res.status(500).json({ error: "Error obteniendo la cola" });
    }
  }
);

router.patch(
  "/reports/:reportId",
  auth,
  requireUser,
  requireAdmin,
  async (req, res) => {
    try {
      const { reportId } = req.params;

      if (!validId(reportId)) {
        return res.status(400).json({ error: "ID de reporte inválido" });
      }

      const status =
        typeof req.body?.status === "string" ? req.body.status.trim() : "";
      const note =
        typeof req.body?.resolutionNote === "string"
          ? req.body.resolutionNote.trim()
          : "";

      if (!REPORT_STATUSES.includes(status)) {
        return res.status(400).json({ error: "Estado no válido" });
      }

      if (note.length > MAX_NOTE_LENGTH) {
        return res.status(400).json({
          error: `La nota no puede superar ${MAX_NOTE_LENGTH} caracteres`
        });
      }

      const update = {
        status,
        resolvedBy: req.user.id,
        resolutionNote: note
      };

      if (status === "resolved" || status === "dismissed") {
        update.resolvedAt = new Date();
      }

      const previous = await Report.findById(reportId).select("status reporter").lean();
      if (!previous) {
        return res.status(404).json({ error: "Reporte no encontrado" });
      }

      const report = await Report.findByIdAndUpdate(reportId, update, {
        new: true
      }).lean();

      // El denunciante se quedaba sin saber qué pasó con lo que reportó: el
      // caso se cerraba en silencio. Solo se avisa en la TRANSICIÓN a un
      // estado final, para que reeditar la nota no genere avisos repetidos.
      const finales = ["resolved", "dismissed"];
      if (finales.includes(status) && !finales.includes(previous.status)) {
        await notifySafely({
          recipient: previous.reporter,
          actor: req.user.id,
          type: "report",
          ref: { kind: "report", id: report._id },
          io: req.app.get("io")
        });
      }

      return res.json({ report });
    } catch (error) {
      console.error("UPDATE_REPORT_ERROR:", error);
      return res.status(500).json({ error: "Error actualizando el reporte" });
    }
  }
);

// ---------------------------------------------------------------
// Moderación global de publicaciones (solo moderadores)
// ---------------------------------------------------------------

router.post(
  "/posts/:postId/hide",
  auth,
  requireUser,
  requireAdmin,
  async (req, res) => {
    try {
      const { postId } = req.params;

      if (!validId(postId)) {
        return res.status(400).json({ error: "ID de publicación inválido" });
      }

      const reason =
        typeof req.body?.reason === "string"
          ? req.body.reason.trim().slice(0, 500)
          : "";

      const post = await Post.findByIdAndUpdate(
        postId,
        {
          $set: {
            "moderation.hidden": true,
            "moderation.reason": reason,
            "moderation.hiddenBy": req.user.id,
            "moderation.hiddenAt": new Date()
          }
        },
        { new: true }
      )
        .select("_id author moderation")
        .lean();

      if (!post) {
        return res.status(404).json({ error: "Publicación no encontrada" });
      }

      if (String(post.author) !== String(req.user.id)) {
        await notifySafely({
          recipient: post.author,
          actor: req.user.id,
          type: "moderation",
          post: post._id,
          io: req.app.get("io")
        });
      }

      return res.json({
        postId: String(postId),
        hidden: true,
        moderation: post.moderation
      });
    } catch (error) {
      console.error("MODERATE_HIDE_POST_ERROR:", error);
      return res
        .status(500)
        .json({ error: "Error ocultando la publicación" });
    }
  }
);

router.delete(
  "/posts/:postId/hide",
  auth,
  requireUser,
  requireAdmin,
  async (req, res) => {
    try {
      const { postId } = req.params;

      if (!validId(postId)) {
        return res.status(400).json({ error: "ID de publicación inválido" });
      }

      const post = await Post.findByIdAndUpdate(
        postId,
        {
          $set: {
            "moderation.hidden": false,
            "moderation.reason": "",
            "moderation.hiddenBy": null,
            "moderation.hiddenAt": null
          }
        },
        { new: true }
      )
        .select("_id moderation")
        .lean();

      if (!post) {
        return res.status(404).json({ error: "Publicación no encontrada" });
      }

      return res.json({
        postId: String(postId),
        hidden: false,
        moderation: post.moderation
      });
    } catch (error) {
      console.error("MODERATE_RESTORE_POST_ERROR:", error);
      return res
        .status(500)
        .json({ error: "Error restaurando la publicación" });
    }
  }
);

/** Resumen para la pantalla de moderación. */
// ---------------------------------------------------------------
// FASE 8 — confianza: apelaciones y salud de comunidad
// ---------------------------------------------------------------

// Apelación del propio denunciante sobre un reporte descartado.
router.post(
  "/reports/:reportId/appeal",
  auth,
  requireUser,
  async (req, res) => {
    try {
      const { reportId } = req.params;
      if (!validId(reportId)) {
        return res.status(400).json({ error: "ID de reporte inválido" });
      }

      const text =
        typeof req.body?.text === "string" ? req.body.text.trim() : "";
      if (text.length < 10 || text.length > 1000) {
        return res.status(400).json({ error: "La apelación necesita entre 10 y 1000 caracteres" });
      }

      const report = await Report.findById(reportId).lean();
      if (!report) return res.status(404).json({ error: "Reporte no encontrado" });
      if (String(report.reporter) !== String(req.user.id)) {
        return res.status(403).json({ error: "Solo puedes apelar tus propios reportes" });
      }
      if (report.status !== "dismissed") {
        return res.status(409).json({ error: "Solo se puede apelar un reporte descartado" });
      }
      if (report.appeal?.status) {
        return res.status(409).json({ error: "Este reporte ya tiene una apelación" });
      }

      const updated = await Report.findByIdAndUpdate(
        reportId,
        {
          appeal: {
            text,
            status: "submitted",
            createdAt: new Date(),
            reviewedAt: null
          }
        },
        { new: true }
      ).lean();

      return res.json({ report: updated });
    } catch (error) {
      console.error("APPEAL_REPORT_ERROR:", error);
      return res.status(500).json({ error: "Error registrando la apelación" });
    }
  }
);

// Revisión de una apelación (solo moderadores).
router.patch(
  "/reports/:reportId/appeal",
  auth,
  requireUser,
  requireAdmin,
  async (req, res) => {
    try {
      const { reportId } = req.params;
      if (!validId(reportId)) {
        return res.status(400).json({ error: "ID de reporte inválido" });
      }

      const status =
        typeof req.body?.status === "string" ? req.body.status.trim() : "";
      if (!APPEAL_STATUSES.includes(status) || status === "submitted") {
        return res.status(400).json({ error: "Estado de apelación no válido" });
      }

      const update = {
        "appeal.status": status,
        "appeal.reviewedAt": new Date()
      };
      // Una apelación aceptada reabre el reporte para revisión.
      if (status === "accepted") {
        update.status = "reviewing";
        update.resolvedAt = null;
      }

      const existing = await Report.findById(reportId).select("appeal").lean();
      if (!existing) return res.status(404).json({ error: "Reporte no encontrado" });
      if (!existing.appeal?.status) {
        return res.status(409).json({ error: "Este reporte no tiene apelación" });
      }

      const report = await Report.findOneAndUpdate(
        { _id: reportId, "appeal.status": { $exists: true, $nin: ["", null] } },
        { $set: update },
        { new: true }
      ).lean();
      if (!report) {
        return res.status(409).json({ error: "Este reporte no tiene apelación" });
      }

      // Quien apeló merece saber que su segunda revisión ya se hizo; antes el
      // cambio de estado solo se veía recargando su bandeja de reportes.
      await notifySafely({
        recipient: report.reporter,
        actor: req.user.id,
        type: "report",
        ref: { kind: "report", id: report._id },
        io: req.app.get("io")
      });

      return res.json({ report });
    } catch (error) {
      console.error("REVIEW_APPEAL_ERROR:", error);
      return res.status(500).json({ error: "Error revisando la apelación" });
    }
  }
);

// Salud de comunidad (solo moderadores): volumen, estados y motivos.
router.get(
  "/health",
  auth,
  requireUser,
  requireAdmin,
  async (req, res) => {
    try {
      const from = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
      const [byStatus, byReason, appeals, totals] = await Promise.all([
        Report.aggregate([
          { $match: { createdAt: { $gte: from } } },
          { $group: { _id: "$status", count: { $sum: 1 } } }
        ]),
        Report.aggregate([
          { $match: { createdAt: { $gte: from } } },
          { $group: { _id: "$reason", count: { $sum: 1 } } },
          { $sort: { count: -1 } }
        ]),
        Report.aggregate([
          { $match: { "appeal.status": { $ne: null } } },
          { $group: { _id: "$appeal.status", count: { $sum: 1 } } }
        ]),
        Promise.all([
          Report.countDocuments({}),
          Report.countDocuments({ status: "pending" }),
          Report.countDocuments({ status: "reviewing" })
        ])
      ]);

      const statusMap = { pending: 0, reviewing: 0, resolved: 0, dismissed: 0 };
      for (const entry of byStatus) {
        if (Object.prototype.hasOwnProperty.call(statusMap, entry._id)) {
          statusMap[entry._id] = entry.count;
        }
      }
      const appealMap = { submitted: 0, accepted: 0, rejected: 0 };
      for (const entry of appeals) {
        if (Object.prototype.hasOwnProperty.call(appealMap, entry._id)) {
          appealMap[entry._id] = entry.count;
        }
      }

      return res.json({
        windowDays: 30,
        last30: {
          byStatus: statusMap,
          byReason: byReason.map((entry) => ({ reason: entry._id, count: entry.count }))
        },
        appeals: appealMap,
        queue: {
          totalReports: totals[0],
          pending: totals[1],
          reviewing: totals[2]
        }
      });
    } catch (error) {
      console.error("COMMUNITY_HEALTH_ERROR:", error);
      return res.status(500).json({ error: "Error obteniendo la salud de comunidad" });
    }
  }
);

router.get("/overview", auth, requireUser, async (req, res) => {
  try {
    const [blocks, mutes, hidden, reports] = await Promise.all([
      Block.countDocuments({ blocker: req.user.id }),
      Mute.countDocuments({ muter: req.user.id }),
      HiddenPost.countDocuments({ user: req.user.id }),
      Report.countDocuments({ reporter: req.user.id })
    ]);

    const user = await User.findById(req.user.id).select("role").lean();

    return res.json({
      blocks,
      mutes,
      hidden,
      reports,
      isModerator: isModerator(user)
    });
  } catch (error) {
    console.error("MODERATION_OVERVIEW_ERROR:", error);
    return res
      .status(500)
      .json({ error: "Error obteniendo el resumen de moderación" });
  }
});

module.exports = router;

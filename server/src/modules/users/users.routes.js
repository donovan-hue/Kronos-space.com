const express = require("express");
const mongoose = require("mongoose");
const bcrypt = require("bcryptjs");
const User = require("./User");
const auth = require("../../middleware/auth");
const { requireUser } = require("../../middleware/permissions");
const { handleUpload } = require("../../middleware/upload");
const { saveBuffer, respondUploadError } = require("../../config/storage");
const { notifySafely } = require("../notifications/notification.service");
const { clearMediaAuthCookie } = require("../../middleware/mediaAuth");
const Post = require("../posts/Post");
const Story = require("../stories/Story");
const Message = require("../messages/Message");
const Draft = require("../drafts/Draft");
const Script = require("../script-ai/Script");
const ScriptProject = require("../script-ai/ScriptProject");
const ChatConversation = require("../ai-core/ChatConversation");
const PromptPreset = require("../prompts/PromptPreset");
const AiUsage = require("../ai-core/AiUsage");
const Project = require("../projects/Project");
const ImageGeneration = require("../image-ai/ImageGeneration");
const VideoGeneration = require("../video-ai/VideoGeneration");
const Notification = require("../notifications/Notification");
const SavedCollection = require("../collections/SavedCollection");
const FeedSignal = require("../pulse/FeedSignal");
const SeenPost = require("../pulse/SeenPost");
const HiddenPost = require("../moderation/HiddenPost");
const Block = require("../moderation/Block");
const Mute = require("../moderation/Mute");
const { Report } = require("../moderation/Report");
const SupportTransaction = require("../support/SupportTransaction");
const MusicTrack = require("../music/MusicTrack");
const Voice = require("../voices/Voice");
const LiveRoom = require("../live/LiveRoom");
const { RefreshToken, revokeUserRefreshTokens } = require("../auth/session.service");
const { evaluatePasswordChange } = require("./passwordPolicy");

const { escapeRegex, parsePagination } = require("../../utils/queryHelpers");
const { evaluarAutorizacionBorrado, DECISIONES } = require("./accountDeletionPolicy");

const router = express.Router();

const { publicUser, normalizePrivacy, privacyUpdates } = require("./profilePrivacy");
const moderation = require("../moderation/moderation.service");

const PREFERENCE_KEYS = {
  onboarded: true,
  "notifications.inApp": true,
  "notifications.email": true,
  "notifications.muted": "muted",
  "content.showSensitive": true,
  appearance: ["light", "dark", "system"],
  language: ["es-MX", "en"],
  aiPersonality: ["normal", "direct", "sarcastic", "grumpy"],
  "feed.mode": ["latest", "following", "interests"],
  "feed.interests": "interests"
};

function preferenceUpdates(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const updates = {};
  const entries = [
    ["onboarded", body.onboarded !== undefined ? body.onboarded : body.preferences?.onboarded],
    ["notifications.inApp", body.notifications?.inApp],
    ["notifications.email", body.notifications?.email],
    ["notifications.muted", body.notifications?.muted],
    ["content.showSensitive", body.content?.showSensitive],
    ["appearance", body.appearance],
    ["language", body.language],
    ["aiPersonality", body.aiPersonality],
    ["feed.mode", body.feed?.mode],
    ["feed.interests", body.feed?.interests]
  ].filter(([, value]) => value !== undefined);

  if (!entries.length) return null;
  for (const [path, value] of entries) {
    const allowed = PREFERENCE_KEYS[path];
    if (allowed === "muted") {
      // Solo grupos conocidos y solo booleanos: un `muted` con basura no debe
      // dejar la cuenta sin avisos ni guardar un objeto raro.
      if (!value || typeof value !== "object" || Array.isArray(value)) return null;
      const { MUTABLE_GROUPS } = require("../notifications/notificationGroups");
      const muted = {};
      for (const [group, flag] of Object.entries(value)) {
        if (!MUTABLE_GROUPS.includes(group)) continue;
        if (typeof flag !== "boolean") return null;
        muted[group] = flag;
      }
      updates["preferences.notifications.muted"] = muted;
      continue;
    }
    if (allowed === "interests") {
      if (!Array.isArray(value)) return null;
      const raw = value.map((item) => typeof item === "string" ? item.trim().replace(/^#/, "").toLowerCase() : "");
      if (raw.some((item) => !/^[-\p{L}\p{N}_]{1,40}$/u.test(item))) return null;
      const normalized = [...new Set(raw)];
      if (normalized.length > 20) return null;
      updates[`preferences.${path}`] = normalized;
      continue;
    }
    if (allowed === true ? typeof value !== "boolean" : !allowed.includes(value)) return null;
    updates[`preferences.${path}`] = value;
  }
  return updates;
}

/**
 * Envuelve publicUser con el estado de bloqueo/silencio respecto al
 * visitante y oculta perfiles con bloqueo en cualquier dirección.
 */
async function profileWithFlags(user, viewerId) {
  const [blockedByMe, mutedByMe] = await Promise.all([
    moderation.hasBlocked(viewerId, user._id),
    (async () => {
      if (!moderation.toObjectId(user._id)) return false;
      const Mute = require("../moderation/Mute");
      const found = await Mute.exists({ muter: viewerId, muted: user._id });
      return Boolean(found);
    })()
  ]);

  return publicUser(user, viewerId, { blockedByMe, mutedByMe });
}

async function relationshipList(req, res, type) {
  try {
    const { id } = req.params;
    if (!mongoose.isValidObjectId(id)) return res.status(400).json({ error: "ID de usuario inválido" });

    const user = await User.findById(id)
      .select("_id username profilePrivacy followers following")
      .lean();
    if (!user) return res.status(404).json({ error: "Usuario no encontrado" });
    if (await moderation.isBlockedBetween(req.user.id, user._id)) {
      return res.status(403).json({ error: "Perfil no disponible por un bloqueo", code: "BLOCKED_RELATION" });
    }

    const owner = String(user._id) === String(req.user.id);
    const privacy = normalizePrivacy(user.profilePrivacy);
    if (!owner && !privacy.showFollowCounts) {
      return res.status(403).json({ error: "Esta lista no está disponible por la privacidad del perfil", code: "FOLLOW_LIST_PRIVATE" });
    }

    const { page, limit, skip } = parsePagination(req.query, { defaultLimit: 20, maxLimit: 50 });
    const rawIds = Array.isArray(user[type]) ? user[type] : [];
    const excluded = await moderation.getExcludedUserIds(req.user.id);
    const excludedSet = new Set(excluded.map((item) => String(item)));
    const visibleIds = rawIds
      .map((item) => item?._id || item)
      .filter((item) => mongoose.isValidObjectId(item) && !excludedSet.has(String(item)));
    const total = visibleIds.length;
    const pageIds = visibleIds.slice(skip, skip + limit);
    const users = pageIds.length
      ? await User.find({ _id: { $in: pageIds } })
        .select("_id username displayName avatar bio profilePrivacy followers following createdAt")
        .lean()
      : [];
    const byId = new Map(users.map((item) => [String(item._id), item]));
    const ordered = pageIds.map((item) => byId.get(String(item))).filter(Boolean);

    return res.json({
      users: ordered.map((item) => publicUser(item, req.user.id)),
      total,
      page,
      limit,
      hasMore: skip + pageIds.length < total,
      type
    });
  } catch (error) {
    console.error("FOLLOW_LIST_ERROR:", error);
    return res.status(500).json({ error: "Error obteniendo lista de seguimiento" });
  }
}

router.patch("/me/privacy", auth, requireUser, async (req, res) => {
  const updates = privacyUpdates(req.body);
  if (!updates) return res.status(400).json({ error: "Envía únicamente opciones de privacidad booleanas válidas." });
  try {
    const user = await User.findByIdAndUpdate(req.user.id, { $set: updates }, { new: true, runValidators: true })
      .select("profilePrivacy").lean();
    if (!user) return res.status(404).json({ error: "Usuario no encontrado" });
    return res.json({ privacy: normalizePrivacy(user.profilePrivacy) });
  } catch (error) {
    console.error("UPDATE_PRIVACY_ERROR:", error.name);
    return res.status(503).json({ error: "No se pudo guardar la privacidad. Inténtalo nuevamente." });
  }
});

router.patch("/me/preferences", auth, requireUser, async (req, res) => {
  const updates = preferenceUpdates(req.body);
  if (!updates) return res.status(400).json({ error: "Envía preferencias válidas de cuenta." });

  try {
    const user = await User.findByIdAndUpdate(req.user.id, { $set: updates }, { new: true, runValidators: true })
      .select("preferences").lean();
    if (!user) return res.status(404).json({ error: "Usuario no encontrado" });
    return res.json({ preferences: user.preferences });
  } catch (error) {
    console.error("UPDATE_PREFERENCES_ERROR:", error.name);
    return res.status(503).json({ error: "No se pudieron guardar las preferencias." });
  }
});

/**
 * PATCH /api/users/me/password
 *
 * Cambiar o **fijar** la contraseña desde una sesión abierta. Cubre el hueco
 * de las cuentas creadas con Google: hasta ahora solo se podía fijar una
 * contraseña pidiendo el correo de reseteo, y sin proveedor de correo esa
 * cuenta quedaba sin contraseña para siempre.
 *
 * Al cambiarla se revocan los refresh tokens de las demás sesiones (no la de
 * quien hace el cambio, que conserva su token actual). El access token tiene
 * vida corta y sigue funcionando hasta que caduque: es el compromiso que ya
 * asume el resto del sistema.
 */
router.patch("/me/password", auth, requireUser, async (req, res) => {
  try {
    const user = await User.findById(req.user.id).select("+passwordHash").lean();
    if (!user) return res.status(404).json({ error: "Usuario no encontrado" });

    const hasPassword = typeof user.passwordHash === "string" && user.passwordHash.length > 0;
    const decision = evaluatePasswordChange({
      hasPassword,
      currentPassword: req.body?.currentPassword,
      newPassword: req.body?.newPassword,
      confirmPassword: req.body?.confirmPassword
    });

    if (!decision.ok) {
      return res.status(decision.status).json({ error: decision.error, code: decision.code });
    }

    if (hasPassword) {
      const valid = await bcrypt.compare(req.body.currentPassword, user.passwordHash);
      if (!valid) {
        return res.status(401).json({
          error: "La contraseña actual no es correcta",
          code: "CURRENT_PASSWORD_INVALID"
        });
      }
    }

    const passwordHash = await bcrypt.hash(decision.newPassword, 12);
    await User.updateOne({ _id: req.user.id }, { $set: { passwordHash } });

    // Cerrar las demás sesiones: si alguien cambió la contraseña porque su
    // cuenta estaba comprometida, dejar los refresh vivos anularía el cambio.
    let revoked = 0;
    try {
      revoked = await revokeUserRefreshTokens(req.user.id, "password-changed");
    } catch (revokeError) {
      console.error("PASSWORD_REVOKE_ERROR", { message: revokeError?.message || "error" });
    }

    return res.json({ updated: true, hasPassword: true, revokedSessions: revoked });
  } catch (error) {
    console.error("UPDATE_PASSWORD_ERROR:", error);
    return res.status(500).json({ error: "No se pudo cambiar la contraseña" });
  }
});

router.get("/me", auth, async (req, res) => {
  try {
    const user = await User.findById(req.user.id).select("-password").lean();
    if (!user) return res.status(404).json({ error: "Usuario no encontrado" });
    // El hash jamás sale de aquí: se lee solo para responder `hasPassword`,
    // que es lo que necesita la interfaz para elegir cómo verificar el borrado
    // de cuenta (contraseña, o confirmación con el nombre cuando no la hay).
    const { passwordHash, ...safeUser } = user;
    return res.json({
      ...safeUser,
      profilePrivacy: normalizePrivacy(user.profilePrivacy),
      hasPassword: Boolean(passwordHash)
    });
  } catch (error) {
    console.error("GET_ME_ERROR:", error);
    return res.status(500).json({ error: "Error obteniendo usuario" });
  }
});

router.get("/search", auth, async (req, res) => {
  try {
    const query = typeof req.query.q === "string" ? req.query.q.trim() : "";
    if (!query) return res.json({ users: [] });
    if (query.length > 50) return res.status(400).json({ error: "La búsqueda es demasiado larga" });
    const safeQuery = escapeRegex(query);
    const regex = new RegExp(safeQuery, "i");
    const excluded = await moderation.getExcludedUserIds(req.user.id);
    const users = await User.find({ _id: { $ne: req.user.id, $nin: excluded }, "profilePrivacy.discoverable": { $ne: false }, $or: [{ username: regex }, { displayName: regex }] })
      .select("_id username displayName avatar bio profilePrivacy followers following")
      .limit(30)
      .lean();
    return res.json({ users: users.map((user) => publicUser(user, req.user.id)) });
  } catch (error) {
    console.error("SEARCH_USERS_ERROR:", error);
    return res.status(500).json({ error: "Error buscando usuarios" });
  }
});

router.get("/:id/followers", auth, requireUser, (req, res) => relationshipList(req, res, "followers"));
router.get("/:id/following", auth, requireUser, (req, res) => relationshipList(req, res, "following"));

router.get("/username/:username", auth, async (req, res) => {
  try {
    const username = String(req.params.username || "").trim().toLowerCase();
    if (!/^[a-z0-9_]{3,30}$/.test(username)) return res.status(400).json({ error: "Username inválido" });
    const user = await User.findOne({ username }).select("_id username displayName avatar cover bio profilePrivacy followers following createdAt").lean();
    if (!user) return res.status(404).json({ error: "Usuario no encontrado" });
    const blocked = await moderation.isBlockedBetween(req.user.id, user._id);
    if (blocked) return res.status(403).json({ error: "Perfil no disponible por un bloqueo", code: "BLOCKED_RELATION" });
    return res.json(await profileWithFlags(user, req.user.id));
  } catch (error) {
    console.error("GET_USERNAME_ERROR:", error);
    return res.status(500).json({ error: "Error obteniendo usuario" });
  }
});

router.get("/:id", auth, async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ error: "ID de usuario inválido" });
    const user = await User.findById(req.params.id).select("_id username displayName avatar cover bio profilePrivacy followers following createdAt").lean();
    if (!user) return res.status(404).json({ error: "Usuario no encontrado" });
    const blocked = await moderation.isBlockedBetween(req.user.id, user._id);
    if (blocked) return res.status(403).json({ error: "Perfil no disponible por un bloqueo", code: "BLOCKED_RELATION" });
    return res.json(await profileWithFlags(user, req.user.id));
  } catch (error) {
    console.error("GET_USER_ERROR:", error);
    return res.status(500).json({ error: "Error obteniendo usuario" });
  }
});

router.post("/:id/follow", auth, requireUser, async (req, res) => {
  try {
    const targetUserId = req.params.id;
    const currentUserId = req.user.id;
    if (!mongoose.isValidObjectId(targetUserId)) return res.status(400).json({ error: "ID de usuario inválido" });
    if (String(targetUserId) === String(currentUserId)) return res.status(400).json({ error: "No puedes seguirte a ti mismo" });
    const targetUser = await User.findById(targetUserId).select("_id").lean();
    if (!targetUser) return res.status(404).json({ error: "Usuario no encontrado" });
    if (await moderation.isBlockedBetween(req.user.id, targetUserId)) {
      return res.status(403).json({ error: "No puedes seguir a este usuario por un bloqueo", code: "BLOCKED_RELATION" });
    }
    const currentUser = await User.findById(currentUserId).select("following").lean();
    if (!currentUser) return res.status(404).json({ error: "Usuario autenticado no encontrado" });
    const isFollowing = Array.isArray(currentUser.following) && currentUser.following.some((id) => String(id) === String(targetUserId));
    if (isFollowing) {
      await Promise.all([User.updateOne({ _id: currentUserId }, { $pull: { following: targetUserId } }), User.updateOne({ _id: targetUserId }, { $pull: { followers: currentUserId } })]);
    } else {
      await Promise.all([User.updateOne({ _id: currentUserId }, { $addToSet: { following: targetUserId } }), User.updateOne({ _id: targetUserId }, { $addToSet: { followers: currentUserId } })]);
      await notifySafely({ recipient: targetUserId, actor: currentUserId, type: "follow", io: req.app.get("io") });
    }
    return res.json({ userId: targetUserId, following: !isFollowing });
  } catch (error) {
    console.error("FOLLOW_USER_ERROR:", error);
    return res.status(500).json({ error: "Error actualizando seguimiento" });
  }
});

/**
 * PATCH /api/users/me
 * Actualiza displayName, bio, avatar (url) — AUDIT-005 mantiene compat pero avatar upload preferido vía /me/avatar
 */
router.patch("/me", auth, requireUser, async (req, res) => {
  try {
    const updates = {};
    for (const field of ["displayName", "bio", "avatar", "cover"]) {
      if (Object.prototype.hasOwnProperty.call(req.body, field)) updates[field] = typeof req.body[field] === "string" ? req.body[field].trim() : req.body[field];
    }
    if (typeof updates.displayName === "string" && updates.displayName.length > 100) return res.status(400).json({ error: "El nombre visible no puede superar 100 caracteres" });
    if (typeof updates.bio === "string" && updates.bio.length > 500) return res.status(400).json({ error: "La biografía no puede superar 500 caracteres" });
    if (typeof updates.avatar === "string" && updates.avatar.length > 2000) return res.status(400).json({ error: "Avatar inválido" });
    if (typeof updates.cover === "string" && updates.cover.length > 2000) return res.status(400).json({ error: "Portada inválida" });
    const user = await User.findByIdAndUpdate(req.user.id, { $set: updates }, { new: true, runValidators: true }).select("-passwordHash -password").lean();
    if (!user) return res.status(404).json({ error: "Usuario no encontrado" });
    return res.json({ ...user, profilePrivacy: normalizePrivacy(user.profilePrivacy) });
  } catch (error) {
    console.error("UPDATE_PROFILE_ERROR:", error);
    return res.status(500).json({ error: "Error actualizando perfil" });
  }
});

/**
 * POST /api/users/me/avatar
 * Upload avatar image — KRONOS-UI-016 — AUDIT-005
 * Field: avatar (image/jpeg/png/webp, max 10MB) — validado por handleUpload + signature
 */
router.post("/me/avatar", auth, requireUser, handleUpload("avatar"), async (req, res) => {
  try {
    if (!req.file || !req.file.buffer) {
      return res.status(400).json({ error: "No se recibió ninguna imagen" });
    }
    const { url } = await saveBuffer({
      buffer: req.file.buffer,
      mimetype: req.file.mimetype,
      originalname: req.file.originalname,
      subdir: "avatars",
      ownerId: req.user.id
    });
    const user = await User.findByIdAndUpdate(req.user.id, { $set: { avatar: url } }, { new: true, runValidators: true }).select("-passwordHash -password").lean();
    if (!user) return res.status(404).json({ error: "Usuario no encontrado" });
    return res.json({ ...user, profilePrivacy: normalizePrivacy(user.profilePrivacy) });
  } catch (error) {
    console.error("AVATAR_UPLOAD_ERROR:", error);
    return respondUploadError(res, error, "Error subiendo avatar");
  }
});

/**
 * POST /api/users/me/cover
 * Upload cover image — KRONOS-UI-016 (bloque 007-016)
 * Field: cover (image/jpeg/png/webp, max 10MB) — validado por handleUpload + firma
 */
router.post("/me/cover", auth, requireUser, handleUpload("cover"), async (req, res) => {
  try {
    if (!req.file || !req.file.buffer) {
      return res.status(400).json({ error: "No se recibió ninguna imagen" });
    }
    const { url } = await saveBuffer({
      buffer: req.file.buffer,
      mimetype: req.file.mimetype,
      originalname: req.file.originalname,
      subdir: "covers",
      ownerId: req.user.id
    });
    const user = await User.findByIdAndUpdate(req.user.id, { $set: { cover: url } }, { new: true, runValidators: true }).select("-passwordHash -password").lean();
    if (!user) return res.status(404).json({ error: "Usuario no encontrado" });
    return res.json({ ...user, profilePrivacy: normalizePrivacy(user.profilePrivacy) });
  } catch (error) {
    console.error("COVER_UPLOAD_ERROR:", error);
    return respondUploadError(res, error, "Error subiendo portada");
  }
});

// ---------------------------------------------------------------
// DELETE /api/users/me — eliminación de cuenta
// Requiere verificación para evitar eliminaciones accidentales o por token
// comprometido: contraseña cuando la cuenta la tiene, y confirmación exacta
// del nombre de usuario cuando no (cuentas creadas con Google sin proveedor
// de correo aún no pueden fijarse una). La política es una función pura en
// `./accountDeletionPolicy.js` y está sellada por su propio contrato.
// ---------------------------------------------------------------
router.delete("/me", auth, requireUser, async (req, res) => {
  try {
    const user = await User.findById(req.user.id).select("+passwordHash").lean();
    if (!user) return res.status(404).json({ error: "Usuario no encontrado" });

    const authorization = evaluarAutorizacionBorrado({
      hasPassword: typeof user.passwordHash === "string" && user.passwordHash.length > 0,
      password: req.body?.password,
      confirm: req.body?.confirm,
      username: user.username
    });

    if (!authorization.ok) {
      return res.status(authorization.status).json({ error: authorization.error, code: authorization.code });
    }

    if (authorization.method === "password") {
      const valid = await bcrypt.compare(authorization.password, user.passwordHash);
      if (!valid) {
        return res.status(DECISIONES.PASSWORD_INVALID.status).json({
          error: DECISIONES.PASSWORD_INVALID.error,
          code: DECISIONES.PASSWORD_INVALID.code
        });
      }
    }

    const userId = new mongoose.Types.ObjectId(req.user.id);

    // Si GridFS/almacenamiento no está conectado, no se borra la cuenta ni se
    // inicia una limpieza parcial.
    if (mongoose.connection.readyState !== 1 || !mongoose.connection.db) {
      throw new Error("ACCOUNT_DELETE_STORAGE_UNAVAILABLE");
    }

    // Elimina datos en todas las colecciones relacionadas ANTES de purgar
    // archivos de GridFS, para que un 503 recuperable no destruya binarios.
    const deletions = await Promise.allSettled([
      Post.deleteMany({ author: userId }),
      // Interacciones del usuario dentro de publicaciones ajenas (prometidas en DeleteAccount).
      (async () => {
        await Post.updateMany(
          { $or: [{ likes: userId }, { savedBy: userId }, { "reactions.user": userId }, { "comments.user": userId }] },
          { $pull: { likes: userId, savedBy: userId, reactions: { user: userId }, comments: { user: userId } } }
        );
        await Post.updateMany(
          { "comments.likes": userId },
          { $pull: { "comments.$[].likes": userId } }
        );
        await Post.updateMany(
          { poll: { $ne: null }, "poll.votes.user": userId },
          { $pull: { "poll.votes": { user: userId } } }
        );
        await Post.updateMany(
          { event: { $ne: null }, "event.rsvps.user": userId },
          { $pull: { "event.rsvps": { user: userId } } }
        );
      })(),
      LiveRoom.deleteMany({ host: userId }),
      LiveRoom.updateMany(
        { $or: [{ "participants.user": userId }, { "chat.user": userId }, { "bans.user": userId }] },
        { $pull: { participants: { user: userId }, chat: { user: userId }, bans: { user: userId } } }
      ),
      Story.deleteMany({ author: userId }),
      Message.deleteMany({ $or: [{ sender: userId }, { receiver: userId }] }),
      Draft.deleteMany({ author: userId }),
      Script.deleteMany({ user: userId }),
      ChatConversation.deleteMany({ user: userId }),
      PromptPreset.deleteMany({ user: userId }),
      AiUsage.deleteMany({ user: userId }),
      ScriptProject.deleteMany({ user: userId }),
      Project.deleteMany({ owner: userId }),
      ImageGeneration.deleteMany({ user: userId }),
      VideoGeneration.deleteMany({ user: userId }),
      Notification.deleteMany({ $or: [{ recipient: userId }, { actor: userId }] }),
      SavedCollection.deleteMany({ owner: userId }),
      FeedSignal.deleteMany({ user: userId }),
      SeenPost.deleteMany({ user: userId }),
      HiddenPost.deleteMany({ user: userId }),
      Block.deleteMany({ $or: [{ blocker: userId }, { blocked: userId }] }),
      Mute.deleteMany({ $or: [{ muter: userId }, { muted: userId }] }),
      Report.deleteMany({ $or: [
        { reporter: userId },
        { targetOwner: userId },
        { targetType: "user", targetId: userId }
      ] }),
      // MCP credentials are global service credentials, not user-owned.
      SupportTransaction.deleteMany({ $or: [{ sender: userId }, { creator: userId }] }),
      MusicTrack.deleteMany({ subidaPor: userId }),
      Voice.deleteMany({ registradaPor: userId }),
      // Removing the refresh families invalidates access tokens with a sid.
      RefreshToken.deleteMany({ userId }),
      // Conservar las conversaciones compartidas sin dejar referencias a un
      // creador inexistente; solo borrar las que no tienen otros miembros.
      (async () => {
        const Conversation = require("../conversations/Conversation");
        const owned = await Conversation.find({ createdBy: userId }).select("_id members").lean();
        for (const conversation of owned) {
          const successor = conversation.members.find((member) => String(member) !== String(userId));
          if (successor) {
            await Conversation.updateOne({ _id: conversation._id }, { $set: { createdBy: successor } });
          } else {
            await Conversation.deleteOne({ _id: conversation._id });
          }
        }
        const solo = await Conversation.find({ members: userId, $expr: { $eq: [{ $size: "$members" }, 1] } }).select("_id").lean();
        if (solo.length) await Conversation.deleteMany({ _id: { $in: solo.map((c) => c._id) } });
        await Conversation.updateMany({ members: userId }, { $pull: { members: userId } });
      })(),
      // Círculos del usuario → eliminar. Círculos ajenos → quitar membresía.
      (async () => {
        const Circle = require("../circles/Circle");
        await Circle.deleteMany({ owner: userId });
        await Circle.updateMany({ members: userId }, { $pull: { members: userId } });
      })(),
      // Cápsulas propias se eliminan; de las ajenas se retiran las
      // contribuciones y los mensajes del usuario (los campos reales del esquema).
      (async () => {
        const Capsule = require("../capsules/Capsule");
        await Capsule.deleteMany({ owner: userId });
        await Capsule.updateMany(
          { $or: [{ "contributors.user": userId }, { "messages.author": userId }] },
          { $pull: { contributors: { user: userId }, messages: { author: userId } } }
        );
      })(),
      // Seguidores / siguiendo
      User.updateMany({ following: userId }, { $pull: { following: userId } }),
      User.updateMany({ followers: userId }, { $pull: { followers: userId } })
    ]);

    const failed = deletions.filter((result) => result.status === "rejected");
    if (failed.length) {
      console.error("ACCOUNT_DELETE_PARTIAL_FAILURE:", failed.map((result) => result.reason?.message || result.reason));
      // Sin transacciones en MongoDB de un solo nodo, parte de la limpieza
      // puede haber ocurrido: conservar la cuenta permite reintentar. Nunca
      // devolver 200 ni borrar el usuario con datos personales pendientes.
      return res.status(503).json({ error: "No se pudo completar la eliminación. Inténtalo nuevamente." });
    }

    try {
      const bucket = new mongoose.mongo.GridFSBucket(mongoose.connection.db, { bucketName: "kronosUploads" });
      const files = await mongoose.connection.db.collection("kronosUploads.files")
        .find({ "metadata.ownerId": String(userId) })
        .toArray();
      for (const file of files) {
        await bucket.delete(file._id);
      }
    } catch (gridError) {
      console.error("ACCOUNT_DELETE_GRIDFS_FAILURE:", gridError?.message || gridError);
      return res.status(503).json({ error: "No se pudo completar la eliminación. Inténtalo nuevamente." });
    }

    await User.findByIdAndDelete(userId);

    const io = req.app?.get?.("io");
    if (io?.sockets?.sockets) {
      for (const socket of io.sockets.sockets.values()) {
        if (String(socket?.userId || "") === String(userId)) {
          socket.disconnect(true);
        }
      }
    }

    clearMediaAuthCookie(res);

    return res.json({ deleted: true });
  } catch (error) {
    console.error("ACCOUNT_DELETE_ERROR:", error);
    return res.status(500).json({ error: "No se pudo eliminar la cuenta" });
  }
});

module.exports = router;

// KRONOS-NO-MOCK — solo el caso «no finge éxito si falla una colección» sustituye Post.deleteMany para forzar un fallo de almacenamiento y medir el 503; el resto habla con MongoDB real.

const test = require("node:test");
const assert = require("node:assert");
const crypto = require("node:crypto");
const mongoose = require("mongoose");

/**
 * E2E — Eliminación de cuenta (DELETE /api/users/me).
 *
 * Crea un usuario de prueba con datos en TODAS las colecciones relacionadas,
 * ejecuta la eliminación, y verifica directamente en MongoDB que:
 *
 *   1. El usuario desaparece.
 *   2. Sus posts, stories, drafts, mensajes, scripts, generaciones se borran.
 *   3. GridFS elimina sus archivos.
 *   4. Refresh tokens quedan revocados.
 *   5. Las rutas protegidas ya no aceptan su token.
 *   6. Otros usuarios NO pierden sus datos.
 *   7. Las relaciones (followers, circles, conversations) se limpian.
 */

require("dotenv").config({ path: require("path").join(__dirname, "..", ".env"), quiet: true });
process.env.JWT_SECRET = process.env.JWT_SECRET || "kronos-delete-e2e-secret";
process.env.API_RATE_LIMIT_MAX = "10000";
process.env.ABUSE_RATE_LIMIT_MAX = "10000";
process.env.AUTH_RATE_LIMIT_MAX = "10000";

const { server } = require("../src/server");
const User = require("../src/modules/users/User");
const Post = require("../src/modules/posts/Post");
const Story = require("../src/modules/stories/Story");
const Message = require("../src/modules/messages/Message");
const Draft = require("../src/modules/drafts/Draft");
const Script = require("../src/modules/script-ai/Script");
const ScriptProject = require("../src/modules/script-ai/ScriptProject");
const Project = require("../src/modules/projects/Project");
const ImageGeneration = require("../src/modules/image-ai/ImageGeneration");
const VideoGeneration = require("../src/modules/video-ai/VideoGeneration");
const Notification = require("../src/modules/notifications/Notification");
const SavedCollection = require("../src/modules/collections/SavedCollection");
const FeedSignal = require("../src/modules/pulse/FeedSignal");
const SeenPost = require("../src/modules/pulse/SeenPost");
const HiddenPost = require("../src/modules/moderation/HiddenPost");
const Block = require("../src/modules/moderation/Block");
const Mute = require("../src/modules/moderation/Mute");
const { Report } = require("../src/modules/moderation/Report");
const Conversation = require("../src/modules/conversations/Conversation");
const Circle = require("../src/modules/circles/Circle");
const Capsule = require("../src/modules/capsules/Capsule");
const MusicTrack = require("../src/modules/music/MusicTrack");
const Voice = require("../src/modules/voices/Voice");
const SupportTransaction = require("../src/modules/support/SupportTransaction");
const { RefreshToken } = require("../src/modules/auth/session.service");
const { assertE2ETarget } = require("./helpers/e2e-target-guard");
const { connectE2E, cleanupE2E, clearNewDocuments } = require("./helpers/e2e-database");

let mongoConfigured = Boolean(process.env.KRONOS_E2E_MONGODB_URI);

if (mongoConfigured) {
  mongoConfigured = assertE2ETarget({
    uri: process.env.KRONOS_E2E_MONGODB_URI,
    dbName: "test"
  });
}

const PASSWORD = "KronosDelete123!";
let baseUrl;
let connected = false;

function mongoTest(name, fn) {
  test(name, async (t) => {
    if (!mongoConfigured) return t.skip("Requiere KRONOS_E2E_MONGODB_URI");
    try { await fn(t); }
    catch (error) {
      console.log(`DELETE_E2E_FAIL [${name}] :: ${(error?.message || error).toString().replace(/\s+/g, " ").slice(0, 500)}`);
      throw error;
    }
  });
}

async function request(path, { method = "GET", token, body, cookie } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body) headers["Content-Type"] = "application/json";
  if (cookie) headers.Cookie = cookie;
  const response = await fetch(`${baseUrl}${path}`, {
    method, headers,
    body: body ? JSON.stringify(body) : undefined
  });
  let data = null;
  try { data = await response.json(); } catch { data = null; }
  return { status: response.status, data, headers: response.headers };
}

async function register(prefix) {
  const suffix = crypto.randomBytes(5).toString("hex");
  const email = `${prefix}.${suffix}@example.test`;
  const response = await request("/api/auth/register", {
    method: "POST",
    body: {
      username: `${prefix}_${suffix}`,
      email,
      password: PASSWORD,
      displayName: prefix
    }
  });
  assert.strictEqual(response.status, 201, `register failed: ${JSON.stringify(response.data)}`);
  return {
    id: response.data.user.id,
    email,
    mediaCookie: response.headers.get("set-cookie")?.match(/(?:^|,\s*)(kronos_media_token=[^;,]+)/)?.[1] || "",
    token: response.data.token,
    refreshToken: response.data.refreshToken,
    username: response.data.user.username
  };
}

test.before(async () => {
  if (mongoConfigured) {
    await connectE2E();
    connected = true;
    await clearNewDocuments();
  }
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  if (server.listening) await new Promise((resolve) => server.close(resolve));
  if (connected) await cleanupE2E();
});

/* ------------------------------------------------------------------ */
/* T6.1 — Eliminación completa con datos en todas las colecciones     */
/* ------------------------------------------------------------------ */

mongoTest("DELETE /api/users/me elimina todos los datos del usuario", async () => {
  // 1. Crear el usuario que se eliminará
  const target = await register("victim");
  const other = await register("other");

  const targetId = new mongoose.Types.ObjectId(target.id);
  const otherId = new mongoose.Types.ObjectId(other.id);

  // 2. Crear datos en cada colección
  const mediaRun = crypto.randomBytes(6).toString("hex");
  // Post
  const post = await Post.create({
    author: targetId,
    content: "Post de la víctima",
    media: { url: `/uploads/media/test-post-${mediaRun}.jpg`, type: "image" },
    audience: { type: "public" }
  });

  // Story
  await Story.create({
    author: targetId,
    media: { url: `/uploads/media/test-story-${mediaRun}.jpg`, type: "image" },
    audience: { type: "public" },
    expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000)
  });

  // Draft
  await Draft.create({
    author: targetId,
    content: "Borrador privado",
    media: { url: `/uploads/media/test-draft-${mediaRun}.jpg`, type: "image" }
  });

  // Script
  await Script.create({
    user: targetId,
    prompt: "Guion de prueba",
    result: "TITULO: Test\nESCENA 1: INT. CASA\n"
  });

  // ScriptProject
  await ScriptProject.create({
    user: targetId,
    title: "Proyecto de prueba",
    type: "short_film",
    genre: "drama",
    format: "screenplay",
    durationMinutes: 10,
    structure: { acts: [] },
    result: "Guion de prueba"
  });

  // Project
  await Project.create({
    owner: targetId,
    title: "Tablero de prueba",
    brief: "Pieza de verificación de borrado",
    format: "reel",
    scenes: [{ order: 0, title: "Apertura", script: "Texto inicial" }]
  });

  // ImageGeneration
  await ImageGeneration.create({
    user: targetId,
    prompt: "Imagen de prueba",
    status: "completed",
    imageUrl: `/uploads/media/test-image-${mediaRun}.jpg`
  });

  // VideoGeneration
  await VideoGeneration.create({
    user: targetId,
    prompt: "Video de prueba",
    status: "completed"
  });

  // Notification (para el target)
  await Notification.create({
    recipient: targetId,
    actor: otherId,
    type: "follow"
  });

  // SavedCollection
  await SavedCollection.create({
    owner: targetId,
    name: "Colección guardada",
    posts: [post._id]
  });

  // FeedSignal
  await FeedSignal.create({
    user: targetId,
    tag: "arte",
    direction: "more"
  });

  // SeenPost
  await SeenPost.create({
    user: targetId,
    post: post._id
  });

  // RefreshToken (ya existe del registro, pero creamos otra familia explícita)
  await RefreshToken.create({
    _id: new mongoose.Types.ObjectId().toString(),
    userId: targetId,
    tokenHash: crypto.createHash("sha256").update("test-refresh-token").digest("hex"),
    familyId: new mongoose.Types.ObjectId().toString(),
    userAgent: "Test",
    ip: "127.0.0.1",
    expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)
  });

  // 3. Ejecutar eliminación
  const deleteResponse = await request("/api/users/me", {
    method: "DELETE",
    token: target.token,
    body: { password: PASSWORD }
  });

  assert.strictEqual(deleteResponse.status, 200, `DELETE failed: ${JSON.stringify(deleteResponse.data)}`);
  assert.strictEqual(deleteResponse.data.deleted, true);

  // 4. Verificar en MongoDB que todo se eliminó
  const userGone = await User.findById(targetId).lean();
  assert.strictEqual(userGone, null, "el usuario debe desaparecer");

  const postsLeft = await Post.find({ author: targetId }).lean();
  assert.strictEqual(postsLeft.length, 0, "posts deben eliminarse");

  const storiesLeft = await Story.find({ author: targetId }).lean();
  assert.strictEqual(storiesLeft.length, 0, "stories deben eliminarse");

  const draftsLeft = await Draft.find({ author: targetId }).lean();
  assert.strictEqual(draftsLeft.length, 0, "drafts deben eliminarse");

  const scriptsLeft = await Script.find({ user: targetId }).lean();
  assert.strictEqual(scriptsLeft.length, 0, "scripts deben eliminarse");

  const projectsLeft = await ScriptProject.find({ user: targetId }).lean();
  assert.strictEqual(projectsLeft.length, 0, "scriptProjects deben eliminarse");

  const boardProjectsLeft = await Project.find({ owner: targetId }).lean();
  assert.strictEqual(boardProjectsLeft.length, 0, "projects deben eliminarse");

  const imagesLeft = await ImageGeneration.find({ user: targetId }).lean();
  assert.strictEqual(imagesLeft.length, 0, "imageGenerations deben eliminarse");

  const videosLeft = await VideoGeneration.find({ user: targetId }).lean();
  assert.strictEqual(videosLeft.length, 0, "videoGenerations deben eliminarse");

  const notifsLeft = await Notification.find({
    $or: [{ recipient: targetId }, { actor: targetId }]
  }).lean();
  assert.strictEqual(notifsLeft.length, 0, "notifications deben eliminarse");

  const savedLeft = await SavedCollection.find({ owner: targetId }).lean();
  assert.strictEqual(savedLeft.length, 0, "savedCollections deben eliminarse");

  const feedLeft = await FeedSignal.find({ user: targetId }).lean();
  assert.strictEqual(feedLeft.length, 0, "feedSignals deben eliminarse");

  const seenLeft = await SeenPost.find({ user: targetId }).lean();
  assert.strictEqual(seenLeft.length, 0, "seenPosts deben eliminarse");

  const refreshLeft = await RefreshToken.find({ userId: targetId, revokedAt: null }).lean();
  assert.strictEqual(refreshLeft.length, 0, "refresh tokens activos deben eliminarse/revocarse");

  // 5. Verificar que el token ya no funciona
  const meResponse = await request("/api/auth/session", { token: target.token });
  assert.strictEqual(meResponse.status, 401, "el token debe ser inválido tras eliminación");

  // 6. Verificar que el otro usuario NO pierde sus datos
  const otherStillExists = await User.findById(otherId).lean();
  assert.ok(otherStillExists, "el otro usuario no debe afectarse");
});

/* ------------------------------------------------------------------ */
/* T6.2 — Contraseña incorrecta → 403                                 */
/* ------------------------------------------------------------------ */

mongoTest("DELETE /api/users/me con contraseña incorrecta → 403", async () => {
  const user = await register("wrong");

  const response = await request("/api/users/me", {
    method: "DELETE",
    token: user.token,
    body: { password: "contraseña-incorrecta" }
  });

  assert.strictEqual(response.status, 403);
  assert.strictEqual(response.data.error, "Contraseña incorrecta");

  // El usuario sigue existiendo
  const stillThere = await User.findById(user.id).lean();
  assert.ok(stillThere, "el usuario no debe eliminarse con contraseña incorrecta");
});

/* ------------------------------------------------------------------ */
/* T6.3 — Sin contraseña → 400                                        */
/* ------------------------------------------------------------------ */

mongoTest("DELETE /api/users/me sin contraseña → 400", async () => {
  const user = await register("nopass");

  const response = await request("/api/users/me", {
    method: "DELETE",
    token: user.token,
    body: {}
  });

  assert.strictEqual(response.status, 400);

  const stillThere = await User.findById(user.id).lean();
  assert.ok(stillThere);
});

/* ------------------------------------------------------------------ */
/* T6.4 — Sin token → 401                                             */
/* ------------------------------------------------------------------ */

mongoTest("DELETE /api/users/me sin token → 401", async () => {
  const response = await request("/api/users/me", {
    method: "DELETE",
    body: { password: PASSWORD }
  });

  assert.strictEqual(response.status, 401);
});

/* ------------------------------------------------------------------ */
/* T6.5 — Bloque/mute/hidden se limpian                               */
/* ------------------------------------------------------------------ */

mongoTest("DELETE /api/users/me limpia blocks, mutes y hidden posts", async () => {
  const target = await register("blkv");
  const other = await register("blko");

  const targetId = new mongoose.Types.ObjectId(target.id);
  const otherId = new mongoose.Types.ObjectId(other.id);

  // Crear relaciones de moderación
  await Block.create({ blocker: targetId, blocked: otherId });
  await Mute.create({ muter: targetId, muted: otherId });
  const somePost = await Post.create({ author: otherId, content: "post", audience: { type: "public" } });
  await HiddenPost.create({ user: targetId, post: somePost._id });
  await Report.create({ reporter: targetId, targetType: "post", targetId: somePost._id, reason: "spam" });

  // Eliminar
  const del = await request("/api/users/me", {
    method: "DELETE",
    token: target.token,
    body: { password: PASSWORD }
  });
  assert.strictEqual(del.status, 200);

  // Verificar limpieza
  const blocksLeft = await Block.find({ $or: [{ blocker: targetId }, { blocked: targetId }] }).lean();
  assert.strictEqual(blocksLeft.length, 0, "blocks deben eliminarse");

  const mutesLeft = await Mute.find({ $or: [{ muter: targetId }, { muted: targetId }] }).lean();
  assert.strictEqual(mutesLeft.length, 0, "mutes deben eliminarse");

  const hiddenLeft = await HiddenPost.find({ user: targetId }).lean();
  assert.strictEqual(hiddenLeft.length, 0, "hiddenPosts deben eliminarse");

  const reportsLeft = await Report.find({ reporter: targetId }).lean();
  assert.strictEqual(reportsLeft.length, 0, "reports deben eliminarse");
});

/* ------------------------------------------------------------------ */
/* T6.6 — Círculos/órbitas se limpian correctamente                   */
/* ------------------------------------------------------------------ */

mongoTest("DELETE /api/users/me: círculos propios se eliminan, ajenos se limpian", async () => {
  const target = await register("circ");
  const other = await register("circ2");

  const targetId = new mongoose.Types.ObjectId(target.id);
  const otherId = new mongoose.Types.ObjectId(other.id);

  // Círculo del target → debe eliminarse
  const ownCircle = await Circle.create({
    owner: targetId,
    name: "Círculo propio",
    members: [targetId, otherId]
  });

  // Círculo del other → el target debe salir de members
  const otherCircle = await Circle.create({
    owner: otherId,
    name: "Círculo ajeno",
    members: [otherId, targetId]
  });

  const del = await request("/api/users/me", {
    method: "DELETE",
    token: target.token,
    body: { password: PASSWORD }
  });
  assert.strictEqual(del.status, 200);

  // El círculo propio se eliminó
  const ownGone = await Circle.findById(ownCircle._id).lean();
  assert.strictEqual(ownGone, null, "el círculo propio debe eliminarse");

  // El círculo ajeno sigue, pero sin el target
  const otherStill = await Circle.findById(otherCircle._id).lean();
  assert.ok(otherStill, "el círculo ajeno no debe eliminarse");
  const targetInMembers = otherStill.members.some(
    (memberId) => String(memberId) === String(targetId)
  );
  assert.strictEqual(targetInMembers, false, "el target debe salir del círculo ajeno");
});

/* ------------------------------------------------------------------ */
/* T6.7 — Conversaciones: solo se eliminan si el target es el único   */
/* ------------------------------------------------------------------ */

mongoTest("DELETE /api/users/me: conversaciones solo se limpian del miembro", async () => {
  const target = await register("conv");
  const other = await register("conv2");

  const targetId = new mongoose.Types.ObjectId(target.id);
  const otherId = new mongoose.Types.ObjectId(other.id);

  // Conversación entre target y other → el target sale, other queda
  const sharedConv = await Conversation.create({
    members: [targetId, otherId],
    createdBy: targetId
  });

  // Mensaje en la conversación
  await Message.create({
    sender: targetId,
    receiver: otherId,
    conversation: sharedConv._id,
    text: "Hola"
  });

  const del = await request("/api/users/me", {
    method: "DELETE",
    token: target.token,
    body: { password: PASSWORD }
  });
  assert.strictEqual(del.status, 200);

  // La conversación sigue (other es miembro)
  const convStill = await Conversation.findById(sharedConv._id).lean();
  assert.ok(convStill, "la conversación compartida no se elimina");
  const targetInConv = convStill.members.some(
    (memberId) => String(memberId) === String(targetId)
  );
  assert.strictEqual(targetInConv, false, "el target sale de la conversación");
  assert.strictEqual(String(convStill.createdBy), String(otherId), "el otro miembro hereda la conversación");

  // Los mensajes del target se eliminaron
  const messagesLeft = await Message.find({ sender: targetId }).lean();
  assert.strictEqual(messagesLeft.length, 0, "mensajes del target se eliminan");
});

/* ------------------------------------------------------------------ */
/* T6.8 — Seguidores/seguido se limpian                               */
/* ------------------------------------------------------------------ */

mongoTest("DELETE /api/users/me: seguidores y following se limpian", async () => {
  const target = await register("folw");
  const follower = await register("folr");

  const targetId = new mongoose.Types.ObjectId(target.id);
  const followerId = new mongoose.Types.ObjectId(follower.id);

  // El follower sigue al target
  await User.findByIdAndUpdate(followerId, { $addToSet: { following: targetId } });
  await User.findByIdAndUpdate(targetId, { $addToSet: { followers: followerId } });

  const del = await request("/api/users/me", {
    method: "DELETE",
    token: target.token,
    body: { password: PASSWORD }
  });
  assert.strictEqual(del.status, 200);

  // El follower ya no tiene al target en following
  const followerAfter = await User.findById(followerId).select("following").lean();
  const targetInFollowing = followerAfter.following.some(
    (id) => String(id) === String(targetId)
  );
  assert.strictEqual(targetInFollowing, false, "el follower ya no sigue al target eliminado");
});

/* ------------------------------------------------------------------ */
/* T6.9 — GridFS: archivos del propietario se eliminan               */
/* ------------------------------------------------------------------ */

mongoTest("DELETE /api/users/me elimina archivos en GridFS del propietario", async () => {
  const target = await register("gfs");
  const targetId = new mongoose.Types.ObjectId(target.id);

  // Simular un archivo que el almacenamiento real puede servir desde GridFS.
  if (mongoose.connection.readyState === 1 && mongoose.connection.db) {
    const filename = `media/${Date.now()}-${crypto.randomBytes(8).toString("hex")}.jpg`;
    const bucket = new mongoose.mongo.GridFSBucket(mongoose.connection.db, {
      bucketName: "kronosUploads"
    });

    const stream = bucket.openUploadStream(filename, {
      contentType: "image/jpeg",
      metadata: { ownerId: String(targetId) }
    });
    await new Promise((resolve, reject) => {
      stream.once("finish", resolve);
      stream.once("error", reject);
      stream.end(Buffer.from([0xff, 0xd8, 0xff, 0xe0])); // JPEG header mínimo
    });

    // Verificar que existe
    const before = await mongoose.connection.db.collection("kronosUploads.files")
      .countDocuments({ "metadata.ownerId": String(targetId) });
    assert.ok(before >= 1, "debe haber al menos 1 archivo en GridFS antes de eliminar");

    // La ACL se ejecuta antes que GridFS: su Vary: Cookie debe sobrevivir
    // aunque el handler durable no modifique los encabezados de caché.
    assert.ok(target.mediaCookie, "el registro debe emitir la cookie de media");
    const served = await fetch(`${baseUrl}/uploads/${filename}`, {
      headers: { Cookie: target.mediaCookie }
    });
    assert.strictEqual(served.status, 200, "GridFS sirve el archivo al propietario");
    assert.ok(served.headers.get("vary")?.split(/,\s*/).includes("Cookie"), "Vary: Cookie también rige para GridFS");
    assert.strictEqual(served.headers.get("cache-control"), "private, no-store");
    await served.arrayBuffer();

    // Eliminar cuenta
    const del = await request("/api/users/me", {
      method: "DELETE",
      token: target.token,
      body: { password: PASSWORD }
    });
    assert.strictEqual(del.status, 200);

    // Verificar que GridFS se limpió
    const after = await mongoose.connection.db.collection("kronosUploads.files")
      .countDocuments({ "metadata.ownerId": String(targetId) });
    assert.strictEqual(after, 0, "los archivos de GridFS del propietario deben eliminarse");
  }
});

/* ------------------------------------------------------------------ */
/* T6.10 — Datos añadidos después de #51: audio, cápsulas            */
/* ------------------------------------------------------------------ */

mongoTest("DELETE /api/users/me limpia datos actuales sin borrar los ajenos", async () => {
  const target = await register("extra");
  const other = await register("extra2");
  const targetId = new mongoose.Types.ObjectId(target.id);
  const otherId = new mongoose.Types.ObjectId(other.id);
  const slug = crypto.randomBytes(5).toString("hex");

  const ownCapsule = await Capsule.create({
    owner: targetId, title: "Cápsula propia", opensAt: new Date(Date.now() + 86_400_000)
  });
  const otherCapsule = await Capsule.create({
    owner: otherId, title: "Cápsula ajena", opensAt: new Date(Date.now() + 86_400_000),
    contributors: [{ user: targetId }],
    messages: [{ author: targetId, cipherText: "texto-cifrado", iv: "iv", authTag: "tag" }]
  });
  const support = await SupportTransaction.create({ sender: targetId, creator: otherId, amount: 1 });
  const track = await MusicTrack.create({
    titulo: "Pista privada", url: `/uploads/music/${slug}.mp3`, subidaPor: targetId
  });
  const voice = await Voice.create({
    nombre: "Voz privada", url: `/uploads/voices/${slug}.wav`, registradaPor: targetId
  });

  const deleted = await request("/api/users/me", {
    method: "DELETE", token: target.token, body: { password: PASSWORD }
  });
  assert.strictEqual(deleted.status, 200, JSON.stringify(deleted.data));
  assert.strictEqual(await Capsule.findById(ownCapsule._id).lean(), null);
  assert.strictEqual(await SupportTransaction.findById(support._id).lean(), null);
  assert.strictEqual(await MusicTrack.findById(track._id).lean(), null);
  assert.strictEqual(await Voice.findById(voice._id).lean(), null);

  const capsule = await Capsule.findById(otherCapsule._id).lean();
  assert.ok(capsule, "los datos de otros usuarios se conservan");
  assert.ok(!capsule.contributors.some((contributor) => String(contributor.user) === target.id));
  assert.ok(!capsule.messages.some((message) => String(message.author) === target.id));
});

mongoTest("DELETE /api/users/me no finge éxito si falla una colección", async (t) => {
  const target = await register("failclean");
  t.mock.method(Post, "deleteMany", async () => { throw new Error("simulated storage failure"); });

  const failed = await request("/api/users/me", {
    method: "DELETE", token: target.token, body: { password: PASSWORD }
  });
  assert.strictEqual(failed.status, 503, JSON.stringify(failed.data));
  assert.ok(await User.findById(target.id).lean(), "la cuenta sigue existiendo para reintentar");

  t.mock.restoreAll();
  const login = await request("/api/auth/login", {
    method: "POST", body: { email: target.email, password: PASSWORD }
  });
  assert.strictEqual(login.status, 200, JSON.stringify(login.data));
  const retried = await request("/api/users/me", {
    method: "DELETE", token: login.data.token, body: { password: PASSWORD }
  });
  assert.strictEqual(retried.status, 200, JSON.stringify(retried.data));
  assert.strictEqual(await User.findById(target.id).lean(), null);
});

/* ------------------------------------------------------------------ */
/* T6.7 — Cuenta sin contraseña (Google) autorizada por confirmación  */
/* ------------------------------------------------------------------ */

async function quitarContraseña(userId) {
  await User.updateOne({ _id: userId }, { $unset: { passwordHash: 1 } });
}

mongoTest("DELETE /api/users/me sin contraseña se autoriza confirmando el usuario", async () => {
  const target = await register("nopassok");
  await quitarContraseña(target.id);

  const denied = await request("/api/users/me", {
    method: "DELETE", token: target.token, body: {}
  });
  assert.strictEqual(denied.status, 400, JSON.stringify(denied.data));
  assert.strictEqual(denied.data.code, "CONFIRM_USERNAME_REQUIRED");
  assert.ok(await User.findById(target.id).lean(), "sin confirmación no se borra nada");

  const wrong = await request("/api/users/me", {
    method: "DELETE", token: target.token, body: { confirm: "otro_usuario" }
  });
  assert.strictEqual(wrong.status, 403, JSON.stringify(wrong.data));
  assert.strictEqual(wrong.data.code, "CONFIRM_USERNAME_MISMATCH");
  assert.ok(await User.findById(target.id).lean());

  const deleted = await request("/api/users/me", {
    method: "DELETE", token: target.token, body: { confirm: target.username.toUpperCase() }
  });
  assert.strictEqual(deleted.status, 200, JSON.stringify(deleted.data));
  assert.strictEqual(deleted.data.deleted, true);
  assert.strictEqual(await User.findById(target.id).lean(), null);
});

mongoTest("DELETE /api/users/me con contraseña no acepta la confirmación por usuario", async () => {
  const target = await register("passonly");

  for (const body of [{ confirm: target.username }, { confirm: target.username, password: "" }, {}]) {
    const response = await request("/api/users/me", {
      method: "DELETE", token: target.token, body
    });
    assert.strictEqual(response.status, 400, `body=${JSON.stringify(body)} → ${JSON.stringify(response.data)}`);
    assert.strictEqual(response.data.code, "PASSWORD_REQUIRED", `body=${JSON.stringify(body)}`);
  }

  assert.ok(await User.findById(target.id).lean(), "la cuenta conserva su contraseña intacta");
  await request("/api/users/me", { method: "DELETE", token: target.token, body: { password: PASSWORD } });
});

mongoTest("GET /api/users/me informa hasPassword sin exponer el hash", async () => {
  const target = await register("haspass");

  const conContraseña = await request("/api/users/me");
  assert.strictEqual(conContraseña.status, 401, "exige sesión");

  const me = await request("/api/users/me", { method: "GET", token: target.token });
  assert.strictEqual(me.status, 200, JSON.stringify(me.data));
  assert.equal(me.data.hasPassword, true);
  assert.ok(!("passwordHash" in me.data), "el hash nunca sale por la API");
  assert.ok(!("password" in me.data), "el campo legado tampoco");

  await quitarContraseña(target.id);
  const sinContraseña = await request("/api/users/me", { method: "GET", token: target.token });
  assert.strictEqual(sinContraseña.status, 200, JSON.stringify(sinContraseña.data));
  assert.equal(sinContraseña.data.hasPassword, false);

  await request("/api/users/me", { method: "DELETE", token: target.token, body: { confirm: target.username } });
});

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const { isPrivateAddress } = require("../src/config/aiResultDownload");
const { PURGEABLE_URL, mediaUrlsOf } = require("../src/config/mediaLifecycle");
const { sanitizeContainer } = require("../src/middleware/inputSanitizer");
const { COOKIE_NAME, readMediaAuth } = require("../src/middleware/mediaAuth");
const { uploadOwner, findUnauthorizedUpload } = require("../src/middleware/mediaAcl");
const { joinDecision } = require("../src/modules/live/live.access");
const normalizePost = require("../src/modules/posts/normalizePost");
const { INSTRUMENTOS, MAX_PROMPT_LENGTH, renderPrompt } = require("../src/modules/prompts/promptLibrary");
const { criticalQueries } = require("../src/db/criticalQueries");
const { CAPSULE_STATES } = require("../src/modules/capsules/Capsule");

test("SSRF: isPrivateAddress rechaza IPv6 con corchetes, zone-id y rangos privados", () => {
  for (const addr of [
    "[::1]",
    "::1",
    "[::ffff:127.0.0.1]",
    "::ffff:10.0.0.1",
    "[fe80::1%25eth0]",
    "[fc00::1]",
    "[fd12:3456::1]",
    "100.64.0.1",
    "169.254.169.254",
    "127.0.0.1",
    "10.1.2.3",
    "172.16.0.1",
    "192.168.1.1"
  ]) {
    assert.equal(isPrivateAddress(addr), true, `debía bloquear ${addr}`);
  }
  assert.equal(isPrivateAddress("8.8.8.8"), false);
  assert.equal(isPrivateAddress("2606:4700:4700::1111"), false);
});

test("inputSanitizer: elimina claves anidadas que quedan vacías tras limpiarlas", () => {
  const payload = {
    ok: "hola",
    nested: {
      onlyDanger: { "$gt": 1 },
      "$ne": null,
      normal: "bien"
    },
    allDangerNested: {
      inner: { "$where": "1==1" }
    }
  };
  const cleaned = sanitizeContainer(payload);

  assert.equal(cleaned.ok, "hola");
  assert.equal(cleaned.nested.normal, "bien");
  assert.equal(Object.prototype.hasOwnProperty.call(cleaned.nested, "$ne"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(cleaned.nested, "onlyDanger"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(cleaned, "allDangerNested"), false);
});

test("mediaAuth: cookie con percent-encoding malformado no lanza URIError", async () => {
  const cookieHeader = `${COOKIE_NAME}=%E0%A4%A`;
  const req = {
    headers: { cookie: cookieHeader },
    get(name) {
      return String(name).toLowerCase() === "cookie" ? cookieHeader : "";
    }
  };
  const result = await readMediaAuth(req);
  assert.equal(result, null);
});

test("mediaLifecycle: PURGEABLE_URL cubre media, music, voices y chat; mediaUrlsOf incluye clips", () => {
  assert.equal(PURGEABLE_URL.test("/uploads/media/a.mp4"), true);
  assert.equal(PURGEABLE_URL.test("/uploads/music/a.mp3"), true);
  assert.equal(PURGEABLE_URL.test("/uploads/voices/a.webm"), true);
  assert.equal(PURGEABLE_URL.test("/uploads/chat/a.png"), true);
  assert.equal(PURGEABLE_URL.test("/uploads/avatars/a.jpg"), false);

  const urls = mediaUrlsOf({
    media: {
      url: "/uploads/media/main.mp4",
      edit: {
        clips: [{ url: "/uploads/media/clip-1.mp4" }, { url: "/uploads/media/clip-2.mp4" }]
      }
    }
  });
  assert.ok(urls.includes("/uploads/media/main.mp4"));
  assert.ok(urls.includes("/uploads/media/clip-1.mp4"));
  assert.ok(urls.includes("/uploads/media/clip-2.mp4"));
});

test("mediaAcl: exporta helpers de propiedad de uploads", () => {
  assert.equal(typeof uploadOwner, "function");
  assert.equal(typeof findUnauthorizedUpload, "function");
});

test("live.access: joinDecision bloquea con 403 LIVE_BANNED a expulsados no-host", () => {
  const room = {
    status: "active",
    host: "000000000000000000000001",
    isPublic: true,
    maxParticipants: 10,
    participants: [],
    bans: [{ user: "000000000000000000000002" }]
  };
  const banned = joinDecision(room, "000000000000000000000002");
  assert.equal(banned.ok, false);
  assert.equal(banned.status, 403);
  assert.equal(banned.code, "LIVE_BANNED");

  const hostDecision = joinDecision(
    { ...room, bans: [{ user: "000000000000000000000001" }] },
    "000000000000000000000001"
  );
  assert.equal(hostDecision.ok, true);
});

test("normalizePost: omite media.edit vacío por defecto y conserva edición real", () => {
  const basePost = {
    _id: "000000000000000000000010",
    author: "000000000000000000000001",
    content: "demo",
    media: {
      url: "/uploads/media/v.mp4",
      type: "video",
      trim: { start: 2, end: 8, muted: false },
      edit: { corte: { inicio: 0, fin: 0, silenciar: false }, clips: [] }
    }
  };
  const normalized = normalizePost(basePost);
  assert.equal(normalized.media.edit, null);
  assert.deepEqual(normalized.media.trim, { start: 2, end: 8, muted: false });

  const edited = normalizePost({
    ...basePost,
    media: {
      ...basePost.media,
      edit: { corte: { inicio: 2, fin: 8, silenciar: false } }
    }
  });
  assert.ok(edited.media.edit);
  assert.equal(edited.media.edit.corte.fin, 8);
});

test("promptLibrary: renderPrompt nunca supera MAX_PROMPT_LENGTH al truncar", () => {
  const instrumento = INSTRUMENTOS[0];
  const valores = {};
  for (const campo of instrumento.campos || ["sujeto", "escena", "luz", "camara", "atmosfera"]) {
    const key = typeof campo === "string" ? campo : campo.clave || campo.id || campo.name;
    if (key) valores[key] = "palabra ".repeat(800);
  }
  const res = renderPrompt(instrumento.codigo, valores);
  assert.ok(res.texto.length <= MAX_PROMPT_LENGTH, `longitud ${res.texto.length} > ${MAX_PROMPT_LENGTH}`);
  if (res.recortado) assert.equal(res.texto.endsWith("…"), true);
});

test("criticalQueries: capsulas.pendientes usa un estado válido del esquema Capsule", () => {
  const q = criticalQueries().find((entry) => entry.id === "capsulas.pendientes");
  assert.ok(q, "falta capsulas.pendientes");
  assert.equal(CAPSULE_STATES.includes(q.filter.state), true, `estado inválido: ${q.filter.state}`);
  assert.equal(q.filter.state, "scheduled");
});

test("durableUploads: rechaza Range bytes=- vacío y calcula sufijo bytes=-N desde el final", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "src", "config", "durableUploads.js"), "utf8");
  assert.match(src, /if \(!match\[1\] && !match\[2\]\)/);
  assert.match(src, /Math\.max\(0, size - suffix\)/);
});

test("voices/music: las rutas admin verifican el rol en base de datos, no en el claim JWT", () => {
  const musicSrc = fs.readFileSync(path.join(__dirname, "..", "src", "modules", "music", "music.routes.js"), "utf8");
  const voicesSrc = fs.readFileSync(path.join(__dirname, "..", "src", "modules", "voices", "voices.routes.js"), "utf8");
  assert.match(musicSrc, /isModerator/);
  assert.match(voicesSrc, /esAdminEnBase/);
  assert.doesNotMatch(voicesSrc, /req\.user\?\.role\s*===\s*["']admin["']/);
});

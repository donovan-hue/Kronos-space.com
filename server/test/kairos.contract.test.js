const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const kairos = require("../src/modules/ai-core/routes/kairos.routes");
const MusicTrack = require("../src/modules/music/MusicTrack");
const voiceSettings = require("../src/modules/voices/voiceSettings");
const mongoose = require("mongoose");

/* ============================================================
   CAPACIDADES DE KAIROS — contrato

   El tablero de Kairos pinta cada herramienta según lo que diga esta
   respuesta. Lo que se cuida aquí es que diga la verdad:

   - sin variables, cada capacidad de proveedor está en falta y nombra la
     variable que falta;
   - con las variables puestas, está lista;
   - la música dice cuántas pistas hay de verdad;
   - lo que vive en el servidor (trabajos, biblioteca, historial) va listo,
     y los filtros se declaran del estudio sin prometer proveedor.

   Ninguna prueba sale a la red ni toca la base: la capacidad de la música se
   prueba con el contador sustituido.
   ============================================================ */

function rutas(router) {
  return (router.stack || [])
    .filter((capa) => capa.route)
    .map((capa) => ({
      ruta: capa.route.path,
      metodos: Object.keys(capa.route.methods),
      nombres: capa.route.stack.map((paso) => paso.name),
      manejador: capa.route.stack[capa.route.stack.length - 1].handle
    }));
}

const CAPACIDADES_DE_PROVEEDOR = ["imagen", "video", "texto", "chat"];

test("la ruta de capacidades existe y exige sesión", () => {
  const lista = rutas(kairos);
  const capacidades = lista.find((r) => r.ruta === "/capacidades" && r.metodos.includes("get"));
  assert.ok(capacidades, "falta GET /api/kairos/capacidades");
  assert.ok(capacidades.nombres.includes("auth"), "las capacidades exigen sesión");
  assert.ok(capacidades.nombres.includes("requireUser"), "las capacidades exigen usuario");

  const servidor = fs.readFileSync(path.join(process.cwd(), "src/http/registerRoutes.js"), "utf-8");
  assert.ok(servidor.includes('app.use("/api/kairos", kairosRoutes)'), "falta montar /api/kairos");
});

test("sin variables, cada proveedor está en falta y dice qué le falta", () => {
  const guardadas = {};
  for (const variable of ["OPENROUTER_API_KEY", "GEMINI_API_KEY", "VIDEO_API_KEY", "VIDEO_API_URL"]) {
    guardadas[variable] = process.env[variable];
    delete process.env[variable];
  }

  try {
    const imagen = kairos.capacidadDeProveedor("image");
    assert.equal(imagen.listo, false);
    assert.equal(imagen.variable, "OPENROUTER_API_KEY");
    assert.deepEqual(imagen.falta, ["OPENROUTER_API_KEY"]);
    assert.equal(imagen.proveedor, "openrouter");

    const video = kairos.capacidadDeProveedor("video");
    assert.equal(video.listo, false);
    assert.deepEqual(video.falta, ["VIDEO_API_KEY", "VIDEO_API_URL"], "el video necesita las dos variables");

    const texto = kairos.capacidadDeProveedor("script");
    assert.equal(texto.listo, false);
    assert.equal(texto.variable, "OPENROUTER_API_KEY");

    const chat = kairos.capacidadDeProveedor("chat");
    assert.equal(chat.listo, false);
    assert.equal(chat.variable, "GEMINI_API_KEY");
  } finally {
    for (const [variable, valor] of Object.entries(guardadas)) {
      if (valor === undefined) delete process.env[variable];
      else process.env[variable] = valor;
    }
  }
});

test("con la llave puesta, imagen, guion y voz quedan listos y el video no", () => {
  const guardadas = { OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY, VIDEO_API_KEY: process.env.VIDEO_API_KEY };
  process.env.OPENROUTER_API_KEY = "llave-de-prueba";
  delete process.env.VIDEO_API_KEY;

  try {
    assert.equal(kairos.capacidadDeProveedor("image").listo, true);
    assert.equal(kairos.capacidadDeProveedor("script").listo, true);
    assert.deepEqual(kairos.capacidadDeProveedor("image").falta, []);
    assert.equal(voiceSettings.ajustesVoz().listo, true, "la voz usa la misma llave");
    assert.equal(kairos.capacidadDeProveedor("video").listo, false, "el video es otro proveedor");
  } finally {
    if (guardadas.OPENROUTER_API_KEY === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = guardadas.OPENROUTER_API_KEY;
    if (guardadas.VIDEO_API_KEY === undefined) delete process.env.VIDEO_API_KEY;
    else process.env.VIDEO_API_KEY = guardadas.VIDEO_API_KEY;
  }
});

test("la respuesta completa dice la verdad de cada herramienta", async () => {
  const guardadas = {
    OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY,
    VIDEO_API_KEY: process.env.VIDEO_API_KEY,
    VIDEO_API_URL: process.env.VIDEO_API_URL
  };
  process.env.OPENROUTER_API_KEY = "llave-de-prueba";
  delete process.env.VIDEO_API_KEY;
  delete process.env.VIDEO_API_URL;

  // El contador real consulta la base; aquí se sustituye por uno de mentira.
  const originalCount = MusicTrack.countDocuments;
  MusicTrack.countDocuments = async () => 4;

  try {
    const capacidades = rutas(kairos).find((r) => r.ruta === "/capacidades").manejador;
    let enviado = null;
    const res = {
      status(codigo) {
        this.codigo = codigo;
        return this;
      },
      json(cuerpo) {
        enviado = cuerpo;
        return this;
      }
    };

    await capacidades({ user: { id: "u1" }, query: {} }, res);

    assert.ok(enviado, "la ruta responde");
    for (const nombre of CAPACIDADES_DE_PROVEEDOR) {
      assert.ok(enviado[nombre], `falta la capacidad ${nombre}`);
      assert.equal(typeof enviado[nombre].listo, "boolean", `${nombre} declara listo o no`);
    }

    assert.equal(enviado.imagen.listo, true);
    assert.equal(enviado.video.listo, false);
    assert.deepEqual(enviado.video.falta, ["VIDEO_API_KEY", "VIDEO_API_URL"]);
    assert.equal(enviado.voz.listo, true, "la voz va con la misma llave");
    assert.equal(enviado.voz.modelo, voiceSettings.MODELO_POR_DEFECTO);

    assert.equal(enviado.musica.listo, true);
    assert.equal(enviado.musica.pistas, 4, "la música cuenta las pistas de verdad");

    assert.match(enviado.trabajos.nota, /No hay cola/);
    assert.match(enviado.biblioteca.nota, /no incluye todas/);
    assert.equal(enviado.filtros.listo, true);
    assert.match(enviado.filtros.nota, /estudio/);
    for (const nombre of ["trabajos", "biblioteca", "historial"]) {
      assert.equal(enviado[nombre].listo, true, `${nombre} vive en el servidor`);
    }
  } finally {
    MusicTrack.countDocuments = originalCount;
    for (const [variable, valor] of Object.entries(guardadas)) {
      if (valor === undefined) delete process.env[variable];
      else process.env[variable] = valor;
    }
  }
});

test("si el catálogo de música no responde, la capacidad lo dice", async () => {
  const originalCount = MusicTrack.countDocuments;
  MusicTrack.countDocuments = async () => {
    throw new Error("sin base");
  };

  try {
    const capacidades = rutas(kairos).find((r) => r.ruta === "/capacidades").manejador;
    let enviado = null;
    const res = { status() { return this; }, json(cuerpo) { enviado = cuerpo; return this; } };

    await capacidades({ user: { id: "u1" }, query: {} }, res);

    assert.equal(enviado.musica.listo, false);
    assert.match(enviado.musica.motivo, /No se pudo leer el catálogo/);
  } finally {
    MusicTrack.countDocuments = originalCount;
  }
});

// ---------------------------------------------------------------
// 030 — chat con memoria (bloque 2.1).
//
// `POST /api/ai/chat` era una llamada sin estado: el cliente mandaba el
// historial entero en cada petición y el servidor no guardaba nada.
// ---------------------------------------------------------------

const ChatConversation = require("../src/modules/ai-core/ChatConversation");
const { titleFrom } = require("../src/modules/ai-core/routes/chat.routes");

test("030: cada mensaje guarda su estado y el error si lo hubo", () => {
  const message = ChatConversation.schema.path("messages");
  assert.ok(message, "los mensajes viven embebidos en la conversación");

  const estado = ChatConversation.schema.path("messages.estado");
  assert.deepStrictEqual(estado.enumValues, ["ok", "error"]);

  assert.ok(ChatConversation.schema.path("messages.error"));
  assert.ok(ChatConversation.schema.path("messages.model"));

  // La preferencia de tono se congela en el hilo: cambiarla en Ajustes no
  // reescribe lo ya hablado.
  assert.deepStrictEqual(
    ChatConversation.schema.path("personality").enumValues,
    ["normal", "direct", "sarcastic", "grumpy"]
  );
  assert.strictEqual(ChatConversation.schema.path("user").options.ref, "User");

  assert.strictEqual(ChatConversation.MAX_MESSAGES, 200);
  assert.strictEqual(ChatConversation.MAX_MESSAGE_LENGTH, 4000);
});

test("030: el título por defecto sale del primer mensaje", () => {
  assert.strictEqual(titleFrom("  Hola   Kairos \n"), "Hola Kairos");
  assert.strictEqual(titleFrom(""), "");
  const largo = titleFrom("x".repeat(200));
  assert.ok(largo.length <= 120);
  assert.ok(largo.endsWith("…"));
});

test("030: las rutas de conversación existen, exigen sesión y son del dueño", () => {
  // Esta suite no levanta el servidor; se comprueba el contrato en el router
  // y en el código, que es lo que puede romperse aquí.
  const chatRouter = require("../src/modules/ai-core/routes/chat.routes");
  const lista = rutas(chatRouter).filter((r) => r.ruta.startsWith("/chat/conversations"));

  for (const ruta of ["/chat/conversations", "/chat/conversations/:id"]) {
    const capa = lista.find((r) => r.ruta === ruta);
    assert.ok(capa, `falta ${ruta}`);
    assert.ok(capa.nombres.includes("auth"), `${ruta} exige sesión`);
    assert.ok(capa.nombres.includes("requireUser"), `${ruta} exige usuario`);
  }

  const source = fs.readFileSync(
    require.resolve("../src/modules/ai-core/routes/chat.routes.js"),
    "utf8"
  );

  // Todas las consultas filtran por dueño: el id ajeno no revela que exista.
  assert.match(source, /_id: req\.params\.id,\s*\n\s*user: req\.user\.id/);
  // Con hilo, el historial sale de la base y no del cliente.
  assert.match(source, /const effectiveHistory = conversation/);
  // Un fallo del proveedor no borra el mensaje del usuario.
  assert.match(source, /estado: "error"/);
});

test("030: borrar la cuenta borra también sus conversaciones", () => {
  const source = fs.readFileSync(
    require.resolve("../src/modules/users/users.routes.js"),
    "utf8"
  );
  assert.match(source, /ChatConversation\.deleteMany\(\{ user: userId \}\)/);
});

/* ============================================================
   2.4 — libro de consumo y administración de catálogos
   ============================================================ */

test("031: el libro de consumo mide por capacidad y en su propia unidad", () => {
  const AiUsage = require("../src/modules/ai-core/AiUsage");
  const { UNITS_BY_CAPABILITY, monthStart } = require("../src/modules/ai-core/aiUsage.service");

  assert.deepEqual(AiUsage.CAPACITIES, ["chat", "image", "video", "script", "voice"]);
  assert.equal(AiUsage.schema.path("capability").options.enum.join(","), AiUsage.CAPACITIES.join(","));

  // Cada capacidad declara su unidad: sumar imágenes con caracteres no
  // significa nada, así que no hay un «total» único.
  for (const capability of AiUsage.CAPACITIES) {
    assert.ok(UNITS_BY_CAPABILITY[capability], `${capability} sin unidad declarada`);
  }
  assert.equal(UNITS_BY_CAPABILITY.voice, "caracteres");

  // El libro mide coste, no contenido: no guarda prompts ni resultados.
  const campos = Object.keys(AiUsage.schema.paths);
  for (const prohibido of ["prompt", "result", "texto", "content", "message"]) {
    assert.equal(campos.includes(prohibido), false, `el libro no debe guardar ${prohibido}`);
  }

  // El periodo es el mes en curso, no «los últimos 30 días»: el resumen se
  // reinicia el día 1.
  const inicio = monthStart(new Date("2026-11-04T18:00:00.000Z"));
  assert.equal(inicio.toISOString(), "2026-11-01T00:00:00.000Z");
});

test("031: las cinco rutas facturables anotan consumo y hay resumen del mes", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const fuente = (relativa) => fs.readFileSync(path.join(__dirname, "..", relativa), "utf8");

  const emisores = {
    "src/modules/ai-core/routes/chat.routes.js": "chat",
    "src/modules/image-ai/image.routes.js": "image",
    "src/modules/video-ai/video.routes.js": "video",
    "src/modules/script-ai/script.routes.js": "script",
    "src/modules/voices/voices.routes.js": "voice"
  };

  for (const [archivo, capability] of Object.entries(emisores)) {
    const codigo = fuente(archivo);
    assert.match(codigo, /recordUsage/, `${archivo} no anota consumo`);
    assert.match(
      codigo,
      new RegExp(`capability: "${capability}"`),
      `${archivo} no anota la capacidad ${capability}`
    );
    assert.match(codigo, /estado: "error"/, `${archivo} no registra los fallos`);
  }

  // La ruta de resumen existe, exige sesión y devuelve el desglose.
  const chat = fuente("src/modules/ai-core/routes/chat.routes.js");
  assert.match(chat, /router\.get\("\/usage", auth, requireUser/);
  assert.match(chat, /monthlyUsage\(req\.user\.id\)/);

  // Se borra con la cuenta, como el resto de datos del usuario.
  const usuarios = fuente("src/modules/users/users.routes.js");
  assert.match(usuarios, /AiUsage\.deleteMany\(\{ user: userId \}\)/);

  // Y está declarado en el registro de colecciones.
  const registro = fuente("src/db/registry.js");
  assert.match(registro, /ai-core\/AiUsage/);
});

test("031: publicar en los catálogos tiene pantalla de administración", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const raiz = path.join(__dirname, "..", "..");

  // El servidor ya exigía administración; se comprueba que sigue siendo así.
  const musica = fs.readFileSync(path.join(raiz, "server/src/modules/music/music.routes.js"), "utf8");
  const voces = fs.readFileSync(path.join(raiz, "server/src/modules/voices/voices.routes.js"), "utf8");
  assert.match(musica, /router\.post\("\/", auth, requireUser, requireAdmin/);
  assert.match(voces, /router\.post\("\/", auth, requireUser, requireAdmin/);

  // Y ahora hay cliente y pantalla que las llaman.
  const servicioMusica = fs.readFileSync(path.join(raiz, "client/src/services/musicService.js"), "utf8");
  const servicioVoces = fs.readFileSync(path.join(raiz, "client/src/services/voiceService.js"), "utf8");
  assert.match(servicioMusica, /export async function publicarPista/);
  assert.match(servicioVoces, /export async function registrarVoz/);

  const pantalla = fs.readFileSync(path.join(raiz, "client/src/features/admin/CatalogAdmin.jsx"), "utf8");
  assert.match(pantalla, /publicarPista/);
  assert.match(pantalla, /registrarVoz/);

  const app = fs.readFileSync(path.join(raiz, "client/src/App.jsx"), "utf8");
  assert.match(app, /path="\/admin\/catalogos"/);
  assert.match(app, /AdminRoute/);
});

/* ============================================================
   2.4 (segunda parte) — editar y retirar del catálogo
   ============================================================ */

test("032: música y voces se pueden corregir y retirar, no solo crear", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const raiz = path.join(__dirname, "..", "..");
  const musica = fs.readFileSync(path.join(raiz, "server/src/modules/music/music.routes.js"), "utf8");
  const voces = fs.readFileSync(path.join(raiz, "server/src/modules/voices/voices.routes.js"), "utf8");

  // Un catálogo sin corrección obliga a tocar la base a mano cuando un título
  // sale mal escrito.
  assert.match(musica, /router\.patch\("\/:id", auth, requireUser, requireAdmin/);
  assert.match(musica, /router\.delete\("\/:id", auth, requireUser, requireAdmin/);
  assert.match(voces, /router\.patch\("\/:id", auth, requireUser/);
  assert.match(voces, /router\.delete\("\/:id", auth, requireUser/);

  // Borrar la fila no puede borrar un archivo que otra publicación usa.
  assert.match(musica, /purgeUnreferencedMedia/);
  assert.match(voces, /purgeUnreferencedMedia/);
  assert.match(musica, /archivoBorrado/);
  assert.match(voces, /archivoBorrado/);
});

test("033: una voz propia la edita su dueño; la del catálogo, la administración", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const raiz = path.join(__dirname, "..", "..");
  const voces = fs.readFileSync(path.join(raiz, "server/src/modules/voices/voices.routes.js"), "utf8");

  // La regla vive en una sola función, usada por PATCH y DELETE.
  assert.match(voces, /function puedeEditarVoz\(voz, usuario\)/);
  assert.match(voces, /if \(usuario\?\.role === "admin"\) return true;/);
  assert.match(voces, /const propia = voz\.tipo !== "catalogo";/);
  assert.match(voces, /String\(voz\.registradaPor\) === String\(usuario\?\.id \|\| ""\)/);
  assert.equal((voces.match(/puedeEditarVoz\(voz, req\.user\)/g) || []).length, 2, "PATCH y DELETE comparten la regla");

  // Una voz ajena no se confirma: 404, nunca 403.
  assert.match(voces, /if \(!puedeEditarVoz\(voz, req\.user\)\) \{\s*\n\s*return res\.status\(404\)\.json\(\{ error: "Voz no encontrada" \}\);/);

  // `lista` y `modelo` son decisiones del estudio, no de quien grabó.
  assert.match(voces, /const esAdmin = req\.user\?\.role === "admin";/);
  assert.match(voces, /if \(esAdmin && req\.body\?\.lista !== undefined\)/);
  assert.match(voces, /if \(esAdmin && voz\.tipo === "catalogo" && req\.body\?\.modelo !== undefined\)/);
});

test("034: editar y retirar tienen pantalla y servicio, no solo ruta", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const raiz = path.join(__dirname, "..", "..");

  const servicioMusica = fs.readFileSync(path.join(raiz, "client/src/services/musicService.js"), "utf8");
  const servicioVoces = fs.readFileSync(path.join(raiz, "client/src/services/voiceService.js"), "utf8");
  assert.match(servicioMusica, /export async function actualizarPista/);
  assert.match(servicioMusica, /export async function eliminarPista/);
  assert.match(servicioVoces, /export async function actualizarVoz/);
  assert.match(servicioVoces, /export async function eliminarVoz/);

  const pantalla = fs.readFileSync(path.join(raiz, "client/src/features/admin/CatalogAdmin.jsx"), "utf8");
  assert.match(pantalla, /actualizarPista/);
  assert.match(pantalla, /eliminarPista/);
  assert.match(pantalla, /actualizarVoz/);
  assert.match(pantalla, /eliminarVoz/);
  // Retirar pide confirmación: no se deshace desde la pantalla.
  assert.match(pantalla, /window\.confirm\(/);
  // El mensaje distingue archivo borrado de archivo conservado.
  assert.match(pantalla, /resultado\?\.archivoBorrado/);
});

/* ============================================================
   2.4 (tercera parte) — la cuota mide Y corta
   ============================================================ */

const { quotaFor, quotaReached, quotaConfig, monthlyUsage } = require("../src/modules/ai-core/aiUsage.service");
const cuotaIA = require("../src/middleware/cuotaIA");
const AiUsage = require("../src/modules/ai-core/AiUsage");

test("035: sin variable, la capacidad no tiene límite; con valor, corta donde dice", () => {
  const env = {};
  assert.equal(quotaFor("image", env), null, "vacío = sin límite, no límite 0");

  // La función numérica no convierte una configuración inválida en cuota.
  // El guard distingue ese estado y detiene la generación.
  assert.equal(quotaFor("image", { AI_QUOTA_IMAGE: "muchas" }), null);
  assert.equal(quotaFor("image", { AI_QUOTA_IMAGE: "-5" }), null);
  assert.equal(quotaFor("image", { AI_QUOTA_IMAGE: "0" }), null);

  assert.equal(quotaFor("image", { AI_QUOTA_IMAGE: "100" }), 100);
  assert.equal(quotaFor("image", { AI_QUOTA_IMAGE: "12.9" }), null);
  assert.equal(quotaConfig("image", { AI_QUOTA_IMAGE: "12.9" }).estado, "invalida");
  assert.equal(quotaConfig("image", { AI_QUOTA_IMAGE: " " }).estado, "sin_configurar");

  assert.deepEqual(
    quotaReached("image", 99, { AI_QUOTA_IMAGE: "100" }),
    { limite: 100, consumido: 99, restante: 1, agotada: false }
  );
  assert.equal(quotaReached("image", 100, { AI_QUOTA_IMAGE: "100" }).agotada, true);
  assert.equal(quotaReached("image", 130, { AI_QUOTA_IMAGE: "100" }).restante, 0, "nunca negativo");
  assert.equal(quotaReached("image", 999).agotada, false, "sin cuota jamás se agota");
});

test("036: al agotarse la cuota la ruta responde 402 antes de llamar al proveedor", async () => {
  const montar = async (env, consumo) => {
    const previo = { ...process.env };
    for (const clave of Object.keys(process.env)) {
      if (clave.startsWith("AI_QUOTA_")) delete process.env[clave];
    }
    Object.assign(process.env, env);

    const original = AiUsage.aggregate;
    AiUsage.aggregate = async () => {
      if (!consumo) return [];
      return Object.entries(consumo).map(([capability, units]) => ({
        _id: capability, units, operaciones: 1, errores: 0
      }));
    };

    const respuesta = {
      codigo: null, body: null,
      status(c) { this.codigo = c; return this; },
      json(p) { this.body = p; return this; }
    };
    let paso = false;
    try {
      await cuotaIA("image")({ user: { id: new mongoose.Types.ObjectId().toString() } }, respuesta, () => { paso = true; });
    } finally {
      AiUsage.aggregate = original;
      for (const clave of Object.keys(process.env)) {
        if (clave.startsWith("AI_QUOTA_")) delete process.env[clave];
      }
      Object.assign(process.env, previo);
    }
    return { paso, respuesta };
  };

  // Sin cuota declarada no se consulta nada y el trabajo pasa.
  const sinCuota = await montar({}, { image: 999 });
  assert.equal(sinCuota.paso, true);

  const conMargen = await montar({ AI_QUOTA_IMAGE: "10" }, { image: 9 });
  assert.equal(conMargen.paso, true);

  const agotada = await montar({ AI_QUOTA_IMAGE: "10" }, { image: 10 });
  assert.equal(agotada.paso, false, "no debe llegar al handler");
  assert.equal(agotada.respuesta.codigo, 402, "402 y no 429: no es «espera», es «este mes no queda»");
  assert.equal(agotada.respuesta.body.code, "CUOTA_AGOTADA");
  assert.equal(agotada.respuesta.body.capability, "image");
  assert.equal(agotada.respuesta.body.cuota, 10);
  assert.equal(agotada.respuesta.body.unidad, "imágenes");
});

test("la configuración inválida bloquea generación y no se interpreta como ilimitada", async () => {
  const previo = process.env.AI_QUOTA_IMAGE;
  const original = AiUsage.aggregate;
  const errorOriginal = console.error;
  console.error = () => {};
  AiUsage.aggregate = async () => { throw new Error("no debe consultar la base"); };
  try {
    for (const valor of ["muchas", "0", "-5", "0.5", "12.9", "1e3", "9007199254740992"]) {
      process.env.AI_QUOTA_IMAGE = valor;
      const respuesta = { codigo: 0, cuerpo: null, status(c) { this.codigo = c; return this; }, json(v) { this.cuerpo = v; return this; } };
      let paso = false;
      await cuotaIA("image")({ user: { id: new mongoose.Types.ObjectId().toString() } }, respuesta, () => { paso = true; });
      assert.equal(paso, false, valor);
      assert.equal(respuesta.codigo, 503, valor);
      assert.equal(respuesta.cuerpo.code, "CUOTA_CONFIG_INVALIDA", valor);
    }
  } finally {
    if (previo === undefined) delete process.env.AI_QUOTA_IMAGE;
    else process.env.AI_QUOTA_IMAGE = previo;
    AiUsage.aggregate = original;
    console.error = errorOriginal;
  }
});

test("el resumen informa cuota inválida sin presentarla como cuota normal", async () => {
  const previo = process.env.AI_QUOTA_IMAGE;
  const original = AiUsage.aggregate;
  process.env.AI_QUOTA_IMAGE = "0";
  AiUsage.aggregate = async () => [];
  try {
    const resumen = await monthlyUsage(new mongoose.Types.ObjectId().toString());
    const imagen = resumen.find((item) => item.capability === "image");
    assert.equal(imagen.cuota, null);
    assert.equal(imagen.cuotaConfigInvalida, true);
  } finally {
    if (previo === undefined) delete process.env.AI_QUOTA_IMAGE;
    else process.env.AI_QUOTA_IMAGE = previo;
    AiUsage.aggregate = original;
  }
});

test("037: con cuota configurada, si la base falla no se llama al proveedor", async () => {
  const original = AiUsage.aggregate;
  AiUsage.aggregate = async () => { throw new Error("mongo caído"); };
  process.env.AI_QUOTA_IMAGE = "10";

  const respuesta = {
    codigo: null,
    status(c) { this.codigo = c; return this; },
    json(p) { return p; }
  };
  let paso = false;
  const errorOriginal = console.error;
  console.error = () => {};
  try {
    await cuotaIA("image")({ user: { id: new mongoose.Types.ObjectId().toString() } }, respuesta, () => { paso = true; });
  } finally {
    console.error = errorOriginal;
    AiUsage.aggregate = original;
    delete process.env.AI_QUOTA_IMAGE;
  }

  assert.equal(paso, false, "sin lectura de cuota no se permite generar");
  assert.equal(respuesta.codigo, 503);
});

test("038: la cuota se monta en las cinco rutas que gastan dinero", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const raiz = path.join(__dirname, "..", "..");
  const fuente = (rel) => fs.readFileSync(path.join(raiz, rel), "utf8");

  const esperado = {
    // 2 rutas: el chat normal y el reintento del último mensaje fallido
    // (bloque 2.1). Las dos gastan dinero, así que las dos pasan por cuota.
    "server/src/modules/ai-core/routes/chat.routes.js": ["chat", 2],
    "server/src/modules/image-ai/image.routes.js": ["image", 2],
    "server/src/modules/video-ai/video.routes.js": ["video", 1],
    "server/src/modules/script-ai/script.routes.js": ["script", 1],
    "server/src/modules/voices/voices.routes.js": ["voice", 1]
  };

  for (const [archivo, [capacidad, veces]] of Object.entries(esperado)) {
    const codigo = fuente(archivo);
    const llamadas = (codigo.match(new RegExp(`cuotaIA\\("${capacidad}"\\)`, "g")) || []).length;
    assert.equal(llamadas, veces, `${archivo} debe montar cuotaIA("${capacidad}") en ${veces} ruta(s)`);
    // La cuota va después de identificar al usuario y del limitador por
    // minuto: sin `req.user` no hay a quién imputar.
    const indiceAuth = codigo.indexOf(`cuotaIA("${capacidad}")`);
    assert.ok(codigo.indexOf("requireUser") < indiceAuth, `${archivo}: la cuota debe ir después de requireUser`);
    assert.ok(
      codigo.indexOf(`aiLimiterFor("${capacidad}")`) < indiceAuth,
      `${archivo}: el limitador por minuto va antes que la cuota`
    );
  }
});

/* ============================================================
   2.1 — búsqueda en el hilo y adjuntos
   ============================================================ */

test("039: buscar en el hilo escapa la consulta y exige dos caracteres", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const raiz = path.join(__dirname, "..", "..");
  const chat = fs.readFileSync(path.join(raiz, "server/src/modules/ai-core/routes/chat.routes.js"), "utf8");

  assert.match(chat, /router\.get\("\/chat\/conversations\/:id\/search"/);
  // Sin escape, un `.*` del usuario se convierte en una consulta catastrófica.
  assert.match(chat, /function escaparRegex\(texto\)/);
  assert.match(chat, /new RegExp\(escaparRegex\(consulta\.slice\(0, 80\)\), "i"\)/);
  assert.match(chat, /const BUSQUEDA_MINIMA = 2;/);
  assert.match(chat, /code: "BUSQUEDA_CORTA"/);
  // La conversación se filtra por dueño: buscar no puede leer hilos ajenos.
  assert.match(chat, /_id: req\.params\.id,\s*\n\s*user: req\.user\.id/);
});

test("040: el escape de la consulta trata el texto como literal", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const raiz = path.join(__dirname, "..", "..");
  const chat = fs.readFileSync(path.join(raiz, "server/src/modules/ai-core/routes/chat.routes.js"), "utf8");
  const cuerpo = chat.match(/function escaparRegex[\s\S]*?\n}/)[0];
  // Se evalúa solo esta función pura, sin levantar el router.
  const escaparRegex = new Function(`${cuerpo}; return escaparRegex;`)();

  const patron = new RegExp(escaparRegex("a.*b"), "i");
  assert.equal(patron.test("a.*b"), true, "el punto y el asterisco son texto, no comodines");
  assert.equal(patron.test("axxb"), false);

  const parentesis = new RegExp(escaparRegex("(a+)+"), "i");
  assert.equal(parentesis.test("(a+)+"), true);
  assert.equal(parentesis.test("aaaa"), false);
});

test("041: los adjuntos del chat viven en el almacén propio y en su propia carpeta", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const raiz = path.join(__dirname, "..", "..");
  const chat = fs.readFileSync(path.join(raiz, "server/src/modules/ai-core/routes/chat.routes.js"), "utf8");
  const modelo = fs.readFileSync(path.join(raiz, "server/src/modules/ai-core/ChatConversation.js"), "utf8");
  const subida = fs.readFileSync(path.join(raiz, "server/src/middleware/upload.js"), "utf8");
  const nombrado = fs.readFileSync(path.join(raiz, "server/src/config/uploadNaming.js"), "utf8");

  // Una URL externa convertiría el chat en proxy para que el proveedor cargue
  // lo que el cliente quiera.
  assert.match(chat, /url\.startsWith\("\/uploads\/chat\/"\)/);
  assert.match(chat, /router\.post\(\s*\n?\s*"\/chat\/attachments"/);
  assert.match(chat, /handleChatUpload\("adjunto"\)/);

  assert.match(modelo, /const MAX_ADJUNTOS = 3;/);
  assert.match(modelo, /adjuntos: \{\s*\n\s*type: \[adjuntoSchema\]/);

  // Imágenes con firma binaria; texto con decodificación UTF-8 real.
  assert.match(subida, /function handleChatUpload/);
  assert.match(subida, /new TextDecoder\("utf-8", \{ fatal: true \}\)/);
  // El texto no se guarda como binario genérico.
  assert.match(nombrado, /"text\/plain": "txt"/);
  assert.match(nombrado, /"chat"\);|, "chat"\]/);
});

test("042: un mensaje puede ser solo adjunto y el hilo devuelve sus adjuntos al recargar", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const raiz = path.join(__dirname, "..", "..");
  const chat = fs.readFileSync(path.join(raiz, "server/src/modules/ai-core/routes/chat.routes.js"), "utf8");

  // Al recargar el hilo, los adjuntos deben volver: sin esto desaparecían de
  // la pantalla aunque siguieran guardados.
  assert.match(chat, /adjuntos: \(Array\.isArray\(message\.adjuntos\) \? message\.adjuntos : \[\]\)\.map/);
  // La vista previa de la bandeja no queda vacía si el mensaje solo llevaba archivo.
  assert.match(chat, /📎/);
  // Las imágenes no se transcriben: se anuncian por nombre en vez de fingir
  // que el modelo las vio.
  assert.match(chat, /\[Adjunto de imagen: /);
  // El texto sí se incluye, recortado.
  assert.match(chat, /const MAX_TEXTO_ADJUNTO = 4000;/);
  // Lo descartado se dice: el usuario creyó mandarlo.
  assert.match(chat, /adjuntosDescartados/);
});

const test = require("node:test");
const assert = require("node:assert/strict");
const { videoControlsConfig, validateVideoControls } = require("../src/modules/video-ai/video.controls");
const VideoGeneration = require("../src/modules/video-ai/VideoGeneration");
const AiUsage = require("../src/modules/ai-core/AiUsage");
const router = require("../src/modules/video-ai/video.routes");

// CONTRATO DELICADO: no habilitar controles sin contrato de proveedor ni
// enviar valores no permitidos a una llamada que genera gasto.
test("K-01…K-04: opciones explícitas y rechazo de controles no configurados", () => {
  const empty = videoControlsConfig({});
  assert.deepEqual(empty.durations, []);
  for (const input of [{ duration: 4 }, { aspectRatio: "1:1" }, { seed: 0 }, { model: "m" }]) {
    assert.ok(validateVideoControls(input, empty).error);
  }
  const config = videoControlsConfig({ VIDEO_ALLOWED_DURATIONS: "4,8,12,10", VIDEO_ALLOWED_ASPECT_RATIOS: "9:16,1:1,16:9,3:2", VIDEO_SEED_ENABLED: "true", VIDEO_ALLOWED_MODELS: "modelo-a,modelo-b" });
  assert.deepEqual(config.durations, [4, 8, 12]);
  assert.deepEqual(config.aspectRatios, ["9:16", "1:1", "16:9"]);
  assert.deepEqual(validateVideoControls({ duration: 8, aspectRatio: "9:16", seed: 0, model: "modelo-a" }, config).controls, { duration: 8, aspectRatio: "9:16", seed: 0, model: "modelo-a" });
  for (const input of [{ duration: 10 }, { duration: "8" }, { aspectRatio: "3:2" }, { seed: -1 }, { seed: 2147483648 }, { seed: 0.5 }, { model: "otro" }]) {
    assert.ok(validateVideoControls(input, config).error);
  }
});

test("K-01…K-04: ruta guarda receta y la transmite al proveedor sin perder semilla cero", async () => {
  const envKeys = ["VIDEO_API_KEY", "VIDEO_API_URL", "VIDEO_MODEL", "VIDEO_ALLOWED_DURATIONS", "VIDEO_ALLOWED_ASPECT_RATIOS", "VIDEO_SEED_ENABLED", "VIDEO_ALLOWED_MODELS"];
  const previous = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
  Object.assign(process.env, { VIDEO_API_KEY: "test-key", VIDEO_API_URL: "https://provider.example/jobs", VIDEO_MODEL: "base", VIDEO_ALLOWED_DURATIONS: "4,8,12", VIDEO_ALLOWED_ASPECT_RATIOS: "9:16,1:1,16:9", VIDEO_SEED_ENABLED: "true", VIDEO_ALLOWED_MODELS: "modelo-a,modelo-b" });
  const originalCreate = VideoGeneration.create;
  const originalUsage = AiUsage.create;
  const originalFetch = global.fetch;
  let saved;
  let sent;
  let calls = 0;
  VideoGeneration.create = async (doc) => { saved = doc; return { ...doc, _id: "generation-id", async save() {} }; };
  AiUsage.create = async () => ({});
  global.fetch = async (_url, options) => { calls++; sent = JSON.parse(options.body); return { ok: true, json: async () => ({ id: "provider-job", status: "processing" }) }; };
  const handler = router.stack.find((layer) => layer.route?.path === "/generate").route.stack.at(-1).handle;
  const res = () => ({ code: 200, body: null, status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } });
  try {
    const bad = res();
    await handler({ user: { id: "user" }, body: { prompt: "test", duration: 6 } }, bad);
    assert.equal(bad.code, 400);
    assert.equal(calls, 0);
    assert.equal(saved, undefined);
    const good = res();
    await handler({ user: { id: "user" }, body: { prompt: "test", duration: 8, aspectRatio: "16:9", seed: 0, model: "modelo-b" } }, good);
    assert.equal(good.code, 202);
    assert.deepEqual(sent, { prompt: "test", model: "modelo-b", duration: 8, aspectRatio: "16:9", seed: 0 });
    assert.equal(saved.duration, 8);
    assert.equal(saved.aspectRatio, "16:9");
    assert.equal(saved.seed, 0);
    assert.equal(saved.model, "modelo-b");
    assert.equal(good.body.generation.seed, 0);
  } finally {
    VideoGeneration.create = originalCreate;
    AiUsage.create = originalUsage;
    global.fetch = originalFetch;
    for (const key of envKeys) {
      if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key];
    }
  }
});

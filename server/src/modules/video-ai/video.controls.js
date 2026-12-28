/**
 * CONTRATO DELICADO K-01…K-04: no declarar compatibilidad por inferencia.
 * Cada lista es una habilitación explícita del operador para un proveedor cuyo
 * contrato JSON acepta exactamente duration, aspectRatio, seed y model.
 * Sin configuración se conserva la petición histórica sin controles nuevos.
 */
const ALLOWED_DURATIONS = [4, 8, 12];
const ALLOWED_RATIOS = ["9:16", "1:1", "16:9"];
const MAX_SEED = 2147483647;

function list(raw) {
  return [...new Set(String(raw || "").split(",").map((value) => value.trim()).filter(Boolean))];
}

function videoControlsConfig(env = process.env) {
  const durations = list(env.VIDEO_ALLOWED_DURATIONS).filter((value) => ALLOWED_DURATIONS.includes(Number(value)) && /^\d+$/.test(value)).map(Number);
  const aspectRatios = list(env.VIDEO_ALLOWED_ASPECT_RATIOS).filter((value) => ALLOWED_RATIOS.includes(value));
  const models = list(env.VIDEO_ALLOWED_MODELS).filter((value) => value.length <= 100 && /^[a-zA-Z0-9._:/-]+$/.test(value)).slice(0, 20);
  return { durations, aspectRatios, seed: env.VIDEO_SEED_ENABLED === "true", models, maxSeed: MAX_SEED };
}

function validateVideoControls(body = {}, config = videoControlsConfig()) {
  const result = {};
  const has = (name) => body[name] !== undefined && body[name] !== null && body[name] !== "";
  if (has("duration")) {
    if (typeof body.duration !== "number" || !Number.isInteger(body.duration) || !config.durations.includes(body.duration)) return { error: "Duración de video no admitida." };
    result.duration = body.duration;
  }
  if (has("aspectRatio")) {
    if (typeof body.aspectRatio !== "string" || !config.aspectRatios.includes(body.aspectRatio)) return { error: "Encuadre de video no admitido." };
    result.aspectRatio = body.aspectRatio;
  }
  if (has("seed")) {
    if (!config.seed || typeof body.seed !== "number" || !Number.isSafeInteger(body.seed) || body.seed < 0 || body.seed > MAX_SEED) return { error: "Semilla de video no admitida." };
    result.seed = body.seed;
  }
  if (has("model")) {
    if (typeof body.model !== "string" || !config.models.includes(body.model)) return { error: "Modelo de video no admitido." };
    result.model = body.model;
  }
  return { controls: result };
}

module.exports = { videoControlsConfig, validateVideoControls, MAX_SEED };

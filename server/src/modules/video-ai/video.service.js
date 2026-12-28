const { getAIProviderConfig } = require("../../config/aiProviders");

const MAX_PROMPT_LENGTH = 4000;
const MAX_NEGATIVE_PROMPT_LENGTH = 2000;
const MAX_STYLE_LENGTH = 80;

function normalizeControls({ prompt, negativePrompt = "", style = "" }) {
  if (typeof prompt !== "string" || !prompt.trim()) {
    throw new Error("INVALID_VIDEO_PROMPT");
  }

  const normalizedPrompt = prompt.trim();
  const normalizedNegativePrompt = typeof negativePrompt === "string" ? negativePrompt.trim() : "";
  const normalizedStyle = typeof style === "string" ? style.trim() : "";

  if (normalizedPrompt.length > MAX_PROMPT_LENGTH) throw new Error("PROMPT_TOO_LONG");
  if (normalizedNegativePrompt.length > MAX_NEGATIVE_PROMPT_LENGTH) throw new Error("NEGATIVE_PROMPT_TOO_LONG");
  if (normalizedStyle.length > MAX_STYLE_LENGTH) throw new Error("STYLE_TOO_LONG");

  return {
    prompt: normalizedPrompt,
    negativePrompt: normalizedNegativePrompt,
    style: normalizedStyle
  };
}

function statusFromProvider(value) {
  const status = String(value || "").toLowerCase();
  if (["completed", "complete", "succeeded", "success", "done"].includes(status)) return "completed";
  if (["failed", "error", "cancelled", "canceled"].includes(status)) return "failed";
  if (["processing", "running", "in_progress"].includes(status)) return "processing";
  return "queued";
}

function readProviderResult(data) {
  const output = data?.output || data?.result || data?.data || {};
  const videoUrl = data?.videoUrl || data?.video_url || data?.url || output.videoUrl || output.video_url || output.url || "";
  const providerJobId = String(data?.id || data?.jobId || data?.job_id || output.id || output.jobId || output.job_id || "");
  const status = statusFromProvider(data?.status || data?.state || output.status || output.state);
  const progress = Number(data?.progress ?? output.progress);

  return {
    providerJobId,
    videoUrl: typeof videoUrl === "string" ? videoUrl : "",
    status,
    progress: Number.isFinite(progress) ? Math.max(0, Math.min(100, progress)) : status === "completed" ? 100 : 0
  };
}

function providerRequestBody({ prompt, negativePrompt, style, model, duration, aspectRatio, seed }) {
  return {
    model,
    prompt,
    ...(negativePrompt ? { negativePrompt } : {}),
    ...(style ? { style } : {}),
    ...(duration !== undefined ? { duration } : {}),
    ...(aspectRatio !== undefined ? { aspectRatio } : {}),
    ...(seed !== undefined ? { seed } : {})
  };
}

async function requestProvider(url, { method = "POST", apiKey, body } = {}) {
  let response;
  try {
    response = await fetch(url, {
      signal: AbortSignal.timeout(30000),
      method,
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`
      },
      body: method === "GET" ? undefined : JSON.stringify(body)
    });
  } catch (error) {
    const name = error?.name || "";
    if (name === "AbortError" || name === "TimeoutError" || error?.code === "ETIMEDOUT") {
      throw new Error("VIDEO_PROVIDER_TIMEOUT");
    }
    throw new Error("VIDEO_PROVIDER_NETWORK_ERROR");
  }

  let data = null;
  try {
    data = await response.json();
  } catch {
    if (!response.ok) {
      const code = mapVideoHttpStatus(response.status);
      throw new Error(code);
    }
  }

  if (!response.ok) {
    const code = mapVideoHttpStatus(response.status);
    throw new Error(code);
  }

  return data || {};
}

function mapVideoHttpStatus(status) {
  if (status === 401 || status === 403) return "VIDEO_PROVIDER_AUTH_FAILED";
  if (status === 402) return "VIDEO_PROVIDER_INSUFFICIENT_CREDITS";
  if (status === 429) return "VIDEO_PROVIDER_RATE_LIMITED";
  if (status === 400 || status === 404) return "VIDEO_PROVIDER_BAD_REQUEST";
  if (status >= 500) return "VIDEO_PROVIDER_SERVER_ERROR";
  return "VIDEO_PROVIDER_ERROR";
}

/** Creates a provider job without pretending that an asynchronous provider is complete. */
async function createVideoJob({ prompt, negativePrompt = "", style = "", duration, aspectRatio, seed, model }) {
  const controls = normalizeControls({ prompt, negativePrompt, style });
  const provider = getAIProviderConfig("video");

  if (!provider.configured) {
    // No se crea una tarea ficticia: una generación sin proveedor real
    // quedaría eternamente en cola y engañaría a la interfaz.
    throw new Error("VIDEO_PROVIDER_UNAVAILABLE");
  }

  try {
    const data = await requestProvider(provider.endpoint, {
      apiKey: provider.apiKey,
      body: providerRequestBody({ ...controls, model: model || provider.model, duration, aspectRatio, seed })
    });
    const result = readProviderResult(data);

    if (!result.providerJobId && !result.videoUrl) {
      throw new Error("VIDEO_JOB_ID_NOT_FOUND");
    }

    return {
      ...controls,
      ...result,
      status: result.videoUrl ? "completed" : result.status,
      development: false,
      message: result.videoUrl ? null : "La generación de video está en proceso."
    };
  } catch (error) {
    console.error("VIDEO_PROVIDER_NETWORK_ERROR:", error?.message || error);
    const known = error?.message || "";
    if (known === "VIDEO_JOB_ID_NOT_FOUND") throw error;
    // Propaga códigos específicos del proveedor (auth, credits, timeout…)
    if (known.startsWith("VIDEO_PROVIDER_")) throw error;
    throw new Error("VIDEO_PROVIDER_UNAVAILABLE");
  }
}

/** Polls the provider only when the provider supplied a real job id. */
async function pollVideoJob({ providerJobId }) {
  if (!providerJobId) return null;

  const provider = getAIProviderConfig("video");
  if (!provider.configured) return null;

  const statusUrl = `${provider.endpoint.replace(/\/$/, "")}/${encodeURIComponent(providerJobId)}`;

  try {
    const data = await requestProvider(statusUrl, {
      method: "GET",
      apiKey: provider.apiKey
    });
    return readProviderResult(data);
  } catch (error) {
    console.error("VIDEO_PROVIDER_STATUS_ERROR:", error?.message || error);
    throw new Error("VIDEO_PROVIDER_UNAVAILABLE");
  }
}

module.exports = {
  createVideoJob,
  pollVideoJob,
  normalizeControls,
  readProviderResult
};

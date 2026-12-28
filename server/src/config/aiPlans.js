/**
 * Planes de IA de Kronos — tabla única de cuotas por plan.
 *
 * POR QUÉ EXISTE
 *
 * Hasta ahora la cuota mensual (`AI_QUOTA_<CAPACIDAD>`) era una sola cifra
 * para todas las cuentas: no había forma de decir «este usuario puede más
 * que aquel» sin tocar código. Este módulo es el Paso 3 de las
 * suscripciones: define los planes (`free`, `pro`, `creator`) y la cuota
 * mensual de cada capacidad en su propia unidad (mensajes, imágenes,
 * videos, guiones, caracteres de voz), igual que el libro `AiUsage`.
 *
 * Decisiones deliberadas:
 *
 * - `free` lleva `null` en todas las capacidades: sin límite en código.
 *   Limitar el plan gratis es un acto del despliegue (se hace con
 *   `AI_QUOTA_<CAPACIDAD>` o `AI_QUOTA_FREE_<CAPACIDAD>`), no una cifra
 *   inventada aquí. Así este paso no cambia el comportamiento actual de
 *   ninguna cuenta existente: todas nacen en `free`.
 * - `pro` y `creator` sí traen topes finitos desde el código: son los
 *   planes de pago y un plan de pago sin techo es una pérdida segura.
 *   Las cifras son el punto de partida anti-pérdida; el dueño las ajusta
 *   por entorno (`AI_QUOTA_PRO_<CAPACIDAD>`, `AI_QUOTA_CREATOR_<CAPACIDAD>`)
 *   sin tocar código, tras medir el coste real de cada proveedor.
 * - `video` es la capacidad más cara: en `pro` queda bajo a propósito.
 * - Un plan desconocido se normaliza a `free`: ante la duda, el plan más
 *   restrictivo en dinero (sin topes inventados) y nunca un error que
 *   tumbe la petición.
 *
 * La pasarela de pago NO vive aquí: este módulo solo dice cuánto puede
 * usar cada plan. Quién es `pro` lo decide el webhook de pago (Paso 11),
 * nunca el cliente.
 */

const DEFAULT_PLAN = "free";

const PLAN_IDS = Object.freeze(["free", "pro", "creator"]);

const PLAN_STATUSES = Object.freeze(["active", "past_due", "canceled"]);

const PLAN_LABELS = Object.freeze({
  free: "Gratis",
  pro: "Pro",
  creator: "Creator"
});

/**
 * Cuota mensual por plan y capacidad, en la unidad propia de cada una
 * (ver `UNITS_BY_CAPABILITY` en `aiUsage.service.js`). `null` = sin límite
 * declarado en código; el despliegue puede acotarlo por entorno.
 */
const PLANS = Object.freeze({
  free: Object.freeze({
    chat: null,
    image: null,
    video: null,
    script: null,
    voice: null
  }),
  pro: Object.freeze({
    chat: 1000,
    image: 100,
    video: 10,
    script: 200,
    voice: 50000
  }),
  creator: Object.freeze({
    chat: 3000,
    image: 300,
    video: 30,
    script: 600,
    voice: 150000
  })
});

/** Normaliza cualquier valor a un plan válido; lo desconocido es `free`. */
function normalizePlan(value) {
  const plan = String(value || "")
    .trim()
    .toLowerCase();
  return PLAN_IDS.includes(plan) ? plan : DEFAULT_PLAN;
}

/** `true` cuando el plan es de pago (`pro`/`creator`). */
function isPaidPlan(value) {
  return normalizePlan(value) !== DEFAULT_PLAN;
}

/**
 * Cuota de tabla de un plan y capacidad: número o `null`.
 * Una capacidad desconocida devuelve `null` (sin límite) en vez de lanzar:
 * este módulo no debe tumbar una generación por una clave mal escrita.
 */
function planQuota(plan, capability) {
  const tabla = PLANS[normalizePlan(plan)];
  const cuota = tabla ? tabla[String(capability || "")] : null;
  return Number.isFinite(cuota) && cuota > 0 ? Math.floor(cuota) : null;
}

module.exports = {
  DEFAULT_PLAN,
  PLAN_IDS,
  PLAN_STATUSES,
  PLAN_LABELS,
  PLANS,
  normalizePlan,
  isPaidPlan,
  planQuota
};

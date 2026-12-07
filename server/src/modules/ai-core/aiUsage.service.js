const mongoose = require("mongoose");
const AiUsage = require("./AiUsage");
const { normalizePlan, planQuota } = require("../../config/aiPlans");

/**
 * Registro y resumen del consumo de IA por usuario.
 *
 * El registro nunca puede tumbar la operación que lo provoca: si la base falla
 * al anotar, la imagen ya generada se devuelve igual y el fallo se registra en
 * el log. Cobrar/medir es importante; perder el trabajo del usuario porque el
 * libro no escribió, no.
 */

/**
 * Cuota mensual por capacidad, en la unidad propia de cada una.
 *
 * `null` significa «sin límite declarado»: es el default porque el producto no
 * ha decidido precios todavía, y un límite inventado cortaría el trabajo de
 * alguien por una cifra que nadie aprobó. Se activa por entorno
 * (`AI_QUOTA_<CAPACIDAD>=<número>`), no por código: cambiar una cuota es un acto
 * del despliegue.
 */
const QUOTA_ENV_PREFIX = "AI_QUOTA_";
const DEFAULT_QUOTA = null;

const UNITS_BY_CAPABILITY = Object.freeze({
  chat: "mensajes",
  image: "imágenes",
  video: "videos",
  script: "guiones",
  voice: "caracteres"
});

/**
 * Anota una operación ya imputada al usuario.
 *
 * `units` se recorta a un número finito no negativo: una respuesta rara del
 * proveedor no debe poder inflar (ni romper) el libro con NaN.
 */
async function recordUsage({ userId, capability, units = 1, estado = "ok", error = "" }) {
  if (!userId || !AiUsage.CAPACITIES.includes(capability)) return null;

  const safeUnits = Number.isFinite(Number(units)) ? Math.max(0, Number(units)) : 1;

  try {
    return await AiUsage.create({
      user: userId,
      capability,
      units: safeUnits,
      estado: estado === "error" ? "error" : "ok",
      error: typeof error === "string" ? error.slice(0, 200) : ""
    });
  } catch (recordError) {
    console.error("AI_USAGE_RECORD_ERROR:", recordError?.message || recordError);
    return null;
  }
}

/** Parsea una cuota de entorno: número finito > 0 o `null` (sin límite). */
function parseQuotaValue(raw) {
  if (raw === undefined || raw === null || String(raw).trim() === "") return DEFAULT_QUOTA;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) return DEFAULT_QUOTA;
  return Math.floor(value);
}

/**
 * Cuota vigente de una capacidad: número o `null` si no hay límite.
 *
 * Un valor no numérico, negativo o vacío deja la capacidad sin límite. Preferir
 * «sin límite» a «límite 0» evita apagar una función entera por una variable mal
 * escrita.
 *
 * Es la cuota global heredada (`AI_QUOTA_<CAPACIDAD>`): se conserva tal cual
 * para no romper despliegues que ya la usan. La cuota por plan vive en
 * `quotaForPlan`.
 */
function quotaFor(capability, env = process.env) {
  return parseQuotaValue(env[`${QUOTA_ENV_PREFIX}${String(capability).toUpperCase()}`]);
}

/**
 * Cuota vigente de una capacidad para un plan concreto (Paso 3).
 *
 * Precedencia, de más específico a más general:
 *   1. `AI_QUOTA_<PLAN>_<CAPACIDAD>` (ej. `AI_QUOTA_PRO_IMAGE`): si está
 *      declarada, manda; si está mal escrita, deja la capacidad sin límite
 *      en vez de apagarla.
 *   2. La tabla del plan (`config/aiPlans.js`): `pro`/`creator` traen topes
 *      finitos anti-pérdida; `free` trae `null`.
 *   3. La cuota global heredada `AI_QUOTA_<CAPACIDAD>`: solo se aplica
 *      cuando la tabla no acota (hoy, el plan `free`), para que un
 *      despliegue que ya limita a todos con esa variable siga limitando
 *      al plan gratis sin tocar código.
 */
function quotaForPlan(plan, capability, env = process.env) {
  const planNormalizado = normalizePlan(plan);
  const clavePlan = `${QUOTA_ENV_PREFIX}${planNormalizado.toUpperCase()}_${String(capability).toUpperCase()}`;
  const crudaPlan = env[clavePlan];
  if (crudaPlan !== undefined && crudaPlan !== null && String(crudaPlan).trim() !== "") {
    return parseQuotaValue(crudaPlan);
  }

  const deTabla = planQuota(planNormalizado, capability);
  if (deTabla !== null) return deTabla;

  return quotaFor(capability, env);
}

/** Si el consumo ya alcanzó la cuota. Sin cuota, nunca está agotada. */
function quotaReached(capability, consumed, env = process.env) {
  const limite = quotaFor(capability, env);
  if (limite === null) return { limite: null, consumido: consumed, restante: null, agotada: false };
  const restante = Math.max(0, limite - consumed);
  return { limite, consumido: consumed, restante, agotada: restante === 0 };
}

/** Igual que `quotaReached`, pero con la cuota del plan del usuario. */
function quotaReachedForPlan(plan, capability, consumed, env = process.env) {
  const limite = quotaForPlan(plan, capability, env);
  if (limite === null) return { limite: null, consumido: consumed, restante: null, agotada: false };
  const restante = Math.max(0, limite - consumed);
  return { limite, consumido: consumed, restante, agotada: restante === 0 };
}

/** Inicio del periodo: el día 1 del mes en curso, en UTC. */
function monthStart(now = new Date()) {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

/**
 * Resumen del mes por capacidad.
 *
 * Devuelve filas con `capability`, `units`, `ok`, `errores` y la unidad legible,
 * más un total por capacidad (no un total global: sumar imágenes con
 * caracteres no significa nada).
 */
async function monthlyUsage(userId, { now = new Date(), plan, env = process.env } = {}) {
  const planNormalizado = normalizePlan(plan);
  const since = monthStart(now);

  const rows = await AiUsage.aggregate([
    {
      $match: {
        user: new mongoose.Types.ObjectId(String(userId)),
        createdAt: { $gte: since }
      }
    },
    {
      $group: {
        _id: "$capability",
        units: { $sum: "$units" },
        operaciones: { $sum: 1 },
        errores: { $sum: { $cond: [{ $eq: ["$estado", "error"] }, 1, 0] } }
      }
    },
    { $sort: { _id: 1 } }
  ]);

  const byCapability = new Map(rows.map((row) => [row._id, row]));

  return AiUsage.CAPACITIES.map((capability) => {
    const row = byCapability.get(capability);
    const consumido = row?.units || 0;
    // La cuota va junto al consumo: la pantalla puede decir «12 de 100» sin
    // pedir otra ruta ni adivinar el límite. Es la cuota del plan del
    // usuario (Paso 3), no una cifra global para todas las cuentas.
    const cuota = quotaReachedForPlan(planNormalizado, capability, consumido, env);
    return {
      capability,
      units: consumido,
      unit: UNITS_BY_CAPABILITY[capability],
      operaciones: row?.operaciones || 0,
      errores: row?.errores || 0,
      cuota: cuota.limite,
      restante: cuota.restante,
      agotada: cuota.agotada
    };
  });
}

module.exports = {
  UNITS_BY_CAPABILITY,
  QUOTA_ENV_PREFIX,
  quotaFor,
  quotaForPlan,
  quotaReached,
  quotaReachedForPlan,
  recordUsage,
  monthlyUsage,
  monthStart
};

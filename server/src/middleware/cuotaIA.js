const mongoose = require("mongoose");
const AiUsage = require("../modules/ai-core/AiUsage");
const User = require("../modules/users/User");
const { DEFAULT_PLAN, normalizePlan } = require("../config/aiPlans");
const { monthlyUsage, quotaForPlan } = require("../modules/ai-core/aiUsage.service");

/**
 * Corta la generación cuando la cuenta ya alcanzó su cuota del mes.
 *
 * POR QUÉ EXISTE
 *
 * El libro de consumo (`AiUsage`) medía, pero no limitaba: una cuenta podía
 * gastar sin techo y la pantalla solo lo contaba después. Sin cuota declarada
 * esto no hace nada a propósito: el producto todavía no ha decidido precios
 * para el plan gratis y un límite inventado cortaría el trabajo de alguien
 * por una cifra que nadie aprobó. Los planes de pago (`pro`/`creator`) sí
 * traen topes en código (`config/aiPlans.js`): un plan de pago sin techo
 * es una pérdida segura.
 *
 * Detalles que importan:
 * - Responde **402** con `code: "CUOTA_AGOTADA"`: no es un 429 (no es «espera un
 *   momento», es «este mes no queda») ni un 403 (no es un permiso que falte).
 *   Incluye `plan` para que la pantalla pueda ofrecer el cambio de plan.
 * - Se consulta ANTES de llamar al proveedor, que es donde cuesta dinero. La
 *   cuota cuenta operaciones imputadas, no intentos: un fallo del proveedor se
 *   anota con `units: 0` y no acerca al corte.
 * - Se calcula en la base y no en memoria: dos réplicas no comparten contador y
 *   sumar en memoria permitiría pasarse por el número de réplicas.
 * - El plan sale de la base (`User.plan`), nunca del cliente: `req.user.plan`
 *   solo se usa cuando ya viene en la petición (pruebas y futuros claims del
 *   JWT); en producción manda el documento del usuario.
 * - Si la base falla, **deja pasar**: negar el servicio por no poder leer un
 *   contador interno convierte un problema de medición en una caída.
 */
async function resolverPlan(req) {
  if (req.user?.plan) return normalizePlan(req.user.plan);

  try {
    // Sin conexión (pruebas de contrato) no se consulta la base: se usa el
    // plan por defecto, igual que `normalizePlan(undefined)`.
    if (mongoose.connection.readyState === 1 && req.user?.id) {
      const usuario = await User.findById(req.user.id).select("plan").lean();
      return normalizePlan(usuario?.plan);
    }
  } catch (error) {
    console.error("AI_PLAN_LOOKUP_ERROR:", error?.message || error);
  }

  return DEFAULT_PLAN;
}

function cuotaIA(capability) {
  if (!AiUsage.CAPACITIES.includes(capability)) {
    throw new Error(`CUOTA_CAPACIDAD_DESCONOCIDA: ${capability}`);
  }

  return async function cuotaGuard(req, res, next) {
    const plan = await resolverPlan(req);

    // Sin cuota para este plan no se consulta la base siquiera.
    if (quotaForPlan(plan, capability) === null) return next();

    try {
      const filas = await monthlyUsage(req.user.id, { plan });
      const fila = filas.find((item) => item.capability === capability);

      if (fila?.agotada) {
        return res.status(402).json({
          error: "Alcanzaste el límite de uso de esta capacidad este mes.",
          code: "CUOTA_AGOTADA",
          capability,
          plan,
          cuota: fila.cuota,
          consumido: fila.units,
          unidad: fila.unit
        });
      }

      return next();
    } catch (error) {
      console.error("AI_QUOTA_CHECK_ERROR:", error?.message || error);
      return next();
    }
  };
}

module.exports = cuotaIA;
module.exports.cuotaIA = cuotaIA;
module.exports.resolverPlan = resolverPlan;

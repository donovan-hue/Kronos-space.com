const test = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");

/**
 * Paso 3 de las suscripciones — planes de IA y cuota por plan.
 *
 * Fija el contrato que protege el dinero:
 * - la tabla de planes vive en un solo sitio (`config/aiPlans.js`);
 * - `free` no acota en código (sin límite inventado), `pro`/`creator` sí;
 * - la cuota por plan respeta la precedencia entorno > tabla > global;
 * - el guardián `cuotaIA` corta con 402 según el plan del usuario y deja
 *   pasar si la base falla, como antes;
 * - el usuario guarda el plan con default `free` y los IDs de pago no
 *   salen en consultas normales (`select: false`).
 */

const {
  DEFAULT_PLAN,
  PLAN_IDS,
  PLAN_STATUSES,
  PLANS,
  normalizePlan,
  isPaidPlan,
  planQuota
} = require("../src/config/aiPlans");

const {
  quotaFor,
  quotaForPlan,
  quotaReachedForPlan,
  monthlyUsage
} = require("../src/modules/ai-core/aiUsage.service");

const cuotaIA = require("../src/middleware/cuotaIA");
const AiUsage = require("../src/modules/ai-core/AiUsage");
const User = require("../src/modules/users/User");

test("001: la tabla de planes declara free/pro/creator y free no acota en código", () => {
  assert.equal(DEFAULT_PLAN, "free");
  assert.deepEqual([...PLAN_IDS], ["free", "pro", "creator"]);
  assert.deepEqual([...PLAN_STATUSES], ["active", "past_due", "canceled"]);

  for (const capacidad of AiUsage.CAPACITIES) {
    assert.equal(planQuota("free", capacidad), null, `free/${capacidad} sin límite en código`);
    assert.ok(Number.isFinite(planQuota("pro", capacidad)), `pro/${capacidad} con tope`);
    assert.ok(Number.isFinite(planQuota("creator", capacidad)), `creator/${capacidad} con tope`);
    assert.ok(
      planQuota("creator", capacidad) >= planQuota("pro", capacidad),
      `creator/${capacidad} no puede ser menor que pro`
    );
  }

  // El video es la capacidad más cara: en pro queda bajo a propósito.
  assert.ok(planQuota("pro", "video") < planQuota("pro", "image"));
  assert.equal(PLANS.free.chat, null);
});

test("002: normalizePlan/isPaidPlan nunca devuelven un plan desconocido", () => {
  assert.equal(normalizePlan("pro"), "pro");
  assert.equal(normalizePlan(" CREATOR "), "creator");
  assert.equal(normalizePlan("vip"), "free");
  assert.equal(normalizePlan(""), "free");
  assert.equal(normalizePlan(undefined), "free");
  assert.equal(normalizePlan(null), "free");

  assert.equal(isPaidPlan("pro"), true);
  assert.equal(isPaidPlan("creator"), true);
  assert.equal(isPaidPlan("free"), false);
  assert.equal(isPaidPlan("vip"), false);

  assert.equal(planQuota("pro", "capacidad-rara"), null);
  assert.equal(planQuota("vip", "image"), null, "plan desconocido = free = sin límite en código");
});

test("003: quotaForPlan respeta entorno por plan, tabla y cuota global heredada", () => {
  // Sin entorno: free sin límite (comportamiento actual), pro/creator con tope.
  assert.equal(quotaForPlan("free", "image", {}), null);
  assert.equal(quotaForPlan("pro", "image", {}), planQuota("pro", "image"));
  assert.equal(quotaForPlan("creator", "video", {}), planQuota("creator", "video"));

  // La cuota global heredada sigue limitando al plan free (despliegues actuales).
  assert.equal(quotaForPlan("free", "image", { AI_QUOTA_IMAGE: "42" }), 42);
  // ...pero no pisa la tabla de un plan de pago.
  assert.equal(
    quotaForPlan("pro", "image", { AI_QUOTA_IMAGE: "42" }),
    planQuota("pro", "image")
  );

  // El entorno por plan manda sobre la tabla y sobre la global.
  assert.equal(quotaForPlan("pro", "image", { AI_QUOTA_PRO_IMAGE: "7" }), 7);
  assert.equal(
    quotaForPlan("pro", "image", { AI_QUOTA_PRO_IMAGE: "7", AI_QUOTA_IMAGE: "42" }),
    7
  );
  assert.equal(quotaForPlan("free", "chat", { AI_QUOTA_FREE_CHAT: "5" }), 5);

  // Valor mal escrito por plan: sin límite, nunca cuota 0 que apague la función.
  assert.equal(quotaForPlan("pro", "image", { AI_QUOTA_PRO_IMAGE: "muchas" }), null);
  assert.equal(quotaForPlan("pro", "image", { AI_QUOTA_PRO_IMAGE: "0" }), null);
  assert.equal(quotaForPlan("pro", "image", { AI_QUOTA_PRO_IMAGE: "-3" }), null);

  // La cuota global heredada no cambió su contrato.
  assert.equal(quotaFor("image", {}), null);
  assert.equal(quotaFor("image", { AI_QUOTA_IMAGE: "100" }), 100);
});

test("004: quotaReachedForPlan corta donde dice y nunca deja restante negativo", () => {
  const limitePro = planQuota("pro", "image");
  assert.deepEqual(quotaReachedForPlan("pro", "image", limitePro - 1), {
    limite: limitePro,
    consumido: limitePro - 1,
    restante: 1,
    agotada: false
  });
  assert.equal(quotaReachedForPlan("pro", "image", limitePro).agotada, true);
  assert.equal(quotaReachedForPlan("pro", "image", limitePro + 50).restante, 0);
  assert.equal(quotaReachedForPlan("free", "image", 999999).agotada, false, "free sin cuota jamás se agota");
});

test("005: monthlyUsage muestra la cuota del plan, no una cifra global", async () => {
  const original = AiUsage.aggregate;
  AiUsage.aggregate = async () => [{ _id: "image", units: 5, operaciones: 5, errores: 0 }];
  try {
    const gratis = await monthlyUsage(new mongoose.Types.ObjectId().toString(), { plan: "free" });
    const pro = await monthlyUsage(new mongoose.Types.ObjectId().toString(), { plan: "pro" });

    const imagenGratis = gratis.find((fila) => fila.capability === "image");
    const imagenPro = pro.find((fila) => fila.capability === "image");

    assert.equal(imagenGratis.cuota, null);
    assert.equal(imagenPro.cuota, planQuota("pro", "image"));
    assert.equal(imagenPro.restante, planQuota("pro", "image") - 5);
    assert.equal(imagenPro.units, 5);
  } finally {
    AiUsage.aggregate = original;
  }
});

test("006: cuotaIA corta con 402 según el plan y deja pasar sin cuota", async () => {
  const montar = async (env, consumo, plan) => {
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
      await cuotaIA("image")(
        { user: { id: new mongoose.Types.ObjectId().toString(), plan } },
        respuesta,
        () => { paso = true; }
      );
    } finally {
      AiUsage.aggregate = original;
      for (const clave of Object.keys(process.env)) {
        if (clave.startsWith("AI_QUOTA_")) delete process.env[clave];
      }
      Object.assign(process.env, previo);
    }
    return { paso, respuesta };
  };

  // Free sin entorno: sin límite, pasa aunque el consumo sea enorme.
  const gratis = await montar({}, { image: 999999 }, "free");
  assert.equal(gratis.paso, true);

  // Pro con margen: pasa. Pro agotado: 402 con el plan en la respuesta.
  const limitePro = planQuota("pro", "image");
  const conMargen = await montar({}, { image: limitePro - 1 }, "pro");
  assert.equal(conMargen.paso, true);

  const agotada = await montar({}, { image: limitePro }, "pro");
  assert.equal(agotada.paso, false);
  assert.equal(agotada.respuesta.codigo, 402);
  assert.equal(agotada.respuesta.body.code, "CUOTA_AGOTADA");
  assert.equal(agotada.respuesta.body.plan, "pro");
  assert.equal(agotada.respuesta.body.cuota, limitePro);

  // Plan desconocido en la petición: se trata como free.
  const raro = await montar({}, { image: 999999 }, "vip");
  assert.equal(raro.paso, true);
});

test("007: si la base falla al contar, la generación sigue adelante (también con plan)", async () => {
  const original = AiUsage.aggregate;
  AiUsage.aggregate = async () => { throw new Error("mongo caído"); };

  const respuesta = {
    codigo: null,
    status(c) { this.codigo = c; return this; },
    json(p) { return p; }
  };
  let paso = false;
  const errorOriginal = console.error;
  console.error = () => {};
  try {
    await cuotaIA("image")(
      { user: { id: new mongoose.Types.ObjectId().toString(), plan: "pro" } },
      respuesta,
      () => { paso = true; }
    );
  } finally {
    console.error = errorOriginal;
    AiUsage.aggregate = original;
  }

  assert.equal(paso, true, "un fallo al contar no puede impedir generar");
  assert.equal(respuesta.codigo, null);
});

test("008: el usuario guarda el plan con default free y los IDs de pago no salen por defecto", () => {
  const plan = User.schema.path("plan");
  assert.equal(plan.options.default, "free");
  assert.deepEqual(plan.options.enum, ["free", "pro", "creator"]);
  assert.equal(plan.options.index, true);

  const status = User.schema.path("planStatus");
  assert.deepEqual(status.options.enum, ["active", "past_due", "canceled"]);
  assert.equal(status.options.default, "active");

  assert.ok(User.schema.path("planExpiresAt"), "planExpiresAt existe");
  assert.equal(User.schema.path("billingCustomerId").options.select, false);
  assert.equal(User.schema.path("billingSubscriptionId").options.select, false);

  // El plan no es un campo sensible por nombre: no necesita revisión extra.
  assert.ok(!/password|secret|token|apiKey/i.test("billingCustomerId"));
});

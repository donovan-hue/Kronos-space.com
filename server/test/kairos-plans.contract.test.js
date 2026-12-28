const test = require("node:test");
const assert = require("node:assert/strict");
const router = require("../src/modules/ai-core/routes/kairos.routes");
const { getKairosPlanCatalog } = require("../src/modules/ai-core/kairosPlans");

test("catálogo acordado es informativo, no asigna saldo ni permite compra", () => {
  const catalog = getKairosPlanCatalog();
  assert.equal(catalog.status, "preview");
  assert.equal(catalog.purchasable, false);
  assert.equal(catalog.taxIncluded, true);
  assert.equal(catalog.currency, "MXN");
  assert.deepEqual(catalog.plans.map(({ id, monthlyPriceMxn, monthlyCredits, videoExampleSeconds }) =>
    [id, monthlyPriceMxn, monthlyCredits, videoExampleSeconds]), [
    ["inicio", 199, 450, 105], ["creador", 399, 950, 210], ["pro", 1199, 3000, 690]
  ]);
  for (const plan of catalog.plans) {
    assert.equal(plan.videoExampleSeconds, Math.floor(plan.monthlyCredits / 64) * 15);
    assert.ok(plan.videoModels.includes("heygen/heygen-video-1"));
  }
  catalog.plans[0].videoModels.push("injected");
  assert.equal(getKairosPlanCatalog().plans[0].videoModels.includes("injected"), false);
});

test("catálogo de planes exige usuario autenticado y no tiene endpoint de compra", () => {
  const layer = router.stack.find((item) => item.route?.path === "/planes");
  assert.ok(layer);
  assert.deepEqual(Object.keys(layer.route.methods), ["get"]);
  assert.ok(layer.route.stack.some((item) => item.name === "auth"));
  assert.ok(layer.route.stack.some((item) => item.name === "requireUser"));
  let body;
  const res = { set(key, value) { assert.equal(key, "Cache-Control"); assert.equal(value, "no-store"); return this; }, json(data) { body = data; return this; } };
  layer.route.stack.at(-1).handle({}, res);
  assert.equal(body.purchasable, false);
});

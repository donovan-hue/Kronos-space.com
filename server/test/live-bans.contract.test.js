const test = require("node:test");
const assert = require("node:assert/strict");
const LiveRoom = require("../src/modules/live/LiveRoom");
const User = require("../src/modules/users/User");
const router = require("../src/modules/live/live.routes");

const roomId = "64b000000000000000000001";
const host = "64b000000000000000000002";
const guest = "64b000000000000000000003";
const handler = router.stack.find((layer) => layer.route?.path === "/rooms/:id/bans").route.stack.at(-1).handle;

function response() {
  return { code: 200, body: null, status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
}

test("D-03: solo el anfitrión ve la lista de expulsiones", async () => {
  const roomFind = LiveRoom.findById;
  const userFind = User.find;
  let consultas = 0;
  LiveRoom.findById = () => ({ select: () => ({ lean: async () => ({ host, bans: [{ user: guest, reason: "prueba" }] }) }) });
  User.find = () => { consultas++; return { select: () => ({ lean: async () => [{ _id: guest, username: "ana", displayName: "Ana", email: "secreto" }] }) }; };
  try {
    const tercero = response();
    await handler({ params: { id: roomId }, user: { id: guest } }, tercero);
    assert.equal(tercero.code, 404);
    assert.equal(consultas, 0);
    const dueno = response();
    await handler({ params: { id: roomId }, user: { id: host } }, dueno);
    assert.equal(dueno.code, 200);
    assert.deepEqual(dueno.body.bans, [{ userId: guest, username: "ana", displayName: "Ana", at: null, reason: "prueba" }]);
    assert.equal(consultas, 1);
  } finally {
    LiveRoom.findById = roomFind;
    User.find = userFind;
  }
});

test("D-03: rechaza un identificador inválido antes de consultar la base", async () => {
  const original = LiveRoom.findById;
  LiveRoom.findById = () => { throw new Error("no debe consultar"); };
  try {
    const res = response();
    await handler({ params: { id: "mal" }, user: { id: host } }, res);
    assert.equal(res.code, 400);
  } finally { LiveRoom.findById = original; }
});

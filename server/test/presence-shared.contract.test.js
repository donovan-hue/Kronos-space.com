const test = require("node:test");
const assert = require("node:assert");

const presence = require("../src/modules/messages/presence");
const { crearAlmacenRedis } = require("../src/modules/messages/presenceStore");

/**
 * Presencia entre instancias (bloque 1.4).
 *
 * Antes el mapa vivía en memoria de un proceso: dos personas conectadas a
 * réplicas distintas se veían desconectadas aunque estuvieran escribiendo.
 * Ahora la presencia local se publica en un almacén compartido con forma de
 * Redis, y `isOnlineAsync` pregunta ahí.
 */

test("sin almacén compartido la presencia sigue siendo local, y se declara", async () => {
  presence.resetPresence();
  presence.configurePresence({ store: presence.crearAlmacenEnMemoria(), id: "uno" });
  presence.socketConnected("user-a", "s1");
  assert.equal(await presence.isOnlineAsync("user-a"), true);

  const vista = presence.describePresence();
  assert.equal(vista.store, "memory");
  // Sin Redis no se presume de multi-instancia: el estado lo dice.
  assert.equal(vista.multiInstanceSafe, false);
  assert.equal(vista.ttlMs, presence.PRESENCE_TTL_MS);
});

test("dos instancias se ven entre sí a través del almacén compartido", async () => {
  presence.resetPresence();
  // Almacén propio + nombre propio: el almacén en memoria se identifica como
  // «memory», así que para probar el caso multi-instancia se le da un nombre
  // distinto, que es justo lo que hará el almacén de Redis.
  const almacen = { ...presence.crearAlmacenEnMemoria(), nombre: "redis-simulado" };
  presence.configurePresence({ store: almacen, id: "instancia-1" });

  // La persona está conectada en la instancia 2, no en esta.
  await almacen.add("user-b", "instancia-2");
  assert.equal(await presence.isOnlineAsync("user-b"), true);
  assert.equal(presence.isOnline("user-b"), false, "localmente no hay socket suya");

  // Al caer la instancia 2, deja de estar en línea.
  await almacen.remove("user-b", "instancia-2");
  assert.equal(await presence.isOnlineAsync("user-b"), false);

  assert.equal(presence.describePresence().multiInstanceSafe, true);
});

test("Redis vence cada instancia por separado y conserva otras conexiones", async () => {
  let ahora = 0;
  const datos = new Map();
  const cliente = {
    async eval(script, numeroClaves, clave, instancia, ttl) {
      assert.equal(numeroClaves, 1);
      assert.match(script, /redis.call\('TIME'\)/);
      assert.match(script, /ZREMRANGEBYSCORE/);
      const miembros = datos.get(clave) || new Map();
      for (const [id, vencimiento] of miembros) {
        if (vencimiento <= ahora) miembros.delete(id);
      }
      if (instancia !== undefined) {
        assert.match(script, /PEXPIRE/);
        miembros.set(instancia, ahora + Number(ttl));
        datos.set(clave, miembros);
        return 1;
      }
      return [...miembros.keys()].sort();
    },
    async zrem(clave, instancia) { datos.get(clave)?.delete(instancia); }
  };
  const almacen = crearAlmacenRedis(cliente, { ttlMs: 60000 });
  await almacen.add("user-c", "instancia-1");
  ahora = 30000;
  await almacen.add("user-c", "instancia-2");
  ahora = 60000;
  assert.deepEqual(await almacen.list("user-c"), ["instancia-2"], "la renovación de otra instancia no prolonga la caída");
  await almacen.add("user-c", "instancia-3");
  await almacen.remove("user-c", "instancia-2");
  assert.deepEqual(await almacen.list("user-c"), ["instancia-3"]);
  ahora = 120000;
  assert.deepEqual(await almacen.list("user-c"), []);
});

test("una conexión local no espera a la escritura asíncrona en Redis", async () => {
  presence.resetPresence();
  presence.configurePresence({ store: { nombre: "redis", async add() {}, async remove() {}, async list() { return []; } }, id: "local" });
  presence.socketConnected("user-local", "socket-local");
  assert.equal(await presence.isOnlineAsync("user-local"), true);
});

test("una baja espera al alta pendiente para no dejar una presencia fantasma", async () => {
  presence.resetPresence();
  let liberar;
  let iniciar;
  const iniciado = new Promise(resolve => { iniciar = resolve; });
  const espera = new Promise(resolve => { liberar = resolve; });
  const eventos = [];
  presence.configurePresence({ store: {
    nombre: "redis",
    async add() { iniciar(); await espera; eventos.push("alta"); },
    async remove() { eventos.push("baja"); },
    async list() { return []; }
  }, id: "local" });
  presence.socketConnected("orden", "socket");
  await iniciado;
  presence.socketDisconnected("orden", "socket");
  liberar();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(eventos, ["alta", "baja"]);
});

test("si el almacén falla, se responde con el registro local en vez de mentir", async () => {
  presence.resetPresence();
  presence.configurePresence({
    store: {
      nombre: "redis",
      async add() {},
      async remove() {},
      async list() { throw new Error("sin conexión"); }
    },
    id: "instancia-1"
  });

  presence.socketConnected("user-d", "s9");
  // El almacén revienta: se cae a lo local, que en esta instancia es correcto.
  assert.equal(await presence.isOnlineAsync("user-d"), true);
});

/* ============================================================
   3 — adaptador de Socket.IO sobre Redis (26-11-05)
   ============================================================ */

const { montarAdaptadorSocketIO } = require("../src/modules/messages/presenceStore");

test("sin REDIS_URL no se monta adaptador: con una réplica no hace falta", async () => {
  let cambiado = false;
  const resultado = await montarAdaptadorSocketIO({ adapter: () => { cambiado = true; } }, { url: "" });

  assert.equal(resultado.montado, false);
  assert.match(resultado.motivo, /REDIS_URL/);
  assert.equal(cambiado, false, "el adaptador en memoria no debe sustituirse");
  // Cerrar sin haber montado nada no puede reventar el apagado.
  await resultado.cerrar();
});

test("si Redis no responde se arranca con memoria en vez de colgarse", async () => {
  const resultado = await montarAdaptadorSocketIO(
    { adapter: () => { throw new Error("no debería llegar aquí"); } },
    // Puerto cerrado a propósito: el tope de 6 s debe cortar el reintento del
    // cliente de `redis`, que por omisión no termina nunca.
    { url: "redis://127.0.0.1:6399" }
  );

  assert.equal(resultado.montado, false);
  assert.ok(resultado.motivo, "el motivo se registra para poder diagnosticarlo");
});

test("el arranque monta el adaptador antes de escuchar y lo cierra al apagar", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const fuente = fs.readFileSync(
    path.join(__dirname, "..", "src", "server.js"),
    "utf8"
  );

  const indiceAdaptador = fuente.indexOf("await montarAdaptadorSocketIO(io)");
  assert.ok(indiceAdaptador > 0);
  // Antes de `server.listen`: si un socket entra con el adaptador viejo, sus
  // salas quedan en el proceso equivocado.
  assert.ok(indiceAdaptador < fuente.indexOf("server.listen(PORT"), "el adaptador va antes de escuchar");
  // Y el apagado ordenado lo cierra.
  assert.match(fuente, /await adaptadorSocketIO\.cerrar\(\)/);
});

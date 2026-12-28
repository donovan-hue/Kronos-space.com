/**
 * Almacén de presencia compartido (bloque 1.4).
 *
 * La presencia local (`modules/messages/presence.js`) sabe solo de los sockets
 * de este proceso. En un despliegue con varias instancias eso hace que dos
 * personas conectadas a procesos distintos se vean desconectadas entre sí.
 *
 * Vive en `modules/` y no en `config/` a propósito: la configuración no debe
 * importar dominio (lo vigila `ciclo-importacion.test.js`), y esto es dominio
 * de mensajería que además necesita la forma que define `presence.js`.
 *
 * Aquí se elige el almacén una sola vez, al arrancar:
 *
 * - Sin `REDIS_URL`: memoria del proceso. Es el despliegue actual (una
 *   instancia) y sigue siendo correcto; `describePresence()` lo dice con
 *   `multiInstanceSafe: false` en lugar de presumir de algo que no hay.
 * - Con `REDIS_URL`: un conjunto ordenado por persona en Redis, donde cada elemento es
 *   una instancia con vencimiento independiente a los 60 s. Si una instancia se cae sin
 *   desconectar a sus sockets, deja de contar sin quedar como fantasma.
 *
 * `ioredis` solo se carga si hay `REDIS_URL`: así un despliegue sin Redis no
 * paga ni el arranque del módulo. Si Redis no responde, las consultas de presencia usan la memoria local;
 * el almacén configurado no demuestra por sí mismo que Redis esté conectado.
 */
const { crearAlmacenEnMemoria, PRESENCE_TTL_MS } = require("./presence");

// CONTRATO DELICADO — presencia compartida: mantener vencimiento por instancia,
// operaciones atómicas y compatibilidad de despliegue; no cambiar claves o TTL
// sin plan de migración y pruebas con Redis real y varias réplicas (R-03).
// Un espacio nuevo evita WRONGTYPE con los conjuntos de la versión anterior.
// Las claves antiguas caducan solas; durante un despliegue gradual ambas
// versiones no comparten presencia hasta que terminen de actualizarse.
const CLAVE = "kronos:presence:v2";

// El reloj es el de Redis, común para todas las réplicas. Cada miembro tiene
// su propio vencimiento; el TTL de la clave solo limpia usuarios inactivos.
const ADD_SCRIPT = `
local t = redis.call('TIME')
local now = t[1] * 1000 + math.floor(t[2] / 1000)
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now)
redis.call('ZADD', KEYS[1], now + tonumber(ARGV[2]), ARGV[1])
redis.call('PEXPIRE', KEYS[1], ARGV[2])
return 1`;
const LIST_SCRIPT = `
local t = redis.call('TIME')
local now = t[1] * 1000 + math.floor(t[2] / 1000)
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now)
return redis.call('ZRANGE', KEYS[1], 0, -1)`;

function crearAlmacenRedis(client, { prefijo = CLAVE, ttlMs = PRESENCE_TTL_MS } = {}) {
  const clave = (userId) => `${prefijo}:${userId}`;
  return {
    nombre: "redis",
    async add(userId, instanceId) {
      await client.eval(ADD_SCRIPT, 1, clave(userId), instanceId, ttlMs);
    },
    async remove(userId, instanceId) {
      // ZREM elimina la clave cuando queda vacía, sin carrera con otra alta.
      await client.zrem(clave(userId), instanceId);
    },
    async list(userId) {
      const miembros = await client.eval(LIST_SCRIPT, 1, clave(userId));
      return Array.isArray(miembros) ? miembros : [];
    },
    async clear() {
      const claves = await client.keys(`${prefijo}:*`);
      if (Array.isArray(claves) && claves.length) await client.del(...claves);
    }
  };
}

function crearAlmacenDesdeEntorno(env = process.env) {
  const url = String(env.REDIS_URL || "").trim();
  if (!url) return { store: crearAlmacenEnMemoria(), client: null };

  try {
    const Redis = require("ioredis");
    const client = new Redis(url, {
      // Presencia no es crítica: si Redis no está, se sigue con memoria local
      // en lugar de reintentar sin fin y llenar el registro.
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
      lazyConnect: false
    });
    client.on("error", () => {});
    return { store: crearAlmacenRedis(client), client };
  } catch (error) {
    console.error("PRESENCE_REDIS_UNAVAILABLE:", error?.message || error);
    return { store: crearAlmacenEnMemoria(), client: null };
  }
}

module.exports = { crearAlmacenRedis, crearAlmacenDesdeEntorno, CLAVE };

/**
 * Adaptador de Socket.IO sobre Redis (bloque 3).
 *
 * La presencia ya cruzaba instancias, pero las salas no: `io.to("user:X")`
 * solo alcanzaba los sockets del proceso que emitía. Con dos réplicas, un
 * mensaje directo llegaba a quien estaba en la misma réplica y a nadie más —
 * el tiempo real se rompía justo al escalar.
 *
 * Se reutiliza la MISMA conexión de `REDIS_URL` (una para publicar, una
 * duplicada para suscribirse, como exige el adaptador). Sin `REDIS_URL` no se
 * monta nada: con una instancia no hace falta y una dependencia activa de más
 * solo añade un punto de fallo.
 *
 * Devuelve `{ montado: boolean, cerrar }` para que el apagado ordenado cierre
 * las conexiones en vez de dejarlas colgando.
 */
async function montarAdaptadorSocketIO(io, { url = process.env.REDIS_URL } = {}) {
  const destino = String(url || "").trim();
  if (!destino) return { montado: false, motivo: "sin REDIS_URL", cerrar: async () => {} };

  try {
    const { createAdapter } = require("@socket.io/redis-adapter");
    const { createClient } = require("redis");

    const pubClient = createClient({ url: destino });
    const subClient = pubClient.duplicate();
    pubClient.on("error", () => {});
    subClient.on("error", () => {});

    // Tope duro: el cliente de `redis` puede quedarse reintentando y dejar el
    // arranque colgado sin error visible. Si en 6 s no hay conexión, se
    // destruyen las dos y se sigue con el adaptador en memoria.
    const tope = new Promise((_, rechazar) => {
      const timer = setTimeout(() => rechazar(new Error("REDIS_CONNECT_TIMEOUT")), 6000);
      if (typeof timer.unref === "function") timer.unref();
    });

    try {
      await Promise.race([Promise.all([pubClient.connect(), subClient.connect()]), tope]);
    } catch (error) {
      pubClient.destroy();
      subClient.destroy();
      throw error;
    }

    io.adapter(createAdapter(pubClient, subClient));

    return {
      montado: true,
      motivo: "",
      async cerrar() {
        await Promise.allSettled([pubClient.quit(), subClient.quit()]);
      }
    };
  } catch (error) {
    // Si Redis no responde, el servidor sigue con el adaptador en memoria: se
    // pierde el cruce entre réplicas, pero no se cae el arranque.
    console.error("SOCKET_ADAPTER_REDIS_ERROR:", error?.message || error);
    return { montado: false, motivo: error?.message || "adaptador no disponible", cerrar: async () => {} };
  }
}

module.exports.montarAdaptadorSocketIO = montarAdaptadorSocketIO;

const mongoose = require("mongoose");
const { isProductionProcessEnv } = require("./environment");
const { SAFE_NAME } = require("./uploadNaming");

/**
 * Copia durable de los archivos subidos.
 *
 * El disco del proceso (Render y cualquier contenedor) se pierde en cada
 * despliegue. La URL pública sigue siendo `/uploads/...`; si el archivo ya
 * no está en disco, se sirve desde GridFS en el mismo MongoDB de la app.
 * Sin una segunda credencial y sin cambiar el contrato del cliente.
 */

const BUCKET = "kronosUploads";

/**
 * Qué nombres son del almacenamiento (`<carpeta>/<timestamp>-<hex>.<ext>`).
 *
 * Se importa de `config/uploadNaming.js` en lugar de reescribirse aquí: esa
 * tabla es la misma de la que `storage.js` saca sus carpetas y sus extensiones,
 * así que la validación no puede quedarse por detrás de lo que se genera.
 * `durable-uploads.contract.test.js` y `media-acl.contract.test.js` enumeran
 * las combinaciones reales y fallan si alguien vuelve a duplicar el formato.
 */

function filenameOf(url) {
  return String(url || "").replace(/^\/uploads\//, "").replace(/^\/+/, "");
}

function bucket() {
  if (mongoose.connection.readyState !== 1 || !mongoose.connection.db) return null;

  return new mongoose.mongo.GridFSBucket(mongoose.connection.db, { bucketName: BUCKET });
}

/**
 * Guarda una copia y no resuelve hasta que GridFS confirma el `finish`.
 *
 * En los tests aislados y en herramientas locales puede no existir una
 * conexión Mongo; en ese caso el archivo local sigue siendo la fuente
 * disponible. El servidor de producción conecta Mongo antes de aceptar
 * tráfico, por lo que una subida real espera aquí la copia durable y propaga
 * cualquier error al endpoint.
 */
function rememberUpload({ url, buffer, mimetype, ownerId = null }) {
  const filename = filenameOf(url);
  const store = bucket();

  if (!store || !Buffer.isBuffer(buffer) || !SAFE_NAME.test(filename)) {
    // Con la comparación exacta, un despliegue cuyo NODE_ENV no fuera
    // literalmente "production" degradaba la copia durable en silencio: la
    // subida se daba por buena y solo quedaba la copia local, que no
    // sobrevive a un redespliegue. Perder el archivo sin avisar es peor que
    // devolver 503.
    if (isProductionProcessEnv()) {
      const error = new Error("UPLOAD_STORAGE_UNAVAILABLE");
      error.code = "UPLOAD_STORAGE_UNAVAILABLE";
      error.statusCode = 503;
      return Promise.reject(error);
    }
    return Promise.resolve({ durable: false });
  }

  return new Promise((resolve, reject) => {
    // El tipo MIME va también en `metadata`: el driver 7 de MongoDB (el que
    // trae Mongoose 9) dejó de escribir `contentType` en el documento de
    // `.files`, y sin esto todo lo servido desde GridFS salía como
    // `application/octet-stream`. Se conserva la lectura del campo antiguo para
    // los archivos que ya están guardados.
    const stream = store.openUploadStream(filename, {
      contentType: mimetype || "application/octet-stream",
      metadata: {
        ...(ownerId ? { ownerId: String(ownerId) } : {}),
        contentType: mimetype || "application/octet-stream"
      }
    });

    stream.once("error", (error) => {
      console.error("UPLOAD_PERSIST_ERROR", { filename, message: error?.message || "error" });
      reject(error);
    });
    stream.once("finish", () => resolve({ durable: true, filename }));
    stream.end(buffer);
  });
}

function serveDurableUpload(req, res, next) {
  const filename = filenameOf(req.path);

  if (req.method !== "GET" && req.method !== "HEAD") return next();
  if (!SAFE_NAME.test(filename)) return next();

  const store = bucket();

  if (!store) return next();

  store.find({ filename }).sort({ uploadDate: -1 }).limit(1).toArray()
    .then((files) => {
      const file = files[0];

      if (!file) return next();
      if (res.headersSent) return undefined;

      const size = file.length;
      const type = file.metadata?.contentType || file.contentType || "application/octet-stream";

      res.setHeader("Content-Type", type);
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Cache-Control", res.locals.mediaCacheControl || "private, no-store");
      res.setHeader("Accept-Ranges", "bytes");

      if (req.method === "HEAD") {
        res.setHeader("Content-Length", size);
        return res.end();
      }

      const range = typeof req.headers.range === "string" ? req.headers.range : "";
      const match = /^bytes=(\d*)-(\d*)$/.exec(range);

      if (range && !match) {
        res.setHeader("Content-Range", `bytes */${size}`);
        return res.status(416).end();
      }

      if (match) {
        if (!match[1] && !match[2]) {
          res.setHeader("Content-Range", `bytes */${size}`);
          return res.status(416).end();
        }
        let start;
        let end;
        if (!match[1]) {
          const suffix = Number.parseInt(match[2], 10);
          if (!Number.isInteger(suffix) || suffix <= 0 || size <= 0) {
            res.setHeader("Content-Range", `bytes */${size}`);
            return res.status(416).end();
          }
          start = Math.max(0, size - suffix);
          end = size - 1;
        } else {
          start = Number.parseInt(match[1], 10);
          end = match[2] ? Number.parseInt(match[2], 10) : size - 1;
        }

        if (!Number.isInteger(start) || !Number.isInteger(end) || start > end || start >= size || end >= size) {
          res.setHeader("Content-Range", `bytes */${size}`);
          return res.status(416).end();
        }

        res.status(206);
        res.setHeader("Content-Range", `bytes ${start}-${end}/${size}`);
        res.setHeader("Content-Length", end - start + 1);
        store.openDownloadStream(file._id, { start, end: end + 1 }).on("error", () => {
          if (!res.headersSent) res.status(404).end();
        }).pipe(res);
        return undefined;
      }

      res.setHeader("Content-Length", size);
      store.openDownloadStream(file._id).on("error", () => {
        if (!res.headersSent) res.status(404).end();
      }).pipe(res);
      return undefined;
    })
    .catch((error) => {
      console.error("UPLOAD_READ_ERROR", { filename, message: error?.message || "error" });
      next();
    });
}

module.exports = {
  SAFE_NAME,
  filenameOf,
  rememberUpload,
  serveDurableUpload
};

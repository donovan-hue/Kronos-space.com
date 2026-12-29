const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

/**
 * Mongoose 9 dejó de aceptar las actualizaciones por pipeline
 * (`findOneAndUpdate(filtro, [ … ])`) salvo que se pidan con
 * `updatePipeline: true`. Sin eso lanzan, la ruta responde 500 y lo que venía
 * después —la notificación, el contador— nunca ocurre.
 *
 * Pasó de verdad: subir a Mongoose 9 rompió «me gusta» y «guardar», y el E2E
 * lo cazó con cuatro pruebas rojas de notificaciones y analítica. Esta prueba
 * es la que faltaba: recorre el servidor y exige que ningún pipeline se quede
 * sin declarar.
 */

const RAIZ = path.join(__dirname, "..", "src");
const METODOS = /\.(findByIdAndUpdate|findOneAndUpdate|updateOne|updateMany|findOneAndReplace)\(/;
const VENTANA = 70;

function archivosJs(directorio, encontrados = []) {
  for (const entrada of fs.readdirSync(directorio, { withFileTypes: true })) {
    const completo = path.join(directorio, entrada.name);
    if (entrada.isDirectory()) archivosJs(completo, encontrados);
    else if (entrada.name.endsWith(".js")) encontrados.push(completo);
  }
  return encontrados;
}

test("toda actualización por pipeline declara updatePipeline: true (Mongoose 9)", () => {
  const sinDeclarar = [];

  for (const archivo of archivosJs(RAIZ)) {
    const lineas = fs.readFileSync(archivo, "utf8").split("\n");

    lineas.forEach((linea, indice) => {
      if (!METODOS.test(linea)) return;

      // El segundo argumento es el que importa: si es `[`, es un pipeline.
      // El pipeline empieza en una línea que es solo `[`: una clave
      // calculada como `[entry.statusField]: …` no cuenta.
      const tramo = lineas.slice(indice + 1, indice + 6).map((item) => item.trim());
      const esPipeline = tramo.some((item) => item === "[" || item.startsWith("[\n") || /^\[\s*\{$/.test(item));
      if (!esPipeline) return;

      const contexto = lineas.slice(indice, indice + VENTANA).join("\n");
      if (!contexto.includes("updatePipeline: true")) {
        sinDeclarar.push(`${path.relative(RAIZ, archivo)}:${indice + 1}`);
      }
    });
  }

  assert.deepEqual(sinDeclarar, [], `pipeline sin updatePipeline: ${sinDeclarar.join(", ")}`);
});

test("el servidor corre con Mongoose 9: la guarda tiene sentido", () => {
  const paquete = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "package.json"), "utf8"));
  assert.match(paquete.dependencies.mongoose, /^\^9\./);
});

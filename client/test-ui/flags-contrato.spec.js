import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { DEFAULT_FLAGS, FLAGS_SOLO_SERVIDOR } from "../src/services/flagsService.js";

/**
 * KRONOS-FLAGS-CONTRATO — los dos lados del flag dicen lo mismo.
 *
 * Un flag apaga una función en el servidor y esconde su destino en la
 * interfaz. Cuando las dos listas se separan pasan dos cosas feas: alguien
 * busca en el menú un interruptor que no existe (`aiComposer`) o escribe en el
 * cliente un flag que el servidor desconoce y el destino se queda invisible
 * para siempre. Esta prueba fija el contrato con el archivo real del servidor,
 * no con una copia: los defaults del cliente son un subconjunto de los del
 * servidor y la única excepción es la lista declarada.
 */

const aqui = dirname(fileURLToPath(import.meta.url));
const fuenteServidor = readFileSync(resolve(aqui, "../../server/src/config/featureFlags.js"), "utf8");

/** Claves del objeto `DEFAULT_FLAGS` del servidor, leídas del código. */
const flagsDelServidor = (() => {
  const bloque = fuenteServidor.match(/const DEFAULT_FLAGS = \{([\s\S]*?)\};/);

  if (!bloque) throw new Error("no se encontró DEFAULT_FLAGS en server/src/config/featureFlags.js");

  return [...bloque[1].matchAll(/([A-Za-z0-9_]+)\s*:\s*(?:true|false)/g)].map((coincidencia) => coincidencia[1]);
})();

/** Código del cliente donde un flag se conecta a una pantalla. */
const fuenteCliente = ["../src/App.jsx", "../src/navigation/model.jsx"]
  .map((ruta) => readFileSync(resolve(aqui, ruta), "utf8"))
  .join("\n");

describe("contrato de feature flags entre servidor y cliente", () => {
  it("el servidor declara los seis flags conocidos", () => {
    expect([...flagsDelServidor].sort()).toEqual(
      ["aiComposer", "analytics", "archive", "capsules", "pulse", "vertical"]
    );
  });

  it("todo default del cliente existe en el servidor", () => {
    const inventados = Object.keys(DEFAULT_FLAGS).filter((clave) => !flagsDelServidor.includes(clave));

    expect(inventados).toEqual([]);
  });

  it("la única diferencia entre los dos lados es la lista declarada", () => {
    const soloEnServidor = flagsDelServidor.filter((clave) => !(clave in DEFAULT_FLAGS));

    expect(soloEnServidor.sort()).toEqual([...FLAGS_SOLO_SERVIDOR].sort());
  });

  it("ningún default del cliente es un flag muerto: todos gobiernan una ruta", () => {
    const sinPantalla = Object.keys(DEFAULT_FLAGS).filter(
      (clave) => !new RegExp(`flag:\\s*"${clave}"|conFlag\\("${clave}"`).test(fuenteCliente)
    );

    expect(sinPantalla).toEqual([]);
  });

  it("un flag solo de servidor no se cuela como interruptor de la interfaz", () => {
    const colados = FLAGS_SOLO_SERVIDOR.filter((clave) =>
      new RegExp(`flag:\\s*"${clave}"|conFlag\\("${clave}"`).test(fuenteCliente)
    );

    expect(colados).toEqual([]);
  });
});

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  RUTAS_HEREDADAS,
  destinoDeAlias,
  parametroDeAlias,
  prefijoDeAlias
} from "../src/routes/legacyRoutes.js";
import { getCurrentSection } from "../src/navigation/model.jsx";

/**
 * KRONOS-RUTAS-HEREDADAS — los alias se declaran una vez, y no pueden mentir.
 *
 * El problema que esta prueba impide que vuelva: catorce `<Navigate replace>`
 * sueltos en `App.jsx` y una lista de nueve alias escrita a mano en
 * `navigation/model.jsx`. Las dos decían cosas distintas —`/u/:username` y
 * `/historias` existían en el router y no en el modelo— así que la cabecera se
 * quedaba sin sección activa mientras el alias redirigía. Ahora la tabla
 * `routes/legacyRoutes.js` es la única fuente y aquí se afirma que sigue
 * siendo cierta.
 */

const aqui = dirname(fileURLToPath(import.meta.url));
const fuenteDeApp = readFileSync(resolve(aqui, "../src/App.jsx"), "utf8");

/** Rutas declaradas literalmente en el router (`<Route path="…">`). */
const rutasDeclaradas = new Set(
  [...fuenteDeApp.matchAll(/<Route\s+(?:[^>]*\s)?path="([^"]+)"/g)].map((coincidencia) => coincidencia[1])
);

const desdeDeLaTabla = new Set(RUTAS_HEREDADAS.map(({ desde }) => desde));

/** La ruta de destino sin hash (`/settings#privacy` → `/settings`). */
const sinHash = (ruta) => String(ruta || "").split("#")[0];

/**
 * El nombre del parámetro no forma parte del patrón: `/profile/:id` y
 * `/profile/:username` son la misma ruta para el enrutador, y el alias
 * `/users/:id` apunta a la segunda.
 */
const patron = (ruta) => sinHash(ruta).replace(/:[A-Za-z0-9_]+/g, ":");

const patronesDeclarados = new Set([...rutasDeclaradas].map(patron));

/** Con los parámetros rellenos, para poder preguntar por la sección. */
const desdeConValores = (desde) => destinoDeAlias(desde, { [parametroDeAlias(desde) ?? "x"]: "prueba" });

describe("la tabla de rutas heredadas es la única fuente de los alias", () => {
  it("ningún alias se declara a mano en App.jsx", () => {
    const repetidos = RUTAS_HEREDADAS.filter(({ desde }) => fuenteDeApp.includes(`path="${desde}"`));

    expect(repetidos).toEqual([]);
  });

  it("el router monta los alias desde la tabla", () => {
    expect(fuenteDeApp).toContain("RUTAS_HEREDADAS.map");
  });

  it("no hay dos alias iguales", () => {
    expect(desdeDeLaTabla.size).toBe(RUTAS_HEREDADAS.length);
  });

  it("cada alias documenta por qué sigue vivo", () => {
    const sinNota = RUTAS_HEREDADAS.filter(({ nota }) => typeof nota !== "string" || nota.trim().length < 20);

    expect(sinNota.map(({ desde }) => desde)).toEqual([]);
  });
});

describe("cada alias apunta a una ruta que existe", () => {
  it("el destino está declarado en el router (o es otro alias, nunca un fantasma)", () => {
    const muertos = RUTAS_HEREDADAS.filter(
      ({ hacia }) => !patronesDeclarados.has(patron(hacia)) && !desdeDeLaTabla.has(sinHash(hacia))
    );

    expect(muertos.map(({ desde, hacia }) => `${desde} → ${hacia}`)).toEqual([]);
  });

  it("un alias no encadena con otro alias: el destino es la ruta definitiva", () => {
    const encadenados = RUTAS_HEREDADAS.filter(({ hacia }) => desdeDeLaTabla.has(sinHash(hacia)));

    expect(encadenados.map(({ desde }) => desde)).toEqual([]);
  });

  it("todo alias de familia reenvía el mismo parámetro en el destino", () => {
    const perdidos = RUTAS_HEREDADAS.filter(({ desde, hacia }) => {
      const parametro = parametroDeAlias(desde);

      return parametro !== null && !String(hacia).includes(`:${parametro}`);
    });

    expect(perdidos.map(({ desde }) => desde)).toEqual([]);
  });
});

describe("la sección activa del alias es la de su destino", () => {
  it("ningún alias se queda sin la sección que su destino sí tiene", () => {
    const descuadrados = RUTAS_HEREDADAS.map(({ desde, hacia }) => ({
      desde,
      obtenido: getCurrentSection(desdeConValores(desde)),
      esperado: getCurrentSection(sinHash(hacia))
    })).filter(({ obtenido, esperado }) => obtenido !== esperado);

    expect(descuadrados).toEqual([]);
  });

  it("las dos familias que el modelo había perdido resuelven su sección", () => {
    // Regresión literal del bug: las dos devolvían "".
    expect(getCurrentSection("/u/ana")).toBe("profile");
    expect(getCurrentSection("/historias")).toBe("");
    expect(getCurrentSection("/stories/archive")).toBe("");
  });
});

describe("destinoDeAlias sustituye los parámetros y respeta el hash", () => {
  it("rellena el parámetro", () => {
    expect(destinoDeAlias("/profile/:username", { username: "ana" })).toBe("/profile/ana");
  });

  it("un parámetro ausente no deja `:username` en la barra de direcciones", () => {
    expect(destinoDeAlias("/profile/:username", {})).toBe("/profile/");
  });

  it("las rutas sin parámetros y con hash salen intactas", () => {
    expect(destinoDeAlias("/settings#privacy", {})).toBe("/settings#privacy");
    expect(destinoDeAlias("/home")).toBe("/home");
  });

  it("el prefijo de la tabla sale del propio alias", () => {
    expect(prefijoDeAlias("/u/:username")).toBe("/u/");
    expect(prefijoDeAlias("/users/:id")).toBe("/users/");
    expect(prefijoDeAlias("/feed")).toBeNull();
  });
});

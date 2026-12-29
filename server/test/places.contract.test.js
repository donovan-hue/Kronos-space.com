const test = require("node:test");
const assert = require("node:assert/strict");

const places = require("../src/modules/places/places.routes");

test("un lugar del mapa conserva nombre, cadena de sitio y enlace a Google Maps", () => {
  const lugar = places.construirLugar({
    osm_type: "node",
    osm_id: 123,
    lat: "20.6534",
    lon: "-105.2253",
    name: "Playa Las Glorias",
    display_name: "Playa Las Glorias, Puerto Vallarta, Jalisco, México",
    address: {
      neighbourhood: "Las Glorias",
      city: "Puerto Vallarta",
      state: "Jalisco",
      country: "México"
    }
  });

  assert.equal(lugar.nombre, "Playa Las Glorias");
  // Los pueblos de alrededor, en orden y sin repetir.
  assert.deepEqual(lugar.cadena, ["Las Glorias", "Puerto Vallarta", "Jalisco", "México"]);
  assert.equal(lugar.lat, 20.6534);
  assert.equal(lugar.lon, -105.2253);
  assert.match(lugar.googleUrl, /^https:\/\/www\.google\.com\/maps\/search\/\?api=1&query=20\.6534%2C-105\.2253$/);
});

test("sin coordenadas válidas no hay lugar: no se inventa uno", () => {
  assert.equal(places.construirLugar(null), null);
  assert.equal(places.construirLugar({ lat: "no", lon: "tampoco", name: "X" }), null);
  // Fuera del planeta.
  assert.equal(places.construirLugar({ lat: "120", lon: "10", name: "X" }), null);
  assert.equal(places.construirLugar({ lat: "10", lon: "10" }), null);
});

test("las dos rutas de lugares existen y piden sesión", () => {
  const rutas = places.stack.filter((capa) => capa.route).map((capa) => capa.route.path);
  assert.ok(rutas.includes("/search"));
  assert.ok(rutas.includes("/aqui"));

  for (const ruta of places.stack.filter((capa) => capa.route)) {
    const nombres = ruta.route.stack.map((paso) => paso.name);
    assert.ok(nombres.length >= 3, `${ruta.route.path} debe llevar auth, requireUser y su manejador`);
  }
});

test("la consulta se recorta y se exige un mínimo de letras", () => {
  assert.equal(places.parseConsulta("  playa  "), "playa");
  assert.equal(places.parseConsulta("x".repeat(200)).length, 80);
  assert.equal(places.parseConsulta(undefined), "");
});

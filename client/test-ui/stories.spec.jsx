import React from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import StoriesBar from "../src/features/social/stories/StoriesBar";
import StoryCreator from "../src/features/social/stories/StoryCreator";
import StoryArchive from "../src/features/social/stories/StoryArchive";
import * as storiesService from "../src/services/storiesService";
import * as postsService from "../src/services/postsService";
import * as circlesService from "../src/services/circlesService";
import * as authStorage from "../src/services/authStorage";
import * as usersService from "../src/services/usersService";
import * as discoveryService from "../src/services/discoveryService";
import * as placesService from "../src/services/placesService";

vi.mock("../src/services/storiesService", () => ({
  createStory: vi.fn(),
  deleteStory: vi.fn(),
  getMyStoryArchive: vi.fn(),
  getStoryReplies: vi.fn(),
  getStoryTray: vi.fn(),
  getStoryViewers: vi.fn(),
  markStoryViewed: vi.fn(),
  replyToStory: vi.fn(),
  // Bloque 1.3: encuesta de un sticker.
  voteStoryPoll: vi.fn()
}));

vi.mock("../src/services/musicService", () => ({
  obtenerCatalogoMusica: vi.fn(async () => ({ pistas: [], motivo: "" }))
}));

vi.mock("../src/services/postsService", () => ({
  uploadMedia: vi.fn()
}));

vi.mock("../src/services/circlesService", () => ({
  getCircles: vi.fn()
}));

vi.mock("../src/services/authStorage", () => ({
  getUser: vi.fn()
}));

vi.mock("../src/services/usersService", () => ({
  searchUsers: vi.fn()
}));

vi.mock("../src/services/discoveryService", () => ({
  getTendencias: vi.fn()
}));

vi.mock("../src/services/placesService", () => ({
  buscarLugares: vi.fn(),
  lugarAqui: vi.fn()
}));

const ME = { _id: "user-me", username: "donovan", displayName: "Donovan", avatar: "" };
const ANA = { _id: "user-ana", username: "ana", displayName: "Ana", avatar: "" };

function story(overrides = {}) {
  return {
    _id: "story-1",
    author: ANA,
    media: { url: "/uploads/media/ana.jpg", type: "image", mimeType: "image/jpeg", alt: "Playa" },
    caption: "Verano",
    audience: { type: "public" },
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 3600000).toISOString(),
    isActive: true,
    viewsCount: 0,
    repliesCount: 0,
    viewed: false,
    mine: false,
    ...overrides
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  authStorage.getUser.mockReturnValue(ME);
  storiesService.getStoryTray.mockResolvedValue([]);
  storiesService.getMyStoryArchive.mockResolvedValue({ stories: [], page: 1, total: 0, hayMas: false });
  storiesService.markStoryViewed.mockResolvedValue({ viewed: true, viewsCount: 1 });
  storiesService.getStoryReplies.mockResolvedValue([]);
  storiesService.getStoryViewers.mockResolvedValue([]);
  storiesService.replyToStory.mockResolvedValue({ repliesCount: 1 });
  storiesService.createStory.mockResolvedValue(story({ mine: true, author: ME }));
  storiesService.deleteStory.mockResolvedValue({ deleted: true });
  postsService.uploadMedia.mockResolvedValue({ url: "/uploads/media/subida.jpg", type: "image", mimeType: "image/jpeg", size: 900 });
  circlesService.getCircles.mockResolvedValue([{ _id: "circle-1", name: "Equipo" }]);
  usersService.searchUsers.mockResolvedValue({ users: [] });
  discoveryService.getTendencias.mockResolvedValue({ tendencias: [], motivo: "" });
  placesService.buscarLugares.mockResolvedValue({ lugares: [], motivo: "" });
  placesService.lugarAqui.mockResolvedValue({ lugar: null, motivo: "" });
});

afterEach(() => cleanup());

test("la bandeja muestra la historia propia y las de quien sigo, con anillo si hay sin ver", async () => {
  storiesService.getStoryTray.mockResolvedValue([
    { author: ME, stories: [story({ _id: "own-1", mine: true, author: ME, viewed: true })], hasUnseen: false, latestAt: new Date().toISOString() },
    { author: ANA, stories: [story({ _id: "ana-1" })], hasUnseen: true, latestAt: new Date().toISOString() }
  ]);

  render(
    <MemoryRouter>
      <StoriesBar />
    </MemoryRouter>
  );

  expect(await screen.findByRole("button", { name: "Tu historia" })).toBeTruthy();
  const anaTile = screen.getByRole("button", { name: "Historias de Ana" });
  expect(anaTile.querySelector(".k-story-ring").className).toContain("is-unseen");
  expect(screen.getByRole("link", { name: "Archivo de historias" })).toBeTruthy();
});

test("el visor marca la historia como vista, navega y responde en privado", async () => {
  const anaStory = story({ _id: "ana-1" });
  storiesService.getStoryTray.mockResolvedValue([
    { author: ANA, stories: [anaStory, story({ _id: "ana-2", caption: "Segunda" })], hasUnseen: true, latestAt: new Date().toISOString() }
  ]);

  render(
    <MemoryRouter>
      <StoriesBar />
    </MemoryRouter>
  );

  fireEvent.click(await screen.findByRole("button", { name: "Historias de Ana" }));

  await waitFor(() => expect(storiesService.markStoryViewed).toHaveBeenCalledWith("ana-1"));
  expect(await screen.findByRole("dialog", { name: "Historia de Ana" })).toBeTruthy();
  expect(screen.getByAltText("Playa")).toBeTruthy();
  expect(screen.getByText("Verano")).toBeTruthy();

  // Navegación manual entre historias del mismo autor.
  fireEvent.click(screen.getByRole("button", { name: "Siguiente historia" }));
  expect(await screen.findByText("Segunda")).toBeTruthy();

  // Respuesta privada.
  fireEvent.change(screen.getByLabelText("Responder a ana"), { target: { value: "¡Qué bonita foto!" } });
  fireEvent.click(screen.getByRole("button", { name: "Responder" }));
  await waitFor(() => expect(storiesService.replyToStory).toHaveBeenCalledWith("ana-2", "¡Qué bonita foto!"));
  expect(await screen.findByText("Respuesta enviada.")).toBeTruthy();
});

test("la historia ocupa la pantalla y respeta el encuadre guardado", async () => {
  storiesService.getStoryTray.mockResolvedValue([
    {
      author: ANA,
      stories: [story({ _id: "ana-encuadre", media: { url: "/uploads/media/ana.jpg", type: "image", mimeType: "image/jpeg", alt: "Playa", focalPoint: { x: 0.25, y: 0.8 } } })],
      hasUnseen: true,
      latestAt: new Date().toISOString()
    }
  ]);

  render(
    <MemoryRouter>
      <StoriesBar />
    </MemoryRouter>
  );

  fireEvent.click(await screen.findByRole("button", { name: "Historias de Ana" }));

  const foto = await screen.findByAltText("Playa");
  // Pantalla completa: cubre el marco, no la cajita con bandas negras.
  expect(foto.style.objectFit).toBe("cover");
  expect(foto.style.width).toBe("100%");
  expect(foto.style.height).toBe("100%");
  // Y el punto elegido al crearla es el que queda centrado.
  expect(foto.style.objectPosition).toBe("25% 80%");
});

test("el visor del autor muestra actividad, carga respuestas y elimina con confirmación", async () => {
  const own = story({ _id: "own-1", mine: true, author: ME, viewed: true, viewsCount: 3, repliesCount: 1 });
  storiesService.getStoryTray.mockResolvedValue([
    { author: ME, stories: [own], hasUnseen: false, latestAt: new Date().toISOString() }
  ]);
  storiesService.getStoryReplies.mockResolvedValue([
    { user: ANA, text: "Me encanta", createdAt: new Date().toISOString() }
  ]);
  storiesService.getStoryViewers.mockResolvedValue([
    { _id: ANA._id, username: "ana", displayName: "Ana", avatar: "", viewedAt: new Date().toISOString() }
  ]);

  render(
    <MemoryRouter>
      <StoriesBar />
    </MemoryRouter>
  );

  fireEvent.click(await screen.findByRole("button", { name: "Tu historia" }));
  expect(await screen.findByRole("dialog", { name: "Historia de Donovan" })).toBeTruthy();
  expect(screen.queryByLabelText("Responder a donovan")).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "3 vistas · 1 respuesta" }));
  expect(await screen.findByText("Me encanta")).toBeTruthy();
  // "Ana" aparece como autora de la respuesta y como espectadora.
  expect((await screen.findAllByText("Ana")).length).toBeGreaterThanOrEqual(2);

  fireEvent.click(screen.getByRole("button", { name: "Eliminar historia" }));
  fireEvent.click(await screen.findByRole("button", { name: "Sí, eliminar" }));
  await waitFor(() => expect(storiesService.deleteStory).toHaveBeenCalledWith("own-1"));
});

test("el creador sube la media real y publica con audiencia de círculo", async () => {
  render(
    <MemoryRouter>
      <StoryCreator open onClose={vi.fn()} onCreated={vi.fn()} />
    </MemoryRouter>
  );

  const file = new File(["imagen"], "historia.jpg", { type: "image/jpeg" });
  fireEvent.change(screen.getByLabelText("Imagen o video de la historia"), { target: { files: [file] } });

  // El creador va en dos pasos: el medio primero y los detalles después.
  fireEvent.click(screen.getByRole("button", { name: "Siguiente" }));

  fireEvent.change(screen.getByLabelText("Texto alternativo", { exact: false }), { target: { value: "Un atardecer" } });
  fireEvent.change(screen.getByLabelText("Texto de la historia", { exact: false }), { target: { value: "Buenas noches" } });
  // La audiencia vive en el icono del planeta, no en un desplegable suelto.
  fireEvent.click(screen.getByRole("button", { name: "Audiencia: Todo el mundo" }));
  fireEvent.click(screen.getByRole("button", { name: "Un círculo" }));
  // Esperar a que la lista de círculos esté cargada: si se cambia el valor
  // antes de que exista la opción, el <select> se queda vacío y la publicación
  // se detiene sin subir nada (era el fallo intermitente en un CI cargado).
  const selectorCirculo = await screen.findByLabelText("Círculo de la historia");
  await screen.findByRole("option", { name: "Equipo" });
  fireEvent.change(selectorCirculo, { target: { value: "circle-1" } });

  fireEvent.click(screen.getByRole("button", { name: "Publicar historia" }));

  await waitFor(() => expect(postsService.uploadMedia).toHaveBeenCalledWith(file));
  await waitFor(() =>
    expect(storiesService.createStory).toHaveBeenCalledWith({
      media: { url: "/uploads/media/subida.jpg", type: "image", mimeType: "image/jpeg", size: 900, alt: "Un atardecer" },
      caption: "Buenas noches",
      // Bloque 1.3: la historia puede llevar stickers y música. Aquí no se
      // eligió ninguno, así que viaja la lista vacía y ninguna pista.
      stickers: [],
      audience: { type: "circle", circleId: "circle-1" },
      interactions: "everyone"
    })
  );
});

test("el creador exige archivo y no publica sin él", async () => {
  render(
    <MemoryRouter>
      <StoryCreator open onClose={vi.fn()} onCreated={vi.fn()} />
    </MemoryRouter>
  );

  // Sin archivo no se puede pasar al segundo paso, y menos publicar.
  fireEvent.click(screen.getByRole("button", { name: "Siguiente" }));
  expect(await screen.findByText("Elige una imagen o un video para tu historia.")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Publicar historia" })).toBeNull();
  expect(postsService.uploadMedia).not.toHaveBeenCalled();
});

test("la vista previa de la historia no es el selector de archivos", async () => {
  const crear = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:historia");

  render(
    <MemoryRouter>
      <StoryCreator open onClose={vi.fn()} onCreated={vi.fn()} />
    </MemoryRouter>
  );

  const file = new File(["imagen"], "historia.jpg", { type: "image/jpeg" });
  fireEvent.change(screen.getByLabelText("Imagen o video de la historia"), { target: { files: [file] } });

  // Antes la foto de vista previa *era* el `<label>` del input: tocarla volvía
  // a abrir la galería y no se podía mirar. Ahora el cambio de archivo va aparte.
  const vista = await screen.findByAltText("Vista previa de la historia");
  expect(vista.closest("label")).toBeNull();
  expect(screen.getByText("Cambiar imagen o video")).toBeTruthy();
  expect(screen.getByLabelText("Zoom de la imagen")).toBeTruthy();
  // Pantalla completa: la foto llena la pantalla en vez de un cuadrito.
  expect(vista.style.objectFit).toBe("cover");

  crear.mockRestore();
});

test("un sticker se coloca en su franja y viaja con la historia", async () => {
  storiesService.createStory.mockResolvedValue(story({ mine: true, author: ME }));

  render(
    <MemoryRouter>
      <StoryCreator open onClose={vi.fn()} onCreated={vi.fn()} />
    </MemoryRouter>
  );

  const file = new File(["imagen"], "historia.jpg", { type: "image/jpeg" });
  fireEvent.change(screen.getByLabelText("Imagen o video de la historia"), { target: { files: [file] } });

  // Cada icono del raíl abre lo suyo: «Etiqueta» trae su barra.
  fireEvent.click(screen.getByRole("button", { name: "Etiqueta" }));
  const barraEtiqueta = screen.getByLabelText("Escribir etiqueta");
  fireEvent.change(barraEtiqueta, { target: { value: "noche" } });
  fireEvent.keyDown(barraEtiqueta, { key: "Enter" });

  // Arrastrar no se puede probar en jsdom, pero las flechas hacen lo mismo y
  // dicen en qué franja está el sticker.
  fireEvent.click(screen.getByRole("button", { name: "Subir sticker noche" }));
  expect(screen.getByText(/· arriba/)).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Siguiente" }));
  fireEvent.click(screen.getByRole("button", { name: "Publicar historia" }));

  await waitFor(() =>
    expect(storiesService.createStory).toHaveBeenCalledWith(
      expect.objectContaining({
        stickers: [{ type: "hashtag", text: "noche", position: "arriba" }]
      })
    )
  );
});

test("cada icono abre su panel y solo eso: sin textos ni botones de otras secciones", async () => {
  render(
    <MemoryRouter>
      <StoryCreator open onClose={vi.fn()} onCreated={vi.fn()} />
    </MemoryRouter>
  );

  const file = new File(["imagen"], "historia.jpg", { type: "image/jpeg" });
  fireEvent.change(screen.getByLabelText("Imagen o video de la historia"), { target: { files: [file] } });

  fireEvent.click(screen.getByRole("button", { name: "Emojis" }));

  // Solo el banco de emojis: ni la explicación de franjas, ni el buscador de
  // menciones, ni el campo de etiqueta, ni el botón «Añadir» de otra sección.
  expect(screen.getByRole("group", { name: "Banco de emojis" })).toBeTruthy();
  expect(screen.queryByText(/Tres franjas/)).toBeNull();
  expect(screen.queryByLabelText("Buscar amigo para mencionar")).toBeNull();
  expect(screen.queryByLabelText("Escribir etiqueta")).toBeNull();
  expect(screen.queryByRole("button", { name: "Añadir" })).toBeNull();
  // El icono de la encuesta ya no está.
  expect(screen.queryByRole("button", { name: "Encuesta" })).toBeNull();
  // Y los emojis salen en cuadrícula, no uno debajo de otro.
  expect(screen.getAllByRole("button", { name: /Añadir emoji/ }).length).toBeGreaterThan(20);

  fireEvent.click(screen.getByRole("button", { name: "Mención" }));
  expect(screen.getByLabelText("Buscar amigo para mencionar")).toBeTruthy();
  expect(screen.queryByRole("group", { name: "Banco de emojis" })).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Etiqueta" }));
  // El icono # trae barra para escribir la etiqueta propia…
  expect(screen.getByLabelText("Escribir etiqueta")).toBeTruthy();
  expect(screen.queryByLabelText("Buscar amigo para mencionar")).toBeNull();
  // …y recomendaciones para tocar debajo (sin datos aún, sugerencias).
  expect(await screen.findByRole("group", { name: "Etiquetas sugeridas" })).toBeTruthy();
});

test("el icono de ubicación busca el lugar en el mapa y lo pone en la historia", async () => {
  placesService.buscarLugares.mockResolvedValue({
    lugares: [
      {
        id: "n123",
        nombre: "Playa Las Glorias",
        direccion: "Playa Las Glorias, Puerto Vallarta, Jalisco, México",
        cadena: ["Las Glorias", "Puerto Vallarta", "Jalisco", "México"],
        lat: 20.6534,
        lon: -105.2253,
        googleUrl: "https://www.google.com/maps/search/?api=1&query=20.6534%2C-105.2253"
      }
    ],
    motivo: ""
  });

  render(
    <MemoryRouter>
      <StoryCreator open onClose={vi.fn()} onCreated={vi.fn()} />
    </MemoryRouter>
  );

  const file = new File(["imagen"], "historia.jpg", { type: "image/jpeg" });
  fireEvent.change(screen.getByLabelText("Imagen o video de la historia"), { target: { files: [file] } });

  fireEvent.click(screen.getByRole("button", { name: "Ubicación" }));
  const barra = screen.getByLabelText("Buscar lugar o dirección");
  fireEvent.change(barra, { target: { value: "playa" } });

  await waitFor(() => expect(placesService.buscarLugares).toHaveBeenCalledWith("playa", {}), { timeout: 3000 });

  // El resultado trae el pueblo y la cadena del sitio, como en el mapa.
  const opcion = await screen.findByRole("button", { name: "Elegir lugar Playa Las Glorias" });
  expect(screen.getByText("Las Glorias · Puerto Vallarta · Jalisco · México")).toBeTruthy();
  fireEvent.click(opcion);

  expect(screen.getByRole("button", { name: "Mover sticker Playa Las Glorias, Puerto Vallarta" })).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Siguiente" }));
  fireEvent.click(screen.getByRole("button", { name: "Publicar historia" }));

  await waitFor(() =>
    expect(storiesService.createStory).toHaveBeenCalledWith(
      expect.objectContaining({
        stickers: [
          { type: "location", text: "Playa Las Glorias, Puerto Vallarta", position: "centro", lat: 20.6534, lon: -105.2253 }
        ]
      })
    )
  );
});

test("se elige un resultado a mano y se ve en la historia aunque no haya foto", async () => {
  placesService.buscarLugares.mockResolvedValue({
    lugares: [{ id: "n7", nombre: "Tlaquepaque", cadena: ["Tlaquepaque", "Jalisco", "México"], lat: 20.64, lon: -103.31 }],
    motivo: ""
  });

  // Sin subir archivo: el lugar tiene que verse igual.
  render(
    <MemoryRouter>
      <StoryCreator open onClose={vi.fn()} onCreated={vi.fn()} />
    </MemoryRouter>
  );

  fireEvent.click(screen.getByRole("button", { name: "Ubicación" }));
  fireEvent.change(screen.getByLabelText("Buscar lugar o dirección"), { target: { value: "tlaquepaque" } });

  // El botón de la barra busca; el GPS vive aparte.
  fireEvent.click(screen.getByRole("button", { name: "Buscar el lugar escrito" }));
  fireEvent.click(await screen.findByRole("button", { name: "Elegir lugar Tlaquepaque" }));

  // Se ve en la imagen y se confirma en el panel.
  expect(screen.getByRole("button", { name: "Mover sticker Tlaquepaque, Jalisco" })).toBeTruthy();
  expect(screen.getByText(/Añadido: 📍 Tlaquepaque, Jalisco/)).toBeTruthy();
});

test("la ubicación del celular sale sola al abrir Ubicación, sin botón", async () => {
  placesService.lugarAqui.mockResolvedValue({
    lugar: { id: "n1", nombre: "Tlaquepaque", cadena: ["Tlaquepaque", "Jalisco", "México"], lat: 20.64, lon: -103.31 },
    motivo: ""
  });

  const original = navigator.geolocation;
  Object.defineProperty(navigator, "geolocation", {
    configurable: true,
    value: {
      getCurrentPosition: (exito) => exito({ coords: { latitude: 20.64, longitude: -103.31 } })
    }
  });

  render(
    <MemoryRouter>
      <StoryCreator open onClose={vi.fn()} onCreated={vi.fn()} />
    </MemoryRouter>
  );

  fireEvent.click(screen.getByRole("button", { name: "Ubicación" }));

  // No hay botón de «activar»: el lugar aparece solo en la lista.
  expect(screen.queryByRole("button", { name: /ubicación de mi celular/i })).toBeNull();
  const opcion = await screen.findByRole("button", { name: "Elegir lugar Tlaquepaque" });
  expect(placesService.lugarAqui).toHaveBeenCalledWith(20.64, -103.31);

  fireEvent.click(opcion);
  expect(screen.getByRole("button", { name: "Mover sticker Tlaquepaque, Jalisco" })).toBeTruthy();

  Object.defineProperty(navigator, "geolocation", { configurable: true, value: original });
});

test("si el celular no da la ubicación, queda el buscador", async () => {
  const original = navigator.geolocation;
  Object.defineProperty(navigator, "geolocation", {
    configurable: true,
    value: { getCurrentPosition: (_exito, fallo) => fallo(new Error("sin permiso")) }
  });

  render(
    <MemoryRouter>
      <StoryCreator open onClose={vi.fn()} onCreated={vi.fn()} />
    </MemoryRouter>
  );

  fireEvent.click(screen.getByRole("button", { name: "Ubicación" }));

  // Sin permiso no se regaña: la barra sigue ahí para escribir el lugar.
  expect(screen.getByLabelText("Buscar lugar o dirección")).toBeTruthy();
  expect(screen.queryByText(/sin permiso/i)).toBeNull();

  Object.defineProperty(navigator, "geolocation", { configurable: true, value: original });
});

test("el icono # abre la barra para escribir la etiqueta y la añade al pulsar Añadir", async () => {
  render(
    <MemoryRouter>
      <StoryCreator open onClose={vi.fn()} onCreated={vi.fn()} />
    </MemoryRouter>
  );

  const file = new File(["imagen"], "historia.jpg", { type: "image/jpeg" });
  fireEvent.change(screen.getByLabelText("Imagen o video de la historia"), { target: { files: [file] } });

  fireEvent.click(screen.getByRole("button", { name: "Etiqueta" }));
  const barra = screen.getByLabelText("Escribir etiqueta");
  // La barra nace vacía y sin texto de relleno.
  expect(barra.value).toBe("");
  expect(barra.getAttribute("placeholder")).toBeNull();

  fireEvent.change(barra, { target: { value: "playa" } });
  fireEvent.click(screen.getByRole("button", { name: "Añadir la etiqueta escrita" }));

  expect(screen.getByRole("button", { name: "Mover sticker playa" })).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Siguiente" }));
  fireEvent.click(screen.getByRole("button", { name: "Publicar historia" }));

  await waitFor(() =>
    expect(storiesService.createStory).toHaveBeenCalledWith(
      expect.objectContaining({ stickers: [{ type: "hashtag", text: "playa", position: "centro" }] })
    )
  );
});

test("el texto se escribe sobre la imagen con el tipo de letra elegido", async () => {
  render(
    <MemoryRouter>
      <StoryCreator open onClose={vi.fn()} onCreated={vi.fn()} />
    </MemoryRouter>
  );

  const file = new File(["imagen"], "historia.jpg", { type: "image/jpeg" });
  fireEvent.change(screen.getByLabelText("Imagen o video de la historia"), { target: { files: [file] } });

  fireEvent.click(screen.getByRole("button", { name: "Texto" }));
  const editor = screen.getByLabelText("Texto sobre la imagen");
  expect(editor.getAttribute("placeholder")).toBeNull();
  expect(editor.style.background).toBe("transparent");

  fireEvent.click(screen.getByRole("button", { name: "Letra Manuscrita" }));
  expect(screen.getByRole("button", { name: "Letra Manuscrita" }).getAttribute("aria-pressed")).toBe("true");

  fireEvent.change(editor, { target: { value: "buenas noches" } });
  fireEvent.keyDown(editor, { key: "Enter" });

  fireEvent.click(screen.getByRole("button", { name: "Siguiente" }));
  fireEvent.click(screen.getByRole("button", { name: "Publicar historia" }));

  await waitFor(() =>
    expect(storiesService.createStory).toHaveBeenCalledWith(
      expect.objectContaining({ stickers: [{ type: "texto", text: "buenas noches", position: "centro", fuente: "manuscrita" }] })
    )
  );
});

test("las etiquetas recomendadas se ordenan por alcance y se añaden con un toque", async () => {
  discoveryService.getTendencias.mockResolvedValue({
    tendencias: [
      { tag: "musica", label: "#musica", autores: 12, publicaciones: 30, ruta: "/hashtag/musica" },
      { tag: "noche", label: "#noche", autores: 4, publicaciones: 7, ruta: "/hashtag/noche" }
    ],
    motivo: ""
  });

  render(
    <MemoryRouter>
      <StoryCreator open onClose={vi.fn()} onCreated={vi.fn()} />
    </MemoryRouter>
  );

  const file = new File(["imagen"], "historia.jpg", { type: "image/jpeg" });
  fireEvent.change(screen.getByLabelText("Imagen o video de la historia"), { target: { files: [file] } });

  fireEvent.click(screen.getByRole("button", { name: "Etiqueta" }));
  // El alcance sale del servidor: personas y publicaciones, sin inventarlo.
  await waitFor(() => expect(discoveryService.getTendencias).toHaveBeenCalled());
  expect(screen.getByRole("group", { name: "Etiquetas recomendadas por alcance" })).toBeTruthy();
  expect(screen.getByText(/12 personas · 30 publicaciones/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Añadir etiqueta musica" }));

  expect(screen.getByRole("button", { name: "Mover sticker musica" })).toBeTruthy();
});

test("el banco de emojis añade un sticker que viaja con la historia", async () => {
  render(
    <MemoryRouter>
      <StoryCreator open onClose={vi.fn()} onCreated={vi.fn()} />
    </MemoryRouter>
  );

  const file = new File(["imagen"], "historia.jpg", { type: "image/jpeg" });
  fireEvent.change(screen.getByLabelText("Imagen o video de la historia"), { target: { files: [file] } });

  fireEvent.click(screen.getByRole("button", { name: "Emojis" }));
  fireEvent.click(screen.getByRole("button", { name: "Añadir emoji 🔥" }));

  expect(screen.getByRole("button", { name: "Mover sticker 🔥" })).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Siguiente" }));
  fireEvent.click(screen.getByRole("button", { name: "Publicar historia" }));

  await waitFor(() =>
    expect(storiesService.createStory).toHaveBeenCalledWith(
      expect.objectContaining({ stickers: [{ type: "emoji", text: "🔥", position: "centro" }] })
    )
  );
});

test("mencionar es buscar al amigo y elegirlo, no escribirse el usuario", async () => {
  usersService.searchUsers.mockResolvedValue({
    users: [{ _id: "user-ana", username: "ana", displayName: "Ana" }]
  });

  render(
    <MemoryRouter>
      <StoryCreator open onClose={vi.fn()} onCreated={vi.fn()} />
    </MemoryRouter>
  );

  const file = new File(["imagen"], "historia.jpg", { type: "image/jpeg" });
  fireEvent.change(screen.getByLabelText("Imagen o video de la historia"), { target: { files: [file] } });

  fireEvent.click(screen.getByRole("button", { name: "Mención" }));
  fireEvent.change(screen.getByLabelText("Buscar amigo para mencionar"), { target: { value: "an" } });

  // La lista sale del buscador de usuarios, no de la memoria de quien publica.
  fireEvent.click(await screen.findByRole("button", { name: "Mencionar a ana" }));

  expect(usersService.searchUsers).toHaveBeenCalledWith("an");
  expect(screen.getByRole("button", { name: "Mover sticker ana" })).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Siguiente" }));
  fireEvent.click(screen.getByRole("button", { name: "Publicar historia" }));

  await waitFor(() =>
    expect(storiesService.createStory).toHaveBeenCalledWith(
      expect.objectContaining({ stickers: [{ type: "mention", text: "ana", position: "centro" }] })
    )
  );
});

test("el archivo personal lista activas y expiradas, y elimina con confirmación", async () => {
  storiesService.getMyStoryArchive.mockResolvedValue({
    stories: [
      story({ _id: "a-1", mine: true, author: ME, isActive: true, viewsCount: 2, repliesCount: 1 }),
      story({ _id: "a-2", mine: true, author: ME, isActive: false, viewed: true, viewsCount: 5 })
    ],
    page: 1,
    total: 2,
    hayMas: false
  });

  render(
    <MemoryRouter>
      <StoryArchive />
    </MemoryRouter>
  );

  // El encabezado dice «N de M»: con total se sabe si faltan historias, que es
  // justo lo que antes no se podía distinguir.
  expect(await screen.findByText(/2 de 2 historias/)).toBeTruthy();
  expect(screen.getByText(/1 activa\. Las expiradas solo las ves tú\./)).toBeTruthy();
  expect(screen.getByText("Activa")).toBeTruthy();
  expect(screen.getByText("Expirada")).toBeTruthy();

  fireEvent.click(screen.getAllByRole("button", { name: /^Eliminar historia del/ })[0]);
  fireEvent.click(await screen.findByRole("button", { name: "Sí, eliminar" }));
  await waitFor(() => expect(storiesService.deleteStory).toHaveBeenCalledWith("a-1"));
  // El total baja con el borrado: si no, diría «1 de 2» tras eliminar una.
  expect(await screen.findByText(/1 de 1 historia/)).toBeTruthy();
});

/* ============================================================
   1.3 — stickers: mención, etiqueta y encuesta (26-11-05)
   ============================================================ */

const { default: StoryOverlays } = await import("../src/features/social/stories/StoryOverlays");

test("una mención y una etiqueta son enlaces reales, no texto muerto", () => {
  render(
    <MemoryRouter>
      <StoryOverlays
        muted={false}
        story={{
          ...story(),
          stickers: [
            { type: "mention", text: "ana", position: "arriba" },
            { type: "hashtag", text: "noche", position: "abajo" }
          ]
        }}
      />
    </MemoryRouter>
  );
  expect(screen.getByRole("link", { name: "@ana" }).getAttribute("href")).toBe("/profile/ana");
  expect(screen.getByRole("link", { name: "#noche" }).getAttribute("href")).toBe("/hashtag/noche");
});

test("la encuesta enseña opciones antes de votar y resultado después", async () => {
  storiesService.voteStoryPoll.mockResolvedValue({
    options: [{ label: "Sí", votesCount: 3 }, { label: "No", votesCount: 1 }],
    totalVotes: 4,
    myVote: 0
  });
  render(
    <MemoryRouter>
      <StoryOverlays
        muted={false}
        story={{
          ...story(),
          stickers: [{ type: "poll", text: "¿Vienes?", position: "centro", options: [{ label: "Sí", votesCount: 0 }, { label: "No", votesCount: 0 }], totalVotes: 0, myVote: null }]
        }}
      />
    </MemoryRouter>
  );
  // Antes de votar no se destripa el resultado.
  expect(screen.queryByText("75%")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Sí" }));
  await waitFor(() => expect(storiesService.voteStoryPoll).toHaveBeenCalledWith("story-1", 0, 0));
  expect(await screen.findByText("75%")).toBeTruthy();
  expect(screen.getByText("4 votos")).toBeTruthy();
});

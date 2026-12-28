import React from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import Pulse from "../src/features/pulse/Pulse";
import * as pulseService from "../src/services/pulseService";
import * as authStorage from "../src/services/authStorage";

vi.mock("../src/services/pulseService", () => ({
  getPulseSession: vi.fn(),
  markPostSeen: vi.fn(),
  signalPost: vi.fn(),
  getMySignals: vi.fn()
}));

vi.mock("../src/services/authStorage", () => ({
  getUser: vi.fn()
}));

function post(overrides = {}) {
  return {
    _id: "post-1",
    author: { _id: "u1", username: "ana", displayName: "Ana", avatar: "" },
    content: "Publicación del pulso",
    media: { url: "", type: "" },
    mediaItems: [],
    commentsCount: 0,
    recommendationReason: "Reciente en tu red",
    ...overrides
  };
}

function session(posts) {
  return { posts, sessionSize: posts.length, limit: 8, completed: posts.length === 0, moreTags: [], lessTags: [] };
}

beforeEach(() => {
  vi.resetAllMocks();
  authStorage.getUser.mockReturnValue({ _id: "user-me", username: "donovan" });
  pulseService.getPulseSession.mockResolvedValue(session([post()]));
  pulseService.markPostSeen.mockResolvedValue({ seen: true });
  pulseService.signalPost.mockResolvedValue({ signaled: true, tags: ["arte"], direction: "more" });
  pulseService.getMySignals.mockResolvedValue([]);
});

afterEach(() => cleanup());

test("la sesión muestra una publicación a la vez con su explicación", async () => {
  render(
    <MemoryRouter>
      <Pulse />
    </MemoryRouter>
  );

  expect(await screen.findByText("Publicación del pulso")).toBeTruthy();
  expect(screen.getByText("Por qué aparece: Reciente en tu red")).toBeTruthy();
  expect(screen.getByText("1 de 1")).toBeTruthy();
  expect(screen.getByRole("button", { name: /Visto · siguiente/ })).toBeTruthy();
});

test("marcar visto avanza y termina la sesión con fin explícito", async () => {
  pulseService.getPulseSession.mockResolvedValue(session([
    post(),
    post({ _id: "post-2", content: "Segunda del pulso" })
  ]));

  render(
    <MemoryRouter>
      <Pulse />
    </MemoryRouter>
  );

  fireEvent.click(await screen.findByRole("button", { name: /Visto · siguiente/ }));
  await waitFor(() => expect(pulseService.markPostSeen).toHaveBeenCalledWith("post-1"));
  expect(await screen.findByText("Segunda del pulso")).toBeTruthy();
  expect(screen.getByText("2 de 2")).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: /Visto · siguiente/ }));
  await waitFor(() => expect(pulseService.markPostSeen).toHaveBeenCalledWith("post-2"));
  expect(await screen.findByRole("heading", { name: "Sesión completa" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Empezar otra sesión" })).toBeTruthy();
});

test("las señales más/menos usan los endpoints reales y avanzan", async () => {
  render(
    <MemoryRouter>
      <Pulse />
    </MemoryRouter>
  );

  fireEvent.click(await screen.findByRole("button", { name: /Más como esto/ }));
  await waitFor(() => expect(pulseService.signalPost).toHaveBeenCalledWith("post-1", "more"));
  await waitFor(() => expect(pulseService.markPostSeen).not.toHaveBeenCalled());
  expect(await screen.findByRole("heading", { name: "Sesión completa" })).toBeTruthy();

  // La señal no marca como visto: el flujo avanza sin consumir la sesión.
});

test("la sesión vacía termina de inmediato con estado honesto", async () => {
  pulseService.getPulseSession.mockResolvedValue(session([]));

  render(
    <MemoryRouter>
      <Pulse />
    </MemoryRouter>
  );

  expect(await screen.findByRole("heading", { name: "Sin publicaciones nuevas" })).toBeTruthy();
  expect(pulseService.markPostSeen).not.toHaveBeenCalled();
});


test("un error de carga nunca se presenta como sesión completa y permite reintentar", async () => {
  pulseService.getPulseSession.mockRejectedValueOnce(new Error("sin conexión"));
  render(<MemoryRouter><Pulse /></MemoryRouter>);
  expect(await screen.findByRole("heading", { name: "No se pudo cargar la sesión" })).toBeTruthy();
  expect(screen.queryByRole("heading", { name: "Sesión completa" })).toBeNull();
  expect(screen.queryByRole("heading", { name: "Sin publicaciones nuevas" })).toBeNull();
  expect(pulseService.markPostSeen).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Reintentar sesión" }));
  expect(await screen.findByText("Publicación del pulso")).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
});

test("un fallo al marcar visto conserva la publicación y un reintento exitoso limpia el error", async () => {
  pulseService.markPostSeen.mockRejectedValueOnce(new Error("sin conexión"));
  render(<MemoryRouter><Pulse /></MemoryRouter>);
  fireEvent.click(await screen.findByRole("button", { name: /Visto · siguiente/ }));
  expect(await screen.findByRole("alert")).toBeTruthy();
  expect(screen.getByText("Publicación del pulso")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /Visto · siguiente/ }));
  expect(await screen.findByRole("heading", { name: "Sesión completa" })).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
});

test("una nueva sesión fallida no reutiliza el estado de éxito de la anterior", async () => {
  render(<MemoryRouter><Pulse /></MemoryRouter>);
  fireEvent.click(await screen.findByRole("button", { name: /Visto · siguiente/ }));
  await screen.findByRole("heading", { name: "Sesión completa" });
  pulseService.getPulseSession.mockRejectedValueOnce(new Error("sin conexión"));
  fireEvent.click(screen.getByRole("button", { name: "Empezar otra sesión" }));
  expect(await screen.findByRole("heading", { name: "No se pudo cargar la sesión" })).toBeTruthy();
  expect(screen.queryByRole("heading", { name: "Sesión completa" })).toBeNull();
});

// D-04: no sustituir el historial real por las etiquetas de la sesión.
test("muestra señales guardadas de ambas direcciones y permite ocultarlas", async () => {
  pulseService.getMySignals.mockResolvedValue([{ _id: "1", tag: "arte", direction: "more" }, { _id: "2", tag: "comida", direction: "less" }]);
  render(<MemoryRouter><Pulse /></MemoryRouter>);
  fireEvent.click(screen.getByRole("button", { name: "Ver mis señales" }));
  expect(await screen.findByText("#arte · Más como esto")).toBeTruthy();
  expect(screen.getByText("#comida · Menos como esto")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Ocultar mis señales" }));
  expect(screen.queryByText("#arte · Más como esto")).toBeNull();
});

test("cuando no hay señales lo explica y ante error ofrece reintento", async () => {
  pulseService.getMySignals.mockRejectedValueOnce(new Error("sin conexión")).mockResolvedValueOnce([]);
  render(<MemoryRouter><Pulse /></MemoryRouter>);
  fireEvent.click(screen.getByRole("button", { name: "Ver mis señales" }));
  expect(await screen.findByText("No se pudieron cargar tus señales.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Reintentar señales" }));
  expect(await screen.findByText("Aún no has guardado señales.")).toBeTruthy();
});

test("actualiza las señales visibles después de guardar una preferencia", async () => {
  pulseService.getMySignals.mockResolvedValueOnce([]).mockResolvedValueOnce([{ _id: "1", tag: "arte", direction: "more" }]);
  render(<MemoryRouter><Pulse /></MemoryRouter>);
  fireEvent.click(screen.getByRole("button", { name: "Ver mis señales" }));
  await screen.findByText("Aún no has guardado señales.");
  fireEvent.click(await screen.findByRole("button", { name: /Más como esto/ }));
  expect(await screen.findByText("#arte · Más como esto")).toBeTruthy();
});

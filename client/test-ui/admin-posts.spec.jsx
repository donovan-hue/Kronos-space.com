import React from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import AdminPosts from "../src/features/admin/AdminPosts";
import * as admin from "../src/services/adminService";
import * as moderation from "../src/services/moderationService";

vi.mock("../src/services/adminService", () => ({ getAdminPosts: vi.fn() }));
vi.mock("../src/services/moderationService", () => ({ hidePostAsModerator: vi.fn(), restorePostAsModerator: vi.fn() }));
vi.mock("../src/components/feedback/ConfirmProvider", () => ({ useConfirm: () => async () => true }));

const post = { _id: "p1", content: "Una publicación", author: { username: "ana" }, moderation: { hidden: false, reason: "" } };
beforeEach(() => {
  vi.resetAllMocks();
  admin.getAdminPosts.mockResolvedValue({ posts: [post], page: 1, total: 1, hasMore: false });
  moderation.hidePostAsModerator.mockResolvedValue({ hidden: true, moderation: { reason: "regla" } });
  moderation.restorePostAsModerator.mockResolvedValue({ hidden: false });
});
afterEach(() => cleanup());

test("revisa publicaciones y oculta o restaura solo después de confirmación del servidor", async () => {
  render(<AdminPosts />);
  fireEvent.click(screen.getByRole("button", { name: "Revisar publicaciones" }));
  expect(await screen.findByText("Una publicación")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Motivo de moderación (opcional)"), { target: { value: "regla" } });
  fireEvent.click(screen.getByRole("button", { name: "Ocultar publicación" }));
  await waitFor(() => expect(moderation.hidePostAsModerator).toHaveBeenCalledWith("p1", "regla"));
  expect(await screen.findByText("Estado: Oculta por moderación")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Restaurar publicación" }));
  await waitFor(() => expect(moderation.restorePostAsModerator).toHaveBeenCalledWith("p1"));
  expect(await screen.findByText("Estado: No oculta por moderación")).toBeTruthy();
});

test("un fallo al moderar no cambia el estado", async () => {
  moderation.hidePostAsModerator.mockRejectedValue(new Error("sin red"));
  render(<AdminPosts />);
  fireEvent.click(screen.getByRole("button", { name: "Revisar publicaciones" }));
  fireEvent.click(await screen.findByRole("button", { name: "Ocultar publicación" }));
  expect(await screen.findByRole("alert")).toBeTruthy();
  expect(screen.getByText("Estado: No oculta por moderación")).toBeTruthy();
});

test("paginación y reintento consultan la página correcta", async () => {
  admin.getAdminPosts.mockResolvedValueOnce({ posts: [post], page: 1, total: 2, hasMore: true })
    .mockRejectedValueOnce(new Error("sin red"))
    .mockResolvedValueOnce({ posts: [], page: 2, total: 2, hasMore: false });
  render(<AdminPosts />);
  fireEvent.click(screen.getByRole("button", { name: "Revisar publicaciones" }));
  await screen.findByText("Una publicación");
  fireEvent.click(screen.getByRole("button", { name: "Siguiente" }));
  fireEvent.click(await screen.findByRole("button", { name: "Reintentar publicaciones" }));
  expect(await screen.findByText("No hay publicaciones en esta página.")).toBeTruthy();
  expect(admin.getAdminPosts).toHaveBeenLastCalledWith({ page: 2 });
});

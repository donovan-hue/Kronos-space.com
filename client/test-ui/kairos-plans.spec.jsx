import React from "react";
import { afterEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import KairosPlans from "../src/features/ai/KairosPlans";

vi.mock("../src/services/apiClient", () => ({ api: { get: vi.fn() } }));
import { api } from "../src/services/apiClient";

afterEach(() => { cleanup(); vi.resetAllMocks(); });

const catalog = {
  plans: [
    { id: "inicio", name: "Inicio", monthlyPriceMxn: 199, monthlyCredits: 450, videoExampleSeconds: 105, videoModels: ["heygen/heygen-video-1"], features: ["Chat, ideas y guiones"] },
    { id: "creador", name: "Creador", monthlyPriceMxn: 399, monthlyCredits: 950, videoExampleSeconds: 210, videoModels: ["bytedance/seedance-2.0-fast"], features: ["Todo lo de Inicio"] },
    { id: "pro", name: "Pro", monthlyPriceMxn: 1199, monthlyCredits: 3000, videoExampleSeconds: 690, videoModels: ["x-ai/grok-imagine-video"], features: ["Todo lo de Creador"] }
  ],
  videoExample: { note: "Solo ejemplo, no segundos adicionales." }
};

test("muestra los planes y aclara que no hay contratación ni saldo activo", async () => {
  api.get.mockResolvedValueOnce({ data: catalog });
  render(<KairosPlans />);
  expect(await screen.findByRole("heading", { name: "Inicio" })).toBeTruthy();
  expect(screen.getByText(/450 tokens Kairos/)).toBeTruthy();
  expect(screen.getByText(/950 tokens Kairos/)).toBeTruthy();
  expect(screen.getByText(/3,000 tokens Kairos/)).toBeTruthy();
  expect(screen.getByText(/\$1,199/)).toBeTruthy();
  expect(screen.getByText(/no se pueden contratar planes/)).toBeTruthy();
  expect(screen.getByText(/no segundos adicionales/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: /contratar|comprar/i })).toBeNull();
});

test("si falla el catálogo informa el error y permite reintentar", async () => {
  api.get.mockRejectedValueOnce(new Error("fallo")).mockResolvedValueOnce({ data: catalog });
  render(<KairosPlans />);
  expect(await screen.findByRole("alert")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Reintentar planes" }));
  await waitFor(() => expect(screen.getByRole("heading", { name: "Inicio" })).toBeTruthy());
});

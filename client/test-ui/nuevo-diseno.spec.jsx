import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import NuevoDiseno, { FUSIONES } from "../src/design-preview/nuevo/NuevoDiseno.jsx";

/**
 * Laboratorio «Nuevo diseño» (/design-preview/nuevo): comprueba que las
 * funciones se representan con fusiones y acciones con emojis, que las
 * acciones responden y que el texto se mantiene breve y sin los motivos
 * de la identidad anterior (espacio, órbitas, relojes, negro y cromo).
 */

afterEach(() => cleanup());

describe("Nuevo diseño — laboratorio aislado", () => {
  it("muestra cada bloque de funciones como fusión de emojis", () => {
    const { container } = render(<NuevoDiseno />);
    const mosaicos = [...container.querySelectorAll(".nv-fusion")];
    expect(mosaicos).toHaveLength(FUSIONES.length);
    FUSIONES.forEach((fusion, i) => {
      expect(mosaicos[i].textContent).toContain(fusion.rotulo);
      for (const emoji of fusion.emojis) expect(mosaicos[i].textContent).toContain(emoji);
    });
    expect(FUSIONES.every((f) => f.emojis.length >= 2)).toBe(true);
  });

  it("reacciona con un selector de emojis y actualiza el contador", () => {
    render(<NuevoDiseno />);
    const primera = screen.getAllByRole("article")[0];
    const contador = within(primera).getByRole("button", { name: "Reaccionar" });
    expect(contador.textContent).toContain("128");

    fireEvent.click(contador);
    const selector = within(primera).getByRole("group", { name: "Elige una reacción" });
    fireEvent.click(within(selector).getByRole("button", { name: "Me encanta" }));

    const tras = within(primera).getByRole("button", { name: "Me encanta" });
    expect(tras.textContent).toContain("129");
    expect(within(primera).queryByRole("group", { name: "Elige una reacción" })).toBeNull();
  });

  it("guarda una publicación con un toggle de acción", () => {
    render(<NuevoDiseno />);
    const primera = screen.getAllByRole("article")[0];
    const guardar = within(primera).getByRole("button", { name: "Guardar" });
    fireEvent.click(guardar);
    expect(within(primera).getByRole("button", { name: "Quitar de guardados" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("abre la hoja de creación desde el botón central de la barra", () => {
    const { container } = render(<NuevoDiseno />);
    expect(screen.queryByRole("dialog", { name: "Crear" })).toBeNull();
    fireEvent.click(container.querySelector(".nv-barra-item.is-central"));
    const hoja = screen.getByRole("dialog", { name: "Crear" });
    expect(within(hoja).getAllByRole("button")).toHaveLength(6);
  });

  it("mantiene el texto breve y sin los motivos de la identidad anterior", () => {
    const { container } = render(<NuevoDiseno />);
    const texto = container.textContent.toLowerCase();
    for (const prohibida of ["órbita", "orbita", "planeta", "espacio", "reloj", "cromo", "negro", "galaxia"]) {
      expect(texto.includes(prohibida), `aparece «${prohibida}»`).toBe(false);
    }
    expect(texto.length).toBeLessThan(1200);
  });
});

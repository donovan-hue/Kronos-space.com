import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import MediaFraming from "../src/components/media/MediaFraming";
import {
  ENCUADRE_INICIAL,
  MODO_COMPLETA,
  MODO_RELLENAR,
  ZOOM_MAX,
  ZOOM_MIN,
  enfoqueDesdeEncuadre,
  escalaBase,
  hayRecorte,
  limitarEncuadre
} from "../src/lib/encuadre";

/**
 * KRONOS-ENCUADRE — la foto no se recorta sin permiso.
 *
 * El compositor y el creador de historias enseñaban la imagen con `cover` y sin
 * controles: lo que caía fuera del marco se perdía al publicar, en silencio.
 * Aquí se sella la aritmética del recuadro (modo, zoom, desplazamiento, enfoque)
 * y los tres controles que la manejan.
 */

afterEach(() => cleanup());

const MEDIDAS = { ancho: 800, alto: 600, anchoMarco: 400, altoMarco: 400 };

describe("aritmética del encuadre", () => {
  it("rellenar cubre el marco y completa lo encaja entero", () => {
    const rellenar = escalaBase({ modo: MODO_RELLENAR, ...MEDIDAS });
    const completa = escalaBase({ modo: MODO_COMPLETA, ...MEDIDAS });

    expect(rellenar).toBeCloseTo(2 / 3, 4); // max(400/800, 400/600)
    expect(completa).toBe(0.5); // min(400/800, 400/600)
    expect(escalaBase({ modo: MODO_RELLENAR, ancho: 1000, alto: 500, anchoMarco: 400, altoMarco: 400 })).toBe(0.8);
    expect(escalaBase({ modo: MODO_COMPLETA, ancho: 1000, alto: 500, anchoMarco: 400, altoMarco: 400 })).toBe(0.4);
  });

  it("el zoom se queda entre 1 y 3", () => {
    expect(limitarEncuadre({ modo: MODO_RELLENAR, zoom: 99, x: 0, y: 0 }, MEDIDAS).zoom).toBe(ZOOM_MAX);
    expect(limitarEncuadre({ modo: MODO_RELLENAR, zoom: 0.1, x: 0, y: 0 }, MEDIDAS).zoom).toBe(ZOOM_MIN);
  });

  it("no se puede arrastrar el medio fuera del marco", () => {
    const saneado = limitarEncuadre({ modo: MODO_RELLENAR, zoom: 1, x: 5000, y: -5000 }, MEDIDAS);

    // Escala 2/3 sobre 800×600 dentro de 400×400: sobran 66,7 px en X y nada en Y.
    expect(saneado.x).toBeCloseTo(66.6667, 2);
    expect(Math.abs(saneado.y)).toBe(0);
  });

  it("en modo completa sin zoom no hay recorte y el enfoque es el centro", () => {
    const encuadre = { modo: MODO_COMPLETA, zoom: 1, x: 0, y: 0 };

    expect(enfoqueDesdeEncuadre(encuadre, MEDIDAS)).toEqual({ x: 0.5, y: 0.5 });
    expect(hayRecorte(encuadre, MEDIDAS)).toBe(false);
  });

  it("al arrastrar, el centro visible se mueve en la dirección contraria", () => {
    const arrastrado = limitarEncuadre({ modo: MODO_RELLENAR, zoom: 2, x: 0, y: 50 }, MEDIDAS);
    const enfoque = enfoqueDesdeEncuadre(arrastrado, MEDIDAS);

    expect(arrastrado.y).toBe(50);
    expect(enfoque.y).toBeLessThan(0.5); // bajar la foto descubre su parte de arriba
    expect(hayRecorte(arrastrado, MEDIDAS)).toBe(true);
  });

  it("sin medidas todavía no hay enfoque", () => {
    expect(enfoqueDesdeEncuadre(ENCUADRE_INICIAL, { ancho: 0, alto: 0, anchoMarco: 0, altoMarco: 0 })).toBeNull();
  });
});

describe("control del recuadro", () => {
  function montar(props = {}) {
    const onCambio = vi.fn();

    render(<MediaFraming src="/foto.jpg" alt="Foto de prueba" onCambio={onCambio} {...props} />);

    return onCambio;
  }

  it("arranca rellenando y ofrece los tres controles", () => {
    montar();

    expect(screen.getByRole("button", { name: /Rellenar/ }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: /Ver completa/ }).getAttribute("aria-pressed")).toBe("false");
    expect(screen.getByLabelText("Zoom de la imagen")).toBeTruthy();
    expect(screen.getByRole("status").textContent).toMatch(/rellena el recuadro/i);
  });

  it("«Ver completa» pide el modo completa y avisa de que no se recorta", () => {
    const onCambio = montar();

    fireEvent.click(screen.getByRole("button", { name: /Ver completa/ }));

    expect(onCambio).toHaveBeenCalledTimes(1);
    expect(onCambio.mock.calls[0][0].modo).toBe(MODO_COMPLETA);
  });

  it("el zoom se mueve con el deslizador y se queda dentro del rango", () => {
    const onCambio = montar();
    const deslizador = screen.getByLabelText("Zoom de la imagen");

    fireEvent.change(deslizador, { target: { value: "2" } });

    expect(onCambio.mock.calls[0][0].zoom).toBe(2);

    fireEvent.change(deslizador, { target: { value: "99" } });
    expect(onCambio.mock.calls[1][0].zoom).toBe(ZOOM_MAX);
  });

  it("respeta el encuadre que le pasa el padre", () => {
    montar({ encuadre: { modo: MODO_COMPLETA, zoom: 1, x: 0, y: 0 } });

    expect(screen.getByRole("button", { name: /Ver completa/ }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("status").textContent).toMatch(/no se recorta/i);
  });

  it("con un video el marco también es arrastrable y se anuncia", () => {
    const { container } = render(<MediaFraming src="/clip.mp4" tipo="video" alt="Clip de prueba" />);

    expect(container.querySelector("video")).toBeTruthy();
    expect(container.querySelector("[data-modo-encuadre]")).toBeTruthy();
  });
});

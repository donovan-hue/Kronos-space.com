import { useId } from "react";

/**
 * ICONO CROMO — el trazo de la marca, en cualquier icono.
 *
 * Los iconos de la app son de `lucide-react` (un solo trazo, 24×24). Aquí se
 * les cambia el color del trazo por el degradado cromado de la identidad
 * (blanco → plata → acero → blanco) y se les pone un halo suave, para que la
 * navegación y los controles se lean como el resto del cromo.
 *
 * No hay clases CSS nuevas: el degradado vive en un `<defs>` por icono (el
 * `useId` evita colisiones) y el halo es un `filter` en línea. Así la hoja
 * generada `kronos.css` no se toca.
 */
export default function IconoCromo({ Icono, size = 20, strokeWidth = 1.5, titulo }) {
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const gradiente = `k-cromo-${id}`;
  const halo = "drop-shadow(0 0 6px rgba(206, 206, 235, 0.35))";

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      role={titulo ? "img" : undefined}
      aria-label={titulo || undefined}
      aria-hidden={titulo ? undefined : "true"}
      focusable="false"
      style={{ display: "block", filter: halo }}
    >
      <defs>
        <linearGradient id={gradiente} x1="0" y1="0" x2="0.35" y2="1">
          <stop offset="0%" stopColor="#ffffff" />
          <stop offset="38%" stopColor="#e8e8e8" />
          <stop offset="68%" stopColor="#8a8a96" />
          <stop offset="100%" stopColor="#f5f5f5" />
        </linearGradient>
      </defs>
      <Icono
        size={24}
        strokeWidth={strokeWidth}
        stroke={`url(#${gradiente})`}
        color={`url(#${gradiente})`}
        aria-hidden="true"
      />
    </svg>
  );
}

/**
 * ICONO CROMO — el trazo de la marca, en cualquier icono.
 *
 * Los iconos de la app son de `lucide-react` (un solo trazo, 24×24). Aquí se
 * pintan en plata cromada con un halo suave, para que la navegación y los
 * controles se lean como el resto del cromo.
 *
 * Antes el trazo se pintaba con un degradado SVG (`stroke="url(#…)"`), y en la
 * práctica el icono salía a medias o invisible: un `url(...)` no es un color
 * válido para `currentColor`, que es lo que usan los iconos de lucide. Ahora el
 * color es un plata sólido y el degradado queda para los bordes de la interfaz.
 */
export default function IconoCromo({ Icono, size = 20, strokeWidth = 1.5, titulo, tono = "#e9e9f3" }) {
  return (
    <span
      style={{ display: "inline-flex", lineHeight: 0, filter: "drop-shadow(0 0 5px rgba(206, 206, 235, 0.35))" }}
      aria-hidden={titulo ? undefined : "true"}
    >
      <Icono
        size={size}
        strokeWidth={strokeWidth}
        color={tono}
        role={titulo ? "img" : undefined}
        aria-label={titulo || undefined}
        aria-hidden={titulo ? undefined : "true"}
        focusable="false"
        style={{ display: "block" }}
      />
    </span>
  );
}

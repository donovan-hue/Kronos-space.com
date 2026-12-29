import { Navigate, useParams } from "react-router-dom";

import { destinoDeAlias } from "./legacyRoutes";

/**
 * Redirección de una ruta heredada (`routes/legacyRoutes.js`).
 *
 * Sustituye a los catorce `<Navigate replace to="…">` escritos a mano y a los
 * dos componentes ad hoc (`UsernameAlias`, `ProfileIdAlias`) que había en
 * `App.jsx`: una sola pieza sirve para todos los alias, incluidos los que
 * llevan parámetro, que se reenvían tal cual al destino.
 *
 * `replace` es intencionado: el alias no debe quedar en el historial, o el
 * botón «atrás» rebotaría entre la URL vieja y la nueva.
 */
export default function AliasHeredado({ hacia }) {
  const valores = useParams();
  return <Navigate replace to={destinoDeAlias(hacia, valores)} />;
}

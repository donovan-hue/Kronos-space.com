import { useEffect, useState } from "react";
import { api } from "../../services/apiClient";

const numero = new Intl.NumberFormat("es-MX");

export default function KairosPlans() {
  const [catalogo, setCatalogo] = useState(null);
  const [error, setError] = useState(false);
  const [intento, setIntento] = useState(0);

  useEffect(() => {
    let activo = true;
    setError(false);
    api.get("/kairos/planes").then(({ data }) => {
      if (!activo) return;
      if (!Array.isArray(data?.plans)) {
        setError(true);
        return;
      }
      setCatalogo(data);
    }).catch(() => {
      if (activo) setError(true);
    });
    return () => { activo = false; };
  }, [intento]);

  return (
    <section className="k-kairos-plans" aria-labelledby="kairos-planes-titulo">
      <header className="k-kairos-area-header">
        <h2 id="kairos-planes-titulo">Planes de Kairos</h2>
        <p>Catálogo en preparación · precios mensuales en MXN con IVA incluido</p>
      </header>
      <p className="k-kairos-plans-notice" role="note">
        Próximamente: todavía no se pueden contratar planes; la asignación y el descuento de créditos comerciales no están disponibles. Los modelos y funciones propuestos requieren integración y validación.
      </p>
      {error ? (
        <div role="alert">
          <p>No se pudo cargar el catálogo de planes.</p>
          <button className="k-button k-button-ghost" type="button" onClick={() => setIntento((n) => n + 1)}>Reintentar planes</button>
        </div>
      ) : !catalogo ? <p className="k-muted">Cargando planes…</p> : (
        <>
          <div className="k-kairos-plans-grid">
            {catalogo.plans.map((plan) => (
              <article className="k-kairos-plan k-surface" key={plan.id}>
                <h3>{plan.name}</h3>
                <p className="k-kairos-plan-price">${numero.format(plan.monthlyPriceMxn)} <span>MXN / mes</span></p>
                <p><strong>{numero.format(plan.monthlyCredits)} tokens Kairos</strong> / mes</p>
                <p>Ejemplo: {numero.format(plan.videoExampleSeconds)} segundos en escenas de 15 s con HeyGen a 480p.</p>
                <ul>{plan.features.map((feature) => <li key={feature}>{feature}</li>)}</ul>
                <p className="k-muted">Modelos de video propuestos: {plan.videoModels.join(", ")}.</p>
                <span className="k-kairos-plans-badge">Próximamente</span>
              </article>
            ))}
          </div>
          <p className="k-muted">{catalogo.videoExample.note} Los tokens se comparten entre texto, imagen, voz y video; son distintos de los créditos sociales ★ y de los tokens internos de los modelos.</p>
        </>
      )}
    </section>
  );
}

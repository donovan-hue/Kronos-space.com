import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { Check, Minus, Plus, RefreshCw } from "lucide-react";
import { getUser } from "../../services/authStorage";
import { getMySignals, getPulseSession, markPostSeen, signalPost } from "../../services/pulseService";
import { mediaUrl } from "../../services/mediaUrl";
import PostMedia from "../social/components/PostMedia";

/**
 * PULSO — sesión finita.
 *
 * Alternativa al scroll infinito: hasta 8 publicaciones no vistas, una a
 * la vez, con fin explícito. "Visto" marca en el servidor (no se repite
 * en próximas sesiones) y las señales más/menos califican los temas para
 * las próximas sesiones.
 */
export default function Pulse() {
  const meId = useMemo(() => {
    const user = getUser();
    return String(user?._id || user?.id || "");
  }, []);
  const [session, setSession] = useState({ posts: [], sessionSize: 0, moreTags: [], lessTags: [] });
  const [index, setIndex] = useState(0);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [finished, setFinished] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [showSignals, setShowSignals] = useState(false);
  const [signals, setSignals] = useState([]);
  const [signalsLoading, setSignalsLoading] = useState(false);
  const [signalsError, setSignalsError] = useState("");

  const loadSignals = useCallback(async () => {
    setSignalsLoading(true);
    setSignalsError("");
    try {
      const data = await getMySignals();
      setSignals(Array.isArray(data) ? data : []);
    } catch (requestError) {
      setSignalsError(requestError?.response?.data?.error || "No se pudieron cargar tus señales.");
    } finally {
      setSignalsLoading(false);
    }
  }, []);

  function toggleSignals() {
    if (!showSignals) loadSignals();
    setShowSignals(!showSignals);
  }

  const load = useCallback(async () => {
    setLoading(true);
    setLoaded(false);
    setError("");
    setFinished(false);
    setIndex(0);
    try {
      const data = await getPulseSession({ limit: 8 });
      setSession({
        posts: Array.isArray(data?.posts) ? data.posts : [],
        sessionSize: data?.sessionSize || 0,
        moreTags: data?.moreTags || [],
        lessTags: data?.lessTags || []
      });
      setLoaded(true);
    } catch (requestError) {
      setError(requestError?.response?.data?.error || "No se pudo construir tu Pulso.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const current = session.posts[index] || null;

  async function advance(markSeen) {
    if (!current || busy) return;
    setBusy(true);
    setError("");
    try {
      if (markSeen) await markPostSeen(current._id);
      if (index + 1 < session.posts.length) {
        setIndex(index + 1);
      } else {
        setFinished(true);
      }
    } catch (requestError) {
      setError(requestError?.response?.data?.error || "No se pudo avanzar.");
    } finally {
      setBusy(false);
    }
  }

  async function signal(direction) {
    if (!current || busy) return;
    setBusy(true);
    setError("");
    try {
      await signalPost(current._id, direction);
      if (showSignals) loadSignals();
      await advance(false);
    } catch (requestError) {
      setError(requestError?.response?.data?.error || "No se pudo guardar la preferencia.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="page k-pulse" aria-labelledby="k-pulse-title">
      <header className="k-page-header">
        <div>
          <p className="k-eyebrow">PULSO</p>
          <h1 id="k-pulse-title">Tu sesión finita</h1>
          <p className="k-muted">
            Hasta 8 publicaciones a la vez. Las que marcas como vistas no se repiten en próximas sesiones.
          </p>
        </div>
        <button type="button" className="k-button k-button-ghost" onClick={load} disabled={loading || busy}>
          <RefreshCw size={15} aria-hidden="true" /> Nueva sesión
        </button>
      </header>

      <section className="k-surface k-pulse-card" aria-labelledby="pulse-signals-title">
        <h2 id="pulse-signals-title">Tus señales</h2>
        <p className="k-muted">Los temas marcados como más se priorizan; los marcados como menos se excluyen de Pulso.</p>
        <button type="button" className="k-button k-button-secondary" onClick={toggleSignals} aria-expanded={showSignals} aria-controls="pulse-signals-list">
          {showSignals ? "Ocultar mis señales" : "Ver mis señales"}
        </button>
        {showSignals && (
          <div id="pulse-signals-list" aria-live="polite">
            {signalsLoading ? <p>Cargando señales...</p> : signalsError ? (
              <div><p role="alert">{signalsError}</p><button type="button" className="k-button k-button-secondary" onClick={loadSignals}>Reintentar señales</button></div>
            ) : signals.length === 0 ? (
              <p className="k-muted">Aún no has guardado señales.</p>
            ) : (
              <ul>
                {signals.map((item) => (
                  <li key={item._id || `${item.direction}-${item.tag}`}>
                    #{item.tag} · {item.direction === "more" ? "Más como esto" : item.direction === "less" ? "Menos como esto" : "Señal desconocida"}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </section>

      {(session.moreTags.length > 0 || session.lessTags.length > 0) && (
        <p className="k-muted k-pulse-signals">
          {session.moreTags.length > 0 && <>Al iniciar la sesión priorizabas: {session.moreTags.map((tag) => `#${tag}`).join(", ")} · </>}
          {session.lessTags.length > 0 && <>Al iniciar la sesión excluías: {session.lessTags.map((tag) => `#${tag}`).join(", ")}</>}
        </p>
      )}

      {error && <p className="k-pulse-error" role="alert">{error}</p>}

      {loading ? (
        <div className="k-surface k-pulse-card" aria-busy="true">
          <p className="k-muted">Construyendo tu sesión...</p>
        </div>
      ) : !loaded ? (
        <div className="k-surface k-pulse-card">
          <h2>No se pudo cargar la sesión</h2>
          <p className="k-muted">No se marcó ninguna publicación como vista. Puedes reintentar.</p>
          <button type="button" className="k-button k-button-secondary" onClick={load}>Reintentar sesión</button>
        </div>
      ) : session.posts.length === 0 ? (
        <div className="k-surface k-pulse-card k-pulse-done" role="status">
          <h2>Sin publicaciones nuevas</h2>
          <p className="k-muted">No hay publicaciones nuevas elegibles para tu sesión en este momento.</p>
          <Link className="k-button k-button-secondary" to="/home">Ir a Inicio</Link>
        </div>
      ) : finished ? (
        <div className="k-surface k-pulse-card k-pulse-done">
          <Check size={26} aria-hidden="true" />
          <h2>Sesión completa</h2>
          <p className="k-muted">Terminaste esta sesión. Solo las publicaciones marcadas como vistas se excluyen de las siguientes.</p>
          <button type="button" className="k-button k-button-primary" onClick={load}>Empezar otra sesión</button>
        </div>
      ) : current ? (
        <article className="k-surface k-pulse-card" aria-label={`Publicación ${index + 1} de ${session.posts.length}`}>
          <header className="k-pulse-card-head">
            <Link to={current.author?.username ? `/profile/${current.author.username}` : current.author?._id ? `/profile/${current.author._id}` : "/explore"} className="k-pulse-author">
              {current.author?.avatar ? (
                <img src={mediaUrl(current.author.avatar)} alt="" />
              ) : (
                <span aria-hidden="true">{(current.author?.displayName || current.author?.username || "?").slice(0, 1).toUpperCase()}</span>
              )}
              <strong>{current.author?.displayName || current.author?.username || "Tu red"}</strong>
            </Link>
            <small className="k-muted">{index + 1} de {session.posts.length}</small>
          </header>

          {current.content && <p className="k-pulse-content">{current.content}</p>}
          <PostMedia media={current.media} mediaItems={current.mediaItems} content={current.content} />

          {current.recommendationReason && (
            <p className="k-muted k-pulse-reason">Por qué aparece: {current.recommendationReason}</p>
          )}

          <footer className="k-pulse-actions">
            <button type="button" className="k-button k-button-ghost" onClick={() => signal("less")} disabled={busy} title="Menos contenido así en tus sesiones">
              <Minus size={15} aria-hidden="true" /> Menos como esto
            </button>
            <button type="button" className="k-button k-button-ghost" onClick={() => signal("more")} disabled={busy} title="Prioriza este tema en tus sesiones">
              <Plus size={15} aria-hidden="true" /> Más como esto
            </button>
            <button type="button" className="k-button k-button-primary" onClick={() => advance(true)} disabled={busy}>
              {busy ? "..." : "Visto · siguiente"}
            </button>
          </footer>
          <p className="k-muted k-pulse-skip">
            <Link to={`/post/${current._id}`}>Abrir en detalle</Link> · la señal guarda tus temas para las próximas sesiones
          </p>
        </article>
      ) : null}

      {meId === "" && <p className="k-muted">Inicia sesión para usar tu Pulso.</p>}
    </section>
  );
}

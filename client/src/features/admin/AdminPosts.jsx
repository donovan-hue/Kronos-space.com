import { useState } from "react";
import { getAdminPosts } from "../../services/adminService";
import { hidePostAsModerator, restorePostAsModerator } from "../../services/moderationService";
import { useConfirm } from "../../components/feedback/ConfirmProvider";

/**
 * CONTRATO DELICADO O-01/O-02: el listado y la moderación requieren guarda
 * administrativa en el servidor; no reutilizar este estado en feeds públicos.
 * No fingir éxito ni actualizar el estado hasta que la API lo confirme.
 */
export default function AdminPosts() {
  const confirm = useConfirm();
  const [open, setOpen] = useState(false);
  const [posts, setPosts] = useState([]);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [reasons, setReasons] = useState({});

  async function load(target = 1) {
    setPage(target);
    setLoading(true);
    setError("");
    try {
      const result = await getAdminPosts({ page: target });
      if (!Array.isArray(result?.posts)) throw new Error("Respuesta inválida");
      setPosts(result.posts);
      setPage(result.page);
      setTotal(result.total);
      setHasMore(Boolean(result.hasMore));
      setLoaded(true);
    } catch (requestError) {
      setError(requestError.response?.data?.error || "No se pudieron cargar las publicaciones.");
      setLoaded(false);
    } finally {
      setLoading(false);
    }
  }

  async function moderate(post) {
    const hidden = Boolean(post.moderation?.hidden);
    const ok = await confirm({
      title: hidden ? "Restaurar publicación" : "Ocultar publicación",
      message: hidden ? "La publicación volverá a estar disponible según su audiencia." : "La publicación quedará oculta para todas las personas.",
      confirmText: hidden ? "Restaurar" : "Ocultar",
      danger: !hidden
    });
    if (!ok) return;
    setBusy(post._id);
    setError("");
    try {
      const result = hidden ? await restorePostAsModerator(post._id) : await hidePostAsModerator(post._id, reasons[post._id] || "");
      if (result?.hidden !== !hidden) throw new Error("INVALID_MODERATION_RESPONSE");
      setPosts((current) => current.map((item) => item._id === post._id ? {
        ...item, moderation: { hidden: result.hidden, reason: result.moderation?.reason || "" }
      } : item));
    } catch (requestError) {
      setError(requestError.response?.data?.error || "No se pudo actualizar la moderación.");
    } finally {
      setBusy("");
    }
  }

  return (
    <section className="k-search-section" aria-labelledby="admin-posts-title">
      <h2 id="admin-posts-title">Publicaciones</h2>
      <button type="button" className="k-button k-button-secondary" aria-expanded={open} onClick={() => { if (!open) void load(1); setOpen(!open); }}>
        {open ? "Cerrar publicaciones" : "Revisar publicaciones"}
      </button>
      {open && <>
        {error && <p className="k-state k-state-error" role="alert">{error}</p>}
        {loading ? <p role="status">Cargando publicaciones…</p> : !loaded ? (
          <button type="button" onClick={() => load(page)}>Reintentar publicaciones</button>
        ) : <>
          <p className="k-muted">Página {page} · {total} publicaciones</p>
          {posts.length === 0 ? <p>No hay publicaciones en esta página.</p> : <div className="k-session-list">
            {posts.map((post) => <article className="k-session-item" key={post._id}>
              <div>
                <strong>{post.author?.displayName || post.author?.username || "Autor no disponible"}</strong>
                {post.author?.username && <span> @{post.author.username}</span>}
                <p>{post.content || "Publicación sin texto"}</p>
                <p>Estado: {post.moderation?.hidden ? "Oculta por moderación" : "No oculta por moderación"}</p>
                {post.moderation?.hidden && post.moderation.reason && <p>Motivo: {post.moderation.reason}</p>}
                {!post.moderation?.hidden && <label>Motivo de moderación (opcional)
                  <input value={reasons[post._id] || ""} maxLength={500} onChange={(event) => setReasons((current) => ({ ...current, [post._id]: event.target.value }))} />
                </label>}
              </div>
              <button type="button" className="k-button k-button-secondary" disabled={Boolean(busy)} onClick={() => moderate(post)}>
                {busy === post._id ? "Guardando…" : post.moderation?.hidden ? "Restaurar publicación" : "Ocultar publicación"}
              </button>
            </article>)}
          </div>}
          <div className="k-button-group">
            <button type="button" disabled={page <= 1 || Boolean(busy)} onClick={() => load(page - 1)}>Anterior</button>
            <button type="button" disabled={!hasMore || Boolean(busy)} onClick={() => load(page + 1)}>Siguiente</button>
          </div>
        </>}
      </>}
    </section>
  );
}

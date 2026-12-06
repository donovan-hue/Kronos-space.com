import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { getAdminOverview, getAdminUsers, updateUserRole } from "../../services/adminService";
import { getUser } from "../../services/authStorage";
import { useConfirm } from "../../components/feedback/ConfirmProvider";

export default function AdminCenter() {
  const confirm = useConfirm();
  const meId = String(getUser()?._id || getUser()?.id || "");
  const [overview, setOverview] = useState(null);
  const [users, setUsers] = useState([]);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");

  async function load(value = query, nextPage = 1, append = false) {
    if (append) setLoadingMore(true);
    else setLoading(true);
    setError("");
    try {
      if (append) {
        const result = await getAdminUsers({ q: value, page: nextPage });
        const incoming = Array.isArray(result?.users) ? result.users : [];
        setUsers((current) => {
          const seen = new Set(current.map((item) => String(item._id)));
          return [...current, ...incoming.filter((item) => !seen.has(String(item._id)))];
        });
        setPage(nextPage);
        setHasMore(Boolean(result?.hasMore));
      } else {
        const [summary, result] = await Promise.all([getAdminOverview(), getAdminUsers({ q: value, page: 1 })]);
        setOverview(summary);
        setUsers(Array.isArray(result?.users) ? result.users : []);
        setPage(1);
        setHasMore(Boolean(result?.hasMore));
      }
    } catch (requestError) {
      setError(requestError.response?.data?.error || "No se pudo cargar la administración.");
    } finally {
      setLoading(false);
      setLoadingMore(false);
    }
  }

  // El cargador se alcanza por ref: está definido en el cuerpo del componente y
  // cambia de identidad en cada render, así que ponerlo en las dependencias del
  // efecto lo re-dispararía sin parar. El efecto es deliberadamente de una sola
  // vez por apertura; el ref le da acceso a la última versión sin volverlo
  // dependencia. Es el patrón estándar para esto y no cambia el comportamiento.
  const loadRef = useRef(load);
  useEffect(() => { loadRef.current = load; });
  useEffect(() => { loadRef.current(""); }, []);

  async function changeRole(user) {
    if (String(user._id) === meId) return;
    const nextRole = user.role === "admin" ? "user" : "admin";
    const ok = await confirm({
      title: `${nextRole === "admin" ? "Dar" : "Quitar"} permisos de administrador`,
      message: `¿Deseas ${nextRole === "admin" ? "otorgar" : "revocar"} permisos de administrador a @${user.username}?`,
      confirmText: nextRole === "admin" ? "Hacer administrador" : "Quitar rol",
      danger: nextRole !== "admin"
    });
    if (!ok) return;
    setBusy(user._id);
    setError("");
    try {
      const updated = await updateUserRole(user._id, nextRole);
      setUsers((current) => current.map((item) => item._id === updated._id ? updated : item));
    } catch (requestError) {
      setError(requestError.response?.data?.error || "No se pudo actualizar el rol.");
    } finally {
      setBusy("");
    }
  }

  return (
    <section className="page">
      <header className="k-page-header">
        <div>
          <h1>Administración</h1>
          <p>Revisión de usuarios y operaciones de confianza y seguridad.</p>
        </div>
        <div className="k-button-group">
          <Link className="k-button k-button-ghost" to="/admin/catalogos">
            Catálogos del estudio
          </Link>
          <Link className="k-button k-button-ghost" to="/moderation">
            Cola de reportes
          </Link>
        </div>
      </header>

      {error && <p className="k-state k-state-error" role="alert">{error}</p>}

      {loading ? (
        <div className="k-feed-state">
          <span className="k-skeleton" />
          <span className="k-skeleton k-skeleton-wide" />
        </div>
      ) : (
        <>
          <div className="k-settings-grid" aria-label="Resumen administrativo">
            <section className="k-surface k-settings-section">
              <p className="k-eyebrow">USUARIOS</p>
              <h2>{overview?.users ?? 0}</h2>
            </section>
            <section className="k-surface k-settings-section">
              <p className="k-eyebrow">PUBLICACIONES</p>
              <h2>{overview?.posts ?? 0}</h2>
            </section>
            <section className="k-surface k-settings-section">
              <p className="k-eyebrow">REPORTES PENDIENTES</p>
              <h2>{overview?.pendingReports ?? 0}</h2>
            </section>
            <section className="k-surface k-settings-section">
              <p className="k-eyebrow">POSTS OCULTOS</p>
              <h2>{overview?.hiddenPosts ?? 0}</h2>
            </section>
          </div>

          <form
            className="k-search-row"
            role="search"
            onSubmit={(event) => { event.preventDefault(); load(query); }}
          >
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              maxLength={80}
              placeholder="Buscar por nombre, usuario o email"
              aria-label="Buscar usuarios para administración"
            />
            <button className="k-button k-button-primary" type="submit" disabled={loading}>
              Buscar
            </button>
          </form>

          <section className="k-search-section">
            <div className="k-section-heading">
              <h2>Usuarios</h2>
              <span className="k-muted">{users.length} en esta vista</span>
            </div>
            <div className="k-session-list">
              {users.map((user) => (
                <article className="k-session-item" key={user._id}>
                  <div>
                    <strong>{user.displayName || user.username}</strong>
                    <p>@{user.username} · {user.email}</p>
                    <small className="k-muted">Rol: {user.role === "admin" ? "Administrador" : "Usuario"}</small>
                  </div>
                  <div className="k-button-group">
                    <Link className="k-button k-button-ghost" to={user.username ? `/profile/${user.username}` : `/users/${user._id}`}>
                      Perfil
                    </Link>
                    <button
                      className="k-button k-button-secondary"
                      type="button"
                      onClick={() => changeRole(user)}
                      disabled={busy === user._id || (meId !== "" && String(user._id) === meId)}
                      title={meId !== "" && String(user._id) === meId ? "No puedes cambiar tu propio rol" : undefined}
                    >
                      {busy === user._id ? "Guardando..." : user.role === "admin" ? "Quitar admin" : "Hacer admin"}
                    </button>
                  </div>
                </article>
              ))}
            </div>
            {hasMore && (
              <button
                className="k-button k-button-secondary"
                type="button"
                disabled={loadingMore}
                onClick={() => load(query, page + 1, true)}
              >
                {loadingMore ? "Cargando más..." : "Cargar más usuarios"}
              </button>
            )}
          </section>
        </>
      )}
    </section>
  );
}

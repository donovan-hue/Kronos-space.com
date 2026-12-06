import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { searchGlobal, toggleFollow } from "../../services/usersService";
import { getSugerenciasDeSeguir, getTendencias } from "../../services/discoveryService";
import { mediaUrl } from "../../services/mediaUrl";
import PostMedia from "../social/components/PostMedia";
import { queryKeys } from "../../services/queryKeys";
import { Avatar } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import EmptyState from "@/components/ui/EmptyState";

const SCOPES = [
  ["all", "Todo"],
  ["users", "Personas"],
  ["posts", "Publicaciones"]
];

const EMPTY_RESULTS = { users: [], posts: [], totals: {}, hasMore: {} };

/** BLOQUE 009 — una pantalla para /search y /explore, con búsquedas reales. */
export default function UserSearch() {
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState("all");
  // La búsqueda se dispara al enviar (botón/Enter), no por tecleo: aquí
  // vive el texto enviado; la consulta vive en el caché de TanStack.
  const [submitted, setSubmitted] = useState("");
  const [actionUserId, setActionUserId] = useState("");
  const [loadingMoreScope, setLoadingMoreScope] = useState("");
  const [actionError, setActionError] = useState("");

  useEffect(() => {
    const initial = searchParams.get("q") || searchParams.get("tag") || "";
    if (initial.trim().length >= 2) {
      setQuery(initial);
      setSubmitted(initial);
    }
  }, [searchParams]);

  const searchQuery = useQuery({
    queryKey: queryKeys.search(submitted, scope),
    queryFn: () => searchGlobal(submitted, scope),
    enabled: submitted.trim().length >= 2,
    staleTime: 60_000,
  });

  // Descubrimiento (bloque 1.2): solo se pide mientras no hay una búsqueda
  // hecha, para no tapar el resultado que la persona pidió con sugerencias.
  const hasSubmittedSearch = submitted.trim().length >= 2;
  const trendingQuery = useQuery({
    queryKey: queryKeys.trending(7),
    queryFn: () => getTendencias({ dias: 7, limite: 8 }),
    enabled: !hasSubmittedSearch,
    staleTime: 5 * 60_000,
  });
  const suggestionsQuery = useQuery({
    queryKey: queryKeys.suggestions(6),
    queryFn: () => getSugerenciasDeSeguir({ limite: 6 }),
    enabled: !hasSubmittedSearch,
    staleTime: 5 * 60_000,
  });

  const loading = searchQuery.isFetching;
  const results = searchQuery.data || EMPTY_RESULTS;
  const error =
    actionError ||
    (searchQuery.error
      ? searchQuery.error.response?.data?.error || "No se pudo completar la búsqueda."
      : "");

  function search() {
    const value = query.trim();
    setActionError("");
    if (value.length < 2) {
      setSubmitted("");
      setActionError("Escribe al menos 2 caracteres para buscar.");
      return;
    }
    setSubmitted(value);
  }

  function clearSearch() {
    setQuery("");
    setSubmitted("");
    setActionError("");
    if (searchParams.has("q") || searchParams.has("tag")) {
      const next = new URLSearchParams(searchParams);
      next.delete("q");
      next.delete("tag");
      setSearchParams(next, { replace: true });
    }
  }

  async function retrySearch() {
    if (!submitted) return;
    setActionError("");
    await searchQuery.refetch();
  }

  function appendUniqueById(existingList = [], incomingList = []) {
    const seen = new Set(existingList.map((item) => String(item?._id || "")));
    return [
      ...existingList,
      ...incomingList.filter((item) => {
        const key = String(item?._id || "");
        if (!key || seen.has(key)) return false;
        seen.add(key);
        return true;
      })
    ];
  }

  async function handleLoadMore(resultScope) {
    if (!submitted || loadingMoreScope || !["users", "posts"].includes(resultScope)) return;
    const nextPage = (searchQuery.data?.pagesByScope?.[resultScope] || 1) + 1;
    setLoadingMoreScope(resultScope);
    setActionError("");

    try {
      const nextResults = await searchGlobal(submitted, resultScope, { page: nextPage });
      queryClient.setQueryData(queryKeys.search(submitted, scope), (current) => {
        const existing = current || EMPTY_RESULTS;
        const users = resultScope === "users"
          ? appendUniqueById(existing.users || [], nextResults.users || [])
          : existing.users || [];
        const posts = resultScope === "posts"
          ? appendUniqueById(existing.posts || [], nextResults.posts || [])
          : existing.posts || [];
        return {
          ...existing,
          page: nextResults.page || existing.page || 1,
          limit: nextResults.limit || existing.limit,
          totals: {
            ...(existing.totals || {}),
            [resultScope]: nextResults.totals?.[resultScope] ?? existing.totals?.[resultScope] ?? 0
          },
          hasMore: {
            ...(existing.hasMore || {}),
            [resultScope]: Boolean(nextResults.hasMore?.[resultScope])
          },
          pagesByScope: {
            ...(existing.pagesByScope || {}),
            [resultScope]: nextResults.page || nextPage
          },
          users: Array.from(new Map(users.map((user) => [String(user._id), user])).values()),
          posts: Array.from(new Map(posts.map((post) => [String(post._id), post])).values())
        };
      });
    } catch (requestError) {
      setActionError(requestError.response?.data?.error || "No se pudieron cargar más resultados.");
    } finally {
      setLoadingMoreScope("");
    }
  }

  async function handleFollow(userId) {
    if (!userId || actionUserId) return;
    setActionUserId(userId);
    setActionError("");

    try {
      const data = await toggleFollow(userId);
      queryClient.setQueriesData({ queryKey: ["search"] }, (current) => {
        if (!current) return current;
        return {
          ...current,
          users: (current.users || []).map((user) => String(user._id) === String(userId)
            ? {
                ...user,
                isFollowing: Boolean(data.following),
                followersCount: user.followersCount === null
                  ? null
                  : Math.max(0, (user.followersCount || 0) + (data.following ? 1 : -1))
              }
            : user)
        };
      });
      // La persona a la que acabas de seguir sale de las sugerencias: dejarla
      // ahí con el botón «Seguir» sería mentir sobre el estado.
      queryClient.setQueryData(queryKeys.suggestions(6), (current) => (
        current && Array.isArray(current.sugerencias)
          ? { ...current, sugerencias: current.sugerencias.filter((item) => String(item._id) !== String(userId)) }
          : current
      ));
    } catch (requestError) {
      setActionError(
        requestError.response?.data?.error || "No se pudo actualizar el seguimiento."
      );
    } finally {
      setActionUserId("");
    }
  }

  function onKeyDown(event) {
    if (event.key === "Enter") {
      event.preventDefault();
      search();
    }
  }

  const hasResults = results.users.length > 0 || results.posts.length > 0;
  const searched = submitted.trim().length > 0;

  return (
    <section className="page">
      <header className="k-page-header">
        <div>
          <h1>Explorar</h1>
          <p>Encuentra personas y conversaciones públicas de tu comunidad.</p>
        </div>
      </header>

      <div className="k-search-row" role="search">
        <Input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={onKeyDown}
          maxLength={80}
          minLength={2}
          placeholder="Buscar personas o publicaciones..."
          aria-label="Buscar en Kronos"
        />
        <Button type="button" onClick={search} disabled={loading || query.trim().length < 2}>
          {loading ? "Buscando..." : "Buscar"}
        </Button>
      </div>

      <div className="k-filter-row" role="group" aria-label="Tipo de resultado">
        {SCOPES.map(([value, label]) => (
          <Button
            variant={scope === value ? "default" : "secondary"}
            type="button"
            key={value}
            onClick={() => setScope(value)}
            aria-pressed={scope === value}
          >
            {label}
          </Button>
        ))}
      </div>

      {error && (
        <div className="k-state k-state-error" role="alert">
          <p>{error}</p>
          {submitted && (
            <Button type="button" variant="secondary" onClick={retrySearch} disabled={loading}>
              Reintentar
            </Button>
          )}
        </div>
      )}

      {!loading && !searched && !error && (
        <>
          <section className="k-search-section k-trending" aria-labelledby="explore-trending">
            <div className="k-section-heading">
              <h2 id="explore-trending">Temas en tendencia</h2>
              <span className="k-muted">últimos 7 días · por cantidad de personas</span>
            </div>
            {trendingQuery.isLoading ? (
              <span className="k-skeleton" />
            ) : trendingQuery.data?.tendencias?.length ? (
              <ul className="k-trending-list">
                {trendingQuery.data.tendencias.map((tema) => (
                  <li key={tema.tag}>
                    <Link to={tema.ruta} className="k-trending-tag">{tema.label}</Link>
                    <small className="k-muted">
                      {tema.autores} {tema.autores === 1 ? "persona" : "personas"} · {tema.publicaciones} {tema.publicaciones === 1 ? "publicación" : "publicaciones"}
                    </small>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="k-muted">
                {trendingQuery.data?.motivo || "Todavía no hay temas en tendencia esta semana."}
              </p>
            )}
          </section>

          <section className="k-search-section k-suggestions" aria-labelledby="explore-suggestions">
            <div className="k-section-heading">
              <h2 id="explore-suggestions">A quién seguir</h2>
              <span className="k-muted">nunca a quien ya sigues</span>
            </div>
            {suggestionsQuery.isLoading ? (
              <span className="k-skeleton" />
            ) : suggestionsQuery.data?.sugerencias?.length ? (
              <ul className="k-suggestion-list">
                {suggestionsQuery.data.sugerencias.map((persona) => (
                  <li className="k-suggestion" key={persona._id}>
                    <Link to={persona.username ? `/profile/${persona.username}` : `/users/${persona._id}`}>
                      <Avatar
                        size="lg"
                        src={persona.avatar ? mediaUrl(persona.avatar) : undefined}
                        alt={persona.displayName || persona.username || "Usuario"}
                        fallback={(persona.displayName?.slice(0, 1) || persona.username?.slice(0, 1) || "K").toUpperCase()}
                      />
                    </Link>
                    <div>
                      <Link to={persona.username ? `/profile/${persona.username}` : `/users/${persona._id}`}>
                        <strong>{persona.displayName || persona.username}</strong>
                      </Link>
                      <p className="k-muted">@{persona.username}</p>
                      {/* El motivo viene del servidor: la lista explica su criterio. */}
                      <small className="k-muted">{persona.motivo}</small>
                    </div>
                    <Button type="button" variant="secondary" onClick={() => handleFollow(persona._id)} disabled={actionUserId === persona._id}>
                      {actionUserId === persona._id ? "..." : "Seguir"}
                    </Button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="k-muted">
                {suggestionsQuery.data?.motivo || "No hay cuentas nuevas que sugerirte por ahora."}
              </p>
            )}
          </section>

          <EmptyState
            title="Empieza a explorar"
            description="Busca personas o publicaciones usando al menos 2 caracteres."
            action={(
              <Button type="button" variant="secondary" onClick={() => document.querySelector('[aria-label="Buscar en Kronos"]')?.focus()}>
                Buscar en Kronos
              </Button>
            )}
          />
        </>
      )}

      {!loading && searched && !hasResults && !error && (
        <EmptyState
          title="No encontramos resultados"
          description="Prueba con otro nombre, usuario o frase."
          action={(
            <Button type="button" variant="secondary" onClick={clearSearch}>
              Limpiar búsqueda
            </Button>
          )}
        />
      )}

      {loading && (
        <div className="k-feed-state" role="status" aria-label="Buscando resultados">
          <span className="k-skeleton" />
          <span className="k-skeleton k-skeleton-wide" />
        </div>
      )}

      {results.users.length > 0 && (
        <section className="k-search-section" aria-labelledby="search-people">
          <div className="k-section-heading">
            <h2 id="search-people">Personas</h2>
            <span className="k-muted">{results.totals.users || results.users.length} encontradas</span>
          </div>
          <div className="k-user-results">
            {results.users.map((user) => (
              <article className="k-surface k-user-result" key={user._id}>
                <Link to={user.username ? `/profile/${user.username}` : `/users/${user._id}`}>
                  <Avatar
                    size="lg"
                    src={user.avatar ? mediaUrl(user.avatar) : undefined}
                    alt={user.displayName || user.username || "Usuario"}
                    fallback={(user.displayName?.slice(0, 1) || user.username?.slice(0, 1) || "K").toUpperCase()}
                  />
                </Link>
                <div>
                  <Link to={user.username ? `/profile/${user.username}` : `/users/${user._id}`}><strong>{user.displayName || user.username}</strong></Link>
                  <p>@{user.username}</p>
                  {user.bio && <p>{user.bio}</p>}
                  {user.followersCount !== null && <small>{user.followersCount || 0} seguidores</small>}
                </div>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  <Button asChild variant="secondary">
                    <Link to={`/messages/${user._id}`}>Mensaje</Link>
                  </Button>
                  <Button variant="secondary" type="button" onClick={() => handleFollow(user._id)} disabled={actionUserId === user._id}>
                    {actionUserId === user._id ? "..." : user.isFollowing ? "Dejar de seguir" : "Seguir"}
                  </Button>
                </div>
              </article>
            ))}
          </div>
          {results.hasMore?.users && (
            <div style={{ display: "flex", justifyContent: "center", marginTop: 12 }}>
              <Button
                type="button"
                variant="secondary"
                onClick={() => handleLoadMore("users")}
                disabled={Boolean(loadingMoreScope)}
              >
                {loadingMoreScope === "users" ? "Cargando personas..." : "Ver más personas"}
              </Button>
            </div>
          )}
        </section>
      )}

      {results.posts.length > 0 && (
        <section className="k-search-section" aria-labelledby="search-posts">
          <div className="k-section-heading">
            <h2 id="search-posts">Publicaciones</h2>
            <span className="k-muted">{results.totals.posts || results.posts.length} encontradas</span>
          </div>
          <div className="k-feed-list">
            {results.posts.map((post) => (
              <article className="k-surface k-search-post" key={post._id}>
                <Link to={post.author?.username ? `/profile/${post.author.username}` : "/profile"}>
                  <p className="k-muted">{post.author?.displayName || post.author?.username || "Usuario"} · @{post.author?.username || "kronos"}</p>
                </Link>
                <Link to={`/post/${post._id}`}>
                  <p className="k-search-post-content">{post.content || "Publicación con multimedia"}</p>
                </Link>
                {post.hashtags?.length > 0 && (
                  <div className="k-hashtag-list" aria-label="Temas de la publicación">
                    {post.hashtags.map((tag) => (
                      <Link key={tag} to={`/explore?q=${encodeURIComponent(`#${tag}`)}`}>#{tag}</Link>
                    ))}
                  </div>
                )}
                <PostMedia media={post.media} mediaItems={post.mediaItems} content={post.content} compact />
                <Button asChild variant="ghost">
                  <Link to={`/post/${post._id}`}>Ver publicación</Link>
                </Button>
              </article>
            ))}
          </div>
          {results.hasMore?.posts && (
            <div style={{ display: "flex", justifyContent: "center", marginTop: 12 }}>
              <Button
                type="button"
                variant="secondary"
                onClick={() => handleLoadMore("posts")}
                disabled={Boolean(loadingMoreScope)}
              >
                {loadingMoreScope === "posts" ? "Cargando publicaciones..." : "Ver más publicaciones"}
              </Button>
            </div>
          )}
        </section>
      )}
    </section>
  );
}

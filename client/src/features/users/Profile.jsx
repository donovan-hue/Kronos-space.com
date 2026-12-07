import { mediaUrl } from "../../services/mediaUrl";
import { useCallback, useMemo, useRef, useState } from "react";
import { publicAppUrl } from "../../services/publicUrl";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getUser, updateUser } from "../../services/authStorage";
import { getMe, getUserById, getUserByUsername, toggleFollow as toggleFollowService, updateProfile, uploadAvatar, uploadCover } from "../../services/usersService";
import { blockUser, hidePost, muteUser, unblockUser, unmuteUser } from "../../services/moderationService";
import ReportDialog from "../moderation/ReportDialog";
import { likePost, reactToPost, deletePost, updatePost, toggleSave, repostPost } from "../../services/postsService";
import { optimisticReaction, reactionFromResponse } from "../social/reactions";

import { queryKeys } from "../../services/queryKeys";
import useProfileActivity from "./hooks/useProfileActivity";
import ProfileTabs, { PROFILE_TABS } from "./ProfileTabs";
import PostCard from "../social/components/PostCard";
import ImageEditor from "../../components/media/ImageEditor";
import MediaViewer from "../../components/media/MediaViewer";
import ProfileFollowDialog from "./ProfileFollowDialog";
import SupportDialog from "./SupportDialog";
import { useConfirm } from "../../components/feedback/ConfirmProvider";
import { useToast } from "../../components/feedback/ToastProvider";
import EmptyState from "../../components/ui/EmptyState";

/**
 * El perfil se resuelve con un solo parámetro: un nombre de usuario o un id.
 * /users/:id redirige aquí, así que un id también llega en `username`.
 * El formato solo decide **cómo consultar**; para saber si es el perfil
 * propio se compara con el id y con el nombre de usuario de la sesión.
 */
const ID_RE = /^[a-f0-9]{24}$/i;

export default function Profile() {
  const { id, username } = useParams();
  const handle = username || id || "";
  const lookup = !handle
    ? { kind: "me" }
    : ID_RE.test(handle)
      ? { kind: "id", value: handle }
      : { kind: "username", value: handle };
  return <ProfileContent key={`${lookup.kind}-${lookup.value || "me"}`} lookup={lookup} />;
}

function ProfileContent({ lookup }) {
  const confirm = useConfirm();
  const { showToast } = useToast();
  const navigate = useNavigate();
  const me = getUser();
  const meId = useMemo(() => String(me?._id || me?.id || ""), [me]);
  const meUsername = useMemo(() => String(me?.username || "").toLowerCase(), [me]);
  const isOwnProfile = lookup.kind === "me" ||
    String(lookup.value || "") === meId ||
    String(lookup.value || "").toLowerCase() === meUsername;
  const [activeTab, setActiveTab] = useState("posts");
  const activeTabRef = useRef(activeTab);
  activeTabRef.current = activeTab;
  const currentTab = PROFILE_TABS.find(tab => tab.id === activeTab);

  const queryClient = useQueryClient();

  // ------- Perfil como estado de servidor (TanStack Query) -------
  // La clave distingue propio / por username / por id. following,
  // blockedByMe y mutedByMe derivan del dato en caché; las acciones
  // (seguir, bloquear, silenciar) escriben el caché — una sola fuente.
  const profileKey = useMemo(
    () => queryKeys.profile(isOwnProfile ? { kind: "me" } : lookup),
    [isOwnProfile, lookup]
  );

  const profileQuery = useQuery({
    queryKey: profileKey,
    queryFn: () =>
      isOwnProfile
        ? getMe()
        : lookup.kind === "id"
          ? getUserById(lookup.value)
          : getUserByUsername(lookup.value),
    enabled: Boolean(isOwnProfile || lookup.value),
  });
  const profile = profileQuery.data;
  const loading = profileQuery.isPending;

  /** Reemplazo compatible de setProfile: escribe al caché del perfil. */
  const setProfile = useCallback(
    (updater) => {
      queryClient.setQueryData(profileKey, (current) =>
        typeof updater === "function" ? updater(current) : updater
      );
    },
    [queryClient, profileKey]
  );

  const following = useMemo(() => {
    if (!profile || isOwnProfile) return false;
    if (typeof profile.isFollowing === "boolean") return profile.isFollowing;
    if (!meId) return false;
    const followers = Array.isArray(profile.followers) ? profile.followers : [];
    return followers.some(
      (followerId) => String(followerId?._id || followerId) === String(meId)
    );
  }, [profile, isOwnProfile, meId]);

  const blockedByMe = Boolean(profile?.blockedByMe);
  const mutedByMe = Boolean(profile?.mutedByMe);

  const [avatarUploading, setAvatarUploading] = useState(false);
  const [likingPostId, setLikingPostId] = useState(null);
  const [savingPost, setSavingPost] = useState("");
  const [repostingPostId, setRepostingPostId] = useState("");
  const [hidingPostId, setHidingPostId] = useState("");
  const [editingPostId, setEditingPostId] = useState("");
  const [editValue, setEditValue] = useState("");
  const [savingPostEdit, setSavingPostEdit] = useState("");

  const [actionError, setActionError] = useState("");
  const error =
    actionError ||
    (profileQuery.error
      ? profileQuery.error.response?.data?.error || "No se pudo cargar el perfil."
      : "");
  const [success, setSuccess] = useState("");

  // Las imágenes se editan directamente desde los botones + del perfil;
  // ya no hay un formulario modal separado para duplicar esta información.
  const avatarInputRef = useRef(null);
  const coverInputRef = useRef(null);
  const [coverUploading, setCoverUploading] = useState(false);
  const [profileImageEditor, setProfileImageEditor] = useState(null);
  const [mediaViewerIndex, setMediaViewerIndex] = useState(null);
  const [coverViewerOpen, setCoverViewerOpen] = useState(false);
  const [avatarViewerOpen, setAvatarViewerOpen] = useState(false);
  const [moderationBusy, setModerationBusy] = useState(false);
  const [reportOpen, setReportOpen] = useState(false);
  const [postReportTarget, setPostReportTarget] = useState(null);
  const [followDialog, setFollowDialog] = useState(null);
  const [supportOpen, setSupportOpen] = useState(false);
  const [identityOpen, setIdentityOpen] = useState(false);
  const [identityDraft, setIdentityDraft] = useState({ displayName: "", bio: "" });
  const [savingIdentity, setSavingIdentity] = useState(false);
  const [identityError, setIdentityError] = useState("");

  const { posts, setPosts, postsCount, setPostsCount, postsLoading, postsLoadingMore,
    postsError, hasMore, refresh, loadMore } = useProfileActivity(profile?._id, activeTab, isOwnProfile);


  /**
   * Editar nombre visible y biografía. `PATCH /users/me` los aceptaba desde
   * siempre y ninguna pantalla los llamaba: la única forma de cambiar el
   * nombre era... ninguna.
   */
  function openIdentityEditor() {
    setIdentityDraft({
      displayName: profile?.displayName || "",
      bio: profile?.bio || ""
    });
    setIdentityError("");
    setIdentityOpen(true);
  }

  async function saveIdentity(event) {
    event.preventDefault();
    if (savingIdentity) return;
    const displayName = identityDraft.displayName.trim();
    const bio = identityDraft.bio.trim();

    if (displayName.length > 100) {
      setIdentityError("El nombre no puede superar 100 caracteres.");
      return;
    }
    if (bio.length > 500) {
      setIdentityError("La biografía no puede superar 500 caracteres.");
      return;
    }

    setSavingIdentity(true);
    setIdentityError("");
    try {
      const updated = await updateProfile({ displayName, bio });
      setProfile((current) => ({ ...current, ...updated }));
      // La copia local de la sesión alimenta la barra superior y los
      // comentarios: sin esto el nombre nuevo no se vería hasta recargar.
      try {
        updateUser({ ...(getUser() || {}), displayName: updated.displayName, bio: updated.bio });
      } catch {
        /* almacenamiento local no disponible; el cambio ya se guardó en el servidor */
      }
      setIdentityOpen(false);
      showToast?.("Perfil actualizado.");
    } catch (requestError) {
      setIdentityError(requestError.response?.data?.error || "No se pudo guardar el perfil.");
    } finally {
      setSavingIdentity(false);
    }
  }

  function openProfileImageEditor(target, inputFile) {
    if (!inputFile) return;
    const allowed = new Set(["image/jpeg", "image/png", "image/webp"]);
    if (!allowed.has(inputFile.type)) {
      setActionError("Formato no permitido. Usa JPG, PNG o WebP.");
      return;
    }
    if (inputFile.size > 10 * 1024 * 1024) {
      setActionError("La imagen no puede superar 10 MB");
      return;
    }
    setActionError("");
    setSuccess("");
    setProfileImageEditor({ target, file: inputFile });
  }

  function handleCoverFile(event) {
    openProfileImageEditor("cover", event.target.files?.[0]);
  }

  async function applyProfileImage(editedFile) {
    if (!profileImageEditor || !editedFile) return;
    const target = profileImageEditor.target;
    setActionError("");
    setSuccess("");

    try {
      if (target === "avatar") {
        setAvatarUploading(true);
        const updated = await uploadAvatar(editedFile);
        if (!updated?.avatar) throw new Error("El servidor no devolvió la foto guardada. Intenta de nuevo.");
        setProfile(current => ({ ...current, ...updated }));
        try {
          updateUser({ ...getUser(), ...updated });
        } catch {
          /* almacenamiento local no disponible; el avatar ya se guardó en el servidor */
        }
        setSuccess("Avatar actualizado correctamente.");
      } else {
        setCoverUploading(true);
        const updated = await uploadCover(editedFile);
        if (!updated?.cover) throw new Error("El servidor no devolvió la portada guardada. Intenta de nuevo.");
        setProfile(current => ({ ...current, cover: updated.cover }));
        try {
          updateUser({ ...getUser(), cover: updated.cover });
        } catch {
          /* almacenamiento local no disponible; la portada ya se guardó en el servidor */
        }
        setSuccess("Portada actualizada.");
      }
      setProfileImageEditor(null);
    } catch (requestError) {
      setActionError(requestError.response?.data?.error || requestError.message || (target === "avatar" ? "No se pudo subir el avatar." : "No se pudo subir la portada."));
      throw new Error(requestError.response?.data?.error || requestError.message || "No se pudo guardar la imagen. Puedes reintentar.");
    } finally {
      setAvatarUploading(false);
      setCoverUploading(false);
      if (avatarInputRef.current) avatarInputRef.current.value = "";
      if (coverInputRef.current) coverInputRef.current.value = "";
    }
  }

  function cancelProfileImageEditor() {
    setProfileImageEditor(null);
    if (avatarInputRef.current) avatarInputRef.current.value = "";
    if (coverInputRef.current) coverInputRef.current.value = "";
  }

  async function toggleBlock() {
    if (!profile?._id || moderationBusy) return;
    setModerationBusy(true);
    setActionError("");
    setSuccess("");
    try {
      if (blockedByMe) {
        await unblockUser(profile._id);
        setProfile((current) => ({ ...current, blockedByMe: false }));
        setSuccess("Usuario desbloqueado. Vuelve a cargar el contenido para verlo de nuevo.");
        refresh();
      } else {
        await blockUser(profile._id);
        setProfile((current) => ({ ...current, blockedByMe: true, isFollowing: false }));
        setSuccess("Usuario bloqueado. Ya no interactúa contigo ni tú con él.");
      }
    } catch (requestError) {
      setActionError(requestError.response?.data?.error || "No se pudo actualizar el bloqueo.");
    } finally {
      setModerationBusy(false);
    }
  }

  async function toggleMute() {
    if (!profile?._id || moderationBusy) return;
    setModerationBusy(true);
    setActionError("");
    setSuccess("");
    try {
      if (mutedByMe) {
        await unmuteUser(profile._id);
        setProfile((current) => ({ ...current, mutedByMe: false }));
        setSuccess("Dejaste de silenciar a este usuario.");
      } else {
        await muteUser(profile._id);
        setProfile((current) => ({ ...current, mutedByMe: true }));
        setSuccess("Usuario silenciado: su contenido no aparece en tu feed.");
      }
    } catch (requestError) {
      setActionError(requestError.response?.data?.error || "No se pudo actualizar el silencio.");
    } finally {
      setModerationBusy(false);
    }
  }

  function handleAvatarFile(event) {
    openProfileImageEditor("avatar", event.target.files?.[0]);
  }

  async function handleToggleFollow() {
    if (!profile?._id || isOwnProfile) return;
    setActionError("");
    setSuccess("");
    try {
      const data = await toggleFollowService(profile._id);
      const newFollowing = Boolean(data.following);
      setProfile((current) => {
        if (!current) return current;
        const followersCount = Number.isInteger(current.followersCount) ? current.followersCount : Array.isArray(current.followers) ? current.followers.length : 0;
        return { ...current, isFollowing: newFollowing, followersCount: current.followersCount === null ? null : Math.max(0, followersCount + (newFollowing ? 1 : -1)) };
      });
    } catch (requestError) {
      setActionError(requestError.response?.data?.error || "No se pudo actualizar el seguimiento.");
    }
  }

  async function handleShareProfile() {
    if (!profile?._id) return;
    const path = profile.username ? `/profile/${profile.username}` : `/users/${profile._id}`;
    const url = publicAppUrl(path);
    const title = profile.displayName || profile.username || "Perfil en Kronos";
    setActionError("");
    setSuccess("");
    try {
      if (navigator.share) {
        await navigator.share({ title, text: `Perfil de ${title} en KRONOSPACE`, url });
      } else {
        await navigator.clipboard.writeText(url);
        setSuccess("Enlace del perfil copiado.");
      }
    } catch (shareError) {
      if (shareError.name !== "AbortError") setActionError("No se pudo compartir el perfil.");
    }
  }

  async function handleReaction(postId, type) {
    if (!postId || likingPostId) return;
    const prev = posts.find((p) => String(p._id) === String(postId));
    if (!prev) return;
    setLikingPostId(postId);
    setActionError("");
    setPosts((items) => items.map((p) => (String(p._id) === String(postId) ? optimisticReaction(p, type) : p)));
    try {
      const result = typeof reactToPost === "function"
        ? await reactToPost(postId, type)
        : await likePost(postId);
      setPosts((currentPosts) => currentPosts.map((post) => (String(post._id) === String(postId) ? reactionFromResponse(post, result) : post)));
    } catch (requestError) {
      setPosts((items) => items.map((p) => (String(p._id) === String(postId) ? prev : p)));
      setActionError(requestError.response?.data?.error || "No se pudo actualizar la reacción.");
    } finally {
      setLikingPostId(null);
    }
  }

  async function handleSave(postId) {
    const prev = posts.find((p) => String(p._id) === String(postId));
    const prevSaved = prev?.saved;
    const prevCount = prev?.savedCount || 0;
    setSavingPost(postId);
    setPosts((items) => items.map((p) => (String(p._id) === String(postId) ? { ...p, saved: !prevSaved, savedCount: prevSaved ? Math.max(0, prevCount - 1) : prevCount + 1 } : p)));
    try {
      const result = await toggleSave(postId);
      if (activeTabRef.current === "saved" && !result.saved) {
        setPosts(items => items.filter(post => String(post._id) !== String(postId)));
        setPostsCount(count => Math.max(0, count - 1));
      } else {
        setPosts((items) => items.map((p) => (String(p._id) === String(postId) ? { ...p, saved: Boolean(result.saved), savedCount: typeof result.savedCount === "number" ? result.savedCount : p.savedCount } : p)));
      }
    } catch (e) {
      setPosts((items) => items.map((p) => (String(p._id) === String(postId) ? { ...p, saved: prevSaved, savedCount: prevCount } : p)));
      setActionError(e.response?.data?.error || "No se pudo guardar.");
    } finally {
      setSavingPost("");
    }
  }

  async function handleRepost(postId) {
    if (!postId || repostingPostId) return;
    const ok = await confirm({
      title: "Republicar",
      message: "¿Republicar esta publicación en tu perfil?",
      confirmText: "Republicar"
    });
    if (!ok) return;
    setRepostingPostId(postId);
    setActionError("");
    setSuccess("");
    try {
      const newPost = await repostPost(postId);
      if (newPost) {
        setSuccess("Republicación creada en tu perfil.");
        if (isOwnProfile && activeTabRef.current === activeTab && (activeTab === "reposts" || activeTab === "media")) refresh();
      }
    } catch (e) {
      if (e.response?.status === 409) setActionError("Ya has republicado esta publicación.");
      else setActionError(e.response?.data?.error || "No se pudo republicar.");
    } finally {
      setRepostingPostId("");
    }
  }

  async function handleEditPost(postId, nextValue = editValue) {
    const value = String(nextValue || "").trim();
    const post = posts.find((item) => String(item._id) === String(postId));
    const hasMedia = Boolean(post?.media?.url);
    if (!value && !hasMedia) {
      setActionError("La publicación está vacía");
      return;
    }
    if (value.length > 5000) {
      setActionError("La publicación no puede superar 5000 caracteres");
      return;
    }
    setSavingPostEdit(postId);
    try {
      const updated = await updatePost(postId, value, { allowEmptyContent: hasMedia });
      setPosts((items) => items.map((p) => (String(p._id) === String(postId) ? updated : p)));
      setEditingPostId("");
    } catch (requestError) {
      const status = requestError.response?.status;
      if (status === 403) setActionError("No tienes permisos para editar esta publicación.");
      else if (status === 404) setActionError("Publicación no encontrada.");
      else setActionError(requestError.response?.data?.error || "No se pudo editar la publicación.");
    } finally {
      setSavingPostEdit("");
    }
  }

  async function handleDeletePost(postId) {
    if (!postId) return;
    const ok = await confirm({
      title: "Eliminar publicación",
      message: "¿Deseas eliminar esta publicación?",
      confirmText: "Eliminar",
      danger: true
    });
    if (!ok) return;
    try {
      await deletePost(postId);
      setPosts((items) => items.filter((p) => String(p._id) !== String(postId)));
      setPostsCount((c) => Math.max(0, c - 1));
    } catch (requestError) {
      const status = requestError.response?.status;
      if (status === 403) setActionError("No tienes permisos para eliminar esta publicación.");
      else if (status === 404) setActionError("Publicación no encontrada.");
      else setActionError(requestError.response?.data?.error || "No se pudo eliminar la publicación.");
    }
  }

  async function handleSharePost(post) {
    if (!post?._id) return;
    const url = publicAppUrl(`/post/${post._id}`);
    try {
      if (navigator.share) await navigator.share({ title: "Publicación en Kronos", text: post.content || "Publicación en Kronos", url });
      else {
        await navigator.clipboard.writeText(url);
        showToast("Enlace copiado", { tone: "success" });
      }
    } catch (shareError) {
      if (shareError.name !== "AbortError") setActionError("No se pudo compartir la publicación.");
    }
  }

  async function handleHidePost(postId) {
    if (!postId || hidingPostId) return;
    setHidingPostId(postId);
    setActionError("");
    setSuccess("");
    try {
      await hidePost(postId);
      setPosts((items) => items.filter((p) => String(p._id) !== String(postId)));
      setPostsCount((count) => Math.max(0, count - 1));
      setSuccess("Publicación oculta para ti.");
    } catch (requestError) {
      setActionError(requestError.response?.data?.error || "No se pudo ocultar la publicación.");
    } finally {
      setHidingPostId("");
    }
  }

  if (loading) {
    return (
      <section className="page">
        <div className="k-surface k-feed-state">
          <span className="k-skeleton" />
          <span className="k-skeleton k-skeleton-wide" />
        </div>
      </section>
    );
  }

  if (error && !profile) {
    return (
      <section className="page">
        <h2>Perfil</h2>
        <p role="alert" className="k-state k-state-error">{error}</p>
        <button className="k-button k-button-secondary" type="button" onClick={() => profileQuery.refetch()}>
          Reintentar
        </button>
      </section>
    );
  }

  if (!profile) {
    return (
      <section className="page">
        <h2>Perfil</h2>
        <p>No se encontró el perfil.</p>
      </section>
    );
  }

  const followersCount = Number.isInteger(profile.followersCount) ? profile.followersCount : Array.isArray(profile.followers) ? profile.followers.length : 0;
  const followingCount = Number.isInteger(profile.followingCount) ? profile.followingCount : Array.isArray(profile.following) ? profile.following.length : 0;

  // Medios del perfil: cada foto o video del perfil, con su publicación.
  const mediaTiles = [];
  posts.forEach((post) => {
    const items = Array.isArray(post.mediaItems) && post.mediaItems.length
      ? post.mediaItems.filter((item) => item?.url)
      : post.media?.url
        ? [post.media]
        : [];
    items.forEach((item) => mediaTiles.push({ ...item, type: item.type || "image" }));
  });

  return (
    <section className="page profile-page">
      <div className="k-cover">
        {profile.cover ? (
          <button
            type="button"
            className="k-cover-open"
            onClick={() => setCoverViewerOpen(true)}
            aria-label="Ver portada en pantalla completa"
          >
            <img src={mediaUrl(profile.cover)} alt={`Portada de ${profile.displayName || profile.username || "usuario"}`} loading="lazy" />
          </button>
        ) : (
          <span className="k-cover-empty">{isOwnProfile ? "Añade una portada a tu perfil" : ""}</span>
        )}
        {isOwnProfile && (
          <>
            <input
              ref={coverInputRef}
              type="file"
              accept="image/jpeg,image/png,image/webp"
              onChange={handleCoverFile}
              disabled={coverUploading}
              className="k-sr-only"
            />
            <button
              type="button"
              className="k-profile-media-add k-profile-cover-add"
              onClick={() => coverInputRef.current?.click()}
              disabled={coverUploading}
              aria-label="Subir foto al muro del perfil"
            >
              <span className="k-profile-media-add-icon" aria-hidden="true">+</span>
              <span>{coverUploading ? "Subiendo..." : "Añadir foto al muro"}</span>
            </button>
          </>
        )}
      </div>
      <header className="profile-header k-surface">
        <div className="profile-avatar">
          {profile.avatar ? (
            <button
              type="button"
              className="profile-avatar-open"
              onClick={() => setAvatarViewerOpen(true)}
              aria-label="Ver foto de perfil en pantalla completa"
            >
              <img src={mediaUrl(profile.avatar)} alt={profile.displayName || profile.username || "Avatar"} loading="lazy" />
            </button>
          ) : (
            <span className="profile-avatar-initial">{(profile.displayName || profile.username || "U").charAt(0).toUpperCase()}</span>
          )}
          {isOwnProfile && (
            <>
              <input
                ref={avatarInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                onChange={handleAvatarFile}
                disabled={avatarUploading}
                className="k-sr-only"
              />
              <button
                type="button"
                className="k-profile-media-add k-profile-avatar-add"
                onClick={() => avatarInputRef.current?.click()}
                disabled={avatarUploading}
                aria-label="Subir foto de perfil"
              >
                <span aria-hidden="true">+</span>
              </button>
            </>
          )}
        </div>
        <div className="profile-info">
          <h1>{profile.displayName || profile.username || "Usuario"}</h1>
          {profile.username && <p className="k-muted">@{profile.username}</p>}
          {profile.bio && <p className="profile-bio">{profile.bio}</p>}
          {isOwnProfile && identityOpen && (
            <form className="k-identity-form" onSubmit={saveIdentity}>
              <label>
                Nombre visible
                <input
                  className="k-input"
                  type="text"
                  value={identityDraft.displayName}
                  onChange={(event) => setIdentityDraft((current) => ({ ...current, displayName: event.target.value }))}
                  maxLength={100}
                  placeholder={profile.username}
                  disabled={savingIdentity}
                />
              </label>
              <label>
                Biografía
                <textarea
                  className="k-input"
                  value={identityDraft.bio}
                  onChange={(event) => setIdentityDraft((current) => ({ ...current, bio: event.target.value }))}
                  maxLength={500}
                  rows={3}
                  placeholder="Cuenta algo de ti (opcional)"
                  disabled={savingIdentity}
                />
                <small className="k-muted">{identityDraft.bio.length}/500</small>
              </label>
              {identityError && <p className="k-state k-state-error" role="alert">{identityError}</p>}
              <div className="k-identity-actions">
                <button className="k-button k-button-primary" type="submit" disabled={savingIdentity}>
                  {savingIdentity ? "Guardando..." : "Guardar"}
                </button>
                <button
                  className="k-button k-button-ghost"
                  type="button"
                  onClick={() => setIdentityOpen(false)}
                  disabled={savingIdentity}
                >
                  Cancelar
                </button>
              </div>
            </form>
          )}
          <div className="profile-stats">
            <span><strong>{postsCount}</strong> en {currentTab.label.toLowerCase()}</span>
            {profile.followersCount !== null && (
              <button className="k-profile-stat-button" type="button" onClick={() => setFollowDialog("followers")}>
                <strong>{followersCount}</strong> seguidores
              </button>
            )}
            {profile.followingCount !== null && (
              <button className="k-profile-stat-button" type="button" onClick={() => setFollowDialog("following")}>
                <strong>{followingCount}</strong> siguiendo
              </button>
            )}
          </div>
          <div className="profile-utility-actions">
            <button className="k-button k-button-secondary" type="button" onClick={handleShareProfile}>
              Compartir perfil
            </button>
            {isOwnProfile && !identityOpen && (
              <button className="k-button k-button-secondary" type="button" onClick={openIdentityEditor}>
                Editar perfil
              </button>
            )}
            {isOwnProfile ? (
              <Link className="k-button k-button-secondary" to="/support">
                Mis apoyos
              </Link>
            ) : (
              <Link className="k-button k-button-secondary" to={`/support/${profile._id}`}>
                Página de apoyo
              </Link>
            )}
          </div>
          {!isOwnProfile && (
            <div className="profile-actions">
              {/* Acciones primarias visibles (KRONOS-AUDIT-007): el resto
                  (silenciar, bloquear, reportar) vive en el menú "···" para
                  no competir con Seguir/Mensaje. */}
              <button className={`k-button ${following ? "k-button-secondary" : "k-button-primary"}`} type="button" onClick={handleToggleFollow} aria-pressed={following}>
                {following ? "Dejar de seguir" : "Seguir"}
              </button>
              <button className="k-button k-button-secondary" type="button" onClick={() => setSupportOpen(true)}>
                Apoyar
              </button>
              <Link className="k-button k-button-secondary" to={`/messages/${profile._id}`}>
                Mensaje
              </Link>
              <details className="k-post-menu">
                <summary aria-label="Más opciones de este perfil">
                  <span aria-hidden="true">⋯</span>
                </summary>
                <div role="menu" aria-label="Opciones secundarias del perfil">
                  <button
                    type="button"
                    role="menuitem"
                    onClick={toggleMute}
                    disabled={moderationBusy}
                    aria-pressed={mutedByMe}
                  >
                    {mutedByMe ? "Quitar silencio" : "Silenciar"}
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={toggleBlock}
                    disabled={moderationBusy}
                    aria-pressed={blockedByMe}
                  >
                    {blockedByMe ? "Desbloquear" : "Bloquear"}
                  </button>
                  <button type="button" role="menuitem" onClick={() => setReportOpen(true)}>
                    Reportar
                  </button>
                </div>
              </details>
            </div>
          )}
        </div>
      </header>

      {error && <p role="alert" className="k-state k-state-error">{error}</p>}
      {success && <p role="status" className="k-state k-state-success">{success}</p>}
      {blockedByMe && (
        <p className="k-state k-state-warning" role="status">
          Tienes bloqueado a este usuario: no pueden seguirse, escribir ni ver el contenido del otro en los feeds.
        </p>
      )}

      <ReportDialog
        open={reportOpen}
        targetType="user"
        targetId={profile._id}
        targetLabel={profile.username ? `@${profile.username}` : ""}
        onClose={() => setReportOpen(false)}
      />
      <ReportDialog
        open={Boolean(postReportTarget)}
        targetType="post"
        targetId={postReportTarget?._id}
        targetLabel={postReportTarget?.author?.username ? `la publicación de @${postReportTarget.author.username}` : ""}
        onClose={() => setPostReportTarget(null)}
      />

      <SupportDialog
        open={supportOpen}
        creator={profile}
        onClose={() => setSupportOpen(false)}
        // El aviso dice qué fue lo que pasó: el perfil es la pantalla donde se
        // pulsa, y aquí no hay ningún otro texto que aclare que no es un pago.
        onSuccess={() => setSuccess("Apoyo simbólico (★) enviado. No se procesó ningún pago.")}
      />

      <ProfileFollowDialog
        open={Boolean(followDialog)}
        type={followDialog}
        profile={profile}
        currentUserId={meId}
        onClose={() => setFollowDialog(null)}
        onCountChange={(delta, field = "followers") => setProfile((current) => {
          if (!current) return current;
          if (field === "following") {
            if (current.followingCount === null) return current;
            const currentCount = Number.isInteger(current.followingCount)
              ? current.followingCount
              : Array.isArray(current.following)
                ? current.following.length
                : followingCount;
            return { ...current, followingCount: Math.max(0, currentCount + delta) };
          }
          if (current.followersCount === null) return current;
          const currentCount = Number.isInteger(current.followersCount)
            ? current.followersCount
            : Array.isArray(current.followers)
              ? current.followers.length
              : followersCount;
          return { ...current, followersCount: Math.max(0, currentCount + delta) };
        })}
      />

      <ImageEditor
        modal
        fullscreen
        file={profileImageEditor?.file}
        onApply={applyProfileImage}
        onCancel={cancelProfileImageEditor}
        title={profileImageEditor?.target === "cover" ? "Recortar portada" : "Recortar avatar"}
        description={profileImageEditor?.target === "cover" ? "Vista previa de tu portada. Pulsa Aplicar imagen o Usar original para guardarla." : "Vista previa de tu foto de perfil. Pulsa Aplicar imagen o Usar original para guardarla."}
        defaultAspect={profileImageEditor?.target === "cover" ? "3:1" : "1:1"}
        aspectOptions={profileImageEditor?.target === "cover" ? [
          { value: "3:1", label: "Portada 3:1", ratio: 3 },
          { value: "16:9", label: "16:9", ratio: 16 / 9 },
          { value: "original", label: "Original", ratio: null }
        ] : [
          { value: "1:1", label: "Avatar 1:1", ratio: 1 },
          { value: "4:5", label: "4:5", ratio: 4 / 5 },
          { value: "original", label: "Original", ratio: null }
        ]}
        outputNamePrefix={profileImageEditor?.target === "cover" ? "kronos-cover" : "kronos-avatar"}
      />

      <section className="profile-posts">
        <ProfileTabs value={activeTab} isOwnProfile={isOwnProfile} onChange={tab => { setActiveTab(tab); setEditingPostId(""); }} />
        <div id="profile-activity-panel" role="tabpanel" aria-labelledby={`profile-tab-${activeTab}`} aria-busy={postsLoading || postsLoadingMore} tabIndex={0}>
        {activeTab === "saved" && <p className="k-muted">Solo tú puedes ver esta lista de guardados.</p>}
        <div className="profile-posts-header">
          <h3>{currentTab.label}</h3>
        </div>

        {postsError && <div><p role="alert" className="k-state k-state-error">{postsError}</p><button type="button" className="k-button k-button-secondary" onClick={refresh}>Reintentar</button></div>}

        {postsLoading ? (
          <div className="k-surface k-feed-state">
            <span className="k-skeleton" />
            <span className="k-skeleton k-skeleton-wide" />
          </div>
        ) : postsError && posts.length === 0 ? null : posts.length === 0 ? (
          <EmptyState title={currentTab.empty} />
        ) : activeTab === "media" ? (
          <div className="k-profile-media-grid">
            {isOwnProfile && (
              <Link
                className="k-media-tile k-media-tile-add"
                to="/create/post"
                aria-label="Publicar una foto o un video"
              >
                <span aria-hidden="true">+</span>
                <span>Publicar</span>
              </Link>
            )}
            {mediaTiles.map((item, indice) => (
              <button
                key={`${item.url}-${indice}`}
                type="button"
                className="k-media-tile"
                onClick={() => setMediaViewerIndex(indice)}
                aria-label={
                  item.type === "video"
                    ? `Ver video ${indice + 1} en pantalla completa`
                    : `Ver foto ${indice + 1} en pantalla completa`
                }
              >
                {item.type === "video" ? (
                  <video
                    src={mediaUrl(item.url)}
                    poster={item.posterUrl ? mediaUrl(item.posterUrl) : undefined}
                    preload="metadata"
                    muted
                    aria-hidden="true"
                  />
                ) : (
                  <img src={mediaUrl(item.url)} alt="" loading="lazy" />
                )}
                {item.type === "video" && <span className="k-media-tile-badge" aria-hidden="true">▶</span>}
              </button>
            ))}
            {mediaTiles.length === 0 && !isOwnProfile && (
              <p className="k-muted" style={{ gridColumn: "1 / -1" }}>{currentTab.empty}</p>
            )}
          </div>
        ) : (
          <div className="posts-list">
            {posts.map((post) => {
              const authorId = String(post.author?._id || post.author || profile._id || "");
              const isOwnPost = Boolean(authorId && meId && authorId === meId);
              const isEditing = editingPostId === post._id;
              // Silenciar/Bloquear al autor ya están en los botones de la
              // cabecera del perfil (KRONOS-AUDIT-008): no se repiten en el
              // menú "···" del post porque aquí todos los posts son del
              // mismo autor que se está viendo (onMute/onBlock se omiten).
              return (
                <PostCard
                  key={post._id}
                  post={post}
                  currentUserId={meId}
                  isOwn={isOwnPost}
                  liking={likingPostId === post._id ? post._id : ""}
                  saving={savingPost === post._id ? post._id : ""}
                  reposting={repostingPostId === post._id ? post._id : ""}
                  hiding={hidingPostId === post._id ? post._id : ""}
                  editing={isEditing}
                  setEditing={() => {
                    if (isEditing) {
                      setEditingPostId("");
                    } else {
                      setEditingPostId(post._id);
                      setEditValue(post.content || "");
                    }
                  }}
                  editValue={isEditing ? editValue : post.content || ""}
                  setEditValue={setEditValue}
                  savingEdit={savingPostEdit === post._id}
                  onReact={handleReaction}
                  onSave={handleSave}
                  onRepost={handleRepost}
                  onShare={handleSharePost}
                  toggleOpen={(postId) => navigate(`/post/${postId}`)}
                  onEdit={handleEditPost}
                  onDelete={handleDeletePost}
                  onHide={handleHidePost}
                  onReport={(item) => setPostReportTarget(item)}
                />
              );
            })}
          </div>

        )}

        {posts.length > 0 && hasMore && (
          <div style={{ display: "flex", justifyContent: "center", marginTop: 16 }}>
            <button type="button" className="k-button k-button-secondary" onClick={loadMore} disabled={postsLoadingMore}>
              {postsLoadingMore ? "Cargando..." : "Cargar más"}
            </button>
          </div>
        )}
        {posts.length > 0 && !hasMore && <p className="k-muted" style={{ textAlign: "center", marginTop: 16, fontSize: "0.9rem" }}>Has visto todo en esta pestaña.</p>}
        </div>
      </section>

      <MediaViewer
        open={mediaViewerIndex !== null}
        items={mediaTiles}
        index={mediaViewerIndex ?? 0}
        onIndexChange={setMediaViewerIndex}
        onClose={() => setMediaViewerIndex(null)}
        title="Fotos del perfil"
      />
      <MediaViewer
        open={coverViewerOpen}
        items={profile.cover ? [{ url: profile.cover, type: "image", alt: `Portada de ${profile.displayName || profile.username || "usuario"}` }] : []}
        onClose={() => setCoverViewerOpen(false)}
        title="Portada del perfil"
      />
      <MediaViewer
        open={avatarViewerOpen}
        items={profile.avatar ? [{ url: profile.avatar, type: "image", alt: `Foto de perfil de ${profile.displayName || profile.username || "usuario"}` }] : []}
        onClose={() => setAvatarViewerOpen(false)}
        title="Foto de perfil"
      />
    </section>
  );
}

import { Link } from "react-router-dom";
import { publicAppUrl } from "../../../services/publicUrl";
import { useToast } from "../../../components/feedback/ToastProvider";

export default function PostMoreMenu({
  post,
  isOwn = false,
  editing = false,
  onToggleEdit,
  onTrimVideo,
  onDelete,
  onRepost,
  onHide,
  onRemix,
  onReport,
  onMute,
  onBlock,
  hiding = "",
  reposting = ""
}) {
  const { showToast } = useToast();
  const postId = post?._id;
  const author = post?.author;
  const authorId = author?._id || author;

  function copyPostLink(id) {
    if (!id || typeof window === "undefined") return;
    const url = publicAppUrl(`/post/${id}`);
    if (navigator.clipboard?.writeText) {
      navigator.clipboard
        .writeText(url)
        .then(() => {
          showToast("Enlace copiado al portapapeles", { tone: "success" });
        })
        .catch(() => {
          showToast("No se pudo copiar el enlace", { tone: "error" });
        });
      return;
    }
    try {
      const area = document.createElement("textarea");
      area.value = url;
      area.setAttribute("readonly", "");
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.body.appendChild(area);
      area.select();
      const copied = typeof document.execCommand === "function" && document.execCommand("copy");
      document.body.removeChild(area);
      if (copied) {
        showToast("Enlace copiado al portapapeles", { tone: "success" });
      } else {
        showToast("No se pudo copiar el enlace en este navegador", { tone: "error" });
      }
    } catch {
      showToast("No se pudo copiar el enlace en este navegador", { tone: "error" });
    }
  }

  function closeMenu(event) {
    const details = event.currentTarget.closest("details");
    if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
      window.requestAnimationFrame(() => details?.removeAttribute("open"));
      return;
    }
    details?.removeAttribute("open");
  }

  return (
    <details
      className="k-post-menu"
      onToggle={(event) => {
        if (!event.currentTarget.open) return;
        const menu = event.currentTarget.querySelector('[role="menu"]');
        menu?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
      }}
    >
      <summary aria-label="Más opciones de la publicación">
        <span aria-hidden="true">⋯</span>
      </summary>
      <div role="menu" aria-label="Opciones secundarias de la publicación">
        {onRepost && (
          <button
            type="button"
            role="menuitem"
            onClick={(event) => {
              closeMenu(event);
              onRepost(postId);
            }}
            disabled={reposting === postId}
          >
            Repost
          </button>
        )}
        {onRemix && post?.media?.url && (
          <button
            type="button"
            role="menuitem"
            onClick={(event) => {
              closeMenu(event);
              onRemix(postId);
            }}
          >
            Remix con atribución
          </button>
        )}
        {postId && (
          <Link role="menuitem" to={`/post/${postId}`}>
            Ver detalle
          </Link>
        )}
        {postId && (
          <button
            type="button"
            role="menuitem"
            onClick={(event) => {
              closeMenu(event);
              copyPostLink(postId);
            }}
          >
            Copiar enlace
          </button>
        )}
        {isOwn && onToggleEdit && (
          <button
            type="button"
            role="menuitem"
            onClick={(event) => {
              closeMenu(event);
              onToggleEdit();
            }}
          >
            {editing ? "Cancelar edición" : "Editar"}
          </button>
        )}
        {isOwn && onTrimVideo && post?.media?.type === "video" && (
          <button
            type="button"
            role="menuitem"
            onClick={(event) => {
              closeMenu(event);
              onTrimVideo();
            }}
          >
            Recortar video
          </button>
        )}
        {isOwn && onDelete && (
          <button
            type="button"
            role="menuitem"
            onClick={(event) => {
              closeMenu(event);
              onDelete(postId);
            }}
          >
            Eliminar
          </button>
        )}
        {onHide && postId && (
          <button
            type="button"
            role="menuitem"
            onClick={(event) => {
              closeMenu(event);
              onHide(postId);
            }}
            disabled={hiding === postId}
          >
            {hiding === postId ? "Ocultando..." : "Ocultar para mí"}
          </button>
        )}
        {!isOwn && onReport && (
          <button
            type="button"
            role="menuitem"
            onClick={(event) => {
              closeMenu(event);
              onReport(post);
            }}
          >
            Reportar
          </button>
        )}
        {!isOwn && authorId && (
          <>
            {onMute && (
              <button
                type="button"
                role="menuitem"
                onClick={(event) => {
                  closeMenu(event);
                  onMute(author);
                }}
              >
                Silenciar a @{author?.username || "usuario"}
              </button>
            )}
            {onBlock && (
              <button
                type="button"
                role="menuitem"
                onClick={(event) => {
                  closeMenu(event);
                  onBlock(author);
                }}
              >
                Bloquear a @{author?.username || "usuario"}
              </button>
            )}
          </>
        )}
      </div>
    </details>
  );
}

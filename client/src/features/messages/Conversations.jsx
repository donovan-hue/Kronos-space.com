import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ImageOff, Users, X } from "lucide-react";
import { getUser } from "../../services/authStorage";
import { getSocket } from "../../services/socket";
import { searchUsers } from "../../services/usersService";
import { queryKeys } from "../../services/queryKeys";
import {
  createGroup,
  deleteGroup,
  deleteGroupMessage,
  getGroup,
  leaveGroup,
  listGroups,
  markGroupRead,
  renameGroup,
  updateGroupAdmins,
  transferGroupOwnership,
  searchGroupMessages,
  sendGroupMessage,
  updateGroupMembers
} from "../../services/messagesService";
import MessageList from "./MessageList";
import MessageComposer from "./MessageComposer";
import useMessageSend from "./useMessageSend";
import { useConfirm } from "../../components/feedback/ConfirmProvider";
import EmptyState from "../../components/ui/EmptyState";

function date(value) {
  return value
    ? new Date(value).toLocaleString("es-MX", {
        dateStyle: "medium",
        timeStyle: "short"
      })
    : "";
}

function ids(value) {
  return String(value?._id || value || "");
}

const MAX_PICKED = 9; // más el creador = 10 en el backend

/**
 * KRONOS-UI-022 — grupos: lista de conversaciones, creación y hilo
 * compartido. Los mensajes 1-a-1 viven en /messages (sin cambios de
 * contrato); aquí solo entran los grupos.
 */
export default function Conversations() {
  const { conversationId } = useParams();

  if (conversationId) {
    return <GroupThread conversationId={conversationId} />;
  }

  return <GroupList />;
}

// ---------------------------------------------------------------
// Lista de grupos
// ---------------------------------------------------------------

function GroupList() {
  // Lista de grupos como estado de servidor (query); el resto del
  // formulario de creación es estado local de la pantalla.
  const queryClient = useQueryClient();
  const groupsQuery = useQuery({
    queryKey: queryKeys.groups,
    queryFn: listGroups,
    staleTime: 15_000,
  });
  const conversations = useMemo(
    () =>
      Array.isArray(groupsQuery.data?.conversations)
        ? groupsQuery.data.conversations
        : [],
    [groupsQuery.data]
  );
  const loading = groupsQuery.isPending;
  const error = groupsQuery.error
    ? groupsQuery.error.response?.data?.error || "No se pudieron cargar los grupos."
    : "";
  const [formOpen, setFormOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [query, setQuery] = useState("");
  const [results, setResults] = useState([]);
  const [picked, setPicked] = useState([]);
  const [formError, setFormError] = useState("");
  const navigate = useNavigate();
  const currentUserId = String(getUser()?._id || getUser()?.id || "");

  useEffect(() => {
    const value = query.trim();
    if (!value) {
      setResults([]);
      return undefined;
    }
    const timer = setTimeout(async () => {
      try {
        const data = await searchUsers(value);
        setResults(
          (Array.isArray(data?.users) ? data.users : [])
            .filter((user) => ids(user) !== currentUserId)
            .slice(0, 8)
        );
      } catch {
        setResults([]);
      }
    }, 250);
    return () => clearTimeout(timer);
  }, [query, currentUserId]);

  function togglePicked(user) {
    setPicked((items) => {
      const exists = items.some((item) => ids(item) === ids(user));
      if (exists) return items.filter((item) => ids(item) !== ids(user));
      if (items.length >= MAX_PICKED) return items;
      return [...items, user];
    });
  }

  async function handleCreate(event) {
    event.preventDefault();
    setFormError("");
    if (picked.length < 1) {
      setFormError("Agrega al menos un usuario más para formar el grupo.");
      return;
    }
    setCreating(true);
    try {
      const data = await createGroup({
        name: name.trim(),
        memberIds: picked.map((user) => ids(user))
      });
      if (data?.conversation?._id) {
        // El grupo nuevo debe aparecer al volver a la lista.
        queryClient.invalidateQueries({ queryKey: queryKeys.groups });
        navigate(`/conversations/${data.conversation._id}`);
      }
    } catch (requestError) {
      setFormError(
        requestError.response?.data?.error || "No se pudo crear el grupo."
      );
    } finally {
      setCreating(false);
    }
  }

  if (loading) {
    return (
      <section className="page">
        <div className="k-feed-state">
          <span className="k-skeleton" />
          <span className="k-skeleton k-skeleton-wide" />
        </div>
      </section>
    );
  }

  return (
    <section className="page">
      <header className="k-page-header">
        <div>
          <h1>Grupos</h1>
          <p>Conversaciones entre varias personas.</p>
        </div>
        <button
          className="k-button k-button-primary"
          type="button"
          onClick={() => {
            setFormOpen((value) => !value);
            setFormError("");
          }}
          aria-expanded={formOpen}
        >
          {formOpen ? "Cerrar" : "Nuevo grupo"}
        </button>
      </header>

      {formOpen && (
        <form className="k-surface k-group-form" onSubmit={handleCreate}>
          <label>
            <span>Nombre del grupo (opcional)</span>
            <input
              className="k-input"
              type="text"
              value={name}
              onChange={(event) => setName(event.target.value)}
              maxLength={60}
              placeholder="Ej. Equipo Kronos"
            />
          </label>
          <label>
            <span>Buscar personas</span>
            <input
              className="k-input"
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Nombre de usuario o @usuario"
            />
          </label>
          {results.length > 0 && (
            <div className="k-group-results" role="listbox" aria-label="Resultados de búsqueda">
              {results.map((user) => (
                <button
                  key={ids(user)}
                  type="button"
                  role="option"
                  aria-selected={picked.some((item) => ids(item) === ids(user))}
                  className="k-group-result"
                  onClick={() => togglePicked(user)}
                >
                  {user.displayName || user.username} <small>@{user.username}</small>
                </button>
              ))}
            </div>
          )}
          <div className="k-group-picked">
            {picked.map((user) => (
              <span className="k-chip" key={ids(user)}>
                {user.displayName || user.username}
                <button
                  type="button"
                  aria-label={`Quitar a ${user.username}`}
                  onClick={() => togglePicked(user)}
                >
                  <X size={13} aria-hidden="true" />
                </button>
              </span>
            ))}
            {picked.length === 0 && (
              <small className="k-muted">Aún no agregas personas (máx. {MAX_PICKED} más tú).</small>
            )}
          </div>
          {formError && (
            <p className="k-state k-state-error" role="alert">
              {formError}
            </p>
          )}
          <button className="k-button k-button-primary" type="submit" disabled={creating}>
            {creating ? "Creando..." : "Crear grupo"}
          </button>
        </form>
      )}

      {error && (
        <div className="k-state k-state-error" role="alert">
          <p>{error}</p>
          <button type="button" className="k-button k-button-secondary" onClick={() => groupsQuery.refetch()}>
            Reintentar
          </button>
        </div>
      )}

      {conversations.length === 0 && !creating ? (
        <EmptyState title="No tienes grupos" description="Crea uno para conversar con varias personas." />
      ) : (
        <div className="k-conversation-list">
          {conversations.map((item) => {
            const members = Array.isArray(item.members) ? item.members : [];
            return (
              <Link
                className="k-surface k-conversation"
                key={ids(item)}
                to={`/conversations/${ids(item)}`}
              >
                <strong>
                  <Users size={15} aria-hidden="true" />
                  {item.name || `Grupo de ${members[0]?.username || "usuarios"}`}
                </strong>
                <span className="k-conversation-preview">
                  {item.latestMessage?.hasMedia && !item.latestMessage?.text ? (
                    <span className="k-conversation-media" aria-label="Mensaje con imagen">
                      <ImageOff size={13} aria-hidden="true" /> Adjunto
                    </span>
                  ) : (
                    item.latestMessage?.text || "Sin mensajes todavía"
                  )}
                </span>
                <small>
                  {date(item.latestMessage?.createdAt || item.updatedAt)}
                  {item.unreadCount ? ` · ${item.unreadCount} sin leer` : ""}
                </small>
              </Link>
            );
          })}
        </div>
      )}
    </section>
  );
}

// ---------------------------------------------------------------
// Hilo de un grupo
// ---------------------------------------------------------------

function GroupThread({ conversationId }) {
  const confirm = useConfirm();
  const currentUserId = String(getUser()?._id || getUser()?.id || "");
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [conversation, setConversation] = useState(null);
  const [messages, setMessages] = useState([]);
  const [onlineMap, setOnlineMap] = useState({});
  const [joined, setJoined] = useState(false);
  const [joinError, setJoinError] = useState("");
  const [connected, setConnected] = useState(true);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [showMembers, setShowMembers] = useState(false);
  const [memberQuery, setMemberQuery] = useState("");
  const [memberResults, setMemberResults] = useState([]);
  const [busy, setBusy] = useState(false);
  const [busqueda, setBusqueda] = useState("");
  const [buscando, setBuscando] = useState(false);
  const [resultados, setResultados] = useState(null);
  const [busquedaError, setBusquedaError] = useState("");
  const [renaming, setRenaming] = useState(false);
  const [nameDraft, setNameDraft] = useState("");

  const joinedRef = useRef(false);

  const appendMessage = useCallback((message) => {
    if (!message?._id) return;
    setMessages((items) => {
      const duplicate = items.some(
        (existing) =>
          ids(existing) === ids(message) ||
          (message.clientMessageId &&
            existing.clientMessageId === message.clientMessageId)
      );
      return duplicate ? items : [...items, message];
    });
    queryClient.invalidateQueries({ queryKey: queryKeys.groups });
  }, [queryClient]);

  // Misma lápida que en el 1-a-1: el mensaje se queda en el hilo, sin texto
  // ni adjunto, para no romper el orden ni los acuses.
  const markDeleted = useCallback((messageId, deletedAt) => {
    setMessages((items) =>
      items.map((item) =>
        ids(item) === String(messageId)
          ? { ...item, text: "", media: undefined, deletedAt: deletedAt || new Date().toISOString() }
          : item
      )
    );
  }, []);

  async function handleDeleteMessage(message) {
    try {
      const result = await deleteGroupMessage(conversationId, ids(message));
      markDeleted(ids(message), result?.deletedAt);
    } catch (requestError) {
      setError(requestError.response?.data?.error || "No se pudo eliminar el mensaje.");
    }
  }

  const { pending, send, retry, remove } = useMessageSend({
    sendFn: useCallback(
      (payload) => sendGroupMessage(conversationId, payload),
      [conversationId]
    ),
    onSent: appendMessage
  });

  async function load() {
    setLoading(true);
    setError("");
    try {
      const data = await getGroup(conversationId);
      setConversation(data?.conversation || null);
      setMessages(Array.isArray(data?.messages) ? data.messages : []);
      setOnlineMap(
        Object.fromEntries(
          (data?.conversation?.members || []).map((member) => [
            ids(member),
            Boolean(member.online)
          ])
        )
      );
      await markGroupRead(conversationId).catch(() => {});
    } catch (requestError) {
      const status = requestError.response?.status;
      if (status === 403 || status === 404) {
        setJoinError(
          requestError.response?.data?.error ||
            "No puedes ver esta conversación."
        );
      } else {
        setError(
          requestError.response?.data?.error || "No se pudo cargar el grupo."
        );
      }
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    setMessages([]);
    setConversation(null);
    setJoined(false);
    setJoinError("");
    load();
  }, [conversationId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Socket: sala del grupo (con verificación de membresía en el server).
  // Si la conexión cae y vuelve, se vuelve a pedir la sala.
  useEffect(() => {
    joinedRef.current = false;

    const receive = (message) => {
      if (ids(message?.conversation) === String(conversationId)) {
        appendMessage(message);
        markGroupRead(conversationId).catch(() => {});
      }
    };

    const presence = ({ userId, online: isOnline }) => {
      setOnlineMap((map) => ({ ...map, [String(userId)]: Boolean(isOnline) }));
    };

    const removed = ({ messageId, deletedAt }) => markDeleted(messageId, deletedAt);

    const onJoined = (result) => {
      if (ids(result?.conversationId) === String(conversationId)) {
        joinedRef.current = true;
        setJoined(true);
      }
    };

    const onJoinError = (result) => {
      if (ids(result?.conversationId) !== String(conversationId)) return;
      setJoinError(
        result?.code === "CONVERSATION_NOT_MEMBER"
          ? "No eres miembro de esta conversación."
          : "No se pudo unirse a la conversación."
      );
    };

    let bound = null;
    function joinRoom(socket) {
      if (!socket || joinedRef.current) return;
      socket.emit("conversation:join", { conversationId });
    }

    const online = () => {
      setConnected(true);
      joinRoom(bound);
    };

    const offline = () => {
      joinedRef.current = false;
      setJoined(false);
      setConnected(false);
    };

    const detach = () => {
      if (!bound) return;
      bound.off("connect", online);
      bound.off("disconnect", offline);
      bound.off("message:new", receive);
      bound.off("message:deleted", removed);
      bound.off("presence:changed", presence);
      bound.off("conversation:joined", onJoined);
      bound.off("conversation:error", onJoinError);
      if (joinedRef.current) {
        bound.emit("conversation:leave", { conversationId });
        joinedRef.current = false;
      }
      bound = null;
    };

    const attach = (socket) => {
      if (bound === socket) return;
      detach();
      if (!socket) {
        setConnected(false);
        return;
      }
      bound = socket;
      setConnected(Boolean(socket.connected));
      socket.on("connect", online);
      socket.on("disconnect", offline);
      socket.on("message:new", receive);
      socket.on("message:deleted", removed);
      socket.on("presence:changed", presence);
      socket.on("conversation:joined", onJoined);
      socket.on("conversation:error", onJoinError);
      if (socket.connected) joinRoom(socket);
    };

    const sync = () => attach(getSocket());
    sync();
    window.addEventListener("kronos:socket-changed", sync);

    return () => {
      window.removeEventListener("kronos:socket-changed", sync);
      detach();
    };
  }, [conversationId, appendMessage, markDeleted]);

  useEffect(() => {
    const value = memberQuery.trim();
    if (!value || !showMembers) {
      setMemberResults([]);
      return undefined;
    }
    const timer = setTimeout(async () => {
      try {
        const data = await searchUsers(value);
        setMemberResults(
          (Array.isArray(data?.users) ? data.users : [])
            .filter((user) => ids(user) !== currentUserId)
            .slice(0, 8)
        );
      } catch {
        setMemberResults([]);
      }
    }, 250);
    return () => clearTimeout(timer);
  }, [memberQuery, showMembers, currentUserId]);

  if (loading) {
    return (
      <section className="page">
        <div className="k-feed-state">
          <span className="k-skeleton" />
          <span className="k-skeleton k-skeleton-wide" />
        </div>
      </section>
    );
  }

  if (joinError || !conversation) {
    const unavailableMessage =
      joinError || error || "No se pudo cargar este grupo.";
    return (
      <section className="page">
        <header className="k-page-header">
          <div>
            <h1>Grupo</h1>
          </div>
          <Link className="k-button k-button-ghost" to="/conversations">
            Volver
          </Link>
        </header>
        <EmptyState
          title={joinError ? "No puedes ver este grupo" : "No se pudo cargar el grupo"}
          description={unavailableMessage}
          action={!joinError ? (
            <button type="button" className="k-button k-button-secondary" onClick={load}>
              Reintentar
            </button>
          ) : null}
        />
      </section>
    );
  }

  const members = Array.isArray(conversation.members) ? conversation.members : [];
  const admins = Array.isArray(conversation.admins) ? conversation.admins : [];
  const isCreator = ids(conversation.createdBy) === currentUserId;
  // Un administrador modera miembros y nombre; el dueño además nombra admins
  // y transfiere la propiedad. Antes solo existía «dueño» y, si se iba, el
  // grupo quedaba congelado (bloque 1.4).
  const isAdmin = isCreator || admins.some((admin) => ids(admin) === currentUserId);
  const esAdminDe = (member) => admins.some((admin) => ids(admin) === ids(member));

  async function addMember(userId) {
    setBusy(true);
    try {
      await updateGroupMembers(conversationId, { add: [userId] });
      const data = await getGroup(conversationId);
      setConversation(data?.conversation || null);
      setMemberQuery("");
      setMemberResults([]);
    } catch (requestError) {
      setError(requestError.response?.data?.error || "No se pudo agregar al miembro.");
    } finally {
      setBusy(false);
    }
  }

  async function removeMember(userId) {
    setBusy(true);
    try {
      await updateGroupMembers(conversationId, { remove: [userId] });
      const data = await getGroup(conversationId);
      setConversation(data?.conversation || null);
    } catch (requestError) {
      setError(requestError.response?.data?.error || "No se pudo quitar al miembro.");
    } finally {
      setBusy(false);
    }
  }

  async function handleRename(event) {
    event.preventDefault();
    const name = nameDraft.trim();
    if (name === (conversation.name || "")) {
      setRenaming(false);
      return;
    }
    setBusy(true);
    try {
      const data = await renameGroup(conversationId, name);
      setConversation((current) => ({ ...current, ...data?.conversation }));
      setRenaming(false);
      setError("");
    } catch (requestError) {
      setError(requestError.response?.data?.error || "No se pudo cambiar el nombre.");
    } finally {
      setBusy(false);
    }
  }

  async function handleLeave() {
    const ok = await confirm({
      title: "Salir del grupo",
      message: "¿Deseas salir de este grupo? Dejarás de recibir sus mensajes.",
      confirmText: "Salir",
      danger: true
    });
    if (!ok) return;
    setBusy(true);
    try {
      await leaveGroup(conversationId);
      queryClient.invalidateQueries({ queryKey: queryKeys.groups });
      navigate("/conversations");
    } catch (requestError) {
      setError(requestError.response?.data?.error || "No se pudo salir del grupo.");
      setBusy(false);
    }
  }

  async function alternarAdmin(userId, quitar) {
    setBusy(true);
    try {
      const data = await updateGroupAdmins(conversationId, quitar ? { remove: [userId] } : { add: [userId] });
      setConversation(data?.conversation || conversation);
    } catch (requestError) {
      setError(requestError.response?.data?.error || "No se pudo cambiar el administrador.");
    } finally {
      setBusy(false);
    }
  }

  async function transferirPropiedad(userId) {
    const ok = await confirm({
      title: "Transferir la propiedad",
      message: "El nuevo dueño podrá nombrar administradores y eliminar el grupo. Tú te quedas como administrador.",
      confirmText: "Transferir"
    });
    if (!ok) return;
    setBusy(true);
    try {
      const data = await transferGroupOwnership(conversationId, userId);
      setConversation(data?.conversation || conversation);
    } catch (requestError) {
      setError(requestError.response?.data?.error || "No se pudo transferir la propiedad.");
    } finally {
      setBusy(false);
    }
  }

  async function buscar(event) {
    event.preventDefault();
    const texto = busqueda.trim();
    if (texto.length < 2) {
      setBusquedaError("Escribe al menos dos caracteres.");
      return;
    }
    setBuscando(true);
    setBusquedaError("");
    try {
      setResultados(await searchGroupMessages(conversationId, texto));
    } catch (requestError) {
      setResultados(null);
      setBusquedaError(requestError.response?.data?.error || "No se pudo buscar en el grupo.");
    } finally {
      setBuscando(false);
    }
  }

  async function handleDelete() {
    const ok = await confirm({
      title: "Eliminar grupo",
      message: "¿Deseas eliminar este grupo? La conversación dejará de estar disponible.",
      confirmText: "Eliminar grupo",
      danger: true
    });
    if (!ok) return;
    setBusy(true);
    try {
      await deleteGroup(conversationId);
      queryClient.invalidateQueries({ queryKey: queryKeys.groups });
      navigate("/conversations");
    } catch (requestError) {
      setError(requestError.response?.data?.error || "No se pudo eliminar el grupo.");
      setBusy(false);
    }
  }

  return (
    <section className="page">
      <header className="k-page-header">
        <div>
          <p className="k-eyebrow">
            {connected ? "EN LÍNEA" : "RECONECTANDO"}
          </p>
          {renaming ? (
            <form className="k-group-rename" onSubmit={handleRename}>
              <label className="k-sr-only" htmlFor="k-group-name">Nombre del grupo</label>
              <input
                id="k-group-name"
                className="k-input"
                type="text"
                value={nameDraft}
                onChange={(event) => setNameDraft(event.target.value)}
                maxLength={60}
                disabled={busy}
                autoFocus
              />
              <button className="k-button k-button-primary" type="submit" disabled={busy}>
                Guardar
              </button>
              <button className="k-button k-button-ghost" type="button" onClick={() => setRenaming(false)} disabled={busy}>
                Cancelar
              </button>
            </form>
          ) : (
            <h1>
              {conversation.name || `Grupo de ${members[0]?.username || "usuarios"}`}
              {isAdmin && (
                <button
                  type="button"
                  className="k-group-rename-open"
                  onClick={() => {
                    setNameDraft(conversation.name || "");
                    setRenaming(true);
                  }}
                  aria-label="Cambiar el nombre del grupo"
                  title="Cambiar el nombre del grupo"
                >
                  Cambiar nombre
                </button>
              )}
            </h1>
          )}
          <p>
            {members.length} miembros
            {joined ? "" : " · uniendo..."}
          </p>
        </div>
        <div className="k-group-header-actions">
          <Link className="k-button k-button-ghost" to="/conversations">
            Volver
          </Link>
          {isAdmin && (
            <button
              className="k-button k-button-ghost"
              type="button"
              onClick={() => setShowMembers((value) => !value)}
              aria-expanded={showMembers}
            >
              Miembros
            </button>
          )}
          {/* El creador no puede irse (dejaría el grupo sin quien lo gestione);
              puede eliminarlo desde el panel de miembros. */}
          {/* El dueño no puede irse (transferiría antes); un admin o miembro sí. */}
          {!isCreator && (
            <button
              className="k-button k-button-ghost"
              type="button"
              onClick={handleLeave}
              disabled={busy}
            >
              Salir del grupo
            </button>
          )}
        </div>
      </header>

      {error && (
        <div className="k-state k-state-error" role="alert">
          <p>{error}</p>
          <button type="button" className="k-button k-button-secondary" onClick={load}>
            Reintentar
          </button>
        </div>
      )}

      {showMembers && (
        <div className="k-surface k-group-members">
          <label>
            <span>Agregar miembro (dueño o administrador)</span>
            <input
              className="k-input"
              type="search"
              value={memberQuery}
              onChange={(event) => setMemberQuery(event.target.value)}
              placeholder="Buscar usuario"
              disabled={busy}
            />
          </label>
          {memberResults.length > 0 && (
            <div className="k-group-results">
              {memberResults
                .filter(
                  (user) =>
                    !members.some((member) => ids(member) === ids(user))
                )
                .map((user) => (
                  <button
                    key={ids(user)}
                    type="button"
                    className="k-group-result"
                    onClick={() => addMember(ids(user))}
                    disabled={busy}
                  >
                    Agregar a @{user.username}
                  </button>
                ))}
            </div>
          )}
          <ul className="k-member-list">
            {members.map((member) => (
              <li key={ids(member)}>
                <span className={`k-presence-dot ${onlineMap[ids(member)] ? "is-online" : ""}`} role="img" aria-label={onlineMap[ids(member)] ? "En línea" : "No en línea"} />
                <strong>{member.displayName || member.username}</strong>
                <small>@{member.username}</small>
                {ids(member) === currentUserId && <em> tú</em>}
                {ids(member) === ids(conversation.createdBy) && <em className="k-badge">dueño</em>}
                {esAdminDe(member) && ids(member) !== ids(conversation.createdBy) && <em className="k-badge">admin</em>}
                {isCreator && ids(member) !== currentUserId && (
                  <button
                    type="button"
                    className="k-button k-button-ghost"
                    onClick={() => alternarAdmin(ids(member), esAdminDe(member))}
                    disabled={busy}
                  >
                    {esAdminDe(member) ? "Quitar admin" : "Hacer admin"}
                  </button>
                )}
                {isCreator && ids(member) !== currentUserId && (
                  <button
                    type="button"
                    className="k-button k-button-ghost"
                    onClick={() => transferirPropiedad(ids(member))}
                    disabled={busy}
                  >
                    Transferir
                  </button>
                )}
                {isAdmin && ids(member) !== currentUserId && (
                  <button
                    type="button"
                    className="k-button k-button-ghost"
                    onClick={() => removeMember(ids(member))}
                    disabled={busy}
                  >
                    Quitar
                  </button>
                )}
              </li>
            ))}
          </ul>
          {isCreator && (
            <button
              type="button"
              className="k-button k-button-ghost k-group-delete"
              onClick={handleDelete}
              disabled={busy}
            >
              Eliminar grupo
            </button>
          )}
        </div>
      )}

      <form className="k-chat-search" onSubmit={buscar} role="search">
        <label className="k-sr-only" htmlFor="k-group-search">Buscar en este grupo</label>
        <input
          id="k-group-search"
          type="search"
          value={busqueda}
          onChange={(event) => setBusqueda(event.target.value)}
          placeholder="Buscar en este grupo…"
          maxLength={80}
          disabled={buscando}
        />
        <button type="submit" className="k-button k-button-secondary" disabled={buscando}>
          {buscando ? "Buscando…" : "Buscar"}
        </button>
      </form>
      {busquedaError ? <p className="k-state k-state-error" role="alert">{busquedaError}</p> : null}
      {resultados && (
        <div className="k-chat-results" aria-label="Resultados de la búsqueda">
          <p className="k-muted">
            {resultados.total} {resultados.total === 1 ? "resultado" : "resultados"}
            {resultados.hayMas ? " · se muestran los más recientes" : ""}
            <button type="button" className="k-link-subtle" onClick={() => setResultados(null)}> Cerrar</button>
          </p>
          <ul>
            {resultados.results.map((item) => (
              <li key={item._id}>
                <strong>{item.sender?.displayName || item.sender?.username || "Alguien"}</strong>{" "}
                <span>{item.text}</span>{" "}
                <small className="k-muted">{new Date(item.createdAt).toLocaleDateString("es-MX")}</small>
              </li>
            ))}
          </ul>
        </div>
      )}

      <MessageList
        messages={messages}
        pending={pending}
        currentUserId={currentUserId}
        variant="group"
        emptyTitle="Aún no hay mensajes en este grupo"
        emptyText="Escribe el primero."
        onRetry={retry}
        onRemovePending={remove}
        onDelete={handleDeleteMessage}
      />
      <MessageComposer onSend={send} disabled={!connected} />
    </section>
  );
}

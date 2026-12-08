import { Component, lazy, Suspense, useState } from "react";
import { NAV_EMOJIS } from "../../navigation/model.jsx";
import "./nuevo.css";

/**
 * Laboratorio «Nuevo diseño»: propuesta visual aislada, sin tocar la
 * identidad de la aplicación. Ruta: /design-preview/nuevo.
 *
 *  · Escena 3D decorativa arriba: formas blandas y un suelo que se derrite.
 *  · Cada función se representa con un emoji; las funciones afines se
 *    FUSIONAN en un mosaico. Los emojis salen de `NAV_EMOJIS`.
 *  · Paleta contenida: fondo de piedra, pizarra, y acentos apagados que sólo
 *    aparecen como filete, punto o velo de color.
 *  · Títulos en serif para un tono editorial; texto mínimo.
 */

const SurrealStage = lazy(() => import("./SurrealStage.jsx"));

/** ¿Hay WebGL? Si no, la escena se sustituye por un fondo plano. */
function hayWebGL() {
  try {
    if (typeof window === "undefined" || !window.WebGLRenderingContext) return false;
    const lienzo = document.createElement("canvas");
    return !!(lienzo.getContext("webgl2") || lienzo.getContext("webgl"));
  } catch {
    return false;
  }
}

class EscenaBoundary extends Component {
  state = { fallo: false };
  static getDerivedStateFromError() {
    return { fallo: true };
  }
  render() {
    return this.state.fallo ? this.props.respaldo : this.props.children;
  }
}

/** Mosaicos de fusión: cada uno agrupa funciones afines. */
export const FUSIONES = [
  { id: "feed", rotulo: "Feed", tono: "terra", emojis: [NAV_EMOJIS.home, NAV_EMOJIS.pulse, NAV_EMOJIS.vertical], destino: "/home" },
  { id: "chat", rotulo: "Chat", tono: "acero", emojis: [NAV_EMOJIS.messages, NAV_EMOJIS.groups, NAV_EMOJIS.circles], destino: "/messages" },
  { id: "descubrir", rotulo: "Descubrir", tono: "salvia", emojis: [NAV_EMOJIS.explore, NAV_EMOJIS.live], destino: "/explore" },
  { id: "ia", rotulo: "Kairos IA", tono: "ciruela", emojis: ["✨", "🖼️", "🎥", "📝", "🎙️"], destino: "/kairos" },
  { id: "tu", rotulo: "Tú", tono: "ocre", emojis: [NAV_EMOJIS.profile, NAV_EMOJIS.saved, NAV_EMOJIS.capsules, NAV_EMOJIS.analytics], destino: "/profile" },
  { id: "control", rotulo: "Control", tono: "terra", emojis: [NAV_EMOJIS.settings, NAV_EMOJIS.moderation, NAV_EMOJIS.notifications], destino: "/settings" }
];

/** Barra inferior: cinco destinos; el central es la acción de crear. */
const BARRA = [
  { id: "home", emoji: NAV_EMOJIS.home, rotulo: "Inicio" },
  { id: "explore", emoji: NAV_EMOJIS.explore, rotulo: "Buscar" },
  { id: "create", emoji: NAV_EMOJIS.create, rotulo: "Crear", central: true },
  { id: "ia", emoji: "✨", rotulo: "IA" },
  { id: "profile", emoji: NAV_EMOJIS.profile, rotulo: "Tú" }
];

/** Menú lateral de escritorio: mismos destinos, una línea por función. */
const LATERAL = [
  { id: "home", emoji: NAV_EMOJIS.home, rotulo: "Inicio" },
  { id: "explore", emoji: NAV_EMOJIS.explore, rotulo: "Explorar" },
  { id: "create", emoji: NAV_EMOJIS.create, rotulo: "Crear" },
  { id: "messages", emoji: NAV_EMOJIS.messages, rotulo: "Mensajes" },
  { id: "notifications", emoji: NAV_EMOJIS.notifications, rotulo: "Avisos" },
  { id: "vertical", emoji: NAV_EMOJIS.vertical, rotulo: "Vertical" },
  { id: "pulse", emoji: NAV_EMOJIS.pulse, rotulo: "Pulso" },
  { id: "live", emoji: NAV_EMOJIS.live, rotulo: "En vivo" },
  { id: "ia", emoji: "✨", rotulo: "Kairos" },
  { id: "profile", emoji: NAV_EMOJIS.profile, rotulo: "Perfil" },
  { id: "settings", emoji: NAV_EMOJIS.settings, rotulo: "Ajustes" }
];

/** Acciones de creación: fusión de publicar, medios e IA. */
const CREAR = [
  { id: "texto", emoji: "📝", rotulo: "Texto" },
  { id: "foto", emoji: "📸", rotulo: "Foto" },
  { id: "video", emoji: "🎬", rotulo: "Video" },
  { id: "audio", emoji: "🎙️", rotulo: "Audio" },
  { id: "ia", emoji: "✨", rotulo: "IA" },
  { id: "vivo", emoji: "🔴", rotulo: "Vivo" }
];

/** Reacciones: las mismas seis que usa la aplicación real. */
const REACCIONES = [
  { type: "like", emoji: "❤️", label: "Me gusta" },
  { type: "love", emoji: "😍", label: "Me encanta" },
  { type: "laugh", emoji: "😂", label: "Me divierte" },
  { type: "wow", emoji: "😮", label: "Me sorprende" },
  { type: "sad", emoji: "😢", label: "Me entristece" },
  { type: "angry", emoji: "😡", label: "Me enoja" }
];

const HISTORIAS = [
  { id: "h1", nombre: "Ana", emoji: "🌈", visto: false },
  { id: "h2", nombre: "Luis", emoji: "🦊", visto: false },
  { id: "h3", nombre: "Mía", emoji: "🌵", visto: true },
  { id: "h4", nombre: "Hugo", emoji: "🎨", visto: false },
  { id: "h5", nombre: "Sol", emoji: "🍉", visto: true },
  { id: "h6", nombre: "Ivo", emoji: "🐙", visto: false }
];

const PUBLICACIONES = [
  {
    id: "p1",
    autor: "Ana",
    avatar: "🌈",
    hace: "2 h",
    tono: "terra",
    mosaico: ["🎨", "🖌️", "✨"],
    texto: "Paleta nueva",
    etiquetas: ["#diseño"],
    reaccion: null,
    total: 128,
    comentarios: 24,
    compartidos: 8
  },
  {
    id: "p2",
    autor: "Luis",
    avatar: "🦊",
    hace: "5 h",
    tono: "salvia",
    mosaico: ["🎬", "🎙️", "🔴"],
    texto: "Directo hoy",
    etiquetas: ["#vivo"],
    reaccion: "love",
    total: 342,
    comentarios: 57,
    compartidos: 19
  }
];

const SUGERENCIAS = [
  { id: "s1", nombre: "Mía", avatar: "🌵" },
  { id: "s2", nombre: "Hugo", avatar: "🎨" },
  { id: "s3", nombre: "Sol", avatar: "🍉" }
];

function Mosaico({ emojis, tono }) {
  return (
    <span className={`nv-mosaico nv-tono-${tono}`} aria-hidden="true">
      {emojis.map((e, i) => (
        <span key={`${e}-${i}`} className="nv-mosaico-pieza">{e}</span>
      ))}
    </span>
  );
}

function Publicacion({ post }) {
  const [reaccion, setReaccion] = useState(post.reaccion);
  const [total, setTotal] = useState(post.total);
  const [abierto, setAbierto] = useState(false);
  const [guardado, setGuardado] = useState(false);
  const actual = REACCIONES.find((r) => r.type === reaccion);

  function elegir(type) {
    const siguiente = reaccion === type ? null : type;
    setTotal((t) => t + (siguiente && !reaccion ? 1 : !siguiente && reaccion ? -1 : 0));
    setReaccion(siguiente);
    setAbierto(false);
  }

  return (
    <article className="nv-post nv-brillo">
      <header className="nv-post-cabecera">
        <span className={`nv-avatar nv-tono-${post.tono}`} aria-hidden="true">{post.avatar}</span>
        <div className="nv-post-autor">
          <strong>{post.autor}</strong>
          <span className="nv-muted">{post.hace}</span>
        </div>
        <button type="button" className="nv-icono" aria-label="Más opciones">⋯</button>
      </header>

      <div className={`nv-post-media nv-tono-${post.tono}`}>
        <Mosaico emojis={post.mosaico} tono={post.tono} />
      </div>

      <p className="nv-post-texto">
        {post.texto} <span className="nv-etiqueta">{post.etiquetas.join(" ")}</span>
      </p>

      <div className="nv-acciones">
        <div className="nv-reaccion-wrap">
          <button
            type="button"
            className={`nv-accion ${reaccion ? "is-on" : ""}`}
            aria-expanded={abierto}
            aria-label={actual ? actual.label : "Reaccionar"}
            onClick={() => (reaccion ? elegir(reaccion) : setAbierto((v) => !v))}
            onContextMenu={(e) => {
              e.preventDefault();
              setAbierto((v) => !v);
            }}
          >
            <span aria-hidden="true">{actual ? actual.emoji : "🤍"}</span>
            <span>{total}</span>
          </button>
          {abierto && (
            <div className="nv-selector" role="group" aria-label="Elige una reacción">
              {REACCIONES.map((r) => (
                <button
                  key={r.type}
                  type="button"
                  className="nv-selector-opcion"
                  aria-label={r.label}
                  title={r.label}
                  onClick={() => elegir(r.type)}
                >
                  {r.emoji}
                </button>
              ))}
            </div>
          )}
        </div>
        <button type="button" className="nv-accion" aria-label="Comentar">
          <span aria-hidden="true">💬</span>
          <span>{post.comentarios}</span>
        </button>
        <button type="button" className="nv-accion" aria-label="Compartir">
          <span aria-hidden="true">🔁</span>
          <span>{post.compartidos}</span>
        </button>
        <button
          type="button"
          className={`nv-accion nv-accion-final ${guardado ? "is-on" : ""}`}
          aria-pressed={guardado}
          aria-label={guardado ? "Quitar de guardados" : "Guardar"}
          onClick={() => setGuardado((v) => !v)}
        >
          <span aria-hidden="true">{guardado ? "🔖" : "📑"}</span>
        </button>
      </div>
    </article>
  );
}

export default function NuevoDiseno() {
  const [pestana, setPestana] = useState("home");
  const [marco, setMarco] = useState("fluido");
  const [crearAbierto, setCrearAbierto] = useState(false);
  const [seguidos, setSeguidos] = useState({});
  const [conWebGL] = useState(hayWebGL);
  const [brillo, setBrillo] = useState("rosa");

  const respaldo = <div className="nv-escena-respaldo" aria-hidden="true">✨</div>;

  return (
    <div className={`nv-root ${marco === "movil" ? "is-movil" : ""}`} data-brillo={brillo}>
      <header className="nv-top">
        <div className="nv-marca" aria-label="Kronos">
          <span className="nv-logo" aria-hidden="true">K</span>
          <strong>Kronos</strong>
        </div>
        <div className="nv-top-acciones">
          <button type="button" className="nv-icono" aria-label="Buscar">🔎</button>
          <button type="button" className="nv-icono nv-con-punto" aria-label="Notificaciones">🔔</button>
          <button type="button" className="nv-icono" aria-label="Mensajes">💬</button>
          <div className="nv-brillos" role="group" aria-label="Brillo">
            <button type="button" className="is-rosa" aria-pressed={brillo === "rosa"} aria-label="Brillo rosa fosforescente" title="Rosa fosforescente" onClick={() => setBrillo("rosa")} />
            <button type="button" className="is-plata" aria-pressed={brillo === "plata"} aria-label="Brillo plata cromado" title="Plata cromada" onClick={() => setBrillo("plata")} />
          </div>
          <div className="nv-marcos" role="group" aria-label="Vista">
            <button type="button" aria-pressed={marco === "movil"} aria-label="Vista móvil" onClick={() => setMarco("movil")}>📱</button>
            <button type="button" aria-pressed={marco === "fluido"} aria-label="Vista escritorio" onClick={() => setMarco("fluido")}>🖥️</button>
          </div>
        </div>
      </header>

      <div className="nv-cuerpo">
        <nav className="nv-lateral" aria-label="Secciones">
          {LATERAL.map((item) => (
            <button
              key={item.id}
              type="button"
              className={`nv-lateral-item ${pestana === item.id ? "is-on" : ""}`}
              aria-current={pestana === item.id ? "page" : undefined}
              onClick={() => setPestana(item.id)}
            >
              <span aria-hidden="true">{item.emoji}</span>
              <span>{item.rotulo}</span>
            </button>
          ))}
        </nav>

        <main className="nv-principal">
          <section className="nv-escena" aria-label="Portada" style={{ border: "1px solid var(--nv-line)" }}>
            {conWebGL ? (
              <EscenaBoundary respaldo={respaldo}>
                <Suspense fallback={respaldo}>
                  <SurrealStage />
                </Suspense>
              </EscenaBoundary>
            ) : (
              respaldo
            )}
            <span className="nv-escena-etiqueta" aria-hidden="true">✨ 🔴 🎬</span>
          </section>

          <section className="nv-historias" aria-label="Historias">
            <button type="button" className="nv-historia nv-historia-propia" aria-label="Añadir historia">
              <span className="nv-historia-aro"><span aria-hidden="true">➕</span></span>
              <span>Tú</span>
            </button>
            {HISTORIAS.map((h) => (
              <button key={h.id} type="button" className="nv-historia" aria-label={`Historia de ${h.nombre}`}>
                <span className={`nv-historia-aro ${h.visto ? "is-visto" : ""}`}>
                  <span aria-hidden="true">{h.emoji}</span>
                </span>
                <span>{h.nombre}</span>
              </button>
            ))}
          </section>

          <section className="nv-fusiones" aria-label="Funciones">
            {FUSIONES.map((f) => (
              <button key={f.id} type="button" className={`nv-fusion nv-brillo nv-tono-${f.tono}`} title={f.destino} onClick={() => setPestana(f.id)}>
                <Mosaico emojis={f.emojis} tono={f.tono} />
                <strong>{f.rotulo}</strong>
              </button>
            ))}
          </section>

          <section className="nv-componer nv-brillo" aria-label="Crear">
            <div className="nv-componer-fila">
              <span className="nv-avatar nv-tono-ocre" aria-hidden="true">🙂</span>
              <button
                type="button"
                className="nv-componer-caja"
                aria-expanded={crearAbierto}
                onClick={() => setCrearAbierto((v) => !v)}
              >
                ¿Qué creas?
              </button>
            </div>
            <div className="nv-crear" role="group" aria-label="Tipo de publicación">
              {CREAR.map((c) => (
                <button key={c.id} type="button" className="nv-crear-chip" aria-label={c.rotulo} title={c.rotulo}>
                  <span aria-hidden="true">{c.emoji}</span>
                  <span>{c.rotulo}</span>
                </button>
              ))}
            </div>
          </section>

          <section className="nv-feed" aria-label="Publicaciones">
            {PUBLICACIONES.map((post) => <Publicacion key={post.id} post={post} />)}
          </section>
        </main>

        <aside className="nv-derecha" aria-label="Sugerencias">
          <div className="nv-tarjeta nv-brillo">
            <h2>🔥 Tendencias</h2>
            <div className="nv-chips">
              <span className="nv-chip">🎨 #diseño</span>
              <span className="nv-chip">🎬 #video</span>
              <span className="nv-chip">✨ #ia</span>
              <span className="nv-chip">🔴 #vivo</span>
            </div>
          </div>
          <div className="nv-tarjeta nv-brillo">
            <h2>👥 Sugerencias</h2>
            <ul className="nv-lista">
              {SUGERENCIAS.map((s) => (
                <li key={s.id}>
                  <span className="nv-avatar nv-tono-acero" aria-hidden="true">{s.avatar}</span>
                  <strong>{s.nombre}</strong>
                  <button
                    type="button"
                    className={`nv-seguir ${seguidos[s.id] ? "is-on" : ""}`}
                    aria-pressed={!!seguidos[s.id]}
                    aria-label={seguidos[s.id] ? `Dejar de seguir a ${s.nombre}` : `Seguir a ${s.nombre}`}
                    onClick={() => setSeguidos((prev) => ({ ...prev, [s.id]: !prev[s.id] }))}
                  >
                    {seguidos[s.id] ? "✅" : "➕"}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        </aside>
      </div>

      <nav className="nv-barra" aria-label="Principal">
        {BARRA.map((item) => (
          <button
            key={item.id}
            type="button"
            className={`nv-barra-item ${item.central ? "is-central" : ""} ${pestana === item.id ? "is-on" : ""}`}
            aria-label={item.rotulo}
            aria-current={pestana === item.id ? "page" : undefined}
            onClick={() => {
              if (item.central) setCrearAbierto((v) => !v);
              else setPestana(item.id);
            }}
          >
            <span aria-hidden="true">{item.emoji}</span>
            {!item.central && <span>{item.rotulo}</span>}
          </button>
        ))}
      </nav>

      {crearAbierto && (
        <div className="nv-hoja" role="dialog" aria-modal="false" aria-label="Crear">
          {CREAR.map((c) => (
            <button key={c.id} type="button" className="nv-hoja-opcion" aria-label={c.rotulo} title={c.rotulo}>
              <span aria-hidden="true">{c.emoji}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

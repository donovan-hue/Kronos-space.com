import { useMemo, useState } from "react";
import { Canvas, useFrame } from "@react-three/fiber";
import { ContactShadows, Float, MeshDistortMaterial } from "@react-three/drei";
import { DoubleSide, PlaneGeometry } from "three";

/**
 * Escena decorativa del «Nuevo diseño»: formas blandas que se deforman y un
 * suelo que se derrite lentamente. Es un adorno, no contiene información.
 *
 * · Sin recursos externos: no descarga HDRI ni modelos; sólo luces y geometría.
 * · Con movimiento reducido, la escena queda quieta (frameloop «demand»).
 * · La carga se hace desde `NuevoDiseno.jsx`, que cae a un fondo sin 3D si no
 *   hay WebGL.
 */

const FONDO = "#050507";

function useMovimientoReducido() {
  const [reducido] = useState(
    () => typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
  );
  return reducido;
}

/** Suelo que se derrite: una malla cuyos vértices ondulan y se hunden en el centro. */
function SueloDerretido({ reducido }) {
  const geometria = useMemo(() => new PlaneGeometry(16, 16, 72, 72), []);
  const base = useMemo(() => geometria.attributes.position.array.slice(), [geometria]);

  useFrame(({ clock }) => {
    if (reducido) return;
    const pos = geometria.attributes.position;
    const t = clock.elapsedTime * 0.35;
    for (let i = 0; i < pos.count; i++) {
      const x = base[i * 3];
      const y = base[i * 3 + 1];
      const hundimiento = Math.exp(-(x * x + y * y) / 30) * -0.35;
      pos.setZ(i, Math.sin(x * 0.55 + t) * 0.26 + Math.cos(y * 0.45 - t * 0.8) * 0.2 + hundimiento);
    }
    pos.needsUpdate = true;
    geometria.computeVertexNormals();
  });

  return (
    <mesh geometry={geometria} rotation={[-Math.PI / 2, 0, 0]} position={[0, -1.35, 0]} receiveShadow>
      <meshStandardMaterial color="#17171d" roughness={0.9} side={DoubleSide} />
    </mesh>
  );
}

/** Forma orgánica: una esfera que se deforma; con un color y una velocidad propios. */
function Masa({ position, radio, color, distorsion, velocidad, reducido, rugosidad = 0.3, emision, metalico = 0.05 }) {
  return (
    <Float
      speed={reducido ? 0 : 1.4}
      rotationIntensity={reducido ? 0 : 0.4}
      floatIntensity={reducido ? 0 : 0.6}
      floatingRange={[-0.08, 0.08]}
    >
      <mesh position={position} castShadow>
        <sphereGeometry args={[radio, 96, 96]} />
        <MeshDistortMaterial
          color={color}
          distort={reducido ? 0 : distorsion}
          speed={reducido ? 0 : velocidad}
          roughness={rugosidad}
          metalness={metalico}
          emissive={emision ?? "#000000"}
          emissiveIntensity={emision ? 0.22 : 0}
        />
      </mesh>
    </Float>
  );
}

/** Cápsula inclinada: la pieza «rígida» frente a las masas blandas. */
function Capsula({ position, reducido }) {
  return (
    <Float speed={reducido ? 0 : 1.1} rotationIntensity={reducido ? 0 : 0.5} floatIntensity={reducido ? 0 : 0.5}>
      <mesh position={position} rotation={[0.2, 0.3, 0.9]} castShadow>
        <capsuleGeometry args={[0.32, 1.5, 24, 48]} />
        <meshStandardMaterial color="#e6e9ee" roughness={0.18} metalness={0.8} />
      </mesh>
    </Float>
  );
}

function Escena({ reducido }) {
  return (
    <>
      <color attach="background" args={[FONDO]} />
      <fog attach="fog" args={[FONDO, 9, 18]} />
      <ambientLight intensity={0.35} />
      <directionalLight position={[3, 6, 4]} intensity={1.6} castShadow shadow-mapSize={[1024, 1024]} />
      <pointLight position={[-4, 2, 3]} color="#ff4fd8" intensity={9} />
      <pointLight position={[3, 1, 4]} color="#ffffff" intensity={5} />

      <SueloDerretido reducido={reducido} />
      <Masa position={[0, 0.15, 0]} radio={1.05} color="#ff4fd8" distorsion={0.5} velocidad={1.5} reducido={reducido} emision="#ff4fd8" />
      {/* La masa pequeña se funde con la grande: la «fusión» de la escena. */}
      <Masa position={[0.9, -0.4, 0.45]} radio={0.5} color="#c9ced8" distorsion={0.6} velocidad={2} reducido={reducido} rugosidad={0.2} metalico={0.7} />
      <Capsula position={[-1.55, 0.05, -0.5]} reducido={reducido} />

      <ContactShadows position={[0, -1.34, 0]} opacity={0.35} scale={10} blur={2.6} far={3} />
    </>
  );
}

export default function SurrealStage() {
  // Con movimiento reducido el lienzo se dibuja una vez y no se anima.
  const reducido = useMovimientoReducido();

  return (
    <div className="nv-escena-lienzo" aria-hidden="true">
      <Canvas
        camera={{ position: [0, 0.5, 7.4], fov: 36 }}
        dpr={[1, 1.75]}
        shadows="percentage"
        frameloop={reducido ? "demand" : "always"}
        gl={{ antialias: true }}
      >
        <Escena reducido={reducido} />
      </Canvas>
    </div>
  );
}

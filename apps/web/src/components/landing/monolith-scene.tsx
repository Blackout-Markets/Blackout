"use client";

import { Canvas, useFrame } from "@react-three/fiber";
import { Environment, Lightformer, RoundedBox } from "@react-three/drei";
import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";

/**
 * Hero object. Stock Tokens (symbols from the live Robinhood registry snapshot)
 * travel into a black glass monolith and come out sealed: same token, nothing
 * readable. The product in one picture. It leans toward the pointer and
 * turns away as you scroll, always eased, never snapped.
 */

const SPAN = 7.2; // travel distance, -SPAN/2 .. +SPAN/2
const DISC_R = 0.34;

function tickerTexture(symbol: string) {
  const c = document.createElement("canvas");
  c.width = c.height = 256;
  const g = c.getContext("2d")!;
  g.fillStyle = "#1b1c20";
  g.fillRect(0, 0, 256, 256);
  g.strokeStyle = "rgba(236,235,229,0.35)";
  g.lineWidth = 3;
  g.beginPath();
  g.arc(128, 128, 112, 0, Math.PI * 2);
  g.stroke();
  g.fillStyle = "#ecebe5";
  g.font = `500 ${symbol.length > 4 ? 46 : 58}px "IBM Plex Mono", ui-monospace, monospace`;
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.fillText(symbol, 128, 132);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  t.center.set(0.5, 0.5);
  t.rotation = Math.PI / 2;
  return t;
}

function sealedTexture() {
  const c = document.createElement("canvas");
  c.width = c.height = 256;
  const g = c.getContext("2d")!;
  g.fillStyle = "#0a0a0c";
  g.fillRect(0, 0, 256, 256);
  g.fillStyle = "#ecebe5";
  g.fillRect(56, 114, 144, 28);
  g.strokeStyle = "rgba(167,215,197,0.9)";
  g.lineWidth = 3;
  g.beginPath();
  g.arc(128, 128, 112, 0, Math.PI * 2);
  g.stroke();
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.center.set(0.5, 0.5);
  t.rotation = Math.PI / 2;
  return t;
}

function Disc({ symbol, offset, lane, speed }: { symbol: string; offset: number; lane: number; speed: number }) {
  const group = useRef<THREE.Group>(null);
  const open = useRef<THREE.Mesh>(null);
  const sealed = useRef<THREE.Mesh>(null);
  const face = useMemo(() => tickerTexture(symbol), [symbol]);
  const seal = useMemo(() => sealedTexture(), []);
  const geo = useMemo(() => new THREE.CylinderGeometry(DISC_R, DISC_R, 0.07, 64), []);

  useFrame(({ clock }) => {
    const t = clock.elapsedTime * speed + offset;
    const p = ((t % 1) + 1) % 1; // 0..1
    const x = -SPAN / 2 + p * SPAN;
    const g = group.current;
    if (!g) return;
    g.position.set(x, lane * 0.62 + Math.sin(t * 6.2 + lane) * 0.04, Math.cos(lane) * 0.05);
    g.rotation.y = Math.sin(t * 3 + lane) * 0.25;
    const inside = x > 0;
    if (open.current) open.current.visible = !inside;
    if (sealed.current) sealed.current.visible = inside;
    // fade at the edges of the stage
    const edge = Math.min(1, (SPAN / 2 - Math.abs(x)) / 0.9);
    g.scale.setScalar(Math.max(0.001, edge));
  });

  return (
    <group ref={group}>
      <mesh ref={open} geometry={geo} rotation={[Math.PI / 2, 0, 0]}>
        <meshStandardMaterial attach="material-0" color="#26272c" metalness={0.8} roughness={0.35} />
        <meshStandardMaterial attach="material-1" map={face} metalness={0.3} roughness={0.5} />
        <meshStandardMaterial attach="material-2" color="#16171a" metalness={0.6} roughness={0.4} />
      </mesh>
      <mesh ref={sealed} geometry={geo} rotation={[Math.PI / 2, 0, 0]} visible={false}>
        <meshStandardMaterial attach="material-0" color="#0d0e10" metalness={0.9} roughness={0.25} />
        <meshStandardMaterial attach="material-1" map={seal} metalness={0.2} roughness={0.6} />
        <meshStandardMaterial attach="material-2" color="#0d0e10" metalness={0.9} roughness={0.25} />
      </mesh>
    </group>
  );
}

function Monolith() {
  return (
    <RoundedBox args={[1.25, 3.3, 1.1]} radius={0.06} smoothness={6}>
      <meshPhysicalMaterial
        color="#0e0f12"
        roughness={0.18}
        metalness={0.85}
        clearcoat={1}
        clearcoatRoughness={0.04}
        envMapIntensity={2.4}
      />
    </RoundedBox>
  );
}

function Rig({ children }: { children: React.ReactNode }) {
  const g = useRef<THREE.Group>(null);
  const scroll = useRef(0);
  useEffect(() => {
    const read = () => {
      scroll.current = Math.min(1, window.scrollY / Math.max(1, window.innerHeight));
    };
    read();
    window.addEventListener("scroll", read, { passive: true });
    return () => window.removeEventListener("scroll", read);
  }, []);
  // Everything eases toward its target (pointer, scroll) instead of snapping.
  useFrame((state, delta) => {
    const dt = Math.min(delta, 1 / 20);
    const grp = g.current;
    if (!grp) return;
    const t = state.clock.elapsedTime;
    const s = scroll.current;
    const ry = -0.42 + Math.sin(t * 0.12) * 0.06 + state.pointer.x * 0.12 - s * 0.35;
    const rx = state.pointer.y * -0.05 + s * 0.12;
    grp.rotation.y = THREE.MathUtils.damp(grp.rotation.y, ry, 2.5, dt);
    grp.rotation.x = THREE.MathUtils.damp(grp.rotation.x, rx, 2.5, dt);
    grp.position.y = THREE.MathUtils.damp(grp.position.y, Math.sin(t * 0.5) * 0.05 + s * 0.6, 3, dt);
    const cam = state.camera;
    cam.position.z = THREE.MathUtils.damp(cam.position.z, 9.5 - s * 1.6, 2.5, dt);
  });
  return (
    <group position={[1.7, 0.15, 0]}>
      <group ref={g}>{children}</group>
    </group>
  );
}

export function MonolithScene({ symbols }: { symbols: string[] }) {
  const wrap = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(true);
  const [slow, setSlow] = useState(false);

  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const sync = () => setSlow(mq.matches);
    sync();
    mq.addEventListener("change", sync);
    const io = new IntersectionObserver(([e]) => setVisible(e.isIntersecting));
    if (wrap.current) io.observe(wrap.current);
    return () => {
      mq.removeEventListener("change", sync);
      io.disconnect();
    };
  }, []);

  const lanes = [-1, 0, 1];
  const discs = symbols.slice(0, 9).map((s, i) => ({
    symbol: s,
    lane: lanes[i % 3],
    offset: i / 9 + (i % 3) * 0.11,
    speed: (slow ? 0.012 : 0.045) * (1 + (i % 3) * 0.08),
  }));

  return (
    <div ref={wrap} className="absolute inset-0">
      <Canvas
        frameloop={visible && !slow ? "always" : "demand"}
        dpr={[1, 1.75]}
        camera={{ position: [0, 0.5, 9.5], fov: 30 }}
        gl={{ antialias: true, toneMapping: THREE.ACESFilmicToneMapping }}
      >
        <color attach="background" args={["#0c0d10"]} />
        <fog attach="fog" args={["#0c0d10", 9, 15]} />
        <ambientLight intensity={0.25} />
        <directionalLight position={[3, 5, 4]} intensity={1.2} />
        <Rig>
          <Monolith />
          {discs.map((d) => (
            <Disc key={d.symbol} {...d} />
          ))}
        </Rig>
        <Environment resolution={256}>
          <Lightformer form="rect" intensity={4} position={[0, 5, 2]} rotation-x={Math.PI / 2} scale={[10, 2, 1]} />
          <Lightformer form="rect" intensity={3} position={[-5, 0, 3]} rotation-y={Math.PI / 2} scale={[0.5, 8, 1]} />
          <Lightformer form="rect" intensity={2.2} position={[5, 1, 2]} rotation-y={-Math.PI / 2} scale={[0.3, 8, 1]} />
          <Lightformer form="rect" intensity={1.4} position={[3, 3, 8]} scale={[5, 2.5, 1]} />
          <Lightformer form="rect" intensity={0.8} position={[-2, -1, 8]} scale={[0.2, 9, 1]} />
          {/* broad soft wash in front: gives the faces a slow gradient sheen as they turn */}
          <Lightformer form="rect" intensity={0.35} position={[-4, 0, 9]} scale={[9, 12, 1]} />
          <Lightformer form="rect" intensity={1.2} position={[-7, 2, 5]} scale={[0.6, 10, 1]} />
          <Lightformer form="rect" intensity={0.6} color="#a7d7c5" position={[0, -3, 2]} scale={[6, 0.3, 1]} />
        </Environment>
      </Canvas>
    </div>
  );
}

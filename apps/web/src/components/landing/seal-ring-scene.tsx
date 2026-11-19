"use client";

import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { Environment, Lightformer } from "@react-three/drei";
import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";

/**
 * Hero object: the BLACKOUT mark built in 3D. A grooved ribbon with one half
 * twist (the logo) stands across the token path. Stock Tokens (symbols from
 * the Robinhood registry snapshot) go through the ring readable and come out
 * sealed. It leans toward the pointer and turns as you scroll, always eased.
 */

const SPAN = 8.4; // token travel, -SPAN/2 .. +SPAN/2
const DISC_R = 0.3;
const R = 1.55; // ring radius
const HALF_W = 0.56; // half ribbon width
const THICK = 0.05;

/** Möbius-style ribbon: one half twist, given a little thickness so edges catch light. */
function ribbonGeometry() {
  const U = 320;
  const V = 24;
  const pos: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  const P = (u: number, v: number, off: number) => {
    const a = u * Math.PI * 2;
    const tw = a / 2 + 0.55; // half twist, phase picked to match the logo's crossing
    const r = R + v * Math.cos(tw);
    const p = new THREE.Vector3(r * Math.cos(a), r * Math.sin(a), v * Math.sin(tw));
    // normal of the band at (u, v) via finite differences
    const e = 1e-3;
    const pu = (uu: number) => {
      const aa = uu * Math.PI * 2;
      const tt = aa / 2 + 0.55;
      const rr = R + v * Math.cos(tt);
      return new THREE.Vector3(rr * Math.cos(aa), rr * Math.sin(aa), v * Math.sin(tt));
    };
    const pv = (vv: number) => {
      const rr = R + vv * Math.cos(tw);
      return new THREE.Vector3(rr * Math.cos(a), rr * Math.sin(a), vv * Math.sin(tw));
    };
    const du = pu(u + e).sub(pu(u - e));
    const dv = pv(v + e).sub(pv(v - e));
    const n = du.cross(dv).normalize();
    return p.addScaledVector(n, off);
  };
  // two skins (front/back offset), stitched along the edges
  for (const off of [THICK / 2, -THICK / 2]) {
    for (let i = 0; i <= U; i++) {
      for (let j = 0; j <= V; j++) {
        const u = i / U;
        const v = -HALF_W + (2 * HALF_W * j) / V;
        const p = P(u, v, off);
        pos.push(p.x, p.y, p.z);
        uv.push(u, j / V);
      }
    }
  }
  const row = V + 1;
  const skin = (U + 1) * row;
  for (let s = 0; s < 2; s++) {
    for (let i = 0; i < U; i++) {
      for (let j = 0; j < V; j++) {
        const a = s * skin + i * row + j;
        const b = a + row;
        if (s === 0) idx.push(a, b, a + 1, b, b + 1, a + 1);
        else idx.push(a, a + 1, b, b, a + 1, b + 1);
      }
    }
  }
  for (const j of [0, V]) {
    for (let i = 0; i < U; i++) {
      const a = i * row + j;
      const b = a + row;
      const c = skin + a;
      const d = skin + b;
      if (j === 0) idx.push(a, c, b, b, c, d);
      else idx.push(a, b, c, b, d, c);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/** Grooves running along the ribbon, like the mark: a bump map of fine lines across the width. */
function grooveTexture() {
  const c = document.createElement("canvas");
  c.width = 8;
  c.height = 512;
  const g = c.getContext("2d")!;
  g.fillStyle = "#fff";
  g.fillRect(0, 0, 8, 512);
  const lines = 15;
  for (let k = 1; k < lines; k++) {
    const y = (k / lines) * 512;
    g.fillStyle = "#000";
    g.fillRect(0, y - 2, 8, 4);
    g.fillStyle = "#777";
    g.fillRect(0, y + 2, 8, 2);
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}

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
  const geo = useMemo(() => new THREE.CylinderGeometry(DISC_R, DISC_R, 0.06, 64), []);

  useFrame(({ clock }) => {
    const t = clock.elapsedTime * speed + offset;
    const p = ((t % 1) + 1) % 1;
    const x = -SPAN / 2 + p * SPAN;
    const g = group.current;
    if (!g) return;
    g.position.set(x, lane * 0.46 + Math.sin(t * 6.2 + lane) * 0.03, lane * 0.08);
    g.rotation.y = Math.sin(t * 3 + lane) * 0.2;
    const inside = x > 0;
    if (open.current) open.current.visible = !inside;
    if (sealed.current) sealed.current.visible = inside;
    const edge = Math.min(1, (SPAN / 2 - Math.abs(x)) / 1.1);
    g.scale.setScalar(Math.max(0.001, edge));
  });

  return (
    <group ref={group}>
      {/* faces toward the camera; the ring is turned so they pass through its opening */}
      <group rotation={[0, 0.5, 0]}>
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
    </group>
  );
}

function Ring() {
  const geo = useMemo(() => ribbonGeometry(), []);
  const bump = useMemo(() => grooveTexture(), []);
  return (
    <mesh geometry={geo}>
      <meshPhysicalMaterial
        color="#6fb6a0"
        metalness={0.92}
        roughness={0.26}
        bumpMap={bump}
        bumpScale={2.2}
        clearcoat={0.6}
        clearcoatRoughness={0.18}
        envMapIntensity={1.6}
        side={THREE.DoubleSide}
      />
    </mesh>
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
  useFrame((state, delta) => {
    const dt = Math.min(delta, 1 / 20);
    const grp = g.current;
    if (!grp) return;
    const t = state.clock.elapsedTime;
    const s = scroll.current;
    const ry = -0.5 + Math.sin(t * 0.12) * 0.06 + state.pointer.x * 0.12 - s * 0.35;
    const rx = 0.08 + state.pointer.y * -0.05 + s * 0.12;
    grp.rotation.y = THREE.MathUtils.damp(grp.rotation.y, ry, 2.5, dt);
    grp.rotation.x = THREE.MathUtils.damp(grp.rotation.x, rx, 2.5, dt);
    grp.position.y = THREE.MathUtils.damp(grp.position.y, Math.sin(t * 0.5) * 0.05 + s * 0.6, 3, dt);
    const cam = state.camera;
    cam.position.z = THREE.MathUtils.damp(cam.position.z, 10.5 - s * 1.6, 2.5, dt);
  });
  // wide screens: object sits right of the headline; narrow: centred above it, smaller
  const narrow = useThree((s) => s.viewport.aspect < 1);
  return (
    <group position={narrow ? [0, 1.25, 0] : [1.9, 0.35, 0]} scale={narrow ? 0.56 : 1}>
      <group ref={g}>{children}</group>
    </group>
  );
}

export function SealRingScene({ symbols }: { symbols: string[] }) {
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
    speed: (slow ? 0.012 : 0.04) * (1 + (i % 3) * 0.08),
  }));

  return (
    <div ref={wrap} className="absolute inset-0">
      <Canvas
        frameloop={visible && !slow ? "always" : "demand"}
        dpr={[1, 1.75]}
        camera={{ position: [0, 0.4, 10.5], fov: 30 }}
        gl={{ antialias: true, toneMapping: THREE.ACESFilmicToneMapping }}
      >
        <color attach="background" args={["#111216"]} />
        <fog attach="fog" args={["#111216", 10, 17]} />
        <ambientLight intensity={0.2} />
        <directionalLight position={[3, 5, 4]} intensity={1.1} />
        <Rig>
          {/* ring turned across the token path (x axis) so tokens pass through its opening */}
          <group rotation={[0, 1.05, 0]}>
            <Ring />
          </group>
          {discs.map((d) => (
            <Disc key={d.symbol} {...d} />
          ))}
        </Rig>
        <Environment resolution={256}>
          <Lightformer form="rect" intensity={4} position={[0, 5, 2]} rotation-x={Math.PI / 2} scale={[10, 2, 1]} />
          <Lightformer form="rect" intensity={3} position={[-5, 0, 3]} rotation-y={Math.PI / 2} scale={[0.5, 8, 1]} />
          <Lightformer form="rect" intensity={2.2} position={[5, 1, 2]} rotation-y={-Math.PI / 2} scale={[0.3, 8, 1]} />
          <Lightformer form="rect" intensity={1.4} position={[3, 3, 8]} scale={[5, 2.5, 1]} />
          <Lightformer form="rect" intensity={0.35} position={[-4, 0, 9]} scale={[9, 12, 1]} />
          <Lightformer form="rect" intensity={1.2} position={[-7, 2, 5]} scale={[0.6, 10, 1]} />
        </Environment>
      </Canvas>
    </div>
  );
}

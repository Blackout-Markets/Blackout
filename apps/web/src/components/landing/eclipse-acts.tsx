"use client";

import { useFrame, useThree } from "@react-three/fiber";
import { useMemo, useRef } from "react";
import * as THREE from "three";
import { C, Stage, damp, ss } from "./three-kit";

/**
 * Landing acts 2–4, same eclipse language as the hero: black bodies, pearl light,
 * one celadon accent. Each follows the cursor a little; nothing here is data.
 *   VaultScene  – pearl notes fall into a black shielded vault and go dark.
 *   CageScene   – an agent drone chases the cursor but cannot leave its policy cage.
 *   TreeScene   – a leaf lights up and its proof climbs a merkle tree to the root.
 */

const PEARL = "#f5f3ef";
const VOID = "#030405";

function Tilt({
  children,
  k = 0.25,
  fit = 5,
}: {
  children: React.ReactNode;
  k?: number;
  fit?: number;
}) {
  const g = useRef<THREE.Group>(null);
  const { pointer, viewport } = useThree();
  useFrame((_, dt) => {
    if (!g.current) return;
    g.current.scale.setScalar(Math.min(1, viewport.width / fit));
    g.current.rotation.y = damp(g.current.rotation.y, pointer.x * k, 3, dt);
    g.current.rotation.x = damp(
      g.current.rotation.x,
      -pointer.y * k * 0.6,
      3,
      dt,
    );
  });
  return <group ref={g}>{children}</group>;
}

/* ───────── Act 2 · Shielded ───────── */

const NOTES = 7;

function Vault() {
  const shell = useRef<THREE.Mesh>(null);
  const ring = useRef<THREE.Mesh>(null);
  const ringMat = useRef<THREE.MeshBasicMaterial>(null);
  const notes = useRef<(THREE.Mesh | null)[]>([]);
  const paths = useMemo(
    () =>
      Array.from({ length: NOTES }, (_, i) => {
        const a = (i / NOTES) * Math.PI * 2;
        return new THREE.Vector3(Math.cos(a) * 4.2, Math.sin(a) * 2.3, 0.6);
      }),
    [],
  );
  useFrame(({ clock }) => {
    const t = clock.elapsedTime;
    if (shell.current) shell.current.rotation.set(t * 0.07, t * 0.11, 0);
    let pulse = 0;
    notes.current.forEach((m, i) => {
      if (!m) return;
      const p = (t * 0.16 + i / NOTES) % 1;
      const k = ss(0, 1, p);
      m.position.copy(paths[i]).multiplyScalar(1 - k);
      m.scale.setScalar(0.09 * (1 - ss(0.82, 0.97, p)) + 0.001);
      pulse = Math.max(pulse, ss(0.86, 0.95, p) * (1 - ss(0.95, 1, p)));
    });
    if (ring.current && ringMat.current) {
      ring.current.scale.setScalar(1 + pulse * 0.35);
      ringMat.current.opacity = 0.25 + pulse * 0.75;
    }
  });
  return (
    <Tilt>
      <mesh>
        <sphereGeometry args={[1.05, 64, 64]} />
        <meshStandardMaterial color={VOID} metalness={0.6} roughness={0.35} />
      </mesh>
      <mesh ref={shell}>
        <icosahedronGeometry args={[1.45, 1]} />
        <meshBasicMaterial color={C.cel} wireframe transparent opacity={0.28} />
      </mesh>
      <mesh ref={ring} rotation-x={Math.PI / 2.3}>
        <torusGeometry args={[1.85, 0.008, 8, 128]} />
        <meshBasicMaterial
          ref={ringMat}
          color={C.cel}
          transparent
          opacity={0.25}
        />
      </mesh>
      {paths.map((_, i) => (
        <mesh key={i} ref={(m) => void (notes.current[i] = m)}>
          <sphereGeometry args={[1, 24, 24]} />
          <meshBasicMaterial color={PEARL} />
        </mesh>
      ))}
    </Tilt>
  );
}

/* ───────── Act 3 · Policy cage ───────── */

const HALF = new THREE.Vector3(1.9, 1.15, 0.9);

function Cage() {
  const drone = useRef<THREE.Group>(null);
  const edges = useRef<THREE.LineBasicMaterial>(null);
  const { pointer, viewport } = useThree();
  const geo = useMemo(
    () =>
      new THREE.EdgesGeometry(
        new THREE.BoxGeometry(HALF.x * 2, HALF.y * 2, HALF.z * 2),
      ),
    [],
  );
  useFrame(({ clock }, dt) => {
    const d = drone.current;
    if (!d) return;
    const wx = (pointer.x * viewport.width) / 2;
    const wy = (pointer.y * viewport.height) / 2;
    const out = Math.max(
      Math.abs(wx) - HALF.x + 0.25,
      Math.abs(wy) - HALF.y + 0.25,
      0,
    );
    d.position.x = damp(
      d.position.x,
      THREE.MathUtils.clamp(wx, -HALF.x + 0.25, HALF.x - 0.25),
      4,
      dt,
    );
    d.position.y = damp(
      d.position.y,
      THREE.MathUtils.clamp(wy, -HALF.y + 0.25, HALF.y - 0.25),
      4,
      dt,
    );
    d.position.z = Math.sin(clock.elapsedTime) * 0.4;
    d.rotation.y = damp(d.rotation.y, pointer.x * 0.8, 4, dt);
    if (edges.current) {
      const hit = ss(0, 0.6, out);
      edges.current.color.set(hit > 0.05 ? PEARL : C.cel);
      edges.current.opacity = damp(
        edges.current.opacity,
        0.3 + hit * 0.7,
        8,
        dt,
      );
    }
  });
  return (
    <Tilt k={0.18} fit={4.4}>
      <lineSegments geometry={geo}>
        <lineBasicMaterial
          ref={edges}
          color={C.cel}
          transparent
          opacity={0.3}
        />
      </lineSegments>
      <group ref={drone} scale={1.7}>
        <mesh scale={[1, 0.82, 0.9]}>
          <sphereGeometry args={[0.24, 48, 48]} />
          <meshStandardMaterial color={VOID} metalness={0.7} roughness={0.25} />
        </mesh>
        <mesh position={[0, 0.02, 0.2]}>
          <boxGeometry args={[0.26, 0.025, 0.02]} />
          <meshBasicMaterial color={C.cel} />
        </mesh>
        <mesh rotation-x={Math.PI / 2}>
          <torusGeometry args={[0.36, 0.006, 6, 64]} />
          <meshBasicMaterial color={PEARL} transparent opacity={0.5} />
        </mesh>
      </group>
    </Tilt>
  );
}

/* ───────── Act 4 · Proof tree ───────── */

type Node = { p: THREE.Vector3; parent: number };

function Tree() {
  const nodes = useMemo<Node[]>(() => {
    const out: Node[] = [];
    const levels = [1, 2, 4, 8];
    let base = 0;
    levels.forEach((n, l) => {
      for (let i = 0; i < n; i++) {
        const x = ((i + 0.5) / n - 0.5) * 4.6;
        out.push({
          p: new THREE.Vector3(x, 1.5 - l * 1.0, 0),
          parent: l === 0 ? -1 : base - levels[l - 1] + (i >> 1),
        });
      }
      base += n;
    });
    return out;
  }, []);
  const lines = useMemo(() => {
    const pts: THREE.Vector3[] = [];
    nodes.forEach((n) => n.parent >= 0 && pts.push(n.p, nodes[n.parent].p));
    return new THREE.BufferGeometry().setFromPoints(pts);
  }, [nodes]);
  const mats = useRef<(THREE.MeshBasicMaterial | null)[]>([]);
  useFrame(({ clock }) => {
    const t = clock.elapsedTime * 0.5;
    const leaf = 7 + (Math.floor(t) % 8);
    const f = t % 1;
    const path: number[] = [];
    for (let i = leaf; i >= 0; i = nodes[i].parent) path.push(i);
    mats.current.forEach((m, i) => {
      if (!m) return;
      const step = path.indexOf(i);
      const lit =
        step < 0
          ? 0
          : ss(step / 4 - 0.05, step / 4 + 0.08, f) * (1 - ss(0.9, 1, f));
      m.color.set(i === 0 && lit > 0.5 ? C.cel : PEARL);
      m.opacity = 0.18 + lit * 0.82;
    });
  });
  return (
    <Tilt k={0.3}>
      <lineSegments geometry={lines}>
        <lineBasicMaterial color={C.cel} transparent opacity={0.38} />
      </lineSegments>
      {nodes.map((n, i) => (
        <mesh key={i} position={n.p}>
          <sphereGeometry args={[i === 0 ? 0.16 : 0.08, 32, 32]} />
          <meshBasicMaterial
            ref={(m) => void (mats.current[i] = m)}
            color={PEARL}
            transparent
            opacity={0.18}
          />
        </mesh>
      ))}
    </Tilt>
  );
}

function Lights() {
  return (
    <>
      <ambientLight intensity={0.15} />
      <pointLight position={[3, 3, 4]} intensity={30} color={PEARL} />
      <pointLight position={[-3, -2, 3]} intensity={12} color={C.cel} />
    </>
  );
}

const cam = { position: [0, 0, 8] as [number, number, number], fov: 35 };

export function VaultScene({ className }: { className?: string }) {
  return (
    <Stage className={className} camera={cam}>
      <Lights />
      <Vault />
    </Stage>
  );
}

export function CageScene({ className }: { className?: string }) {
  return (
    <Stage className={className} camera={cam}>
      <Lights />
      <Cage />
    </Stage>
  );
}

export function TreeScene({ className }: { className?: string }) {
  return (
    <Stage className={className} camera={cam}>
      <Tree />
    </Stage>
  );
}

"use client";

import { RoundedBox } from "@react-three/drei";
import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import * as THREE from "three";
import { C, Stage, Studio, paint, ss, useReducedMotion } from "./three-kit";

/**
 * The whole product in one line, directly under the hero. One order slab
 * glides through four stations in 3D: readable at the agent, wiped into
 * redaction bars as it crosses the sealing pane, checked against three proof
 * lights, then flipped to show the only thing the chain keeps, a receipt.
 * Diagram of the mechanism, not live data.
 */
const STATIONS = [
  { k: "01", title: "Agent", note: "decides: buy NVDA, size, limit" },
  { k: "02", title: "Sealed intent", note: "only a commitment is posted" },
  { k: "03", title: "Proof check", note: "policy, funds, price band" },
  { k: "04", title: "Settled", note: "atomic. public sees a receipt" },
] as const;

const TERMS = ["BUY", "NVDA", "40", "≤ LIMIT"];
const PERIOD = 10; // seconds per full pass
const TW = 1024;
const TH = 368;

function face(kind: "open" | "sealed" | "receipt") {
  return paint(TW, TH, (g, mono) => {
    g.fillStyle = C.slab;
    g.fillRect(0, 0, TW, TH);
    g.strokeStyle = kind === "receipt" ? "rgba(167,215,197,.7)" : "rgba(236,235,229,.16)";
    g.lineWidth = 3;
    g.strokeRect(10, 10, TW - 20, TH - 20);
    g.textBaseline = "middle";
    g.font = `500 34px ${mono}`;
    g.fillStyle = kind === "receipt" ? C.cel : C.fg3;
    g.fillText(kind === "open" ? "INTENT · EXAMPLE" : kind === "sealed" ? "COMMITMENT" : "PROOF RECEIPT", 56, 72);
    if (kind === "receipt") {
      g.font = `500 64px ${mono}`;
      g.fillStyle = C.paper;
      g.fillText("settled · proof ok", 56, 200);
      g.font = `400 32px ${mono}`;
      g.fillStyle = C.fg3;
      g.fillText("terms: not published", 56, 296);
      return;
    }
    g.font = `500 84px ${mono}`;
    let x = 56;
    g.textBaseline = "middle";
    for (const t of TERMS) {
      const w = g.measureText(t).width;
      g.fillStyle = C.paper;
      if (kind === "open") g.fillText(t, x, 200);
      else g.fillRect(x - 6, 166, w + 12, 66);
      x += w + 44;
    }
    g.font = `400 32px ${mono}`;
    g.fillStyle = C.fg3;
    g.fillText(kind === "open" ? "readable by the agent only" : "the chain sees a hash", 56, 296);
  });
}

function Pane({ x, h, d, glow }: { x: number; h: number; d: number; glow?: RefObject<THREE.MeshBasicMaterial | null> }) {
  return (
    <group position={[x, 0, 0]}>
      <mesh>
        <boxGeometry args={[0.025, h, d]} />
        <meshPhysicalMaterial color="#0b0c0e" roughness={0.08} metalness={0.4} clearcoat={1} transparent opacity={0.55} />
      </mesh>
      {glow && (
        <mesh position={[0.02, 0, 0]} rotation={[0, Math.PI / 2, 0]}>
          <planeGeometry args={[d * 0.96, h * 0.96]} />
          <meshBasicMaterial ref={glow} color={C.paper} transparent opacity={0} depthWrite={false} side={THREE.DoubleSide} />
        </mesh>
      )}
      {[h / 2, -h / 2].map((y) => (
        <mesh key={y} position={[0, y, 0]}>
          <boxGeometry args={[0.05, 0.02, d]} />
          <meshStandardMaterial color={C.paper} metalness={0.6} roughness={0.3} />
        </mesh>
      ))}
    </group>
  );
}

function Pipeline({ onStep, reduce }: { onStep: (i: number) => void; reduce: boolean }) {
  const W = useThree((s) => s.viewport.width);
  const col = (i: number) => -W / 2 + (W * (i + 0.5)) / 4;
  const gateX = (b: number) => -W / 2 + (W * b) / 4;
  const sw = Math.min((W / 4) * 0.8, 3.4);
  const sh = sw * (TH / TW);

  const tex = useMemo(() => ({ open: face("open"), sealed: face("sealed"), receipt: face("receipt") }), []);
  useEffect(() => () => Object.values(tex).forEach((t) => t.dispose()), [tex]);
  const planes = useMemo(
    // the sealing pane sits at the first column boundary: left of it readable, right of it redacted
    () => ({
      open: new THREE.Plane(new THREE.Vector3(-1, 0, 0), -W / 4),
      sealed: new THREE.Plane(new THREE.Vector3(1, 0, 0), W / 4),
    }),
    [W],
  );

  const slab = useRef<THREE.Group>(null);
  const glow = useRef<THREE.MeshBasicMaterial>(null);
  const lights = useRef<(THREE.MeshStandardMaterial | null)[]>([]);
  const time = useRef(0);
  const last = useRef(-1);

  useFrame((_, dt) => {
    time.current = reduce ? PERIOD * 0.42 : time.current + Math.min(dt, 1 / 30);
    const p = ((time.current / PERIOD) * 4) % 4;
    const s = Math.floor(p);
    const f = p - s;
    if (s !== last.current) {
      last.current = s;
      onStep(s);
    }

    const g1 = gateX(1);

    const x = s < 3 ? col(s) + (col(s + 1) - col(s)) * ss(0.45, 1, f) : col(3);
    const enter = s === 0 ? ss(0, 0.14, f) : 1;
    const exit = s === 3 ? 1 - ss(0.82, 1, f) : 1;
    const g = slab.current;
    if (g) {
      g.position.set(x, Math.sin(time.current * 1.4) * 0.025 + (1 - enter) * -0.3 + (1 - exit) * 0.3, 0);
      g.rotation.set(-0.08, (s === 3 ? Math.PI * ss(0.08, 0.5, f) : 0) - 0.18, 0);
      g.scale.setScalar(Math.max(0.001, Math.min(enter, exit)));
    }
    // the sealing pane brightens while the slab passes through it
    if (glow.current) glow.current.opacity = Math.max(0, 1 - Math.abs(x - g1) / (sw * 0.6)) * 0.14;
    // three proof lights: policy, funds, price band
    lights.current.forEach((m, k) => {
      if (!m) return;
      const on = s === 2 ? ss(0.12 + k * 0.1, 0.22 + k * 0.1, f) : s === 3 ? 1 - ss(0.82, 1, f) : 0;
      m.emissiveIntensity = on * 1.6;
    });
  });

  const ph = sh * 2.3;
  const d = 0.5;
  return (
    <>
      <ambientLight intensity={0.25} />
      <directionalLight position={[2, 4, 5]} intensity={1} />
      <Pane x={gateX(1)} h={ph} d={d} glow={glow} />
      <Pane x={gateX(2)} h={ph} d={d} />
      <Pane x={gateX(3)} h={ph} d={d} />
      {[0, 1, 2].map((k) => (
        <mesh key={k} position={[col(2) + (k - 1) * sh * 0.5, sh * 0.95, -0.2]}>
          <boxGeometry args={[sh * 0.3, sh * 0.06, 0.06]} />
          <meshStandardMaterial
            ref={(m) => {
              lights.current[k] = m;
            }}
            color="#3a3d44"
            emissive={C.cel}
            emissiveIntensity={0}
          />
        </mesh>
      ))}
      <group ref={slab}>
        <RoundedBox args={[sw, sh, 0.07]} radius={0.02} smoothness={4}>
          <meshPhysicalMaterial color="#111216" metalness={0.6} roughness={0.32} clearcoat={1} envMapIntensity={2} />
        </RoundedBox>
        <mesh position={[0, 0, 0.037]}>
          <planeGeometry args={[sw * 0.985, sh * 0.97]} />
          <meshBasicMaterial map={tex.open} clippingPlanes={[planes.open]} toneMapped={false} />
        </mesh>
        <mesh position={[0, 0, 0.037]}>
          <planeGeometry args={[sw * 0.985, sh * 0.97]} />
          <meshBasicMaterial map={tex.sealed} clippingPlanes={[planes.sealed]} toneMapped={false} />
        </mesh>
        <mesh position={[0, 0, -0.037]} rotation={[0, Math.PI, 0]}>
          <planeGeometry args={[sw * 0.985, sh * 0.97]} />
          <meshBasicMaterial map={tex.receipt} toneMapped={false} />
        </mesh>
      </group>
      <Studio intensity={0.8} />
    </>
  );
}

export function ProtocolStrip() {
  const [step, setStep] = useState(0);
  const reduce = useReducedMotion();

  return (
    <div className="relative border-y border-line">
      <Stage className="h-[140px] sm:h-[220px] lg:h-[320px]" camera={{ position: [0, 0.35, 9], fov: 24 }}>
        <Pipeline onStep={setStep} reduce={reduce} />
      </Stage>
      <ol className="grid grid-cols-2 lg:grid-cols-4">
        {STATIONS.map((s, i) => {
          const active = i === step;
          return (
            <li
              key={s.k}
              className={
                "relative flex min-w-0 flex-col gap-2 border-t border-line px-4 py-5 sm:px-6 sm:py-6 lg:px-8 " +
                (i % 2 === 1 ? "border-l " : "") +
                (i > 0 ? "lg:border-l" : "")
              }
            >
              <span
                aria-hidden
                className="absolute inset-x-0 top-[-1px] h-px origin-left bg-paper"
                style={{
                  transform: `scaleX(${active ? 1 : 0})`,
                  transition: "transform 900ms cubic-bezier(.22,1,.36,1)",
                }}
              />
              <span className={"label transition-colors duration-700 " + (active ? "text-fg" : "")}>
                {s.k} &nbsp;{s.title}
              </span>
              <span className={"text-[13px] transition-colors duration-700 " + (active ? "text-fg-2" : "text-fg-3")}>
                {s.note}
              </span>
            </li>
          );
        })}
      </ol>
      <p className="sr-only">
        An agent decides a trade, posts only a sealed commitment, the contract checks proofs of policy, funds and price,
        then both legs settle atomically and the public sees only a receipt.
      </p>
    </div>
  );
}

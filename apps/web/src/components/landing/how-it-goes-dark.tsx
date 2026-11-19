"use client";

import { RoundedBox } from "@react-three/drei";
import { useFrame } from "@react-three/fiber";
import { useEffect, useMemo, useRef, useState, type MutableRefObject } from "react";
import * as THREE from "three";
import { C, Stage, Studio, damp, paint, ss } from "./three-kit";

/**
 * Sticky scrollytelling. Left: three steps. Right: one 3D scene scrubbed by
 * scroll (damped, so it glides): the intent slab gets redacted and sinks
 * through a proof gate whose three lights turn on, then the token and USDG
 * legs meet under it and it flips to a receipt. Mechanism, not product data.
 */
const STEPS = [
  {
    title: "The intent goes dark",
    body: "The agent commits its size, limit and counterparty rules as a hash. Only the commitment reaches the chain. The terms stay with the agent and whoever it asks for a quote.",
  },
  {
    title: "Proof instead of disclosure",
    body: "Before anything moves, the settlement contract asks for proofs: the agent's policy allows this trade, the funds exist, the price sits inside the band. It checks the claims without reading the numbers.",
  },
  {
    title: "Atomic, then silent",
    body: "Both legs settle in one transaction on Robinhood Chain, or neither does. What stays public is a proof receipt. Enough for an auditor, useless to a front-runner.",
  },
] as const;

const AX_NEG = new THREE.Vector3(-1, 0, 0);
const AX_POS = new THREE.Vector3(1, 0, 0);
const SW = 2.6;
const SH = 1.5;

function slabFace(kind: "open" | "sealed" | "receipt") {
  return paint(1024, 592, (g, mono) => {
    g.fillStyle = C.slab;
    g.fillRect(0, 0, 1024, 592);
    g.strokeStyle = kind === "receipt" ? "rgba(167,215,197,.8)" : "rgba(236,235,229,.18)";
    g.lineWidth = 4;
    g.strokeRect(12, 12, 1000, 568);
    g.textBaseline = "middle";
    g.font = `500 30px ${mono}`;
    g.fillStyle = kind === "receipt" ? C.cel : C.fg3;
    g.fillText(kind === "receipt" ? "PROOF RECEIPT · PUBLIC" : "INTENT · PRIVATE · EXAMPLE", 64, 84);
    if (kind === "receipt") {
      g.font = `500 64px ${mono}`;
      g.fillStyle = C.paper;
      g.fillText("settled atomically", 64, 250);
      g.fillStyle = C.cel;
      g.fillText("proof ok", 64, 340);
      g.font = `400 30px ${mono}`;
      g.fillStyle = C.fg3;
      g.fillText("size, price, strategy: not published", 64, 488);
      return;
    }
    const rows: [string, string][] = [
      ["size", "40 NVDA"],
      ["limit", "184.20 USDG"],
      ["with", "rfq: 3 makers"],
    ];
    rows.forEach(([k, v], i) => {
      const y = 220 + i * 110;
      g.font = `400 34px ${mono}`;
      g.fillStyle = C.fg3;
      g.fillText(k, 64, y);
      g.font = `500 56px ${mono}`;
      const w = g.measureText(v).width;
      g.fillStyle = C.paper;
      if (kind === "open") g.fillText(v, 300, y);
      else g.fillRect(292, y - 32, w + 16, 64);
    });
  });
}

function chip(label: string, w = 512, h = 160) {
  return paint(w, h, (g, mono) => {
    g.fillStyle = "#18191e";
    g.fillRect(0, 0, w, h);
    g.strokeStyle = "rgba(236,235,229,.25)";
    g.lineWidth = 4;
    g.strokeRect(6, 6, w - 12, h - 12);
    g.font = `500 52px ${mono}`;
    g.fillStyle = C.paper;
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillText(label, w / 2, h / 2 + 2);
  });
}

function Scene({ target }: { target: MutableRefObject<number> }) {
  const tex = useMemo(
    () => ({
      open: slabFace("open"),
      sealed: slabFace("sealed"),
      receipt: slabFace("receipt"),
      token: chip("NVDA leg"),
      usdg: chip("USDG leg"),
      gate: chip("PROOF GATE", 1024, 120),
    }),
    [],
  );
  useEffect(() => () => Object.values(tex).forEach((t) => t.dispose()), [tex]);
  const wipe = useMemo(() => new THREE.Plane(new THREE.Vector3(-1, 0, 0), 0), []);
  const wipeB = useMemo(() => new THREE.Plane(new THREE.Vector3(1, 0, 0), 0), []);

  const p = useRef(0);
  const root = useRef<THREE.Group>(null);
  const slab = useRef<THREE.Group>(null);
  const scan = useRef<THREE.Mesh>(null);
  const lights = useRef<(THREE.MeshStandardMaterial | null)[]>([]);
  const gateRim = useRef<THREE.MeshStandardMaterial>(null);
  const legA = useRef<THREE.Group>(null);
  const legB = useRef<THREE.Group>(null);

  useFrame((state, dt) => {
    p.current = damp(p.current, target.current, 4.5, Math.min(dt, 1 / 20));
    const P = p.current;
    const t = state.clock.elapsedTime;

    // 0 → 1: redaction wipe sweeps across the slab (world x)
    const w = ss(0.15, 0.85, P);
    const edge = -SW / 2 + w * SW;
    if (scan.current) {
      scan.current.position.x = edge;
      scan.current.visible = w > 0.001 && w < 0.999;
    }

    // 1 → 2: slab sinks to the gate; 2 → 3: through it to the chain, flips to receipt
    const y = 1.35 - ss(0.9, 1.5, P) * 1.35 - ss(2.0, 2.5, P) * 1.2 + Math.sin(t * 1.2) * 0.02;
    if (slab.current) {
      slab.current.position.y = y;
      slab.current.rotation.x = -0.35 + ss(0.9, 1.5, P) * 0.2;
      slab.current.rotation.y = ss(2.45, 2.85, P) * Math.PI + Math.sin(t * 0.5) * 0.04;
    }
    lights.current.forEach((m, k) => {
      if (m) m.emissiveIntensity = ss(1.4 + k * 0.12, 1.55 + k * 0.12, P) * 1.8;
    });
    if (gateRim.current) gateRim.current.emissiveIntensity = ss(1.2, 1.5, P) * (1 - ss(2.2, 2.6, P)) * 0.25;

    // legs slide in under the slab and meet
    const m = ss(2.1, 2.6, P);
    if (legA.current) legA.current.position.x = -3 + m * 1.95;
    if (legB.current) legB.current.position.x = 3 - m * 1.95;
    [legA.current, legB.current].forEach((g) => g && g.scale.setScalar(Math.max(0.001, ss(1.9, 2.2, P))));

    if (root.current) {
      root.current.rotation.y = -0.22 + P * 0.07 + state.pointer.x * 0.06;
      root.current.rotation.x = state.pointer.y * -0.03;
    }
    // clipping planes are world-space: build them in slab space, then transform
    if (slab.current) {
      slab.current.updateWorldMatrix(true, false);
      wipe.set(AX_NEG, edge).applyMatrix4(slab.current.matrixWorld);
      wipeB.set(AX_POS, -edge).applyMatrix4(slab.current.matrixWorld);
    }
  });

  return (
    <>
      <ambientLight intensity={0.3} />
      <directionalLight position={[3, 5, 4]} intensity={1.1} />
      <group ref={root} position={[0, 0.35, 0]}>
        {/* the intent slab */}
        <group ref={slab}>
          <RoundedBox args={[SW, SH, 0.08]} radius={0.025} smoothness={4}>
            <meshPhysicalMaterial color="#111216" metalness={0.6} roughness={0.3} clearcoat={1} envMapIntensity={2.2} />
          </RoundedBox>
          <mesh position={[0, 0, 0.042]}>
            <planeGeometry args={[SW * 0.985, SH * 0.98]} />
            <meshBasicMaterial map={tex.open} clippingPlanes={[wipeB]} toneMapped={false} />
          </mesh>
          <mesh position={[0, 0, 0.042]}>
            <planeGeometry args={[SW * 0.985, SH * 0.98]} />
            <meshBasicMaterial map={tex.sealed} clippingPlanes={[wipe]} toneMapped={false} />
          </mesh>
          <mesh position={[0, 0, -0.042]} rotation={[0, Math.PI, 0]}>
            <planeGeometry args={[SW * 0.985, SH * 0.98]} />
            <meshBasicMaterial map={tex.receipt} toneMapped={false} />
          </mesh>
          <mesh ref={scan} position={[0, 0, 0.06]}>
            <boxGeometry args={[0.018, SH * 1.08, 0.02]} />
            <meshBasicMaterial color={C.paper} toneMapped={false} />
          </mesh>
        </group>

        {/* proof gate: a horizontal frame the slab passes through */}
        <group position={[0, -0.05, 0]}>
          {[
            [0, 0, 0.95, SW + 0.7, 0.06, 0.06],
            [0, 0, -0.95, SW + 0.7, 0.06, 0.06],
            [(SW + 0.7) / 2, 0, 0, 0.06, 0.06, 1.96],
            [-(SW + 0.7) / 2, 0, 0, 0.06, 0.06, 1.96],
          ].map(([x, y, z, a, b, c], i) => (
            <mesh key={i} position={[x, y, z]}>
              <boxGeometry args={[a, b, c]} />
              <meshStandardMaterial
                ref={i === 0 ? gateRim : undefined}
                color="#2a2c31"
                metalness={0.8}
                roughness={0.25}
                emissive={C.paper}
                emissiveIntensity={0}
              />
            </mesh>
          ))}
          {[0, 1, 2].map((k) => (
            <mesh key={k} position={[-0.45 + k * 0.45, 0.06, 0.99]}>
              <boxGeometry args={[0.32, 0.05, 0.05]} />
              <meshStandardMaterial
                ref={(mm) => {
                  lights.current[k] = mm;
                }}
                color="#202228"
                emissive={C.cel}
                emissiveIntensity={0}
              />
            </mesh>
          ))}
          <mesh position={[0, -0.12, 1.0]}>
            <planeGeometry args={[1.6, 0.19]} />
            <meshBasicMaterial map={tex.gate} toneMapped={false} transparent opacity={0.85} />
          </mesh>
        </group>

        {/* the two legs meeting on chain */}
        {(
          [
            [legA, tex.token],
            [legB, tex.usdg],
          ] as const
        ).map(([r, map], i) => (
          <group key={i} ref={r} position={[i ? 3 : -3, -2.15, 0.3]}>
            <RoundedBox args={[1.2, 0.38, 0.1]} radius={0.02} smoothness={3}>
              <meshPhysicalMaterial color="#17181d" metalness={0.5} roughness={0.35} clearcoat={1} />
            </RoundedBox>
            <mesh position={[0, 0, 0.052]}>
              <planeGeometry args={[1.18, 0.37]} />
              <meshBasicMaterial map={map} toneMapped={false} />
            </mesh>
          </group>
        ))}

        {/* chain baseline */}
        <mesh position={[0, -2.45, 0]}>
          <boxGeometry args={[7, 0.006, 0.006]} />
          <meshBasicMaterial color={C.fg3} />
        </mesh>
      </group>
      <Studio />
    </>
  );
}

function Fallback({ step }: { step: number }) {
  return (
    <div className="flex h-full items-center justify-center font-mono text-[11px] text-fg-3">
      {["intent sealed", "proof gate", "receipt"][step]}
    </div>
  );
}

export function HowItGoesDark() {
  const [step, setStep] = useState(0);
  const col = useRef<HTMLDivElement>(null);
  const target = useRef(0);

  useEffect(() => {
    const el = col.current;
    if (!el) return;
    let raf = 0;
    const read = () => {
      raf = 0;
      const r = el.getBoundingClientRect();
      const mid = window.innerHeight / 2;
      // 0 when the first article's centre crosses mid-screen, 3 at the last one's
      const per = r.height / STEPS.length;
      const p = Math.min(3, Math.max(0, ((mid - r.top - per / 2) / (2 * per)) * 3));
      target.current = p;
      const s = Math.min(2, Math.round(p / 1.5));
      setStep((prev) => (prev === s ? prev : s));
    };
    const onScroll = () => {
      if (!raf) raf = requestAnimationFrame(read);
    };
    read();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
    };
  }, []);

  return (
    <div className="grid border-y border-line lg:grid-cols-[1fr_1.15fr]">
      <div ref={col} className="lg:border-r lg:border-line">
        {STEPS.map((s, n) => (
          <article
            key={s.title}
            className="flex flex-col justify-center border-b border-line py-12 last:border-b-0 lg:min-h-[72vh] lg:py-16 lg:pr-10"
          >
            <span className="label">{String(n + 1).padStart(2, "0")} / 03</span>
            <h3
              className={
                "display mt-5 text-[clamp(2.2rem,3.6vw,3.4rem)] text-fg transition-colors duration-700 " +
                (step === n ? "lg:text-fg" : "lg:text-fg-3")
              }
            >
              {s.title}
            </h3>
            <p className="mt-5 max-w-[30rem] text-[15px] leading-relaxed text-fg-2">{s.body}</p>
          </article>
        ))}
      </div>
      <div className="relative hidden lg:block">
        <div className="sticky top-16 h-[calc(100vh-4rem)]">
          <Stage className="absolute inset-0" camera={{ position: [0, -0.2, 12], fov: 30 }} fallback={<Fallback step={step} />}>
            <Scene target={target} />
          </Stage>
        </div>
      </div>
    </div>
  );
}

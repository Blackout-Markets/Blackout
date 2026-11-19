"use client";

import { RoundedBox } from "@react-three/drei";
import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { C, Stage, Studio, paint, ss, useReducedMotion } from "./three-kit";

/**
 * Policy-bound execution, in 3D. Order chips leave the agent on three rails
 * and meet a glass gate: the session policy the owner signed. Orders inside it
 * pass through and turn celadon; the rest hit the gate, show the reason the
 * contract would give, and fall off the rail. Illustration, not live data.
 */
type Order = { sym: string; qty: number; why?: string };
const QUEUE: Order[] = [
  { sym: "NVDA", qty: 40 },
  { sym: "TSLA", qty: 10, why: "market not in policy" },
  { sym: "AAPL", qty: 25 },
  { sym: "NVDA", qty: 120, why: "size above cap (50)" },
  { sym: "SPY", qty: 15 },
  { sym: "AAPL", qty: 30 },
  { sym: "NVDA", qty: 20, why: "session expired" },
];

const EVERY = 1.35; // s between orders
const LIFE = 4.6; // s per order
const CYCLE = EVERY * QUEUE.length;

function chipTex(label: string, tone: "open" | "pass" | "blocked") {
  return paint(384, 128, (g, mono) => {
    g.fillStyle =
      tone === "pass" ? C.cel : tone === "blocked" ? "#202228" : C.paper;
    g.fillRect(0, 0, 384, 128);
    g.font = `500 52px ${mono}`;
    g.fillStyle = tone === "blocked" ? C.fg3 : C.ink;
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillText(label, 192, 66);
    if (tone === "blocked") {
      g.strokeStyle = C.paper;
      g.lineWidth = 5;
      g.beginPath();
      g.moveTo(30, 64);
      g.lineTo(354, 64);
      g.stroke();
    }
  });
}

function labelTex(text: string, color: string, w = 768) {
  return paint(w, 96, (g, mono) => {
    g.clearRect(0, 0, w, 96);
    g.font = `500 40px ${mono}`;
    g.fillStyle = color;
    g.textBaseline = "middle";
    g.fillText(text, 8, 50);
  });
}

function Chip({
  o,
  i,
  gateX,
  startX,
  endX,
  laneY,
  reduce,
}: {
  o: Order;
  i: number;
  gateX: number;
  startX: number;
  endX: number;
  laneY: number;
  reduce: boolean;
}) {
  const label = `${o.sym} ${o.qty}`;
  const tex = useMemo(
    () => ({
      open: chipTex(label, "open"),
      end: chipTex(label, o.why ? "blocked" : "pass"),
      note: o.why
        ? labelTex(`reverted: ${o.why}`, C.paper)
        : labelTex("within policy", C.cel, 512),
    }),
    [label, o.why],
  );
  useEffect(() => () => Object.values(tex).forEach((t) => t.dispose()), [tex]);
  const g = useRef<THREE.Group>(null);
  const face = useRef<THREE.MeshBasicMaterial>(null);
  const note = useRef<THREE.Mesh>(null);
  const noteMat = useRef<THREE.MeshBasicMaterial>(null);
  const time = useRef(0);
  const W = 1.25;
  const NW = o.why ? 3.2 : 2.0;

  useFrame((_, dt) => {
    time.current = reduce ? 2.9 : time.current + Math.min(dt, 1 / 30);
    const local = (((time.current - i * EVERY) % CYCLE) + CYCLE) % CYCLE;
    const grp = g.current;
    if (!grp) return;
    const alive = local < LIFE;
    grp.visible = alive;
    if (!alive) return;
    const a = local / LIFE; // 0..1
    const fadeIn = ss(0, 0.08, a);
    let x: number;
    let y = laneY;
    let rz = 0;
    let rx = 0;
    let fade = fadeIn;
    let switched = false;
    let noteOn = 0;
    if (!o.why) {
      x = startX + (endX - startX) * ss(0, 0.82, a);
      switched = x > gateX;
      fade *= 1 - ss(0.84, 1, a);
      noteOn = ss(0.42, 0.5, a) * (1 - ss(0.7, 0.8, a));
    } else {
      const stop = gateX - W / 2 - 0.08;
      const hit = ss(0, 0.4, a);
      // overshoot a hair into the gate, then settle back: reads as a bump
      x =
        startX +
        (stop - startX) * hit +
        Math.sin(ss(0.36, 0.5, a) * Math.PI) * 0.06;
      switched = a > 0.42;
      const fall = ss(0.66, 1, a);
      y = laneY - fall * fall * 2.4;
      rz = -fall * 0.9;
      rx = fall * 0.6;
      fade *= 1 - ss(0.8, 1, a);
      noteOn = ss(0.42, 0.5, a) * (1 - ss(0.72, 0.84, a));
    }
    grp.position.set(x, y, 0);
    grp.rotation.set(rx, 0, rz);
    grp.scale.setScalar(Math.max(0.001, fade));
    if (face.current) face.current.map = switched ? tex.end : tex.open;
    if (note.current && noteMat.current) {
      note.current.visible = noteOn > 0.01;
      noteMat.current.opacity = noteOn;
      note.current.position.set(
        gateX - x + 0.25 + NW / 2,
        o.why ? 0.42 : 0.42,
        0.08,
      );
    }
  });

  return (
    <group ref={g}>
      <RoundedBox args={[W, 0.42, 0.14]} radius={0.03} smoothness={3}>
        <meshPhysicalMaterial
          color="#1a1b20"
          metalness={0.5}
          roughness={0.35}
          clearcoat={1}
        />
      </RoundedBox>
      <mesh position={[0, 0, 0.072]}>
        <planeGeometry args={[W * 0.96, 0.4]} />
        <meshBasicMaterial ref={face} map={tex.open} toneMapped={false} />
      </mesh>
      <mesh ref={note} position={[0, 0, 0.06]}>
        <planeGeometry args={[NW, NW / 8]} />
        <meshBasicMaterial
          ref={noteMat}
          map={tex.note}
          transparent
          depthWrite={false}
          toneMapped={false}
        />
      </mesh>
    </group>
  );
}

function Gate({ x, h }: { x: number; h: number }) {
  const title = useMemo(() => labelTex("SESSION POLICY", C.fg2, 512), []);
  const rule = useMemo(
    () => labelTex("NVDA AAPL SPY · cap 50 · 1 session", C.fg3, 1024),
    [],
  );
  useEffect(
    () => () => {
      title.dispose();
      rule.dispose();
    },
    [title, rule],
  );
  return (
    <group position={[x, 0, 0]}>
      <group rotation={[0, 0.55, 0]}>
        <RoundedBox args={[0.16, h, 1.4]} radius={0.03} smoothness={3}>
          <meshPhysicalMaterial
            color="#0b0c0e"
            metalness={0.2}
            roughness={0.05}
            transmission={0.6}
            thickness={0.4}
            clearcoat={1}
            transparent
            opacity={0.7}
          />
        </RoundedBox>
        {[-1, 1].map((s) => (
          <mesh key={s} position={[s * 0.075, 0, 0.66]}>
            <boxGeometry args={[0.012, h, 0.012]} />
            <meshBasicMaterial color={C.paper} toneMapped={false} />
          </mesh>
        ))}
      </group>
      <mesh position={[0.15 + 1.1, h / 2 + 0.55, 0]}>
        <planeGeometry args={[2.2, 0.41]} />
        <meshBasicMaterial map={title} transparent toneMapped={false} />
      </mesh>
      <mesh position={[0.15 + 2.1, h / 2 + 0.2, 0]}>
        <planeGeometry args={[4.2, 0.39]} />
        <meshBasicMaterial map={rule} transparent toneMapped={false} />
      </mesh>
    </group>
  );
}

function Rails({ reduce }: { reduce: boolean }) {
  const VW = useThree((s) => s.viewport.width);
  // The rails, gate labels and SETTLED tag need ~12 world units; narrow (phone) viewports scale the whole rig down.
  const k = Math.min(1, VW / 12);
  const W = VW / k;
  const gateX = W * 0.06;
  const startX = -W / 2 + 2.2;
  const endX = W / 2 - 2.4;
  const lanes = [0.9, 0, -0.9];
  const agent = useMemo(() => labelTex("AGENT", C.fg3, 256), []);
  const settled = useMemo(() => labelTex("SETTLED", C.fg3, 256), []);
  useEffect(
    () => () => {
      agent.dispose();
      settled.dispose();
    },
    [agent, settled],
  );
  const root = useRef<THREE.Group>(null);
  useFrame((state) => {
    if (root.current) {
      root.current.rotation.x = THREE.MathUtils.damp(
        root.current.rotation.x,
        -0.3 + state.pointer.y * 0.05,
        3,
        1 / 60,
      );
      root.current.rotation.y = THREE.MathUtils.damp(
        root.current.rotation.y,
        state.pointer.x * 0.08,
        3,
        1 / 60,
      );
    }
  });

  return (
    <>
      <ambientLight intensity={0.3} />
      <directionalLight position={[2, 5, 4]} intensity={1.1} />
      <group ref={root} rotation={[-0.3, 0, 0]} scale={k}>
        {lanes.map((y) => (
          <mesh key={y} position={[(startX + endX) / 2, y - 0.23, -0.02]}>
            <boxGeometry args={[endX - startX + 1.3, 0.01, 0.3]} />
            <meshStandardMaterial
              color="#26282e"
              metalness={0.6}
              roughness={0.4}
            />
          </mesh>
        ))}
        <mesh position={[startX - 1.1, 0, 0]}>
          <planeGeometry args={[1.2, 0.4]} />
          <meshBasicMaterial map={agent} transparent toneMapped={false} />
        </mesh>
        <mesh position={[endX + 1.5, 0, 0]}>
          <planeGeometry args={[1.2, 0.4]} />
          <meshBasicMaterial map={settled} transparent toneMapped={false} />
        </mesh>
        <Gate x={gateX} h={2.7} />
        {QUEUE.map((o, i) => (
          <Chip
            key={i}
            o={o}
            i={i}
            gateX={gateX}
            startX={startX}
            endX={endX}
            laneY={lanes[i % 3]}
            reduce={reduce}
          />
        ))}
      </group>
      <Studio intensity={0.8} />
    </>
  );
}

export function PolicyGate() {
  const reduce = useReducedMotion();
  return (
    <div className="relative overflow-hidden rounded-[14px] border border-line bg-ink-925">
      <Stage
        className="h-[260px] w-full sm:h-[400px]"
        camera={{ position: [0, 0.2, 10], fov: 30 }}
      >
        <Rails reduce={reduce} />
      </Stage>
      <p className="sr-only">
        Orders from the agent meet the session policy. Orders for allowed
        markets under the size cap pass and settle. An order for a market
        outside the policy, one above the cap, and one after the session expired
        are reverted.
      </p>
    </div>
  );
}

"use client";

import { Canvas, useThree } from "@react-three/fiber";
import { Environment, Lightformer } from "@react-three/drei";
import { useEffect, useRef, useState, type ReactNode } from "react";
import * as THREE from "three";

/**
 * Shared pieces for the landing's 3D sections. Every section gets its own small
 * canvas, mounted only when it is within a screen of the viewport and paused
 * when off-screen, so at most two WebGL contexts are alive at once.
 */

export const C = {
  paper: "#ecebe5",
  fg2: "#a4a49d",
  fg3: "#6c6c67",
  cel: "#a7d7c5",
  bg: "#0c0d10",
  ink: "#08090b",
  slab: "#141519",
} as const;

export const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
/** Smooth 0..1 between a and b. Every motion on the page goes through this or damp(). */
export const ss = (a: number, b: number, x: number) => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};
export const damp = THREE.MathUtils.damp;

export function useReducedMotion() {
  const [reduce, setReduce] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const sync = () => setReduce(mq.matches);
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);
  return reduce;
}

function useFontsReady() {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let live = true;
    document.fonts.ready.then(() => live && setReady(true));
    return () => {
      live = false;
    };
  }, []);
  return ready;
}

export function monoFamily() {
  const v = getComputedStyle(document.body).getPropertyValue("--font-plex-mono").trim();
  return v ? `${v}, ui-monospace, monospace` : "ui-monospace, monospace";
}

/** Canvas-drawn texture (labels, chips, receipts). Text uses the page's Plex Mono. */
export function paint(w: number, h: number, draw: (g: CanvasRenderingContext2D, mono: string) => void) {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const g = c.getContext("2d")!;
  draw(g, monoFamily());
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

/** Soft studio light: long strip softboxes so black glass shows its edges. */
export function Studio({ intensity = 1 }: { intensity?: number }) {
  return (
    <Environment resolution={256}>
      <Lightformer form="rect" intensity={4 * intensity} position={[0, 5, 2]} rotation-x={Math.PI / 2} scale={[10, 2, 1]} />
      <Lightformer form="rect" intensity={3 * intensity} position={[-5, 0, 3]} rotation-y={Math.PI / 2} scale={[0.5, 8, 1]} />
      <Lightformer form="rect" intensity={2.2 * intensity} position={[5, 1, 2]} rotation-y={-Math.PI / 2} scale={[0.3, 8, 1]} />
      <Lightformer form="rect" intensity={1.4 * intensity} position={[3, 3, 8]} scale={[5, 2.5, 1]} />
      <Lightformer form="rect" intensity={0.6 * intensity} color={C.cel} position={[0, -3, 2]} scale={[6, 0.3, 1]} />
    </Environment>
  );
}

/**
 * R3F's setFrameloop("always") only flips state; it does not restart the rAF
 * loop that went idle while the canvas was on "demand". Without a kick the
 * scene stays frozen until some input (a click) happens to invalidate it.
 */
function LoopKick({ frameloop }: { frameloop: "always" | "demand" }) {
  const invalidate = useThree((s) => s.invalidate);
  useEffect(() => {
    invalidate();
  }, [frameloop, invalidate]);
  return null;
}

type StageProps = {
  className?: string;
  children: ReactNode;
  camera?: { position: [number, number, number]; fov: number };
  /** Rendered instead of the canvas until it mounts (and if WebGL is missing). */
  fallback?: ReactNode;
};

export function Stage({ className, children, camera = { position: [0, 0, 10], fov: 30 }, fallback }: StageProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  const [visible, setVisible] = useState(false);
  const fonts = useFontsReady();
  const reduce = useReducedMotion();

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const mount = new IntersectionObserver(([e]) => setNear(e.isIntersecting), { rootMargin: "100% 0px 100% 0px" });
    const vis = new IntersectionObserver(([e]) => setVisible(e.isIntersecting));
    mount.observe(el);
    vis.observe(el);
    return () => {
      mount.disconnect();
      vis.disconnect();
    };
  }, []);

  return (
    <div ref={ref} className={className} aria-hidden>
      {near && fonts ? (
        <Canvas
          frameloop={visible && !reduce ? "always" : "demand"}
          dpr={[1, 1.75]}
          camera={camera}
          gl={{ antialias: true, toneMapping: THREE.ACESFilmicToneMapping, powerPreference: "high-performance" }}
          onCreated={({ gl }) => {
            gl.localClippingEnabled = true;
          }}
        >
          <LoopKick frameloop={visible && !reduce ? "always" : "demand"} />
          {children}
        </Canvas>
      ) : (
        fallback
      )}
    </div>
  );
}

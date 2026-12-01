"use client";

import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { C, Stage, damp } from "./three-kit";

/**
 * Hero object: an order book as a cloud of ~9k points (price levels on rings, size as radius).
 * The cursor is a blackout lens: points under it go dark and are pushed aside, leaving a
 * celadon rim. Drag spins the pool; click seals it (collapse into the core, then re-open).
 * Exposes `seal()` via the `onReady` callback so the page can trigger it from a button.
 */

const N = 9000;

const vert = /* glsl */ `
  uniform float uTime;
  uniform vec2 uMouse;     // ndc
  uniform float uLens;     // 0..1 lens strength (hover)
  uniform float uSeal;     // 0 open .. 1 collapsed
  uniform float uPx;
  attribute vec3 aSeed;    // ring, phase, size
  varying float vDark;
  varying float vRim;
  varying float vSide;
  void main() {
    float ring = aSeed.x;
    float a = aSeed.y + uTime * (0.05 + 0.12 * (1.0 - ring)) * (mod(floor(ring * 40.0), 2.0) * 2.0 - 1.0);
    float r = mix(1.2, 4.4, ring);
    vec3 p = vec3(cos(a) * r, (ring - 0.5) * 0.35 + sin(a * 3.0 + uTime * 0.6) * 0.08 * ring, sin(a) * r);
    p.y += (position.y) * 0.9 * (1.0 - ring * 0.6);
    // seal: everything falls to a tight core
    p = mix(p, normalize(p + 1e-4) * 0.75, uSeal * uSeal * (3.0 - 2.0 * uSeal));
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    vec4 clip = projectionMatrix * mv;
    vec2 ndc = clip.xy / clip.w;
    vec2 d = ndc - uMouse;
    d.x *= 1.6;
    float dist = length(d);
    float R = 0.26 * uLens;
    vDark = 1.0 - smoothstep(R * 0.55, R, dist);
    vRim = smoothstep(R * 0.55, R * 0.9, dist) * (1.0 - smoothstep(R * 0.9, R * 1.25, dist)) * uLens;
    // push points out of the lens so the hole reads as a hole
    if (dist < R && dist > 1e-4) clip.xy += normalize(d) * (R - dist) * 0.55 * clip.w * vec2(1.0 / 1.6, 1.0);
    vSide = clamp(p.z / 4.4 * 0.5 + 0.5, 0.0, 1.0);
    gl_Position = clip;
    gl_PointSize = uPx * (0.6 + aSeed.z * 1.8) * (1.0 + vRim * 1.6) / -mv.z * 10.0;
  }
`;

const frag = /* glsl */ `
  uniform vec3 uPaper;
  uniform vec3 uCel;
  uniform float uSeal;
  varying float vDark;
  varying float vRim;
  varying float vSide;
  void main() {
    vec2 c = gl_PointCoord - 0.5;
    float m = 1.0 - smoothstep(0.32, 0.5, length(c));
    if (m < 0.01) discard;
    vec3 col = mix(uPaper * 0.35, uPaper, vSide);
    col = mix(col, uCel, vRim + uSeal * 0.7);
    float alpha = m * (0.25 + 0.75 * vSide) * (1.0 - vDark * 0.97);
    gl_FragColor = vec4(col, alpha);
  }
`;

function Pool({ onReady }: { onReady?: (seal: () => void) => void }) {
  const group = useRef<THREE.Group>(null);
  const core = useRef<THREE.Mesh>(null);
  const pts = useRef<THREE.Points>(null);
  const { gl, size } = useThree();
  const st = useRef({ mouse: new THREE.Vector2(9, 9), lens: 0, lensT: 0, seal: 0, sealT: 0, spin: 0, vel: 0.06, drag: false, lastX: 0, downAt: 0, tilt: 0.42 });

  const geo = useMemo(() => {
    const g = new THREE.BufferGeometry();
    const pos = new Float32Array(N * 3);
    const seed = new Float32Array(N * 3);
    let s = 7;
    const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
    for (let i = 0; i < N; i++) {
      const ring = Math.floor(rnd() * 42) / 41;
      seed[i * 3] = ring + (rnd() - 0.5) * 0.006;
      seed[i * 3 + 1] = rnd() * Math.PI * 2;
      seed[i * 3 + 2] = Math.pow(rnd(), 3);
      pos[i * 3 + 1] = (rnd() - 0.5) * 0.25;
    }
    g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    g.setAttribute("aSeed", new THREE.BufferAttribute(seed, 3));
    return g;
  }, []);

  const mat = useMemo(
    () =>
      new THREE.ShaderMaterial({
        vertexShader: vert,
        fragmentShader: frag,
        transparent: true,
        depthWrite: false,
        uniforms: {
          uTime: { value: 0 },
          uMouse: { value: new THREE.Vector2(9, 9) },
          uLens: { value: 0 },
          uSeal: { value: 0 },
          uPx: { value: 2 },
          uPaper: { value: new THREE.Color(C.paper) },
          uCel: { value: new THREE.Color(C.cel) },
        },
      }),
    [],
  );

  useEffect(() => {
    const el: HTMLElement = gl.domElement.closest<HTMLElement>("[data-pool]") ?? gl.domElement;
    const s = st.current;
    const ndc = (e: PointerEvent) => {
      const r = gl.domElement.getBoundingClientRect();
      return new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    };
    const move = (e: PointerEvent) => {
      s.mouse.copy(ndc(e));
      s.lensT = 1;
      if (s.drag) {
        s.vel = (e.clientX - s.lastX) * 0.004;
        s.lastX = e.clientX;
      }
    };
    const down = (e: PointerEvent) => {
      s.drag = true;
      s.lastX = e.clientX;
      s.downAt = performance.now();
    };
    const up = () => {
      s.drag = false;
      if (performance.now() - (s.downAt) < 220) seal();
    };
    const leave = () => {
      s.lensT = 0;
      s.drag = false;
    };
    const seal = () => {
      s.sealT = 1;
      window.setTimeout(() => (s.sealT = 0), 1400);
    };
    onReady?.(seal);
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerdown", down);
    window.addEventListener("pointerup", up);
    el.addEventListener("pointerleave", leave);
    return () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerdown", down);
      window.removeEventListener("pointerup", up);
      el.removeEventListener("pointerleave", leave);
    };
  }, [gl, onReady]);

  useFrame((_, dt) => {
    const s = st.current;
    if (!pts.current) return;
    const u = (pts.current.material as THREE.ShaderMaterial).uniforms;
    u.uTime.value += dt;
    s.lens = damp(s.lens, s.lensT, 6, dt);
    s.seal = damp(s.seal, s.sealT, s.sealT ? 5 : 2.2, dt);
    if (!s.drag) s.vel = damp(s.vel, 0.06, 1.5, dt);
    s.spin += s.vel * dt * 4;
    (u.uMouse.value as THREE.Vector2).lerp(s.mouse, 1 - Math.exp(-dt * 14));
    u.uLens.value = s.lens;
    u.uSeal.value = s.seal;
    u.uPx.value = Math.min(gl.getPixelRatio(), 1.75) * (size.width / 1440 + 0.6);
    if (group.current) {
      group.current.rotation.y = s.spin;
      group.current.rotation.x = s.tilt + (s.mouse.y < 5 ? s.mouse.y * 0.06 : 0);
    }
    if (core.current) {
      const k = 0.55 + s.seal * 0.5;
      core.current.scale.setScalar(k);
      (core.current.material as THREE.MeshBasicMaterial).opacity = 0.35 + s.seal * 0.6;
    }
  });

  return (
    <group ref={group} position={[1.6, -0.2, 0]}>
      <points ref={pts} geometry={geo} material={mat} />
      <mesh ref={core}>
        <sphereGeometry args={[1, 48, 48]} />
        <meshBasicMaterial color={C.ink} transparent opacity={0.4} />
      </mesh>
      <mesh rotation-x={Math.PI / 2}>
        <torusGeometry args={[1.05, 0.006, 8, 160]} />
        <meshBasicMaterial color={C.cel} transparent opacity={0.8} />
      </mesh>
    </group>
  );
}

export function DarkPool({ onReady }: { onReady?: (seal: () => void) => void }) {
  return (
    <Stage className="absolute inset-0 cursor-crosshair" camera={{ position: [0, 3.2, 11], fov: 34 }}>
      <Pool onReady={onReady} />
    </Stage>
  );
}

"use client";

import { useFrame, useThree } from "@react-three/fiber";
import { useMemo, useRef } from "react";
import * as THREE from "three";
import { C, Stage, Studio, damp, ss } from "./three-kit";

/**
 * Hero: a total eclipse. The black moon follows the cursor a little, so moving
 * away uncovers a crescent of sun and dims the corona; centring it again brings
 * back totality. Click flares the corona. Agent drones fly into the shadow:
 * their hex shield ignites while they cross the corona and they vanish inside,
 * except for their celadon visor line.
 */

const R = 1.75;
const SUN = new THREE.Vector3(2.15, 0.85, 0);
const PEARL = new THREE.Color("#f5f3ef");
const CEL = new THREE.Color(C.cel);

const coronaVert = /* glsl */ `
  varying vec2 vUv;
  void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
`;
const coronaFrag = /* glsl */ `
  uniform float uTime; uniform float uGlow; uniform float uSize; uniform float uR;
  uniform vec3 uPearl; uniform vec3 uCel;
  varying vec2 vUv;
  void main() {
    vec2 p = (vUv - 0.5) * uSize;
    float r = length(p);
    float a = atan(p.y, p.x);
    float d = max(r - uR, 0.0);
    float fil = 0.5 + 0.3 * sin(a * 7.0 + uTime * 0.25) * sin(a * 11.0 - uTime * 0.17)
              + 0.2 * sin(a * 31.0 + uTime * 0.4);
    float streak = pow(max(sin(a * 5.0 + 1.3) * sin(a * 3.0 - uTime * 0.05), 0.0), 3.0);
    float corona = exp(-d * 2.4) * (0.55 + 0.7 * fil) + streak * exp(-d * 0.7) * 0.45;
    corona *= smoothstep(uR - 0.02, uR + 0.02, r) * uGlow;
    float sun = smoothstep(uR + 0.01, uR - 0.01, r) * 1.6;
    vec3 col = mix(uCel, uPearl, exp(-d * 7.0)) * corona + uPearl * sun;
    float alpha = clamp(corona + sun, 0.0, 1.0);
    gl_FragColor = vec4(col, alpha);
  }
`;

function rand(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function Dust() {
  const geo = useMemo(() => {
    const r = rand(4663);
    const n = 700;
    const pos = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      pos[i * 3] = (r() - 0.5) * 16;
      pos[i * 3 + 1] = (r() - 0.5) * 9;
      pos[i * 3 + 2] = -3 - r() * 3;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    return g;
  }, []);
  return (
    <points geometry={geo}>
      <pointsMaterial color={C.paper} size={0.012} transparent opacity={0.45} sizeAttenuation />
    </points>
  );
}

type DroneSpec = { from: THREE.Vector3; ctrl: THREE.Vector3; speed: number; phase: number };

function Drone({ spec, moon }: { spec: DroneSpec; moon: React.RefObject<THREE.Mesh | null> }) {
  const g = useRef<THREE.Group>(null);
  const shield = useRef<THREE.LineSegments>(null);
  const curve = useMemo(
    () => new THREE.QuadraticBezierCurve3(spec.from, spec.ctrl, SUN.clone().setZ(0.7)),
    [spec],
  );
  const shieldGeo = useMemo(() => new THREE.EdgesGeometry(new THREE.IcosahedronGeometry(0.34, 1)), []);
  const tmp = useMemo(() => new THREE.Vector3(), []);

  useFrame(({ clock }) => {
    if (!g.current || !shield.current) return;
    const t = (clock.elapsedTime * spec.speed + spec.phase) % 1;
    const e = t * t * (3 - 2 * t) * 0.92 + t * 0.08;
    curve.getPoint(e, g.current.position);
    curve.getPoint(Math.min(e + 0.01, 1), tmp);
    g.current.lookAt(tmp);
    g.current.scale.setScalar(1 - e * 0.45);
    const c = moon.current ? moon.current.position : SUN;
    const dx = g.current.position.x - c.x;
    const dy = g.current.position.y - c.y;
    const r = Math.hypot(dx, dy) / R;
    // Ignite while crossing the corona band, gone inside the shadow.
    const out = ss(0.92, 1.04, r);
    const glow = r < 1 ? 0 : Math.exp(-((r - 1.25) ** 2) / 0.08);
    const m = shield.current.material as THREE.LineBasicMaterial;
    m.opacity = 0.06 * out + glow * 0.85 * (1 - Math.max(0, t - 0.97) / 0.03);
    shield.current.rotation.y += 0.01;
    shield.current.rotation.x += 0.004;
  });

  return (
    <group ref={g}>
      <mesh scale={[0.13, 0.11, 0.34]}>
        <sphereGeometry args={[1, 48, 32]} />
        <meshPhysicalMaterial color="#050607" metalness={0.9} roughness={0.22} clearcoat={1} clearcoatRoughness={0.1} />
      </mesh>
      <mesh scale={[0.134, 0.01, 0.345]}>
        <sphereGeometry args={[1, 48, 8]} />
        <meshBasicMaterial color={C.cel} toneMapped={false} />
      </mesh>
      <lineSegments ref={shield} geometry={shieldGeo}>
        <lineBasicMaterial color={C.cel} transparent opacity={0.1} toneMapped={false} />
      </lineSegments>
    </group>
  );
}

function Eclipse() {
  const moon = useRef<THREE.Mesh>(null);
  const flare = useRef(0);
  const { pointer, viewport } = useThree();
  const corona = useRef<THREE.ShaderMaterial>(null);
  const initial = useMemo(() => ({
    uTime: { value: 0 },
    uGlow: { value: 1.2 },
    uSize: { value: 9 },
    uR: { value: R },
    uPearl: { value: PEARL },
    uCel: { value: CEL },
  }), []);
  const drones = useMemo<DroneSpec[]>(
    () => [
      { from: new THREE.Vector3(-6, -2.6, 1.4), ctrl: new THREE.Vector3(-1.2, 1.6, 1.8), speed: 0.085, phase: 0 },
      { from: new THREE.Vector3(-6, -0.4, 1.0), ctrl: new THREE.Vector3(-0.6, -1.8, 1.6), speed: 0.07, phase: 0.38 },
      { from: new THREE.Vector3(-5.6, 2.8, 0.8), ctrl: new THREE.Vector3(0.2, 2.4, 1.4), speed: 0.06, phase: 0.71 },
    ],
    [],
  );

  useFrame(({ clock }, dt) => {
    if (!moon.current || !corona.current) return;
    const u = corona.current.uniforms;
    u.uTime.value = clock.elapsedTime;
    // Cursor in world units; the moon leans toward it, at most 0.42 R.
    const px = (pointer.x * viewport.width) / 2;
    const py = (pointer.y * viewport.height) / 2;
    const v = new THREE.Vector2(px - SUN.x * 0.35, py - SUN.y * 0.35);
    const k = Math.max(0, Math.min((v.length() - 1.2) / 4, 1));
    v.setLength(R * 0.42 * k);
    moon.current.position.x = damp(moon.current.position.x, SUN.x + v.x, 3, dt);
    moon.current.position.y = damp(moon.current.position.y, SUN.y + v.y, 3, dt);
    const off = Math.hypot(moon.current.position.x - SUN.x, moon.current.position.y - SUN.y) / (R * 0.42);
    flare.current = damp(flare.current, 0, 1.6, dt);
    u.uGlow.value = 1.35 - 0.85 * off + flare.current;
  });

  return (
    <>
      <Studio intensity={0.7} />
      <Dust />
      <mesh position={[SUN.x, SUN.y, -0.6]} onClick={() => (flare.current = 1.4)}>
        <planeGeometry args={[9, 9]} />
        <shaderMaterial
          ref={corona}
          vertexShader={coronaVert}
          fragmentShader={coronaFrag}
          uniforms={initial}
          transparent
          depthWrite={false}
          blending={THREE.AdditiveBlending}
          toneMapped={false}
        />
      </mesh>
      <mesh ref={moon} position={[SUN.x, SUN.y, 0]} onClick={() => (flare.current = 1.4)}>
        <circleGeometry args={[R * 1.015, 96]} />
        <meshBasicMaterial color="#030405" />
      </mesh>
      {drones.map((d, i) => (
        <Drone key={i} spec={d} moon={moon} />
      ))}
    </>
  );
}

export function EclipseScene({ className }: { className?: string }) {
  return (
    <Stage className={className} camera={{ position: [0, 0, 10], fov: 30 }}>
      <Eclipse />
    </Stage>
  );
}

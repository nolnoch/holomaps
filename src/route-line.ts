// The glowing route: a tube with a minimum on-screen width, so it reads from the overview and up close.
import * as THREE from 'three';
import type { Route, Vec3 } from './shared/format.ts';

const SIDES = 6, LIFT = 1.2;

/** Points of the leg ending at stop i, with the fall from the previous stop first. `fall` counts the falling points. */
export function legPoints(r: Route, i: number): { pts: Vec3[]; fall: number } {
  const s = r.stops[i], prev = r.stops[i - 1], pts: Vec3[] = [];
  if (prev?.drop) {
    const a = prev.pos, b = prev.drop, n = 24;
    for (let k = 0; k < n; k++) { const t = k / n; pts.push([a[0] + (b[0] - a[0]) * Math.min(1, t * 1.6), a[1] + (b[1] - a[1]) * t * t, a[2] + (b[2] - a[2]) * Math.min(1, t * 1.6)]); }
  }
  const fall = pts.length;
  if (i > 0) pts.push(...r.points.slice(s.leg[0], s.leg[1] + 1));
  return { pts, fall };
}

/** `tints`: the colour of each stop's area. The overview draws the legs in them, faintly, so that floors lying over each other can be told apart. */
export function makeRouteLine(route: Route, tints: string[]) {
  const tint: number[] = [], tc = new THREE.Color();
  const center: number[] = [], normal: number[] = [], along: number[] = [], leg: number[] = [], fallAttr: number[] = [], index: number[] = [];
  let d = 0;
  const up = new THREE.Vector3(0, 1, 0), t = new THREE.Vector3(), u = new THREE.Vector3(), v = new THREE.Vector3();
  route.stops.forEach((_, i) => {
    tc.set(tints[i]);
    const { pts, fall } = legPoints(route, i);
    const at = (k: number) => pts[Math.max(0, Math.min(pts.length - 1, k))];
    pts.forEach((p, k) => {
      const a = at(k - 1), b = at(k + 1);
      t.set(b[0] - a[0], b[1] - a[1], b[2] - a[2]).normalize();
      u.crossVectors(Math.abs(t.y) > 0.95 ? v.set(1, 0, 0) : up, t).normalize(); v.crossVectors(t, u);
      if (k) d += Math.hypot(p[0] - a[0], p[1] - a[1], p[2] - a[2]);
      const base = center.length / 3;
      for (let s = 0; s < SIDES; s++) {
        const c = Math.cos((s / SIDES) * Math.PI * 2), n = Math.sin((s / SIDES) * Math.PI * 2);
        center.push(p[0], p[1] + LIFT, p[2]); normal.push(u.x * c + v.x * n, u.y * c + v.y * n, u.z * c + v.z * n);
        along.push(d); leg.push(i); tint.push(tc.r, tc.g, tc.b); fallAttr.push(k < fall ? 1 : 0);
        if (k) { const o = (s + 1) % SIDES; index.push(base - SIDES + s, base + s, base - SIDES + o, base - SIDES + o, base + s, base + o); }
      }
    });
  });
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(center, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normal, 3));
  geo.setAttribute('along', new THREE.Float32BufferAttribute(along, 1));
  geo.setAttribute('leg', new THREE.Float32BufferAttribute(leg, 1));
  geo.setAttribute('fall', new THREE.Float32BufferAttribute(fallAttr, 1));
  geo.setAttribute('tint', new THREE.Float32BufferAttribute(tint, 3));
  geo.setIndex(index);
  const shared = { time: { value: 0 }, current: { value: 0 }, pixel: { value: 0.001 } };
  const material = (radius: number, px: number, halo: number) => new THREE.ShaderMaterial({
    uniforms: { ...shared, radius: { value: radius }, px: { value: px }, halo: { value: halo } },
    vertexShader: `
      attribute vec3 tint; attribute float along, leg, fall; uniform float radius, px, pixel;
      varying float vAlong, vLeg, vFall; varying vec3 vN, vV, vTint;
      void main() {
        vTint = tint; vAlong = along; vLeg = leg; vFall = fall;
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vN = normalize(normalMatrix * normal); vV = normalize(-mv.xyz);
        mv.xyz += vN * max(radius, px * pixel * -mv.z);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: `
      uniform float time, current, halo; varying float vAlong, vLeg, vFall; varying vec3 vN, vV, vTint;
      void main() {
        float here = abs(vLeg - current) < 0.5 ? 1.0 : (vLeg < current ? 0.10 : 0.22);
        float now = step(0.9, here);
        float f = fract((vAlong - time * 22.0) / 26.0);
        float pulse = smoothstep(0.0, 0.75, f) * (1.0 - smoothstep(0.92, 1.0, f));
        vec3 c = mix(vec3(0.36, 0.93, 1.0), vec3(1.0, 0.45, 0.2), vFall);
        float face = abs(dot(normalize(vN), normalize(vV)));
        if (current < 0.5) gl_FragColor = halo > 0.5 ? vec4(vTint, 0.04 * face * face) : vec4(mix(vTint, vec3(1.0), 0.15 + 0.5 * pulse), 0.38);
        else if (halo > 0.5) gl_FragColor = vec4(c, here * here * face * face * (0.16 + 0.3 * pulse * now));
        else gl_FragColor = vec4(mix(c, vec3(1.0), (0.25 + 0.65 * pulse * now) * (1.0 - 0.8 * vFall)), here);
        #include <colorspace_fragment>
      }`,
    transparent: true, depthWrite: false, depthTest: false, blending: halo ? THREE.AdditiveBlending : THREE.NormalBlending, side: THREE.FrontSide,
  });
  const group = new THREE.Group();
  const core = new THREE.Mesh(geo, material(0.35, 1.7, 0)), glow = new THREE.Mesh(geo, material(1.6, 8, 1));
  core.renderOrder = 11; glow.renderOrder = 10; core.frustumCulled = glow.frustumCulled = false;
  group.add(glow, core);
  return { group, uniforms: shared, dispose() { geo.dispose(); core.material.dispose(); glow.material.dispose(); } };
}

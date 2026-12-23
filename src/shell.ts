// The translucent cave: one mesh per room, split into ground and walls (always shown) and ceilings (optional).
import * as THREE from 'three';
import type { GLTF } from 'three/addons/loaders/GLTFLoader.js';
import type { Dungeon } from './shared/format.ts';

export interface RoomView { id: number; outside: boolean; uniforms: { color: { value: THREE.Color }; level: { value: number }; cut: { value: number } }; ceiling: THREE.Mesh; body: THREE.Mesh; target: number }

const vertexShader = `
  varying vec3 vN, vV, vW;
  void main() {
    vec4 w = modelMatrix * vec4(position, 1.0), mv = viewMatrix * w;
    vW = w.xyz; vN = normal; vV = cameraPosition - w.xyz;
    gl_Position = projectionMatrix * mv;
  }`;
const fragmentShader = `
  uniform vec3 color; uniform float level, cut; varying vec3 vN, vV, vW;
  void main() {
    vec3 n = normalize(vN);
    float rim = pow(1.0 - abs(dot(n, normalize(vV))), 2.2), flat_ = smoothstep(0.55, 0.9, n.y);
    // height lines every 5 yards on the walls, so slopes and drops read as relief
    float h = vW.y / 5.0, w = max(fwidth(h), 1e-4), line = (1.0 - smoothstep(0.0, 1.4, abs(fract(h - 0.5) - 0.5) / w)) * (1.0 - smoothstep(0.25, 0.6, w));
    float a = 0.035 + 0.26 * rim + 0.16 * flat_ + 0.22 * line * (1.0 - flat_);
    a *= level * (1.0 - smoothstep(cut, cut + 8.0, vW.y));
    if (a < 0.004) discard;
    gl_FragColor = vec4(mix(color, vec3(1.0), 0.25 * rim), a);
    #include <colorspace_fragment>
  }`;

export function makeShell(gltf: GLTF, d: Dungeon) {
  const group = new THREE.Group(), rooms: RoomView[] = [];
  const zone = new Map(d.zones.map((z) => [z.id, z]));
  for (const r of d.rooms) {
    const src = gltf.scene.getObjectByName(r.node) as THREE.Mesh | undefined;
    if (!src) throw new Error(`mesh.glb has no node ${r.node}`);
    const geo = src.geometry, pos = geo.getAttribute('position'), idx = geo.getIndex()!;
    geo.computeVertexNormals();
    const body: number[] = [], ceil: number[] = [], a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
    for (let i = 0; i < idx.count; i += 3) {
      const t = [idx.getX(i), idx.getX(i + 1), idx.getX(i + 2)];
      a.fromBufferAttribute(pos, t[0]); b.fromBufferAttribute(pos, t[1]).sub(a); c.fromBufferAttribute(pos, t[2]).sub(a);
      (b.cross(c).normalize().y < -0.25 ? ceil : body).push(...t);
    }
    const uniforms = { color: { value: new THREE.Color(zone.get(r.zone)!.color) }, level: { value: 0 }, cut: { value: 1e6 } };
    const mat = new THREE.ShaderMaterial({ uniforms, vertexShader, fragmentShader, transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending });
    const part = (index: number[]) => { const g = new THREE.BufferGeometry(); g.setAttribute('position', pos); g.setAttribute('normal', geo.getAttribute('normal')); g.setIndex(index); const m = new THREE.Mesh(g, mat); group.add(m); return m; };
    const view: RoomView = { id: r.id, outside: !!r.outside, uniforms, body: part(body), ceiling: part(ceil), target: 0 };
    view.ceiling.visible = false;
    rooms.push(view);
  }
  const water = gltf.scene.getObjectByName('water') as THREE.Mesh | undefined;
  if (water) {
    water.material = new THREE.MeshBasicMaterial({ color: 0x2f7dff, transparent: true, opacity: 0.16, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending });
    group.add(water);
  }
  const lava = gltf.scene.getObjectByName('lava') as THREE.Mesh | undefined;
  if (lava) {
    lava.material = new THREE.MeshBasicMaterial({ color: 0xff5a1f, transparent: true, opacity: 0.16, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending });
    group.add(lava);
  }
  return { group, rooms, water };
}

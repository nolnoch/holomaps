// Walkable-surface navmesh (Recast) over a WMO's collidable triangles and water surfaces (players swim), in app-frame yards.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { Detour, exportNavMesh, importNavMesh, init, NavMeshQuery, type NavMesh } from 'recast-navigation';
import { generateSoloNavMesh } from 'recast-navigation/generators';
import type { Vec3 } from '../../src/shared/format.ts';
import { Floor, LIQUID_CELL, nearest, type WaterTile } from '../../src/shared/paths.ts';
import { TRI_COLLISION, TRI_DETAIL, TRI_RENDER, type Wmo } from './wmo.ts';

export const collidable = (f: number) => !!(f & TRI_COLLISION) || (!!(f & TRI_RENDER) && !(f & TRI_DETAIL));
export const NODES = 32768;

/** radius is how far the walkable area stays from walls. The cache file name is a hash of the geometry and every setting.
 *  Ground under lava is switched off. With `start`, so is ground that cannot be reached from there or from one of the `also` points. */
export async function buildNav(w: Wmo, water: WaterTile[], radius: number, start?: Vec3, { cs = 0.4, slope = 50, climb = 1, lava = [] as WaterTile[], also = [] as Vec3[] } = {}): Promise<{ data: Uint8Array; mesh: NavMesh; query: NavMeshQuery }> {
  await init();
  const pos: number[] = [], idx: number[] = [];
  for (const g of w.groups) {
    const base = pos.length / 3;
    for (const v of g.positions) pos.push(v);
    for (let t = 0; t < g.triMat.length; t++)
      if (collidable(g.triFlags[t])) for (let k = 0; k < 3; k++) idx.push(base + g.indices[t * 3 + k]);
  }
  for (const t of water) {
    const base = pos.length / 3, s = LIQUID_CELL;
    pos.push(t.x, t.y, t.z, t.x, t.y, t.z + s, t.x + s, t.y, t.z + s, t.x + s, t.y, t.z);
    idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  const ch = 0.2, settings = {
    cs, ch, walkableSlopeAngle: slope, walkableHeight: Math.ceil(2 / ch), walkableClimb: Math.ceil(climb / ch), walkableRadius: Math.ceil(radius / cs),
    maxEdgeLen: 40, maxSimplificationError: 1.1, minRegionArea: 20, mergeRegionArea: 60, detailSampleDist: 2, detailSampleMaxError: 0.4,
  };
  const key = createHash('sha1').update(Float32Array.from(pos)).update(Uint32Array.from(idx)).update(JSON.stringify(settings)).digest('hex').slice(0, 16);
  const cache = new URL(`../../raw/nav-${key}.bin`, import.meta.url);
  if (!existsSync(cache)) {
    const r = generateSoloNavMesh(pos, idx, settings);
    if (!r.success) throw new Error(`navmesh: ${r.error}`);
    writeFileSync(cache, exportNavMesh(r.navMesh));
  }
  const mesh = importNavMesh(new Uint8Array(readFileSync(cache))).navMesh, query = new NavMeshQuery(mesh, { maxNodes: NODES });
  if (lava.length) {
    const hot = new Floor(); lava.forEach((t) => hot.addWater(t));
    eachPoly(mesh, (ref, p) => { const c = [0, 1, 2].map((k) => p.reduce((s, v) => s + v[k], 0) / p.length); if (hot.surface(c[0], c[1], c[2]) !== undefined) mesh.setPolyFlags(ref, 0); });
  }
  if (start) {
    const from = [start, ...also].map((p) => { const s = nearest(query, p); if (!s) throw new Error(`${p === start ? 'the entrance' : 'the "reach" point'} ${p} is not on walkable ground`); return s.ref; });
    const on = new Set<number>(), seen = new Set(from), open = [...seen];
    eachPoly(mesh, (ref) => on.add(ref));
    while (open.length) {
      const { poly, tile } = mesh.getTileAndPolyByRefUnsafe(open.pop()!);
      for (let i = poly.firstLink(); i !== Detour.DT_NULL_LINK; i = tile.links(i).next()) { const r = tile.links(i).ref(); if (on.has(r) && !seen.has(r)) { seen.add(r); open.push(r); } }
    }
    on.forEach((ref) => { if (!seen.has(ref)) mesh.setPolyFlags(ref, 0); });
  }
  return { data: exportNavMesh(mesh), mesh, query };
}

/** Tells whether a point is within `reach` yards (seen from above) of ground that is switched on, and not more than
 *  `reach` below it. There is no upper limit, so cliffs around the ground stay whole. */
export function nearWalkable(mesh: NavMesh, reach: number): (x: number, y: number, z: number) => boolean {
  const S = 2, core = new Map<string, number>() /* cell -> lowest ground */, all = new Map<string, number>(), r = Math.ceil(reach / S);
  const low = (m: Map<string, number>, k: string, y: number) => { const o = m.get(k); if (o === undefined || y < o) m.set(k, y); };
  for (const p of walkable(mesh)) for (let k = 2; k < p.length; k++) {
    const [a, b, c] = [p[0], p[k - 1], p[k]], n = Math.ceil(Math.max(Math.hypot(b[0] - a[0], b[2] - a[2]), Math.hypot(c[0] - a[0], c[2] - a[2]), Math.hypot(c[0] - b[0], c[2] - b[2])) / S) + 1;
    for (let i = 0; i <= n; i++) for (let j = 0; i + j <= n; j++) low(core, `${Math.floor((a[0] + ((b[0] - a[0]) * i + (c[0] - a[0]) * j) / n) / S)},${Math.floor((a[2] + ((b[2] - a[2]) * i + (c[2] - a[2]) * j) / n) / S)}`, Math.min(a[1], b[1], c[1]));
  }
  for (const [key, y] of core) {
    const [x, z] = key.split(',').map(Number); low(all, key, y);
    if (core.has(`${x + 1},${z}`) && core.has(`${x - 1},${z}`) && core.has(`${x},${z + 1}`) && core.has(`${x},${z - 1}`)) continue;
    for (let i = -r; i <= r; i++) for (let j = -r; j <= r; j++) if (i * i + j * j <= r * r) low(all, `${x + i},${z + j}`, y);
  }
  return (x, y, z) => y > (all.get(`${Math.floor(x / S)},${Math.floor(z / S)}`) ?? Infinity) - reach;
}

/** Outlines of all polygons that are switched on. */
export function walkable(mesh: NavMesh): Vec3[][] {
  const out: Vec3[][] = [];
  eachPoly(mesh, (_, p) => out.push(p));
  return out;
}

/** Calls f with the reference and the outline of every polygon that is switched on. */
function eachPoly(mesh: NavMesh, f: (ref: number, outline: Vec3[]) => void) {
  for (let i = 0; i < mesh.getMaxTiles(); i++) {
    const tile = mesh.getTile(i), n = tile?.header()?.polyCount() ?? 0;
    for (let p = 0; p < n; p++) {
      const poly = tile.polys(p);
      if (poly.flags()) f(mesh.getPolyRefBase(tile) | p, Array.from({ length: poly.vertCount() }, (_, k) => { const v = poly.verts(k) * 3; return [tile.verts(v), tile.verts(v + 1), tile.verts(v + 2)] as Vec3; }));
    }
  }
}

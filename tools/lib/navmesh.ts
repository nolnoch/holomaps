// Walkable-surface navmesh (Recast) over a WMO's collidable triangles and water surfaces (players swim), in app-frame yards.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { exportNavMesh, importNavMesh, init, NavMeshQuery } from 'recast-navigation';
import { generateSoloNavMesh } from 'recast-navigation/generators';
import { LIQUID_CELL, type WaterTile } from '../../src/shared/paths.ts';
import { TRI_COLLISION, TRI_DETAIL, TRI_RENDER, type Wmo } from './wmo.ts';

export const collidable = (f: number) => !!(f & TRI_COLLISION) || (!!(f & TRI_RENDER) && !(f & TRI_DETAIL));
export const NODES = 32768;

/** radius is how far the walkable area stays from walls. The cache file name carries every setting. */
export async function buildNav(w: Wmo, wmoId: number, water: WaterTile[], radius: number, { cs = 0.4, slope = 50, climb = 1 } = {}): Promise<{ data: Uint8Array; query: NavMeshQuery }> {
  await init();
  const cache = new URL(`../../raw/nav-${wmoId}-w${water.length}-r${radius}-cs${cs}-s${slope}-c${climb}.bin`, import.meta.url);
  if (!existsSync(cache)) {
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
    const ch = 0.2;
    const r = generateSoloNavMesh(pos, idx, {
      cs, ch, walkableSlopeAngle: slope, walkableHeight: Math.ceil(2 / ch), walkableClimb: Math.ceil(climb / ch), walkableRadius: Math.ceil(radius / cs),
      maxEdgeLen: 40, maxSimplificationError: 1.1, minRegionArea: 20, mergeRegionArea: 60, detailSampleDist: 2, detailSampleMaxError: 0.4,
    });
    if (!r.success) throw new Error(`navmesh: ${r.error}`);
    writeFileSync(cache, exportNavMesh(r.navMesh));
  }
  const data = new Uint8Array(readFileSync(cache));
  return { data, query: new NavMeshQuery(importNavMesh(data).navMesh, { maxNodes: NODES }) };
}

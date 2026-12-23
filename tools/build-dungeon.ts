// Usage: node tools/build-dungeon.ts <dungeon-id>
// dungeons/<id>.json + game files -> public/dungeons/<id>/{mesh.glb, navmesh.bin, dungeon.json}
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Document, NodeIO } from '@gltf-transform/core';
import { prune, weld } from '@gltf-transform/functions';
import type { Dungeon, Marker, Room, Vec3, Zone } from '../src/shared/format.ts';
import { buildRoute, dist, Floor, LIQUID_CELL, underWater, type RouteConfig, type WaterTile } from '../src/shared/paths.ts';
import { loadAdt, loadPlacedWmo, type TerrainRoom } from './lib/adt.ts';
import { buildNav, collidable, nearWalkable } from './lib/navmesh.ts';
import { loadWmo } from './lib/wmo.ts';

interface Config {
  name: string; subtitle: string; gameBuild: string; navRadius: number; waterTop?: number | Record<string, number> /* water above this height, everywhere or per room, is a stray tile in the game file */; navCell?: number /* yards; narrow doors need a finer grid than the usual 0.4 */;
  /** One of the two: a building model whose groups are the rooms, or a terrain map whose rooms are picked by area id. */
  wmo?: number;
  /** The terrain map (WDT) that `wmo` stands on, if it is not a map of its own. */
  placedOn?: number;
  /** With `placedOn`: more buildings on that map that belong to the dungeon. Their groups are numbered on from the last group of `wmo`. */
  more?: number[];
  /** With `placedOn`: patches of the map's land that belong to the dungeon, such as a cove. Numbered on after the buildings' groups. */
  ground?: TerrainRoom[];
  /** For a `wmo`: leave out whatever is farther than this many yards from ground you can reach from the entrance. */
  margin?: number;
  /** Points on ground to keep although you cannot walk there from the entrance, such as halls behind a dive. */
  reach?: Vec3[];
  /** Yards of water that still count as one pool, for lakes deeper than the usual 40. */
  deepest?: number;
  /** For a `wmo`: leave out whatever is higher than this, such as bare rock far above the rooms. */
  top?: number;
  /** For a `wmo`: groups to leave out, such as a copy of the land outside that players in the dungeon cannot reach. */
  skip?: number[];
  /** For a `wmo`: per group, the lowest and highest y to keep, such as one bridge of a cavern that two dungeons share. */
  crop?: Record<string, [number, number]>;
  terrain?: { wdt: number; rooms: TerrainRoom[]; margin: number /* yards of scenery kept around the ground you can reach from the entrance */; boxed?: boolean /* leave out land that is in no room's box, instead of adding it to the nearest room */ };
  zones: Zone[]; rooms: Record<string, { name: string; zone: string; outside?: boolean }>; markers: Marker[]; sources: Dungeon['sources'];
  routes: RouteConfig[];
}
const id = process.argv[2];
if (!id) throw new Error('usage: node tools/build-dungeon.ts <dungeon-id>');
const cfg: Config = JSON.parse(readFileSync(new URL(`../dungeons/${id}.json`, import.meta.url), 'utf8'));
const out = new URL(`../public/dungeons/${id}/`, import.meta.url);
const problems: string[] = [];
const r2 = (p: ArrayLike<number>): Vec3 => [0, 1, 2].map((k) => Math.round(p[k] * 100) / 100) as Vec3;

if (!cfg.wmo === !cfg.terrain) throw new Error(`${id}: the config needs either "wmo" or "terrain"`);
const land = cfg.terrain && await loadAdt(cfg.terrain.wdt, cfg.terrain.rooms, cfg.terrain.boxed ? { without: [] } : undefined), placed = cfg.placedOn ? await loadPlacedWmo(cfg.placedOn, cfg.wmo!, cfg.more, cfg.ground) : undefined, w = land ?? placed ?? await loadWmo(cfg.wmo!);
const waterTop = (room: number) => (typeof cfg.waterTop === 'object' ? cfg.waterTop[room] : cfg.waterTop) ?? Infinity;
// Lava is liquid type 7, or a tile whose own low bits say so (Ragefire Chasm).
const isLava = (type: number, tile: number) => type === 7 || (tile & 3) === 2;
const liquid = (lava: boolean) => w.groups.flatMap((g) => {
  const L = g.liquid; if (!L || cfg.rooms[g.index]?.outside || cfg.skip?.includes(g.index)) return [];
  return Array.from(L.tiles).flatMap((t, i): (WaterTile & { corners: number[] })[] => {
    if ((t & 15) === 15 || isLava(L.type, t) !== lava) return [];
    const tx = i % (L.nx - 1), ty = Math.floor(i / (L.nx - 1)), crop = cfg.crop?.[g.index], h = L.heights[tx + ty * L.nx];
    if ((!lava && h > waterTop(g.index)) || (crop && (h < crop[0] || h > crop[1]))) return [];
    return [{ x: L.corner[0] + tx * LIQUID_CELL, z: L.corner[2] - (ty + 1) * LIQUID_CELL, y: L.heights[tx + ty * L.nx], corners: [[0, 1], [0, 0], [1, 0], [1, 1]].map(([i, j]) => L.heights[tx + i + (ty + j) * L.nx]) }];
  });
});
const water: WaterTile[] = (land?.water ?? [...liquid(false), ...placed?.water ?? []]).filter((t) => t.y <= waterTop(-1)), lava = land ? [] : liquid(true);
// Terrain runs on far behind the hills: keep only what stands near ground a player can reach from the entrance.
const entrance = cfg.markers.find((m) => m.kind === 'entrance');
if (!entrance) throw new Error(`${id}: the config has no entrance marker`);
const nav = await buildNav(w, water, cfg.navRadius, land || cfg.placedOn || cfg.margin ? entrance.pos : undefined, { cs: cfg.navCell, lava, also: cfg.reach });
const margin = cfg.terrain?.margin ?? cfg.margin, near = margin ? nearWalkable(nav.mesh, margin) : () => true, top = cfg.top ?? Infinity;
const kept = (x: number, y: number, z: number) => y < top && near(x, y, z);
const doc = new Document(), buf = doc.createBuffer(), scene = doc.createScene(id), floor = new Floor(cfg.deepest);
const lo: Vec3 = [1e9, 1e9, 1e9], hi: Vec3 = [-1e9, -1e9, -1e9];
const addMesh = (name: string, pos: Float32Array<ArrayBuffer>, idx: Uint32Array<ArrayBuffer>) => {
  const prim = doc.createPrimitive()
    .setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(pos).setBuffer(buf))
    .setIndices(doc.createAccessor().setType('SCALAR').setArray(idx).setBuffer(buf));
  scene.addChild(doc.createNode(name).setMesh(doc.createMesh(name).addPrimitive(prim)));
};

const rooms: Room[] = [];
let tris = 0;
for (const g of w.groups) {
  if (cfg.skip?.includes(g.index)) continue;
  const keep: number[] = [];
  for (let t = 0; t < g.triMat.length; t++) {
    const [a, b, c] = [0, 1, 2].map((k) => g.indices[t * 3 + k]), mid = (k: number) => (g.positions[a * 3 + k] + g.positions[b * 3 + k] + g.positions[c * 3 + k]) / 3, [least, most] = cfg.crop?.[g.index] ?? [-Infinity, Infinity];
    if (mid(1) < least || mid(1) > most) continue;
    if (collidable(g.triFlags[t]) && kept(mid(0), mid(1), mid(2))) keep.push(a, b, c);
  }
  const map = new Map<number, number>(), pos: number[] = [];
  const idx = Uint32Array.from(keep, (i) => {
    let n = map.get(i);
    if (n === undefined) { map.set(i, (n = map.size)); pos.push(g.positions[i * 3], g.positions[i * 3 + 1], g.positions[i * 3 + 2]); }
    return n;
  });
  if (!idx.length) { if (cfg.rooms[g.index]) problems.push(`config names room ${g.index}, which has nothing solid in it`); continue; }
  floor.add(pos, idx, g.index);
  tris += idx.length / 3;
  const c: Vec3 = [0, 0, 0];
  for (let i = 0; i < pos.length; i++) c[i % 3] += pos[i] / (pos.length / 3);
  if (!cfg.rooms[g.index]?.outside) for (let i = 0; i < pos.length; i++) { lo[i % 3] = Math.min(lo[i % 3], pos[i]); hi[i % 3] = Math.max(hi[i % 3], pos[i]); }
  const node = `room_${g.index}`, rc = cfg.rooms[g.index];
  if (!rc) problems.push(`room ${g.index} (${g.name}) has no entry in the config`);
  addMesh(node, new Float32Array(pos), idx);
  rooms.push({ id: g.index, node, name: rc?.name ?? g.name, zone: rc?.zone ?? cfg.zones[0].id, outside: rc?.outside, center: r2(c) });
}
for (const id of [...Object.keys(cfg.rooms), ...cfg.skip ?? [], ...Object.keys(cfg.crop ?? {})]) if (!w.groups[+id]) problems.push(`config names room ${id}, which does not exist`);
water.forEach((t) => floor.addWater(t));
// Game water runs on under the rock. Draw only the parts with a floor below, in thirds of a tile.
const drawQuads = (name: string, corners: Vec3[][]) => { if (corners.length) addMesh(name, Float32Array.from(corners.flat(2)), Uint32Array.from(corners.flatMap((_, i) => [0, 1, 2, 0, 2, 3].map((k) => i * 4 + k)))); };
const square = (x: number, z: number, s: number, y: number[]): Vec3[] => [[x, y[0], z], [x, y[1], z + s], [x + s, y[2], z + s], [x + s, y[3], z]];
drawQuads('water', water.flatMap((t) => Array.from({ length: 9 }, (_, i) => ({ x: t.x + ((i % 3) * LIQUID_CELL) / 3, y: t.y, z: t.z + (Math.floor(i / 3) * LIQUID_CELL) / 3 })))
  .filter((q) => { const f = floor.at(q.x + LIQUID_CELL / 6, q.y, q.z + LIQUID_CELL / 6); return f && f.depth > 0 && Math.abs(f.y - q.y) < 0.1; })
  .map((q) => square(q.x, q.z, LIQUID_CELL / 3, Array(4).fill(q.y))));
// Lava is only a colour: nobody walks or swims there. It flows downhill, so every corner has its own height. It too runs on under the rock.
const lavaParts = lava.filter((t) => kept(t.x + LIQUID_CELL / 2, t.y, t.z + LIQUID_CELL / 2)).flatMap((t) => Array.from({ length: 9 }, (_, i): Vec3[] | undefined => {
  const s = LIQUID_CELL / 3, a = i % 3, b = Math.floor(i / 3), x = t.x + a * s, z = t.z + b * s, [c00, c01, c11, c10] = t.corners;
  const y = (u: number, v: number) => (c00 * (3 - u) * (3 - v) + c01 * (3 - u) * v + c11 * u * v + c10 * u * (3 - v)) / 9;
  return floor.under(x + s / 2, y(a + 0.5, b + 0.5), z + s / 2) && square(x, z, s, [y(a, b), y(a, b + 1), y(a + 1, b + 1), y(a + 1, b)]);
}));
console.log(`lava drawn: ${lavaParts.filter(Boolean).length} of ${lavaParts.length} parts`);
drawQuads('lava', lavaParts.filter((q) => q !== undefined));

for (const m of cfg.markers) { const f = floor.at(...m.pos); if (!f || Math.abs(f.y - m.pos[1]) > 2 && !underWater(floor, m.pos)) problems.push(`${m.name} is not on a floor (${f ? `nearest is ${(m.pos[1] - f.y).toFixed(1)} yd away` : 'none here'})`); }

/** First collidable triangle crossed by a-b, as a fraction of the way. Drops must have clear air. */
function blocked(a: Vec3, b: Vec3): number | undefined {
  const d = [0, 1, 2].map((k) => b[k] - a[k]); let first: number | undefined;
  for (const g of w.groups) for (let t = 0; t < g.triMat.length; t++) {
    if (!collidable(g.triFlags[t])) continue;
    const P = [0, 1, 2].map((k) => { const i = g.indices[t * 3 + k] * 3; return g.positions.subarray(i, i + 3); });
    const e1 = [0, 1, 2].map((k) => P[1][k] - P[0][k]), e2 = [0, 1, 2].map((k) => P[2][k] - P[0][k]);
    const h = cross(d, e2), det = dot(e1, h); if (Math.abs(det) < 1e-9) continue;
    const s = [0, 1, 2].map((k) => a[k] - P[0][k]), u = dot(s, h) / det; if (u < 0 || u > 1) continue;
    const q = cross(s, e1), v = dot(d, q) / det; if (v < 0 || u + v > 1) continue;
    const f = dot(e2, q) / det; if (f > 0 && f < 1 && (first === undefined || f < first)) first = f;
  }
  return first;
}
const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: number[], b: number[]) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

const routes = cfg.routes.map((rc) => {
  const { route, problems: p } = buildRoute(rc, cfg.markers, nav.query, floor);
  p.forEach((m) => problems.push(`route ${rc.id}: ${m}`));
  console.log(`route ${rc.id}`);
  for (const s of route.stops) {
    console.log(`  ${s.title}: ${s.length} yd, ${s.swim} swimming, rooms ${s.rooms.join(' > ')}`);
    // A leg through `via` leaves the walkable map: no rock in the way, and out of the water only short hops.
    let hop = 0;
    for (let i = 1; i < (s.via?.length ?? 0); i++) {
      const [a, b] = [s.via![i - 1], s.via![i]].map((p): Vec3 => underWater(floor, p) ? p : [p[0], p[1] + 1, p[2]]), hit = blocked(a, b), n = Math.max(1, Math.ceil(dist(a, b) * 4));
      if (hit !== undefined) problems.push(`route ${rc.id}: the way to "${s.title}" hits rock ${(hit * dist(a, b)).toFixed(1)} yd after ${s.via![i - 1]}`);
      for (let k = 0; k <= n; k++) {
        const p = [0, 1, 2].map((m) => s.via![i - 1][m] + ((s.via![i][m] - s.via![i - 1][m]) * k) / n) as Vec3, f = floor.at(...p);
        hop = underWater(floor, p) || (f && Math.abs(f.y - p[1]) < 1.5) ? 0 : hop + dist(s.via![i - 1], s.via![i]) / n;
        if (hop > 6) { problems.push(`route ${rc.id}: the way to "${s.title}" has more than 6 yd of air after ${s.via![i - 1]}`); break; }
      }
    }
    if (!s.drop) continue;
    const edge: Vec3 = [s.drop[0], s.pos[1] + 1.5, s.drop[2]], over = blocked([s.pos[0], edge[1], s.pos[2]], edge), down = blocked(edge, [s.drop[0], s.drop[1] + 0.5, s.drop[2]]);
    if (over !== undefined) problems.push(`route ${rc.id}: the drop at "${s.title}" hits a wall before the edge`);
    if (down !== undefined) problems.push(`route ${rc.id}: the drop at "${s.title}" hits rock ${(down * (edge[1] - s.drop[1])).toFixed(1)} yd down`);
    const depth = floor.at(...s.drop)?.depth ?? 0;
    console.log(`    drop ${dist(s.pos, s.drop).toFixed(1)} yd (${(s.pos[1] - s.drop[1]).toFixed(1)} down) onto ${depth ? `water ${depth.toFixed(1)} yd deep` : 'ground'}`);
  }
  return route;
});

const portals = w.portals.map((p) => ({ a: p.a, b: p.b, center: r2([0, 1, 2].map((k) => p.verts.reduce((s, v) => s + v[k], 0) / p.verts.length)) }));
const data: Dungeon = { id, name: cfg.name, subtitle: cfg.subtitle, gameBuild: cfg.gameBuild, deepest: cfg.deepest, bounds: [r2(lo), r2(hi)], zones: cfg.zones, rooms, water: water.map((t) => r2([t.x, t.y, t.z])), portals, markers: cfg.markers, routes, sources: cfg.sources };
await doc.transform(weld(), prune());
const glb = await new NodeIO().writeBinary(doc);
mkdirSync(out, { recursive: true });
writeFileSync(new URL('mesh.glb', out), glb);
writeFileSync(new URL('navmesh.bin', out), nav.data);
writeFileSync(new URL('dungeon.json', out), JSON.stringify(data));
console.log(`${rooms.length} rooms, ${tris} triangles, ${water.length} water tiles, ${lava.length} lava tiles, mesh ${(glb.length / 1e6).toFixed(2)} MB, navmesh ${(nav.data.length / 1e6).toFixed(2)} MB`);
if (problems.length) { console.error(`\n${problems.length} problem(s):\n- ${problems.join('\n- ')}`); process.exitCode = 1; }

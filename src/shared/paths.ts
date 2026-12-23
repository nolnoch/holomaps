// Route lines on real geometry. Shared by the build tool (node) and the route editor (browser): no node or three imports.
import type { NavMeshQuery } from 'recast-navigation';
import type { Marker, Route, Stop, Vec3 } from './format.ts';

export const LIQUID_CELL = 25 / 6;
export interface WaterTile { x: number; z: number; y: number } // min corner of a LIQUID_CELL square

/** Up-facing triangles in a grid, for exact floor heights. */
export class Floor {
  private tris: Float64Array[] = []; // ax ay az bx by bz cx cy cz room
  private cells = new Map<string, number[]>();
  private water = new Map<string, WaterTile[]>();
  private size = 6;
  /** deepest: water farther than this above a floor is taken for another storey's. */
  private deepest: number;
  constructor(deepest = 40) { this.deepest = deepest; }

  add(positions: ArrayLike<number>, indices: ArrayLike<number>, room: number) {
    for (let t = 0; t + 2 < indices.length; t += 3) {
      const p = new Float64Array(10);
      for (let k = 0; k < 3; k++) for (let m = 0; m < 3; m++) p[k * 3 + m] = positions[indices[t + k] * 3 + m];
      p[9] = room;
      const ux = p[3] - p[0], uy = p[4] - p[1], uz = p[5] - p[2], vx = p[6] - p[0], vy = p[7] - p[1], vz = p[8] - p[2];
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      if (ny <= 0.35 * Math.hypot(nx, ny, nz)) continue;
      const id = this.tris.push(p) - 1;
      this.cover(Math.min(p[0], p[3], p[6]), Math.min(p[2], p[5], p[8]), Math.max(p[0], p[3], p[6]), Math.max(p[2], p[5], p[8]), (k) => push(this.cells, k, id));
    }
  }
  addWater(t: WaterTile) { this.cover(t.x, t.z, t.x + LIQUID_CELL, t.z + LIQUID_CELL, (k) => push(this.water, k, t)); }
  private cover(x0: number, z0: number, x1: number, z1: number, f: (key: string) => void) {
    for (let i = Math.floor(x0 / this.size); i <= Math.floor(x1 / this.size); i++)
      for (let j = Math.floor(z0 / this.size); j <= Math.floor(z1 / this.size); j++) f(`${i},${j}`);
  }

  /** The place to stand or swim at (x, z) closest to y: a floor, or the water surface above it.
   *  With `toward`, storeys within a step (3 yd) of y come first, and among those the one closest to `toward`. */
  at(x: number, y: number, z: number, toward?: number): { y: number; room: number; depth: number } | undefined {
    let best: { y: number; room: number; depth: number } | undefined, least = Infinity;
    for (const id of this.cells.get(`${Math.floor(x / this.size)},${Math.floor(z / this.size)}`) ?? []) {
      const p = this.tris[id], h = this.height(p, x, z);
      if (h === undefined) continue;
      const s = this.surface(x, h, z) ?? h;
      const off = Math.abs(s - y), score = toward === undefined ? off : off < 3 ? Math.abs(s - toward) : 1e6 + off;
      if (score < least) { least = score; best = { y: s, room: p[9], depth: s - h }; }
    }
    return best;
  }
  /** The highest floor at or just under y. */
  under(x: number, y: number, z: number): { y: number; room: number } | undefined {
    let best: { y: number; room: number } | undefined;
    for (const id of this.cells.get(`${Math.floor(x / this.size)},${Math.floor(z / this.size)}`) ?? []) {
      const h = this.height(this.tris[id], x, z);
      if (h !== undefined && h <= y + 0.5 && (!best || h > best.y)) best = { y: h, room: this.tris[id][9] };
    }
    return best;
  }
  private height(p: Float64Array, x: number, z: number): number | undefined {
    const d = (p[5] - p[8]) * (p[0] - p[6]) + (p[6] - p[3]) * (p[2] - p[8]);
    if (Math.abs(d) < 1e-9) return;
    const u = ((p[5] - p[8]) * (x - p[6]) + (p[6] - p[3]) * (z - p[8])) / d, v = ((p[8] - p[2]) * (x - p[6]) + (p[0] - p[6]) * (z - p[8])) / d;
    if (u < -1e-6 || v < -1e-6 || u + v > 1 + 1e-6) return;
    return u * p[1] + v * p[4] + (1 - u - v) * p[7];
  }
  /** Water surface over a floor at y, if any. */
  surface(x: number, y: number, z: number): number | undefined {
    for (const t of this.water.get(`${Math.floor(x / this.size)},${Math.floor(z / this.size)}`) ?? [])
      if (x >= t.x && x <= t.x + LIQUID_CELL && z >= t.z && z <= t.z + LIQUID_CELL && t.y > y && t.y < y + this.deepest) return t.y;
  }
}
const push = <T>(m: Map<string, T[]>, k: string, v: T) => { const a = m.get(k); if (a) a.push(v); else m.set(k, [v]); };

const v3 = (p: Vec3) => ({ x: p[0], y: p[1], z: p[2] });
export const dist = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

export function nearest(q: NavMeshQuery, p: Vec3, r = 3) {
  const n = q.findNearestPoly(v3(p), { halfExtents: { x: r, y: r, z: r } });
  return n.success && n.nearestRef ? { ref: n.nearestRef, point: [n.nearestPoint.x, n.nearestPoint.y, n.nearestPoint.z] as Vec3 } : undefined;
}

/** Corner points from a to b, or the reason there are none. Detour reports partial paths as success, so arrival is
 *  checked by polygon. Heights are approximate until traceLine puts them on the floor. */
export function findPath(q: NavMeshQuery, a: Vec3, b: Vec3): { path: Vec3[]; polys: number[] } | { error: string } {
  const s = nearest(q, a), e = nearest(q, b);
  if (!s || !e) return { error: `the ${s ? 'end' : 'start'} is not on walkable ground` };
  const c = q.findPath(s.ref, e.ref, v3(a), v3(b), { maxPathPolys: 8192 });
  const polys = Array.from(c.polys.toTypedArray()).slice(0, c.polys.size);
  c.polys.destroy();
  if (polys[polys.length - 1] !== e.ref) return { error: 'no walkable connection' };
  const r = q.findStraightPath(v3(a), v3(b), polys, { maxStraightPathPoints: 8192 });
  const path = Array.from({ length: r.straightPathCount }, (_, i): Vec3 => [r.straightPath.get(i * 3), r.straightPath.get(i * 3 + 1), r.straightPath.get(i * 3 + 2)]);
  r.straightPath.destroy(); r.straightPathFlags.destroy(); r.straightPathRefs.destroy();
  return { path, polys };
}

export interface Line { points: Vec3[]; rooms: number[]; length: number; swim: number; hole: number /* longest stretch with no floor under it, yards */ }

/** Walkable line from a to b: evenly spaced, corners rounded where there is room, every point on the floor or the water surface. */
export function traceLine(q: NavMeshQuery, floor: Floor, a: Vec3, b: Vec3, step = 1.5): Line | { error: string } {
  const r = findPath(q, a, b);
  if ('error' in r) return r;
  const raw: Vec3[] = [];
  for (let i = 1; i < r.path.length; i++) {
    const p = r.path[i - 1], n = r.path[i], c = Math.max(1, Math.ceil(Math.hypot(n[0] - p[0], n[2] - p[2]) / step));
    for (let k = 0; k < c; k++) raw.push([0, 1, 2].map((m) => p[m] + ((n[m] - p[m]) * k) / c) as Vec3);
  }
  raw.push(r.path[r.path.length - 1]);
  const W = 4;
  const smooth = raw.map((p, i): Vec3 => {
    const w = Math.min(W, i, raw.length - 1 - i), s = [0, 0];
    for (let k = -w; k <= w; k++) { s[0] += raw[i + k][0]; s[1] += raw[i + k][2]; }
    return [s[0] / (2 * w + 1), p[1], s[1] / (2 * w + 1)];
  });

  const out: Line = { points: [], rooms: [], length: 0, swim: 0, hole: 0 };
  let hole = 0, poly = 0;
  let y = floor.at(a[0], a[1], a[2])?.y ?? a[1];
  // Where stairs start, the lower floor can run on beneath them: the path's own polygons tell which of the two is meant.
  // Their heights are rough on hills (10 yd off), so they only choose between floors within a step of the last one.
  const storey = (p: Vec3) => { for (let j = poly; j < r.polys.length; j++) { const h = q.getPolyHeight(r.polys[j], v3(p)); if (h.success && Math.abs(h.height - y) < 3) { poly = j; return h.height; } } return undefined; };
  for (let i = 0; i < raw.length; i++) {
    const toward = storey(raw[i]);
    let p = smooth[i], h = floor.at(p[0], y, p[2], toward);
    const onMesh = nearest(q, [p[0], y, p[2]], 1.2);
    if (!h || Math.abs(h.y - y) > 2 || !onMesh || Math.hypot(onMesh.point[0] - p[0], onMesh.point[2] - p[2]) > 0.3) { p = raw[i]; h = floor.at(p[0], y, p[2], toward); }
    if (h && Math.abs(h.y - y) > 3) h = undefined; // another storey: rooms meet with small cracks in the floor
    if (h) { y = h.y; hole = 0; } else { hole += step; out.hole = Math.max(out.hole, hole); }
    const pt: Vec3 = [p[0], y, p[2]], prev = out.points[out.points.length - 1];
    if (prev) { const d = dist(prev, pt); out.length += d; if (h && h.depth > 1.5) out.swim += d; }
    out.points.push(pt); out.rooms.push(h?.room ?? out.rooms[out.rooms.length - 1] ?? -1);
  }
  return out;
}

/** A route as written in dungeons/<id>.json and exported by the route editor. */
export interface RouteConfig { id: string; name: string; note: string; stops: { at?: string; pos?: Vec3; title?: string; text: string; drop?: Vec3; via?: Vec3[] }[] }

/** The leg from a to b through `via`: walk to its first point, go straight from point to point (swimming or hopping), walk on from its last. */
export function traceVia(q: NavMeshQuery, floor: Floor, a: Vec3, via: Vec3[], b: Vec3, step = 1.5): Line | { error: string } {
  const out: Line = { points: [], rooms: [], length: 0, swim: 0, hole: 0 };
  const add = (l: Line) => { out.points.push(...l.points); out.rooms.push(...l.rooms); out.length += l.length; out.swim += l.swim; out.hole = Math.max(out.hole, l.hole); };
  const walk = (from: Vec3, to: Vec3) => { if (dist(from, to) < 0.5) return; const l = traceLine(q, floor, from, to, step); if ('error' in l) return l; add(l); };
  const before = walk(a, via[0]); if (before) return before;
  for (let i = 1; i < via.length; i++) {
    const p = via[i - 1], n = via[i], c = Math.max(1, Math.ceil(dist(p, n) / step));
    for (let k = i === 1 ? 0 : 1; k <= c; k++) {
      const pt = [0, 1, 2].map((m) => p[m] + ((n[m] - p[m]) * k) / c) as Vec3;
      out.points.push(pt); out.rooms.push(floor.under(...pt)?.room ?? out.rooms[out.rooms.length - 1] ?? -1);
      if (k && underWater(floor, pt)) out.swim += dist(p, n) / c;
    }
    out.length += dist(p, n);
  }
  return walk(via[via.length - 1], b) ?? out;
}

/** Tells whether a point is under water: over a floor and no higher than the surface above that floor. */
export const underWater = (floor: Floor, p: Vec3) => { const f = floor.under(...p), s = f && floor.surface(p[0], f.y, p[2]); return s !== undefined && p[1] < s + 0.5; };

const r2 = (p: Vec3) => p.map((v) => Math.round(v * 100) / 100) as Vec3;

export function buildRoute(rc: RouteConfig, markers: Marker[], q: NavMeshQuery, floor: Floor): { route: Route; problems: string[] } {
  const points: Vec3[] = [], stops: Stop[] = [], problems: string[] = [];
  let from: Vec3 | undefined;
  for (const s of rc.stops) {
    const m = s.at ? markers.find((k) => k.id === s.at) : undefined, pos = s.pos ?? m?.pos;
    if (!pos) throw new Error(`route ${rc.id}: stop has neither a position nor a known marker (${s.at})`);
    const title = s.title ?? m?.name ?? 'Waypoint', start = points.length;
    const under = floor.at(...pos);
    if ((!under || Math.abs(under.y - pos[1]) > 2) && !underWater(floor, pos)) problems.push(`"${title}" is not on a floor`);
    let length = 0, swim = 0, rooms: number[] = [];
    const line = from && (s.via?.length ? traceVia(q, floor, from, s.via, pos) : traceLine(q, floor, from, pos));
    if (!line) points.push(r2(pos));
    else if ('error' in line) { problems.push(`leg to "${title}": ${line.error}`); points.push(r2(from!), r2(pos)); }
    else {
      line.points.forEach((p) => points.push(r2(p)));
      ({ length, swim } = line); rooms = line.rooms.filter((r, i) => r !== line.rooms[i - 1]);
      if (line.hole > 3) problems.push(`leg to "${title}": ${line.hole} yd with no floor under the line`);
    }
    if (s.drop) { const land = floor.at(...s.drop); if (!land || Math.abs(land.y - s.drop[1]) > 1) problems.push(`the drop at "${title}" does not land on a floor or water`); }
    stops.push({ title, text: s.text, marker: s.at, pos: r2(pos), room: under?.room ?? -1, leg: [start, points.length - 1], length: Math.round(length), swim: Math.round(swim), rooms, drop: s.drop, via: s.via });
    from = s.drop ?? pos;
  }
  return { route: { id: rc.id, name: rc.name, note: rc.note, points, stops }, problems };
}

// Terrain maps: WDT -> ADT tiles -> ground, holes, water, and the collision of placed buildings (WMO) and models (M2).
// Gives the same shape as loadWmo, one group per room, so navmesh, floors and routes work unchanged.
// Formats follow wow.export (ADTLoader, M2Loader) and TrinityCore (map_extractor, vmap4_extractor).
import type { Vec3 } from '../../src/shared/format.ts';
import { LIQUID_CELL, type WaterTile } from '../../src/shared/paths.ts';
import { getFile, getFiles } from './casc.ts';
import { collidable } from './navmesh.ts';
import { fromWow, loadWmo, TRI_COLLISION, type Group, type Liquid, type Wmo } from './wmo.ts';

export const CHUNK = 100 / 3; // yards
const TILE = CHUNK * 16, MID = 32 * TILE;

export interface Chunk { area: number; cx: number; cy: number /* chunk column (east) and row (south) on the whole map */; corner: Vec3; heights: Float32Array; hole: (row: number, col: number) => boolean; water: WaterTile[] }
export interface Placement { file: number; uid: number; pos: Vec3; scale: number; toApp: (x: number, y: number, z: number) => Vec3 }
export interface Terrain { chunks: Chunk[]; wmos: Placement[]; models: Placement[] }

function* walk(b: Buffer, start = 0): Generator<[string, Buffer]> {
  for (let o = start; o + 8 <= b.length;) {
    const n = b.readUInt32LE(o + 4);
    yield [b.toString('latin1', o, o + 4).split('').reverse().join(''), b.subarray(o + 8, o + 8 + n)];
    o += 8 + n;
  }
}

interface Tile { x: number; y: number; root: number; obj: number }
async function tileList(wdt: number): Promise<Tile[]> {
  const maid = [...walk(await getFile(wdt))].find(([t]) => t === 'MAID')?.[1], tiles: Tile[] = [];
  if (!maid) throw new Error(`WDT ${wdt}: no MAID chunk`);
  for (let i = 0; i < 64 * 64; i++) { const root = maid.readUInt32LE(i * 32); if (root) tiles.push({ x: i % 64, y: Math.floor(i / 64), root, obj: maid.readUInt32LE(i * 32 + 4) }); }
  return tiles;
}

async function placements(objs: number[]): Promise<{ wmos: Placement[]; models: Placement[] }> {
  const wmos = new Map<number, Placement>(), models = new Map<number, Placement>();
  for (const f of await getFiles(objs)) for (const [t, d] of walk(f)) {
    // Objects that reach over a tile edge are listed in both tiles, with the same unique id.
    if (t === 'MODF') for (let o = 0; o < d.length; o += 64) place(wmos, d, o, 0x8, d.readUInt16LE(o + 56), d.readUInt16LE(o + 56) & 0x4 ? d.readUInt16LE(o + 62) / 1024 : 1);
    if (t === 'MDDF') for (let o = 0; o < d.length; o += 36) place(models, d, o, 0x40, d.readUInt16LE(o + 34), d.readUInt16LE(o + 32) / 1024);
  }
  return { wmos: [...wmos.values()], models: [...models.values()] };
}

/** Every chunk whose area id is in `areas`, and every object placed on one of those tiles. */
export async function loadTerrain(wdt: number, areas: Set<number>): Promise<Terrain> {
  const tiles = await tileList(wdt), roots = await getFiles(tiles.map((t) => t.root)), chunks: Chunk[] = [], used: number[] = [];
  roots.forEach((file, i) => {
    const all = [...walk(file)], h2o = all.find(([t]) => t === 'MH2O')?.[1], before = chunks.length;
    for (const [t, d] of all) if (t === 'MCNK' && areas.has(d.readUInt32LE(0x34))) chunks.push(parseChunk(d, tiles[i], h2o));
    if (chunks.length > before) used.push(tiles[i].obj);
  });
  if (!chunks.length) throw new Error(`WDT ${wdt}: no chunk has any of the areas ${[...areas].join(', ')}`);
  return { chunks, ...await placements(used) };
}

/** Buildings that stand on a terrain map, moved to their places there. Their groups stay the rooms, numbered on from the first building's; the land around them is left out, except the patches in `ground`: one more group each, with the sea and everything that stands there. */
export async function loadPlacedWmo(wdt: number, wmo: number, more: number[] = [], ground: TerrainRoom[] = []): Promise<Wmo & { water: WaterTile[] }> {
  const all = (await placements((await tileList(wdt)).map((t) => t.obj).filter(Boolean))).wmos, out = { groups: [], materials: [], portals: [], water: [] } as Wmo & { water: WaterTile[] };
  for (const id of [wmo, ...more]) {
    const at = all.filter((p) => p.file === id), w = await loadWmo(id), first = out.groups.length;
    if (at.length !== 1) throw new Error(`WDT ${wdt}: building ${id} is placed ${at.length} times, expected once`);
    for (const g of w.groups) {
      for (let i = 0; i < g.positions.length; i += 3) g.positions.set(local(at[0], g.positions, i), i);
      out.groups.push({ ...g, index: first + g.index, liquid: g.liquid && placedLiquid(at[0], g.liquid) });
    }
    if (id === wmo) out.materials = w.materials;
    out.portals.push(...w.portals.map((p) => ({ a: first + p.a, b: first + p.b, verts: p.verts.map((v) => local(at[0], v, 0)) })));
  }
  if (ground.length) {
    const land = await loadAdt(wdt, ground, { without: [wmo, ...more] }), first = out.groups.length;
    out.groups.push(...land.groups.map((g) => ({ ...g, index: first + g.index })));
    out.water = land.water;
  }
  return out;
}
/** Water squares must stay in line with the map's axes, but the building may be turned: lay a new grid over the turned water and look up every square. */
function placedLiquid(p: Placement, L: Liquid): Liquid {
  const S = LIQUID_CELL, W = L.nx - 1, H = L.ny - 1, at = (u: number, v: number) => local(p, [L.corner[0] + u * S, 0, L.corner[2] - v * S], 0), o = at(0, 0), du = at(1, 0), dv = at(0, 1);
  if (Math.abs(du[1] - o[1]) + Math.abs(dv[1] - o[1]) > 0.01 || Math.abs(p.scale - 1) > 0.001) throw new Error(`building ${p.file}: its water is tilted or scaled, which is not supported`);
  const ends = [o, at(W, 0), at(0, H), at(W, H)], x0 = Math.min(...ends.map((e) => e[0])), x1 = Math.max(...ends.map((e) => e[0])), z0 = Math.min(...ends.map((e) => e[2])), z1 = Math.max(...ends.map((e) => e[2]));
  const nx = Math.ceil((x1 - x0) / S - 0.01) + 1, ny = Math.ceil((z1 - z0) / S - 0.01) + 1, dot = (d: Vec3, x: number, z: number) => ((x - o[0]) * (d[0] - o[0]) + (z - o[2]) * (d[2] - o[2])) / (S * S);
  const back = (i: number, j: number) => { const x = x0 + i * S, z = z1 - j * S; return [dot(du, x, z), dot(dv, x, z)]; }, clamp = (v: number, n: number) => Math.min(n, Math.max(0, v));
  const tiles = Uint8Array.from({ length: (nx - 1) * (ny - 1) }, (_, k) => { const [u, v] = back(k % (nx - 1) + 0.5, Math.floor(k / (nx - 1)) + 0.5).map(Math.floor); return u >= 0 && v >= 0 && u < W && v < H ? L.tiles[u + v * W] : 15; });
  const heights = Float32Array.from({ length: nx * ny }, (_, k) => {
    const [u, v] = back(k % nx, Math.floor(k / nx)), a = clamp(u, W), b = clamp(v, H), i = Math.min(W - 1, Math.floor(a)), j = Math.min(H - 1, Math.floor(b)), h = (m: number, n: number) => L.heights[i + m + (j + n) * L.nx], fu = a - i, fv = b - j;
    return o[1] + (h(0, 0) * (1 - fu) + h(1, 0) * fu) * (1 - fv) + (h(0, 1) * (1 - fu) + h(1, 1) * fu) * fv;
  });
  return { nx, ny, corner: [x0, o[1], z1], heights, tiles, type: L.type };
}
/** loadWmo already turned (x, y, z) into (x, z, -y): turn back to local axes before placing. */
const local = (p: Placement, v: ArrayLike<number>, i: number) => p.toApp(v[i], -v[i + 2], v[i + 1]);

function place(into: Map<number, Placement>, d: Buffer, o: number, byFileId: number, flags: number, scale: number) {
  const file = d.readUInt32LE(o), uid = d.readUInt32LE(o + 4), f = (n: number) => d.readFloatLE(o + n), rad = (n: number) => (f(n) * Math.PI) / 180;
  if (!(flags & byFileId)) throw new Error(`placement ${uid}: named by path, not by file id`);
  // Local axes turn by Rz(ry) * Ry(rx) * Rx(rz) (TrinityCore ModelInstance), then (x, y, z) -> (x, z, -y) like any WMO.
  const [a, b, c] = [rad(24), rad(20), rad(28)], [ca, sa, cb, sb, cc, sc] = [Math.cos(a), Math.sin(a), Math.cos(b), Math.sin(b), Math.cos(c), Math.sin(c)];
  const pos: Vec3 = [f(16) - MID, f(12), MID - f(8)];
  const toApp = (x: number, y: number, z: number): Vec3 => {
    const y1 = cc * y - sc * z, z1 = sc * y + cc * z, x2 = cb * x + sb * z1, z2 = -sb * x + cb * z1;
    return [pos[0] + scale * (ca * x2 - sa * y1), pos[1] + scale * z2, pos[2] - scale * (sa * x2 + ca * y1)];
  };
  into.set(uid, { file, uid, pos, scale, toApp });
}

function parseChunk(d: Buffer, tile: { x: number; y: number }, h2o?: Buffer): Chunk {
  const flags = d.readUInt32LE(0), ix = d.readUInt32LE(4), iy = d.readUInt32LE(8), low = d.readUInt16LE(0x3c);
  const corner = fromWow(d.readFloatLE(0x68), d.readFloatLE(0x6c), d.readFloatLE(0x70)), mcvt = [...walk(d, 128)].find(([t]) => t === 'MCVT')?.[1];
  if (!mcvt) throw new Error(`tile ${tile.x},${tile.y} chunk ${ix},${iy}: no MCVT`);
  const heights = Float32Array.from({ length: 145 }, (_, i) => corner[1] + mcvt.readFloatLE(i * 4));
  const hole = flags & 0x10000 ? (r: number, c: number) => !!((d[0x14 + r] >> c) & 1) : (r: number, c: number) => !!(low & (1 << ((c >> 1) + (r >> 1) * 4)));
  return { area: d.readUInt32LE(0x34), cx: tile.x * 16 + ix, cy: tile.y * 16 + iy, corner, heights, hole, water: h2o ? parseWater(h2o, iy * 16 + ix, corner) : [] };
}

function parseWater(b: Buffer, chunk: number, corner: Vec3): WaterTile[] {
  const at = b.readUInt32LE(chunk * 12), layers = b.readUInt32LE(chunk * 12 + 4), out: WaterTile[] = [];
  for (let k = 0; k < layers; k++) {
    const o = at + k * 24, format = b.readUInt16LE(o + 2), lo = b.readFloatLE(o + 4), hi = b.readFloatLE(o + 8);
    // Below 42 the second field is the vertex format itself and the rectangle counts; above, the whole chunk is covered.
    const [x, y, w, h] = format < 42 ? b.subarray(o + 12, o + 16) : [0, 0, 8, 8], bits = b.readUInt32LE(o + 16), verts = b.readUInt32LE(o + 20);
    const flat = !verts || format === 2 || b.readUInt16LE(o) === 2 /* ocean */ || hi - lo < 0.01;
    // From 42 up the layout comes from LiquidMaterial. All common layouts start with the heights: check that these are heights.
    const v = (i: number) => { const y = b.readFloatLE(verts + i * 4); if (!(y > lo - 0.5 && y < hi + 0.5)) throw new Error(`water format ${format}: ${y} is outside ${lo}..${hi}, so the vertex layout is not supported`); return y; };
    for (let r = 0; r < h; r++) for (let c = 0; c < w; c++) {
      const bit = r * w + c;
      if (bits && !((b[bits + (bit >> 3)] >> (bit & 7)) & 1)) continue;
      const k = r * (w + 1) + c;
      out.push({ x: corner[0] + (y + r) * LIQUID_CELL, z: corner[2] - (x + c + 1) * LIQUID_CELL, y: flat ? (lo + hi) / 2 : (v(k) + v(k + 1) + v(k + w + 1) + v(k + w + 2)) / 4 });
    }
  }
  return out;
}

/** Ground triangles of a chunk: 9x9 outer vertices with 8x8 centres between the rows. */
export function chunkMesh(c: Chunk): { pos: number[]; idx: number[] } {
  const pos: number[] = [], idx: number[] = [], S = CHUNK / 8;
  for (let r = 0, i = 0; r < 17; r++) { const inner = r % 2; for (let k = 0; k < 9 - inner; k++, i++) pos.push(c.corner[0] + (r / 2) * S, c.heights[i], c.corner[2] - (k + inner / 2) * S); }
  for (let r = 0; r < 8; r++) for (let k = 0; k < 8; k++) {
    if (c.hole(r, k)) continue;
    const m = r * 17 + 9 + k;
    idx.push(m, m - 9, m + 8, m, m - 8, m - 9, m, m + 9, m - 8, m, m + 8, m + 9);
  }
  return { pos, idx };
}

/** Collision mesh of an M2 in local axes; undefined if players walk through it. */
export function modelCollision(file: Buffer): { pos: Vec3[]; idx: number[] } | undefined {
  const o = file.indexOf('MD20'), u = (n: number) => file.readUInt32LE(o + n);
  if (o < 0) throw new Error('not an M2 model');
  const nIdx = u(0xd8), oIdx = o + u(0xdc), nPos = u(0xe0), oPos = o + u(0xe4);
  if (!nIdx) return;
  return { pos: Array.from({ length: nPos }, (_, i) => [0, 4, 8].map((k) => file.readFloatLE(oPos + i * 12 + k)) as Vec3), idx: Array.from({ length: nIdx }, (_, i) => file.readUInt16LE(oIdx + i * 2)) };
}

/** Chunks with this area id whose centre is inside the box (min x, min z, max x, max z; app frame). No box: all of them. */
export interface TerrainRoom { area: number; box?: [number, number, number, number] }

/** One group per room: the ground, buildings and models that stand in it. The first room that matches a chunk gets it;
 *  chunks that have a listed area id but are in no box go to the nearest room, or are left out of a `patch`. */
export async function loadAdt(wdt: number, rooms: TerrainRoom[], patch?: { without: number[] /* buildings that are loaded on their own */ }): Promise<Wmo & { water: WaterTile[] }> {
  const t = await loadTerrain(wdt, new Set(rooms.map((r) => r.area))), room = new Map<string, number>(), water: WaterTile[] = [];
  const build = rooms.map(() => ({ pos: [] as number[], idx: [] as number[] }));
  const direct = t.chunks.map((c) => { const x = c.corner[0] + CHUNK / 2, z = c.corner[2] - CHUNK / 2; return rooms.findIndex((r) => r.area === c.area && (!r.box || (x >= r.box[0] && z >= r.box[1] && x <= r.box[2] && z <= r.box[3]))); });
  const nearestRoom = (c: Chunk) => { let best = Infinity, r = -1; t.chunks.forEach((o, i) => { const d = Math.hypot(o.cx - c.cx, o.cy - c.cy); if (direct[i] >= 0 && d < best) { best = d; r = direct[i]; } }); return r; };
  rooms.forEach((r, i) => { if (!direct.includes(i)) throw new Error(`room ${i}: no chunk of area ${r.area} is in it`); });
  const add = (r: number, pts: Vec3[]) => { const b = build[r]; for (const p of pts) { b.idx.push(b.pos.length / 3); b.pos.push(...p); } };
  for (const [i, c] of t.chunks.entries()) {
    if (patch && direct[i] < 0) continue;
    const r = direct[i] >= 0 ? direct[i] : nearestRoom(c);
    room.set(`${c.cx},${c.cy}`, r); water.push(...c.water);
    const m = chunkMesh(c), base = build[r].pos.length / 3;
    for (const v of m.pos) build[r].pos.push(v); for (const i of m.idx) build[r].idx.push(base + i);
  }
  const at = (x: number, z: number) => room.get(`${Math.floor((MID - z) / CHUNK)},${Math.floor((x + MID) / CHUNK)}`);
  const near = (p: Vec3, r: number) => { for (let i = -r; i <= r; i += CHUNK) for (let j = -r; j <= r; j += CHUNK) if (at(p[0] + i, p[2] + j) !== undefined) return true; return false; };
  const put = (a: Vec3, b: Vec3, c: Vec3) => { const r = at((a[0] + b[0] + c[0]) / 3, (a[2] + b[2] + c[2]) / 3); if (r !== undefined) add(r, [a, b, c]); };

  const models = t.models.filter((p) => near(p.pos, CHUNK)), files = [...new Set(models.map((p) => p.file))];
  const shape = new Map((await getFiles(files)).map((f, i) => [files[i], modelCollision(f)]));
  for (const p of models) {
    const s = shape.get(p.file); if (!s) continue;
    const v = s.pos.map((q) => p.toApp(...q));
    for (let k = 0; k < s.idx.length; k += 3) put(v[s.idx[k]], v[s.idx[k + 1]], v[s.idx[k + 2]]);
  }
  for (const p of t.wmos.filter((q) => near(q.pos, CHUNK * 4) && !patch?.without.includes(q.file))) for (const g of (await loadWmo(p.file)).groups) {
    const v = (i: number) => local(p, g.positions, i * 3);
    for (let k = 0; k < g.triFlags.length; k++) if (collidable(g.triFlags[k])) put(v(g.indices[k * 3]), v(g.indices[k * 3 + 1]), v(g.indices[k * 3 + 2]));
  }
  const groups = build.map((b, index): Group => ({ index, name: `area ${rooms[index].area}`, flags: 0, positions: Float32Array.from(b.pos), indices: Uint32Array.from(b.idx), triFlags: new Uint16Array(b.idx.length / 3).fill(TRI_COLLISION), triMat: new Uint16Array(b.idx.length / 3) }));
  return { groups, materials: [], portals: [], water };
}

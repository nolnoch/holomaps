// Parser for WMO v17 (World Map Object) root and group files.
// Output coordinates are Y-up yards: (x, y, z) = (-wowX, wowZ, wowY), the same
// frame wow.export writes and the frame game spawn positions map into.
import { getFile, getFiles } from './casc.ts';

import type { Vec3 } from '../../src/shared/format.ts';
export const fromWow = (x: number, y: number, z: number): Vec3 => [-x, z, y]; // world (spawn) position
// WMO-local axes are turned 180 degrees about vertical relative to world axes at zero placement.
const fromLocal = (x: number, y: number, z: number): Vec3 => [x, z, -y];

export interface Portal { a: number; b: number; verts: Vec3[] }
export interface Liquid { nx: number; ny: number; corner: Vec3 /* grid runs +x, -z in 4.1667 yd steps */; heights: Float32Array; tiles: Uint8Array; type: number }
export interface Group {
  index: number; name: string; flags: number;
  positions: Float32Array; indices: Uint32Array;
  triFlags: Uint16Array; triMat: Uint16Array; // per triangle; material 0xffff = collision only
  liquid?: Liquid;
}
export interface Material { flags: number; shader: number; texture: number }
export interface Wmo { groups: Group[]; materials: Material[]; portals: Portal[] }

export const TRI_DETAIL = 0x04, TRI_COLLISION = 0x08, TRI_RENDER = 0x20;

function chunks(b: Buffer, start = 0): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  for (let o = start; o + 8 <= b.length;) {
    const tag = b.toString('latin1', o, o + 4).split('').reverse().join('');
    const n = b.readUInt32LE(o + 4);
    if (!out.has(tag)) out.set(tag, b.subarray(o + 8, o + 8 + n));
    o += 8 + n;
  }
  return out;
}
const cstr = (b: Buffer, o: number) => b.toString('latin1', o, b.indexOf(0, o));
const vec = (b: Buffer, o: number) => fromLocal(b.readFloatLE(o), b.readFloatLE(o + 4), b.readFloatLE(o + 8));

export async function loadWmo(rootId: number): Promise<Wmo> {
  const c = chunks(await getFile(rootId));
  const need = (t: string) => { const d = c.get(t); if (!d) throw new Error(`WMO ${rootId}: no ${t} chunk`); return d; };
  const nGroups = need('MOHD').readUInt32LE(4);
  const gfid = need('GFID'), mogi = need('MOGI'), mogn = need('MOGN'), momt = need('MOMT');

  const materials: Material[] = [];
  for (let o = 0; o + 64 <= momt.length; o += 64)
    materials.push({ flags: momt.readUInt32LE(o), shader: momt.readUInt32LE(o + 4), texture: momt.readUInt32LE(o + 12) });

  // GFID lists LOD 0 for every group first.
  const files = await getFiles(Array.from({ length: nGroups }, (_, i) => gfid.readUInt32LE(i * 4)));
  const groups = files.map((f, i): Group => {
    const nameOfs = mogi.readInt32LE(i * 32 + 28);
    return { index: i, name: nameOfs >= 0 ? cstr(mogn, nameOfs) : `group${i}`, ...parseGroup(f, i) };
  });

  // MOPR has one entry per side of each portal, giving the room graph.
  const mopv = c.get('MOPV') ?? Buffer.alloc(0), mopt = c.get('MOPT') ?? Buffer.alloc(0), mopr = c.get('MOPR') ?? Buffer.alloc(0);
  const sides = new Map<number, number[]>();
  for (let o = 0; o + 8 <= mopr.length; o += 8) {
    const p = mopr.readUInt16LE(o);
    sides.set(p, [...(sides.get(p) ?? []), mopr.readUInt16LE(o + 2)]);
  }
  const portals: Portal[] = [];
  for (const [p, [a, b]] of sides) {
    if (b === undefined) continue;
    const first = mopt.readUInt16LE(p * 20), count = mopt.readUInt16LE(p * 20 + 2);
    portals.push({ a, b, verts: Array.from({ length: count }, (_, k) => vec(mopv, (first + k) * 12)) });
  }
  return { groups, materials, portals };
}

function parseGroup(file: Buffer, index: number): Omit<Group, 'index' | 'name'> {
  const mogp = chunks(file).get('MOGP');
  if (!mogp) throw new Error(`group ${index}: no MOGP chunk`);
  const flags = mogp.readUInt32LE(8), liquidType = mogp.readUInt32LE(52);
  const c = chunks(mogp, 68);
  const movt = c.get('MOVT') ?? Buffer.alloc(0);
  const positions = new Float32Array(movt.length / 4);
  for (let i = 0; i < movt.length / 12; i++) positions.set(vec(movt, i * 12), i * 3);

  const movi = c.get('MOVI'), movx = c.get('MOVX');
  const indices = movx
    ? Uint32Array.from({ length: movx.length / 4 }, (_, i) => movx.readUInt32LE(i * 4))
    : Uint32Array.from({ length: (movi?.length ?? 0) / 2 }, (_, i) => movi!.readUInt16LE(i * 2));
  const nTri = indices.length / 3, triFlags = new Uint16Array(nTri), triMat = new Uint16Array(nTri);
  const mopy = c.get('MOPY'), mpy2 = c.get('MPY2');
  if (nTri && !mopy && !mpy2) throw new Error(`group ${index}: no MOPY or MPY2 chunk`);
  for (let t = 0; t < nTri; t++) {
    if (mpy2) { triFlags[t] = mpy2.readUInt16LE(t * 4); triMat[t] = mpy2.readUInt16LE(t * 4 + 2); }
    else { triFlags[t] = mopy![t * 2]; const m = mopy![t * 2 + 1]; triMat[t] = m === 0xff ? 0xffff : m; }
  }

  const m = c.get('MLIQ');
  let liquid: Liquid | undefined;
  if (m) {
    const nx = m.readUInt32LE(0), ny = m.readUInt32LE(4), tx = m.readUInt32LE(8), ty = m.readUInt32LE(12);
    const heights = Float32Array.from({ length: nx * ny }, (_, i) => m.readFloatLE(30 + i * 8 + 4));
    const o = 30 + nx * ny * 8;
    liquid = { nx, ny, corner: vec(m, 16), heights, tiles: new Uint8Array(m.subarray(o, o + tx * ty)), type: liquidType };
  }
  return { flags, positions, indices, triFlags, triMat, liquid };
}

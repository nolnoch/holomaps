import { loadWmo } from './lib/wmo.ts';
const w = await loadWmo(Number(process.argv[2]));
console.log(`${w.groups.length} groups, ${w.materials.length} materials, ${w.portals.length} portals`);
for (const g of w.groups) {
  const lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9];
  g.positions.forEach((v, i) => { lo[i % 3] = Math.min(lo[i % 3], v); hi[i % 3] = Math.max(hi[i % 3], v); });
  const f: Record<string, number> = {}; g.triFlags.forEach((x) => { const k = x.toString(16); f[k] = (f[k] ?? 0) + 1; });
  console.log(g.index, g.name, '0x' + g.flags.toString(16), 'tris', g.triMat.length, 'lo', lo.map(Math.round).join(), 'hi', hi.map(Math.round).join(), JSON.stringify(f), g.liquid ? `liquid ${g.liquid.nx}x${g.liquid.ny} type ${g.liquid.type} h ${g.liquid.heights[0].toFixed(1)}` : '');
}
console.log('portals', w.portals.map((p) => `${p.a}-${p.b}`).join(' '));
console.log('textures', w.materials.map((m) => m.texture).join(' '));

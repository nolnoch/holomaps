// Usage: node tools/check-spawns.ts <mapId> <wmoId> [wdtId, if the building stands on a terrain map]
// Checks AzerothCore (3.3.5) spawn positions against a WMO's walkable triangles; lists named/unique elites.
import { readFileSync } from 'node:fs';
import { loadPlacedWmo } from './lib/adt.ts';
import { fromWow, loadWmo, TRI_COLLISION, TRI_DETAIL, TRI_RENDER } from './lib/wmo.ts';
const [mapId, wmoId, wdtId] = process.argv.slice(2);
const w = wdtId ? await loadPlacedWmo(Number(wdtId), Number(wmoId)) : await loadWmo(Number(wmoId));
function* rows(file: string) {
  for (const line of readFileSync(new URL(`../raw/azerothcore/${file}.sql`, import.meta.url), 'utf8').split('\n'))
    if (line.startsWith('(')) yield [...line.slice(1, line.lastIndexOf(')')).matchAll(/'((?:[^'\\]|\\.|'')*)'|([^,]+)/g)].map((m) => m[1] ?? m[2]);
}
function floorBelow([x, y, z]: number[]) {
  let best: { dy: number; group: number } | undefined;
  for (const g of w.groups) for (let t = 0; t < g.triMat.length; t++) {
    const f = g.triFlags[t]; if (!(f & TRI_COLLISION || (f & TRI_RENDER && !(f & TRI_DETAIL)))) continue;
    const [a, b, c] = [0, 1, 2].map((k) => { const i = g.indices[t * 3 + k] * 3; return g.positions.subarray(i, i + 3); });
    const d = (b[2] - c[2]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[2] - c[2]); if (Math.abs(d) < 1e-9) continue;
    const u = ((b[2] - c[2]) * (x - c[0]) + (c[0] - b[0]) * (z - c[2])) / d, v = ((c[2] - a[2]) * (x - c[0]) + (a[0] - c[0]) * (z - c[2])) / d;
    if (u < 0 || v < 0 || u + v > 1) continue;
    const dy = y - (u * a[1] + v * b[1] + (1 - u - v) * c[1]);
    if (Math.abs(dy) < 6 && (!best || Math.abs(dy) < Math.abs(best.dy))) best = { dy, group: g.index };
  }
  return best;
}
const spawns = [...rows('creature')].filter((r) => r[4] === mapId).map((r) => ({ id: r[1], p: fromWow(+r[10], +r[11], +r[12]) }));
const tmpl = new Map([...rows('creature_template')].map((r) => [r[0], r]));
const res = spawns.map((s) => floorBelow(s.p)), dys = res.flatMap((r) => (r ? [Math.abs(r.dy)] : [])).sort((a, b) => a - b);
console.log(`spawns ${spawns.length}, on a floor ${dys.length}, within 0.5yd ${dys.filter((d) => d < 0.5).length}, median |dy| ${dys[dys.length >> 1]?.toFixed(3)}`);
spawns.forEach((s, i) => {
  const t = tmpl.get(s.id)!, r = res[i];
  if (spawns.filter((o) => o.id === s.id).length === 1) console.log(s.id, t[6], `lvl ${t[10]} rank ${t[20]}`, s.p.map((v) => +v.toFixed(1)).join(), r ? `dy ${r.dy.toFixed(2)} ${r.group}:${w.groups[r.group].name}` : 'NO FLOOR');
});
for (const r of rows('areatrigger_teleport')) if (r[2] === mapId) console.log('entrance', r[1], fromWow(+r[3], +r[4], +r[5]).join());

// Route editor: shift-click places stops, and legs are traced over the walkable map exactly as the build tool does it.
import { importNavMesh, init, NavMeshQuery } from 'recast-navigation';
import type { Mesh } from 'three';
import type { GLTF } from 'three/addons/loaders/GLTFLoader.js';
import type { Dungeon, Route, Vec3 } from './shared/format.ts';
import { buildRoute, dist, Floor, nearest, traceLine, traceVia, type RouteConfig } from './shared/paths.ts';

export interface Editor { route?: Route; open(): void; add(p: Vec3): void; walkable(p: Vec3): boolean }
interface Host { d: Dungeon; base: string; gltf: GLTF; panel: HTMLElement; status(t: string): void; show(r: Route): void; current(): Route }

export async function createEditor({ d, base, gltf, panel, status, show, current }: Host): Promise<Editor> {
  await init();
  const res = await fetch(`${base}navmesh.bin`);
  if (!res.ok) throw new Error('navmesh.bin is missing: rebuild the dungeon');
  const query = new NavMeshQuery(importNavMesh(new Uint8Array(await res.arrayBuffer())).navMesh, { maxNodes: 32768 });
  const floor = new Floor(d.deepest), geo = (name: string) => (gltf.scene.getObjectByName(name) as Mesh | undefined)?.geometry;
  for (const r of d.rooms) { const g = geo(r.node)!; floor.add(g.getAttribute('position').array, g.getIndex()!.array, r.id); }
  d.water.forEach(([x, y, z]) => floor.addWater({ x, y, z }));

  const key = `route:${d.id}`, blank = (): RouteConfig => ({ id: 'custom', name: 'My route', note: 'Drawn in the route editor.', stops: [{ at: d.markers.find((m) => m.kind === 'entrance')!.id, text: '' }] });
  let draft: RouteConfig = blank(), landing = false; // landing: the next click is where a jump lands
  try { draft = JSON.parse(localStorage.getItem(key) ?? 'null') ?? draft; } catch { /* unreadable draft: start again */ }
  const place = (s: RouteConfig['stops'][number]) => s.pos ?? d.markers.find((m) => m.id === s.at)?.pos;
  /** If nobody can walk to stop i, take the shortest way over a hop or dive that a built-in route uses, in either direction. */
  function link(i: number) {
    const s = draft.stops[i], before = draft.stops[i - 1], from = before && (before.drop ?? place(before)), to = s && place(s);
    if (!s) return;
    delete s.via;
    if (!from || !to || !('error' in traceLine(query, floor, from, to))) return;
    let least = Infinity;
    for (const v of d.routes.flatMap((r) => r.stops.flatMap((k) => k.via ? [k.via, [...k.via].reverse()] : []))) {
      const l = traceVia(query, floor, from, v, to);
      if (!('error' in l) && l.length < least) { least = l.length; s.via = v; }
    }
  }
  const self: Editor = {
    open: () => refresh(),
    walkable: (p) => !!nearest(query, p, 1.5),
    add(p) {
      const f = floor.at(...p), at: Vec3 = f ? [p[0], f.y, p[2]] : p, last = draft.stops[draft.stops.length - 1];
      if (landing) { last.drop = at.map((v) => Math.round(v * 100) / 100) as Vec3; landing = false; }
      else {
        const m = d.markers.find((k) => dist(k.pos, at) < 8);
        draft.stops.push(m ? { at: m.id, text: '' } : { title: `Waypoint ${draft.stops.length}`, pos: at.map((v) => Math.round(v * 100) / 100) as Vec3, text: '' });
        link(draft.stops.length - 1);
      }
      refresh();
    },
  };

  function refresh() {
    localStorage.setItem(key, JSON.stringify(draft));
    const { route, problems } = buildRoute(draft, d.markers, query, floor);
    self.route = route; show(route);
    status(landing ? 'Shift-click where the jump lands.' : problems.join('. '));
    type Tags = Pick<HTMLElementTagNameMap, 'ol' | 'li' | 'p' | 'div' | 'span' | 'small' | 'button' | 'input' | 'a'>;
    const el = <K extends keyof Tags>(tag: K, props: object = {}, ...kids: Node[]): Tags[K] => { const n = document.createElement(tag) as Tags[K]; Object.assign(n, props); n.append(...kids); return n; };
    const list = el('ol');
    draft.stops.forEach((s, i) => {
      const name = el('input', { value: route.stops[i].title, ariaLabel: `Name of stop ${i}`, onchange: () => { s.title = name.value; refresh(); } });
      const jump = el('button', { textContent: s.drop ? 'Walk' : 'Jump', title: s.drop ? 'Remove the jump here' : 'Jump down from this stop', disabled: !s.drop && i !== draft.stops.length - 1, onclick: () => { if (s.drop) delete s.drop; else landing = !landing; refresh(); } });
      const del = el('button', { textContent: '×', title: 'Remove this stop', disabled: i === 0, onclick: () => { draft.stops.splice(i, 1); link(i); landing = false; refresh(); } });
      const row = el('li', {}, el('span', { textContent: i ? String(i) : '' }), name, jump, del);
      const text = el('input', { value: s.text, placeholder: 'Note for the tank', ariaLabel: `Note for stop ${i}`, onchange: () => { s.text = text.value; refresh(); } });
      text.style.gridColumn = '2 / -1'; row.append(text);
      problems.filter((p) => p.includes(`"${route.stops[i].title}"`)).forEach((p) => row.append(el('small', { textContent: p })));
      list.append(row);
    });
    const button = (textContent: string, title: string, onclick: () => void) => el('button', { textContent, title, onclick });
    panel.replaceChildren(
      el('p', { textContent: 'Shift-click the floor to add a stop. The line follows walkable ground. Click near a boss to use it as the stop.' }), list,
      el('div', { className: 'row' },
        button('Undo', 'Remove the last jump or stop', () => { const l = draft.stops[draft.stops.length - 1]; if (landing) landing = false; else if (l.drop) delete l.drop; else if (draft.stops.length > 1) draft.stops.pop(); refresh(); }),
        button(`Copy “${current().name}”`, 'Start from this route', () => { const r = current(); draft = { ...blank(), stops: r.stops.map((s) => ({ ...(s.marker ? { at: s.marker } : { pos: s.pos }), title: s.title, text: s.text, ...(s.drop ? { drop: s.drop } : {}), ...(s.via ? { via: s.via } : {}) })) }; landing = false; refresh(); }),
        button('Clear', 'Start again from the entrance', () => { draft = blank(); landing = false; refresh(); }),
        button('Export', 'Download the route as JSON', () => { const a = el('a', { href: URL.createObjectURL(new Blob([JSON.stringify(draft, null, 1)], { type: 'application/json' })), download: `${d.id}-route.json` }); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000); })),
      el('p', { textContent: `To keep an exported route, add it to "routes" in dungeons/${d.id}.json and rebuild.` }));
  }
  return self;
}

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import type { Dungeon, Route, Stop, Vec3 } from './shared/format.ts';
import { legPoints, makeRouteLine } from './route-line.ts';
import { makeShell } from './shell.ts';
import type { Editor } from './editor.ts';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const status = (text: string) => { $('status').textContent = text; };
const id = new URLSearchParams(location.search).get('d')!; // index.html loads the viewer only for ?d=<id>
const base = `${import.meta.env.BASE_URL}dungeons/${id}/`;

// Every config in dungeons/ is on the menu. Only the names end up in the bundle.
const names = import.meta.glob<string>('../dungeons/*.json', { eager: true, import: 'name' });
const menu = $<HTMLSelectElement>('dungeon');
for (const [path, name] of Object.entries(names).sort((a, b) => a[1].localeCompare(b[1]))) menu.add(new Option(name, path.slice(path.lastIndexOf('/') + 1, -5)));
menu.value = id;
menu.onchange = () => { location.href = `?d=${menu.value}`; };

start().catch((e) => { console.error(e); status(`Could not load "${id}": ${e.message}`); });

async function start() {
  const res = await fetch(`${base}dungeon.json`);
  if (!res.ok || !res.headers.get('content-type')?.includes('json')) throw new Error('there is no such dungeon');
  const d: Dungeon = await res.json();
  const gltf = await new GLTFLoader().loadAsync(`${base}mesh.glb`);

  const canvas = $<HTMLCanvasElement>('view');
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'low-power' });
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(38, 1, 1, 6000);
  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true; controls.maxPolarAngle = 1.5; controls.minDistance = 25; controls.maxDistance = 2500;
  const shell = makeShell(gltf, d);
  scene.add(shell.group);

  let route: Route = d.routes[0], builtIn = route, step = 0, line: ReturnType<typeof makeRouteLine> | undefined, editor: Editor | undefined, showLabels = true;
  const zoneOf = new Map(d.zones.map((z) => [z.id, z])), roomOf = new Map(d.rooms.map((r) => [r.id, r]));
  const colorAt = (s: Stop) => zoneOf.get(roomOf.get(s.room)?.zone ?? '')?.color ?? '#7df3ff';
  $('title').textContent = d.name; $('subtitle').textContent = d.subtitle; document.title = `${d.name} · dungeon hologram`;

  // ---- camera ----
  let fly: { p0: THREE.Vector3; p1: THREE.Vector3; t0: THREE.Vector3; t1: THREE.Vector3; at: number } | undefined;
  camera.position.set(100, 125, 0); // seen from the south, so north is up as on the in-game map
  function frame(pts: Vec3[], instant = false) {
    const dir = camera.position.clone().sub(controls.target).normalize();
    const right = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), dir).normalize(), up = new THREE.Vector3().crossVectors(dir, right);
    const ty = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)), tx = ty * camera.aspect;
    const box = new THREE.Box3().setFromPoints(pts.map((p) => new THREE.Vector3(...p))), t1 = box.getCenter(new THREE.Vector3()), v = new THREE.Vector3();
    // The view centre sits at 38.5% of the height (see resize): keep the points above the stop card, whatever its height.
    const tall = Math.max(0.2, Math.min(0.54, 1.8 * ($('foot').getBoundingClientRect().top / innerHeight - 0.385)));
    const list = $('names').getBoundingClientRect(), wide = list.width ? Math.min(0.8, 2 * (list.left / innerWidth - 0.5)) : 0.8; // clear of the list of stops
    let dist = 70;
    for (const p of pts) { v.set(...p).sub(t1); dist = Math.max(dist, v.dot(dir) + Math.max(Math.abs(v.dot(right)) / (tx * wide), Math.abs(v.dot(up)) / (ty * tall))); }
    const p1 = t1.clone().addScaledVector(dir, dist);
    if (instant || matchMedia('(prefers-reduced-motion: reduce)').matches) { camera.position.copy(p1); controls.target.copy(t1); fly = undefined; } else fly = { p0: camera.position.clone(), p1, t0: controls.target.clone(), t1, at: performance.now() };
  }
  const everything: Vec3[] = shell.rooms.filter((r) => !r.outside).flatMap((r) => { const p = r.body.geometry.getAttribute('position'); return Array.from({ length: Math.floor(p.count / 25) }, (_, i): Vec3 => [p.getX(i * 25), p.getY(i * 25), p.getZ(i * 25)]); });
  controls.addEventListener('start', () => { fly = undefined; });

  // ---- labels and marker poles ----
  interface Label { el: HTMLDivElement; pos: THREE.Vector3; stop?: number; zone?: boolean; sizes: Map<string, [number, number]> }
  let labels: Label[] = [];
  const poles = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, depthTest: false, blending: THREE.AdditiveBlending }));
  poles.renderOrder = 9; poles.frustumCulled = false; scene.add(poles);
  const ENTRANCE = '#4ade80';
  const stopClass = (i: number) => (i === step && i ? 'stop on' : `stop${i ? '' : ' entrance'}${step && Math.abs(i - step) > 1 ? ' far' : ''}`);
  function buildLabels() {
    labels = []; $('labels').textContent = '';
    const pos: number[] = [], col: number[] = [];
    const add = (text: string, p: Vec3, color: string, cls: string, stop?: number, height = 12) => {
      const el = document.createElement('div'); el.textContent = text; el.className = cls;
      if (stop) { const n = document.createElement('b'), name = document.createElement('span'); n.textContent = String(stop); name.textContent = text; el.replaceChildren(n, name); }
      el.style.setProperty('--c', color); $('labels').append(el);
      labels.push({ el, pos: new THREE.Vector3(p[0], p[1] + height, p[2]), stop, zone: cls === 'zone', sizes: new Map() });
      if (cls === 'zone') return;
      const c = new THREE.Color(color); pos.push(p[0], p[1], p[2], p[0], p[1] + height, p[2]); col.push(c.r, c.g, c.b, c.r, c.g, c.b);
    };
    route.stops.forEach((s, i) => add(s.title, s.pos, i ? colorAt(s) : ENTRANCE, stopClass(i), i));
    for (const m of d.markers) if (!route.stops.some((s) => s.marker === m.id)) add(m.name, m.pos, '#8fb0c0', `far ${m.kind}`);
    for (const z of d.zones) {
      const rs = d.rooms.filter((r) => r.zone === z.id && !r.outside); if (!rs.length) continue;
      add(z.name, [0, 1, 2].map((k) => rs.reduce((s, r) => s + r.center[k], 0) / rs.length) as Vec3, z.color, 'zone', undefined, 0);
    }
    poles.geometry.dispose(); poles.geometry = new THREE.BufferGeometry();
    poles.geometry.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); poles.geometry.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  }
  const v = new THREE.Vector3();
  function placeLabels() {
    const listed = $('names').offsetWidth > 0; // the list names the stops, so the map needs only their numbers
    const taken = ['head', 'tools', 'foot', 'editor', 'names'].map((k) => $(k).getBoundingClientRect()).filter((r) => r.width).map((r): [number, number, number, number] => [r.left, r.top, r.right, r.bottom]), hud = taken.length, W = innerWidth, H = innerHeight;
    const order = [...labels].sort((a, b) => rank(a) - rank(b));
    for (const l of order) {
      v.copy(l.pos).project(camera);
      let hide = !showLabels || (!step && l.stop === undefined && !l.zone) || v.z > 1 || Math.abs(v.x) > 1.05 || Math.abs(v.y) > 1.05 || (!!l.zone && step !== 0);
      if (!hide) {
        l.el.hidden = false;
        // Only the current stop, its neighbours and the entrance keep their names on a step. On an overview without the list,
        // a stop whose name finds no room near its place shows only its number, so the labels don't bury the map.
        l.el.classList.toggle('short', !!l.stop && (step ? Math.abs(l.stop - step) > 1 : listed));
        let [w, h] = size(l); const ax = ((v.x + 1) / 2) * W; let x = 0, y = 0, tries = 0;
        const start = () => { x = ax - w / 2; y = ((1 - v.y) / 2) * H - h; tries = 0; };
        start();
        const now = l.stop === step && step > 0; // the current stop's label always shows, whole
        if (now) { x = Math.max(0, Math.min(W - w, x)); y = Math.max(0, y); }
        // Step out of a panel by the shortest way that stays on screen: always moving up could end on its far side.
        for (const t of taken.slice(0, hud)) if (x < t[2] && x + w > t[0] && y < t[3] && y + h > t[1]) {
          const to = [[t[2] + 4, y], [t[0] - w - 4, y], [x, t[3] + 4], [x, t[1] - h - 4]].filter(([p, q]) => p >= 0 && q >= 0 && p + w <= W && q + h <= H);
          if (to.length) [x, y] = to.reduce((m, n) => (Math.hypot(n[0] - x, n[1] - y) < Math.hypot(m[0] - x, m[1] - y) ? n : m));
        }
        const hit = () => taken.find((t) => x < t[2] && x + w > t[0] && y < t[3] && y + h > t[1]);
        // Between two panels that can end on the other one. The current stop then takes the nearest place clear of them all.
        if (now && taken.slice(0, hud).includes(hit()!)) {
          const [x0, y0] = [x, y], panels = taken.slice(0, hud), xs = [x0, ...panels.flatMap((t) => [t[0] - w - 4, t[2] + 4])], ys = [y0, ...panels.flatMap((t) => [t[1] - h - 4, t[3] + 4])];
          const free = xs.flatMap((p) => ys.map((q) => [p, q])).filter(([p, q]) => p >= 0 && q >= 0 && p + w <= W && q + h <= H && !panels.some((t) => p < t[2] && p + w > t[0] && q < t[3] && q + h > t[1]));
          if (free.length) [x, y] = free.reduce((m, n) => (Math.hypot(n[0] - x0, n[1] - y0) < Math.hypot(m[0] - x0, m[1] - y0) ? n : m));
        }
        const climb = () => { for (let t = hit(); t && tries < 6; t = hit(), tries++) { if (taken.indexOf(t) < hud) { tries = 6; break; } y = t[1] - h - 2; } };
        climb();
        if (!step && l.stop && tries > 1) { l.el.classList.add('short'); [w, h] = size(l); start(); climb(); }
        if (tries === 6 || (!now && taken.slice(0, hud).some((t) => ax < t[2] && ax > t[0] && ((1 - v.y) / 2) * H < t[3] && ((1 - v.y) / 2) * H > t[1])) || (l.zone && tries > 0)) hide = true;
        else { taken.push([x, y, x + w, y + h]); l.el.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`; }
      }
      l.el.hidden = hide;
    }
  }
  /** Measured once per look, so that placing labels doesn't make the browser lay the page out again on every frame. */
  const size = (l: Label) => { let s = l.sizes.get(l.el.className); if (!s) { const r = l.el.getBoundingClientRect(); l.sizes.set(l.el.className, (s = [Math.ceil(r.width), Math.ceil(r.height)])); } return s; };
  const rank = (l: Label) => (l.stop === step && step ? 0 : l.stop !== undefined ? 1 : l.zone ? 3 : 2);

  // ---- route and steps ----
  /** A route opens on its first stop, not on the overview: that is the view that shows how the map works. */
  function setRoute(r: Route, at = 1, keepView = false) {
    route = r; if (d.routes.includes(r)) builtIn = r; line?.group.removeFromParent(); line?.dispose();
    line = makeRouteLine(r, r.stops.map(colorAt)); scene.add(line.group);
    buildLabels();
    const box = $('routes'); box.textContent = '';
    for (const o of [...d.routes, ...(editor?.route ? [editor.route] : [])]) {
      const b = document.createElement('button'); b.textContent = o.name; b.setAttribute('aria-pressed', String(o.id === r.id)); b.onclick = () => setRoute(o); box.append(b);
    }
    $('route-note').textContent = r.note;
    const pips = $('pips'); pips.textContent = '';
    r.stops.forEach((s, i) => { const li = document.createElement('li'), b = document.createElement('button'); b.title = i ? s.title : 'Overview'; b.setAttribute('aria-label', b.title); b.style.setProperty('--c', colorAt(s)); b.onclick = () => go(i); li.append(b); pips.append(li); });
    $('names').replaceChildren(...r.stops.slice(1).map((s, k) => {
      const li = document.createElement('li'), b = document.createElement('button'), n = document.createElement('b'), name = document.createElement('span');
      n.textContent = String(k + 1); name.textContent = s.title; b.append(n, name); b.style.setProperty('--c', colorAt(s)); b.onclick = () => go(k + 1); li.append(b); return li;
    }));
    go(Math.min(at, r.stops.length - 1), false, keepView);
  }
  function go(i: number, instant = false, keepView = false) {
    if (i < 0 || i >= route.stops.length) return;
    step = i; line!.uniforms.current.value = i;
    const s = route.stops[i], m = d.markers.find((k) => k.id === s?.marker), prev = route.stops[i - 1];
    if (!s) return;
    $('foot').style.setProperty('--zone', colorAt(s));
    $('stop-title').textContent = s.title;
    const total = route.stops.reduce((n, k) => n + k.length, 0), room = roomOf.get(s.room);
    $('stop-meta').textContent = i ? [`Stop ${i} of ${route.stops.length - 1}`, room?.name, prev?.drop ? `${Math.round(prev.pos[1] - prev.drop[1])} yd fall, then ${s.length} yd` : `${s.length} yd`, s.swim ? `${s.swim} yd swimming` : '', m?.approx ? 'estimated spot' : ''].filter(Boolean).join(' · ') : `${route.stops.length - 1} stops · ${total.toLocaleString('en')} yd in all`;
    // Maps open on the first stop, so its card also says what the start says.
    $('stop-start').textContent = i === 1 ? prev.text : '';
    $('stop-text').textContent = s.text;
    $('stop-notes').replaceChildren(...(m?.notes ?? []).map((n) => { const li = document.createElement('li'); li.textContent = n; return li; }));
    for (const [id, k, say] of [['prev', i - 1, 'Previous'], ['next', i + 1, 'Next']] as const) {
      const b = $<HTMLButtonElement>(id), to = route.stops[k], name = !to ? '' : k ? to.title : 'Overview';
      b.disabled = !to; b.querySelector('span')!.textContent = name; b.setAttribute('aria-label', !to || k ? `${say} stop${to ? `: ${name}` : ''}` : name);
    }
    [...$('pips').querySelectorAll('button')].forEach((b, k) => { if (k === i) b.setAttribute('aria-current', 'step'); else b.removeAttribute('aria-current'); });
    labels.forEach((l) => l.stop !== undefined && (l.el.className = stopClass(l.stop)));
    // The overview is about the place: bright rooms, a faint route, and the stops named in a list beside the map.
    $('labels').classList.toggle('faint', !i); $('names').hidden = i > 0;
    const pts = i ? legPoints(route, i).pts : everything;
    // On a leg, hide whatever hangs over the highest point of the walk and dim the rooms it does not touch.
    const cut = i ? pts.reduce((h, p) => Math.max(h, p[1]), -1e9) + 14 : 1e6, on = new Set([...s.rooms, s.room, prev?.room]);
    for (const r of shell.rooms) { r.target = r.outside ? 0 : !i ? 0.75 : on.has(r.id) ? 1 : 0.2; r.uniforms.cut.value = cut; }
    if (!keepView) frame(pts, instant);
    history.replaceState(null, '', `#${route.id}/${i}`);
  }

  // ---- buttons and keys ----
  const toggle = (el: HTMLElement, on: boolean) => el.setAttribute('aria-pressed', String(on));
  const actions: Record<string, () => void> = {
    ArrowRight: () => go(step + 1), ArrowLeft: () => go(step - 1), o: () => go(0),
    l: () => toggle($('t-labels'), (showLabels = !showLabels)),
    c: () => { const on = !shell.rooms[0].ceiling.visible; shell.rooms.forEach((r) => (r.ceiling.visible = on)); toggle($('t-ceil'), on); },
    e: () => void toggleEditor(),
  };
  addEventListener('keydown', (e) => { if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement || e.ctrlKey || e.metaKey || e.altKey) return; const a = actions[e.key.length === 1 ? e.key.toLowerCase() : e.key]; if (a) { e.preventDefault(); a(); } });
  $('prev').onclick = actions.ArrowLeft; $('next').onclick = actions.ArrowRight;
  $('t-overview').onclick = actions.o; $('t-labels').onclick = actions.l; $('t-ceil').onclick = actions.c; $('t-edit').onclick = actions.e;

  async function toggleEditor() {
    if (!editor) {
      status('Loading the walkable map…');
      const { createEditor } = await import('./editor.ts');
      editor = await createEditor({ d, base, gltf, panel: $('editor'), status, show: (r) => setRoute(r, 0, true), current: () => builtIn });
      status('');
    }
    const open = !!$('editor').hidden; $('editor').hidden = !open; toggle($('t-edit'), open);
    if (open) editor.open();
  }
  const ray = new THREE.Raycaster();
  canvas.addEventListener('pointerdown', (e) => {
    if (!e.shiftKey || !editor || $('editor').hidden) return;
    e.preventDefault(); e.stopImmediatePropagation();
    ray.setFromCamera(new THREE.Vector2((e.clientX / innerWidth) * 2 - 1, 1 - (e.clientY / innerHeight) * 2), camera);
    const cut = shell.rooms[0].uniforms.cut.value + 4, targets = shell.rooms.filter((r) => !r.outside).map((r) => r.body);
    // Roofs lie over many rooms: take the first floor under the pointer that a player can get to.
    const to = editor, hit = ray.intersectObjects([...targets, ...(shell.water ? [shell.water] : [])], false).find((h) => h.point.y < cut && (h.object === shell.water || h.face!.normal.y > 0.35) && to.walkable([h.point.x, h.point.y, h.point.z]));
    if (hit) editor.add([hit.point.x, hit.point.y, hit.point.z]); else status('No floor there. Shift-click on the ground.');
  }, true);

  // ---- drawing: at most 30 frames a second, since a game is running next door ----
  function resize() {
    renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5)); renderer.setSize(innerWidth, innerHeight, false);
    camera.aspect = innerWidth / innerHeight;
    camera.setViewOffset(innerWidth, innerHeight, 0, innerHeight * 0.115, innerWidth, innerHeight); // clears the stop card
    camera.updateProjectionMatrix();
  }
  addEventListener('resize', resize); resize();
  new ResizeObserver(() => document.documentElement.style.setProperty('--foot', `${$('foot').offsetHeight}px`)).observe($('foot')); // narrow windows put the tools above the card
  const [hashRoute, hashStep] = location.hash.slice(1).split('/');
  setRoute(d.routes.find((r) => r.id === hashRoute) ?? d.routes.find((r) => r.id === 'full') ?? d.routes[0], hashStep ? Number(hashStep) || 0 : 1, true);
  camera.position.sub(controls.target); controls.target.set(0, 0, 0); go(step, true);
  shell.rooms.forEach((r) => (r.uniforms.level.value = r.target));
  let last = 0;
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  renderer.setAnimationLoop((now) => {
    if (now - last < 31) return;
    const dt = Math.min(0.1, (now - last) / 1000); last = now;
    if (fly) {
      const k = Math.min(1, (performance.now() - fly.at) / 1100), e = k * k * (3 - 2 * k);
      camera.position.lerpVectors(fly.p0, fly.p1, e); controls.target.lerpVectors(fly.t0, fly.t1, e); if (k === 1) fly = undefined;
    }
    controls.update();
    for (const r of shell.rooms) { const u = r.uniforms.level; u.value += (r.target - u.value) * Math.min(1, dt * 5); r.body.visible = u.value > 0.01; }
    line!.uniforms.pixel.value = (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2))) / innerHeight;
    if (!still.matches) line!.uniforms.time.value += dt;
    // north is -x: bearing of the view direction, measured clockwise from north (east is -z)
    const vx = controls.target.x - camera.position.x, vz = controls.target.z - camera.position.z;
    $('compass').style.transform = `rotate(${-Math.atan2(-vz, -vx)}rad)`;
    placeLabels();
    renderer.render(scene, camera);
  });
}

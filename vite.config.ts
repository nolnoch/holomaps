import { readdirSync, readFileSync } from 'node:fs';
import { defineConfig } from 'vite';

interface Config { name: string; subtitle: string; routes: { id: string; name: string; stops: unknown[] }[] }
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

/** The landing page's dungeon list, lowest level first. It is written into index.html at build time, so the page needs no script to show it. */
function dungeonList() {
  const all = readdirSync('dungeons').filter((f) => f.endsWith('.json')).map((f) => ({ id: f.slice(0, -5), ...(JSON.parse(readFileSync(`dungeons/${f}`, 'utf8')) as Config) }));
  const level = (d: Config) => Number(/levels (\d+)/.exec(d.subtitle)?.[1] ?? 99);
  return all.sort((a, b) => level(a) - level(b) || a.name.localeCompare(b.name)).map((d) => `
        <li>
          <img src="/dungeons/${d.id}/picture.webp" alt="" width="960" height="600" loading="lazy">
          <h3><a href="/?d=${d.id}">${esc(d.name)}</a></h3>
          <p>${esc(d.subtitle)}</p>
          <ul>${d.routes.map((r) => `<li><a href="/?d=${d.id}#${r.id}/1">${esc(r.name)} <span>${r.stops.length - 1} stops</span></a></li>`).join('')}</ul>
        </li>`).join('');
}

export default defineConfig({
  plugins: [{ name: 'dungeon-list', transformIndexHtml: { order: 'pre', handler: (html) => html.replace('<!-- dungeon list -->', dungeonList) } }],
});

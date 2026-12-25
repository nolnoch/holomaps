// npm run pictures [dungeon id ...]: renders the landing page's pictures from the real viewer.
// Without ids: every dungeon's card picture, the big picture at the top and the screenshot of a stop.
// CHROMIUM=<path> uses that browser instead of the one Playwright installs.
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { createServer } from 'vite';

const args = process.argv.slice(2), ids = args.length ? args : readdirSync('dungeons').map((f) => f.slice(0, -5));
const server = await (await createServer({ server: { port: 0 }, logLevel: 'error' })).listen();
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });

interface Picture { view: string; file: string; bare: boolean /* only the hologram, on black */; crop: boolean /* to what is lit */; width: number }
const jobs: Picture[] = ids.map((id) => ({ view: `${id}#full/0`, file: `public/dungeons/${id}/picture.webp`, bare: true, crop: true, width: 960 }));
if (!args.length) {
  mkdirSync('public/pictures', { recursive: true });
  jobs.push({ view: 'shadowfang-keep#full/6', file: 'public/pictures/hero.webp', bare: true, crop: false, width: 1920 });
  jobs.push({ view: 'wailing-caverns#full/4', file: 'public/pictures/stop.webp', bare: false, crop: false, width: 1600 });
}

async function render({ view, file, bare, crop, width }: Picture) {
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1.5, reducedMotion: 'reduce' });
  await page.goto(`${server.resolvedUrls!.local[0]}?d=${view}`);
  await page.waitForFunction(() => document.querySelector('#stop-title')?.textContent, null, { timeout: 60000 });
  if (bare) await page.addStyleTag({ content: 'body { background: #000 !important; } #labels, #head, #tools, #foot, #names, #status { visibility: hidden !important; }' });
  await page.waitForTimeout(4000); // the rooms fade to their brightness
  const png = (await page.screenshot({ timeout: 60000 })).toString('base64');
  // The browser is the image encoder too.
  const webp = await page.evaluate(async ({ png, crop, width }) => {
    const img = await createImageBitmap(await (await fetch(`data:image/png;base64,${png}`)).blob());
    const c = new OffscreenCanvas(img.width, img.height), g = c.getContext('2d')!;
    g.drawImage(img, 0, 0);
    let x0 = 0, y0 = 0, x1 = img.width, y1 = img.height;
    if (crop) {
      const { data } = g.getImageData(0, 0, img.width, img.height);
      [x0, y0, x1, y1] = [img.width, img.height, 0, 0];
      for (let i = 0; i < data.length; i += 4) if (data[i] + data[i + 1] + data[i + 2] > 60) { const x = (i / 4) % img.width, y = Math.floor(i / 4 / img.width); x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
      // Widen to 8:5 with a margin, so every card shows its dungeon as large as it can.
      const w = Math.max(x1 - x0, (y1 - y0) * 1.6) * 1.08, cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
      [x0, x1, y0, y1] = [cx - w / 2, cx + w / 2, cy - w / 3.2, cy + w / 3.2];
    }
    const out = new OffscreenCanvas(width, Math.round((width * (y1 - y0)) / (x1 - x0))), o = out.getContext('2d')!;
    o.fillStyle = '#000'; o.fillRect(0, 0, out.width, out.height); o.imageSmoothingQuality = 'high';
    o.drawImage(img, x0, y0, x1 - x0, y1 - y0, 0, 0, out.width, out.height);
    const bytes = new Uint8Array(await (await out.convertToBlob({ type: 'image/webp', quality: 0.82 })).arrayBuffer());
    let s = ''; for (const b of bytes) s += String.fromCharCode(b); return btoa(s);
  }, { png, crop, width });
  writeFileSync(file, Buffer.from(webp, 'base64'));
  console.log(`${file}  ${Math.round((webp.length * 0.75) / 1024)} kB`);
  await page.close();
}
try { await Promise.all(jobs.map(render)); } finally { await browser.close(); await server.close(); }

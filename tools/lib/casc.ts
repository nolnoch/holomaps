// Fetches game files by FileDataID from wago.tools and caches them in raw/<build>/.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const BUILD = '1.60.1.71542'; // product "wowf" (WoW: Forever)
const CACHE = join(import.meta.dirname, '../../raw', BUILD);
const PARALLEL = 3; // 8 gets HTTP 429
const DEADLINE_MS = 180_000;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function getFile(id: number): Promise<Buffer> {
  const path = join(CACHE, String(id));
  if (existsSync(path)) return readFileSync(path);
  const start = Date.now();
  for (let wait = 2000; ; wait = Math.min(wait * 2, 30_000)) {
    const res = await fetch(`https://wago.tools/api/casc/${id}?version=${BUILD}`, { signal: AbortSignal.timeout(60_000) });
    if (res.ok) {
      const data = Buffer.from(await res.arrayBuffer());
      if (data.length === 0) throw new Error(`file ${id}: empty response (not in build ${BUILD}?)`);
      mkdirSync(CACHE, { recursive: true });
      writeFileSync(path, data);
      return data;
    }
    if (res.status !== 429 && res.status < 500) throw new Error(`file ${id}: HTTP ${res.status}`);
    if (Date.now() - start > DEADLINE_MS) throw new Error(`file ${id}: still HTTP ${res.status} after ${DEADLINE_MS / 1000}s`);
    await sleep((Number(res.headers.get('retry-after')) || 0) * 1000 || wait);
  }
}

export async function getFiles(ids: number[]): Promise<Buffer[]> {
  const out: Buffer[] = new Array(ids.length);
  let next = 0;
  await Promise.all(Array.from({ length: PARALLEL }, async () => {
    while (next < ids.length) { const i = next++; out[i] = await getFile(ids[i]); }
  }));
  return out;
}

import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.MEASURE_PORT) || 5194;
const BASE = `http://127.0.0.1:${PORT}`;
const CHROME = process.env.CHROME_PATH || '/usr/bin/google-chrome';

const TERRAIN_CASES = [
  { chunks: 4, segs: 24 },
  { chunks: 6, segs: 32 },
  { chunks: 8, segs: 48 },
];
const TREE_CASES = [800, 1800, 3200];

async function waitForServer(url, timeoutMs = 30000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // still starting
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`server did not start at ${url}`);
}

async function sampleCase(page, query) {
  await page.goto(`${BASE}/?explore=1&${query}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(
    () => window.__MIRROR_WORLD_EXPLORE__ && window.__MIRROR_WORLD_EXPLORE__.ready,
    { timeout: 60000 }
  );
  await new Promise((r) => setTimeout(r, 1500));
  const samples = [];
  for (let i = 0; i < 30; i += 1) {
    await new Promise((r) => setTimeout(r, 50));
    samples.push(
      await page.evaluate(() => ({
        cpu: window.__MIRROR_WORLD_EXPLORE__.frameTimeMs,
        interval: window.__MIRROR_WORLD_EXPLORE__.frameIntervalMs,
      }))
    );
  }
  const stats = await page.evaluate(() => window.__MIRROR_WORLD_EXPLORE__);
  const median = (values) => {
    const sorted = [...values].sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length / 2)];
  };
  const meanCpu = samples.reduce((a, b) => a + b.cpu, 0) / samples.length;
  const meanInterval = samples.reduce((a, b) => a + b.interval, 0) / samples.length;
  return {
    ...stats,
    meanFrameTimeMs: meanCpu,
    meanFrameIntervalMs: meanInterval,
    medianFrameIntervalMs: median(samples.map((s) => s.interval)),
    samples,
  };
}

async function main() {
  const child = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'], {
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, BROWSER: 'none' },
  });
  let browser;
  try {
    await waitForServer(BASE);
    browser = await puppeteer.launch({
      executablePath: CHROME,
      headless: true,
      args: [
        '--no-sandbox',
        '--disable-dev-shm-usage',
        '--ignore-gpu-blocklist',
        '--enable-webgl',
        '--use-gl=angle',
        '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader',
        '--window-size=1280,720',
      ],
    });
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 720 });
    await sampleCase(page, 'chunks=6&segs=32&trees=800');

    const terrain = [];
    for (const c of TERRAIN_CASES) {
      const result = await sampleCase(page, `chunks=${c.chunks}&segs=${c.segs}&trees=1800`);
      terrain.push({
        chunks: c.chunks,
        segs: c.segs,
        triangles: result.triangles,
        meanFrameTimeMs: result.meanFrameTimeMs,
        meanFrameIntervalMs: result.meanFrameIntervalMs,
        medianFrameIntervalMs: result.medianFrameIntervalMs,
        backend: result.backend,
      });
    }

    const trees = [];
    for (const count of TREE_CASES) {
      const result = await sampleCase(page, `chunks=6&segs=32&trees=${count}`);
      trees.push({
        trees: count,
        placed: result.treeCount,
        meanFrameTimeMs: result.meanFrameTimeMs,
        meanFrameIntervalMs: result.meanFrameIntervalMs,
        medianFrameIntervalMs: result.medianFrameIntervalMs,
        triangles: result.triangles,
        backend: result.backend,
      });
    }

    console.log(JSON.stringify({ terrain, trees }, null, 2));
  } finally {
    if (browser) await browser.close();
    child.kill('SIGTERM');
    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        resolve();
      }, 2000);
      child.on('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

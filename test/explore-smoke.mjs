import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { inflateSync } from 'node:zlib';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.SMOKE_PORT) || 5193;
const BASE = `http://127.0.0.1:${PORT}`;
const CHROME = process.env.CHROME_PATH || '/usr/bin/google-chrome';
const ARTIFACT = process.env.SMOKE_SCREENSHOT || path.join(ROOT, 'artifacts', 'explore-smoke.png');

function decodePng(buffer) {
  if (buffer.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') {
    throw new Error('screenshot is not a PNG');
  }
  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idat = [];
  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.subarray(offset + 4, offset + 8).toString('ascii');
    const data = buffer.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
    } else if (type === 'IDAT') {
      idat.push(data);
    } else if (type === 'IEND') {
      break;
    }
    offset += 12 + length;
  }
  if (bitDepth !== 8 || (colorType !== 2 && colorType !== 6)) {
    throw new Error(`unsupported PNG format depth=${bitDepth} color=${colorType}`);
  }
  const bpp = colorType === 6 ? 4 : 3;
  const inflated = inflateSync(Buffer.concat(idat));
  const stride = width * bpp;
  const pixels = Buffer.alloc(height * stride);
  let src = 0;
  for (let y = 0; y < height; y += 1) {
    const filter = inflated[src];
    src += 1;
    const row = inflated.subarray(src, src + stride);
    src += stride;
    const dest = y * stride;
    for (let x = 0; x < stride; x += 1) {
      const left = x >= bpp ? pixels[dest + x - bpp] : 0;
      const up = y > 0 ? pixels[dest - stride + x] : 0;
      const upLeft = y > 0 && x >= bpp ? pixels[dest - stride + x - bpp] : 0;
      let value = row[x];
      if (filter === 1) value = (value + left) & 255;
      else if (filter === 2) value = (value + up) & 255;
      else if (filter === 3) value = (value + Math.floor((left + up) / 2)) & 255;
      else if (filter === 4) {
        const p = left + up - upLeft;
        const pa = Math.abs(p - left);
        const pb = Math.abs(p - up);
        const pc = Math.abs(p - upLeft);
        const pr = pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
        value = (value + pr) & 255;
      } else if (filter !== 0) {
        throw new Error(`unsupported PNG filter ${filter}`);
      }
      pixels[dest + x] = value;
    }
  }
  return { width, height, bpp, pixels };
}

function pixelStats(png) {
  const { width, height, bpp, pixels } = png;
  const x0 = Math.floor(width * 0.2);
  const x1 = Math.floor(width * 0.8);
  const y0 = Math.floor(height * 0.25);
  const y1 = Math.floor(height * 0.8);
  let sum = 0;
  let sumSq = 0;
  let samples = 0;
  const colors = new Set();
  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      const o = (y * width + x) * bpp;
      const luma = 0.2126 * pixels[o] + 0.7152 * pixels[o + 1] + 0.0722 * pixels[o + 2];
      sum += luma;
      sumSq += luma * luma;
      samples += 1;
      if (colors.size < 64) colors.add((pixels[o] << 16) | (pixels[o + 1] << 8) | pixels[o + 2]);
    }
  }
  const mean = sum / samples;
  const variance = sumSq / samples - mean * mean;
  return { mean, variance, uniqueColors: colors.size };
}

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

async function main() {
  const child = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'], {
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, BROWSER: 'none' },
  });
  let viteLog = '';
  child.stdout.on('data', (chunk) => {
    viteLog += chunk.toString();
  });
  child.stderr.on('data', (chunk) => {
    viteLog += chunk.toString();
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
        '--enable-unsafe-webgpu',
        '--enable-features=Vulkan',
        '--use-gl=angle',
        '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader',
        '--window-size=1280,720',
      ],
    });
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 720 });
    page.on('pageerror', (err) => {
      console.error('pageerror', err);
    });
    await page.goto(`${BASE}/?explore=1`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForFunction(
      () => window.__MIRROR_WORLD_EXPLORE__ && window.__MIRROR_WORLD_EXPLORE__.ready,
      { timeout: 60000 }
    );
    await new Promise((r) => setTimeout(r, 800));
    const stats = await page.evaluate(() => window.__MIRROR_WORLD_EXPLORE__);
    await mkdir(path.dirname(ARTIFACT), { recursive: true });
    const shot = await page.screenshot({ type: 'png' });
    await writeFile(ARTIFACT, shot);
    const pixels = pixelStats(decodePng(shot));
    if (pixels.variance < 20 || pixels.uniqueColors < 8 || pixels.mean > 245) {
      throw new Error(`blank frame: variance=${pixels.variance.toFixed(2)} colors=${pixels.uniqueColors} mean=${pixels.mean.toFixed(1)}`);
    }
    console.log(
      JSON.stringify(
        {
          ok: true,
          backend: stats.backend,
          frameTimeMs: stats.frameTimeMs,
          triangles: stats.triangles,
          trees: stats.treeCount,
          screenshot: ARTIFACT,
          pixels,
        },
        null,
        2
      )
    );
  } catch (err) {
    console.error(viteLog);
    throw err;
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

import {
  decodeTerrariumImageData,
  latToTileY,
  lonToTileX,
  tileXToLon,
  tileYToLat,
} from './terrarium.js';
import { lonLatToLocal, ranchFrame } from './geo.js';
import { TERRARIUM_TILE_URL } from '../map.js';

async function loadTileHeights(z, x, y) {
  const url = TERRARIUM_TILE_URL.replace('{z}', String(z)).replace('{x}', String(x)).replace('{y}', String(y));
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Terrarium tile ${z}/${x}/${y} HTTP ${res.status}`);
  const blob = await res.blob();
  const bitmap = await createImageBitmap(blob);
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(bitmap, 0, 0);
  const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
  bitmap.close();
  return {
    width: canvas.width,
    height: canvas.height,
    values: decodeTerrariumImageData(image.data, canvas.width, canvas.height),
  };
}

function sampleTile(tile, u, v) {
  const x = Math.min(tile.width - 1.001, Math.max(0, u * (tile.width - 1)));
  const y = Math.min(tile.height - 1.001, Math.max(0, v * (tile.height - 1)));
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const x1 = Math.min(tile.width - 1, x0 + 1);
  const y1 = Math.min(tile.height - 1, y0 + 1);
  const tx = x - x0;
  const ty = y - y0;
  const h00 = tile.values[y0 * tile.width + x0];
  const h10 = tile.values[y0 * tile.width + x1];
  const h01 = tile.values[y1 * tile.width + x0];
  const h11 = tile.values[y1 * tile.width + x1];
  return h00 * (1 - tx) * (1 - ty) + h10 * tx * (1 - ty) + h01 * (1 - tx) * ty + h11 * tx * ty;
}

export async function loadRanchHeightfield({ zoom = 13 } = {}) {
  const frame = ranchFrame();
  const x0 = Math.floor(lonToTileX(frame.west, zoom));
  const x1 = Math.floor(lonToTileX(frame.east, zoom));
  const y0 = Math.floor(latToTileY(frame.north, zoom));
  const y1 = Math.floor(latToTileY(frame.south, zoom));
  const tiles = new Map();
  const jobs = [];
  for (let ty = y0; ty <= y1; ty += 1) {
    for (let tx = x0; tx <= x1; tx += 1) {
      jobs.push(
        loadTileHeights(zoom, tx, ty).then((tile) => {
          tiles.set(`${tx},${ty}`, tile);
        })
      );
    }
  }
  await Promise.all(jobs);

  let minH = Infinity;
  let maxH = -Infinity;
  for (const tile of tiles.values()) {
    for (let i = 0; i < tile.values.length; i += 1) {
      const h = tile.values[i];
      if (h < minH) minH = h;
      if (h > maxH) maxH = h;
    }
  }

  function sampleLonLat(lon, lat) {
    const fx = lonToTileX(lon, zoom);
    const fy = latToTileY(lat, zoom);
    const tx = Math.min(x1, Math.max(x0, Math.floor(fx)));
    const ty = Math.min(y1, Math.max(y0, Math.floor(fy)));
    const tile = tiles.get(`${tx},${ty}`);
    if (!tile) return minH;
    const u = fx - tx;
    const v = fy - ty;
    return sampleTile(tile, u, v);
  }

  function sampleLocal(x, z) {
    const lon = frame.originLon + x / frame.metersPerDegLon;
    const lat = frame.originLat - z / frame.metersPerDegLat;
    return sampleLonLat(lon, lat);
  }

  return {
    frame,
    zoom,
    minH,
    maxH,
    tileCount: tiles.size,
    sampleLonLat,
    sampleLocal,
    lonLatToLocal: (lon, lat) => lonLatToLocal(lon, lat, frame),
    tileBounds: { x0, x1, y0, y1 },
    tileXToLon: (x) => tileXToLon(x, zoom),
    tileYToLat: (y) => tileYToLat(y, zoom),
  };
}

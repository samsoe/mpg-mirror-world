import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { getResolution, isValidCell } from 'h3-js';

import { MPG_RANCH_BOUNDS, getRanchSnapshot } from '../server/ranchData.js';
import {
  ODM_FLIGHTS,
  VALID_PRODUCTS,
  evaluateRanchPixel,
  isAllowedCogUrl,
  renderTilePng,
} from '../server/titilerProxy.js';
import { runAoiQuery } from '../server/aoiQuery.js';
import { createMpgApiPlugin, handleApiRequest } from '../server/apiPlugin.js';

function invokeApi({ method = 'GET', url, body = null, env = {} }) {
  const payloadBuf =
    body === null || body === undefined
      ? null
      : Buffer.isBuffer(body)
        ? body
        : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));

  const req = new Readable({
    read() {
      if (payloadBuf) this.push(payloadBuf);
      this.push(null);
    },
  });
  req.method = method;
  req.url = url;
  req.headers = payloadBuf ? { 'content-type': 'application/json' } : {};

  const headers = new Map();
  const chunks = [];
  let ended = false;

  const res = {
    statusCode: 200,
    writableEnded: false,
    setHeader(k, v) {
      headers.set(k.toLowerCase(), String(v));
    },
    getHeader(k) {
      return headers.get(k.toLowerCase());
    },
    end(chunk) {
      if (chunk !== undefined && chunk !== null) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      ended = true;
      res.writableEnded = true;
    },
  };

  return handleApiRequest(req, res, { env }).then((handled) => {
    const buffer = Buffer.concat(chunks);
    const contentType = headers.get('content-type') || '';
    const json = contentType.includes('application/json') && buffer.length ? JSON.parse(buffer.toString('utf8')) : null;
    return {
      handled,
      ended,
      statusCode: res.statusCode,
      headers: Object.fromEntries(headers.entries()),
      buffer,
      json,
    };
  });
}

function lonLatToTile(lon, lat, z) {
  const n = Math.pow(2, z);
  const x = Math.floor(((lon + 180) / 360) * n);
  const latRad = (lat * Math.PI) / 180;
  const y = Math.floor(((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n);
  return { z, x, y };
}

test('GET /api/ranch/status reports healthy status, bounds, and real dataset counts', async () => {
  const res = await invokeApi({ url: '/api/ranch/status' });
  assert.equal(res.handled, true);
  assert.equal(res.statusCode, 200);
  assert.equal(res.json.ok, true);
  assert.deepEqual(res.json.bounds, MPG_RANCH_BOUNDS);
  assert.equal(res.json.datasets.trailCameras, 12);
  assert.equal(res.json.datasets.weatherStations, 8);
  assert.equal(res.json.datasets.soilProbeStations, 3);
  assert.equal(res.json.datasets.weatherOnlyStations, 5);
  assert.equal(res.json.datasets.botanicalPlots, 8);
  assert.equal(res.json.datasets.gcps, 12);
});

test('GET /api/ranch/snapshot validates complete MPG Ranch schema and sparse soil probe constraint', async () => {
  const res = await invokeApi({ url: '/api/ranch/snapshot' });
  assert.equal(res.statusCode, 200);
  const snap = res.json;

  // 12 Trail Cameras (2019-2026)
  assert.equal(snap.trailCameras.length, 12);
  const validGroups = new Set(['elk', 'deer', 'bear', 'predator']);
  for (const cam of snap.trailCameras) {
    assert.ok(cam.id && cam.name);
    assert.ok(validGroups.has(cam.speciesGroup), `unexpected speciesGroup ${cam.speciesGroup}`);
    assert.equal(isValidCell(cam.h3Index), true);
    assert.equal(getResolution(cam.h3Index), 9);
    const yearKeys = Object.keys(cam.detectionsByYear).map(Number).sort((a, b) => a - b);
    assert.deepEqual(yearKeys, [2019, 2020, 2021, 2022, 2023, 2024, 2025, 2026]);
    const yearSum = Object.values(cam.detectionsByYear).reduce((a, b) => a + b, 0);
    assert.equal(cam.totalDetections, yearSum);
    assert.equal(cam.filteredDetections, yearSum);
  }

  // 8 Zentra ZL6 stations: STRICTLY 3 soil probes + 5 weather-only
  assert.equal(snap.weatherStations.length, 8);
  const withProbe = snap.weatherStations.filter((s) => s.hasSoilProbe === true);
  const withoutProbe = snap.weatherStations.filter((s) => s.hasSoilProbe === false);
  assert.equal(withProbe.length, 3, 'Must have exactly 3 physical soil moisture probes');
  assert.equal(withoutProbe.length, 5, 'Must have exactly 5 weather-only stations');

  for (const st of withProbe) {
    assert.match(st.device_sn, /^z6-\d+/);
    assert.equal(st.moistureConfidence, 'probe');
    assert.equal(typeof st.soilVwcPct, 'number');
    assert.equal(typeof st.soilTempC, 'number');
    assert.ok(st.measurements.some((m) => m.measurement_type === 'Water Content'));
    assert.equal(getResolution(st.h3Index), 9);
  }
  for (const st of withoutProbe) {
    assert.match(st.device_sn, /^z6-\d+/);
    assert.equal(st.moistureConfidence, 'estimated');
    assert.equal(st.soilVwcPct, null);
    assert.equal(st.soilTempC, null);
    assert.equal(st.measurements.some((m) => m.measurement_type === 'Water Content'), false);
    assert.ok(st.measurements.some((m) => m.measurement_type === 'Air Temperature'));
    assert.equal(getResolution(st.h3Index), 9);
  }

  // 8 GridVeg Botanical Plots with closed polygon rings ~180-320 m across
  assert.equal(snap.botanicalPlots.length, 8);
  const treatments = new Set();
  for (const plot of snap.botanicalPlots) {
    assert.ok(plot.survey_ID && plot.survey_sequence);
    treatments.add(plot.treatment);
    assert.ok(Array.isArray(plot.ring) && plot.ring.length >= 5);
    assert.deepEqual(plot.ring[0], plot.ring[plot.ring.length - 1], 'Plot ring must be closed');
    assert.equal(getResolution(plot.h3Index), 9);

    // Verify approximate size (~180-320 m)
    const lons = plot.ring.map((p) => p[0]);
    const lats = plot.ring.map((p) => p[1]);
    const spanLonM = (Math.max(...lons) - Math.min(...lons)) * 111320 * Math.cos((plot.lat * Math.PI) / 180);
    const spanLatM = (Math.max(...lats) - Math.min(...lats)) * 111133;
    assert.ok(spanLonM >= 160 && spanLonM <= 360, `Plot ${plot.id} lon span ${spanLonM}m out of range`);
    assert.ok(spanLatM >= 160 && spanLatM <= 360, `Plot ${plot.id} lat span ${spanLatM}m out of range`);
  }
  assert.deepEqual(
    [...treatments].sort(),
    ['control', 'exclosure', 'invasive-watch', 'restored']
  );

  // 12 Real Emlid Reach RS2 Annual Upland GCPs anchored at upland_gcps_100m.csv start
  assert.equal(snap.gcps.length, 12);
  assert.equal(snap.gcps[0].lon, -114.049146);
  assert.equal(snap.gcps[0].lat, 46.668251);
  for (const g of snap.gcps) {
    assert.equal(g.verticalDatum, 'NAVD88');
    assert.equal(g.crs, 'EPSG:32612');
    assert.equal(g.instrument, 'Emlid Reach RS2');
    assert.equal(getResolution(g.h3Index), 9);
  }

  // H3 Resolution-9 unified grid (~30-40 cells, closed GeoJSON [lon, lat] rings, covers all features)
  assert.ok(snap.h3Cells.length >= 30 && snap.h3Cells.length <= 42, `Expected 30-42 H3 cells, got ${snap.h3Cells.length}`);
  const cellIds = new Set(snap.h3Cells.map((c) => c.h3Index));
  for (const cam of snap.trailCameras) assert.ok(cellIds.has(cam.h3Index));
  for (const st of snap.weatherStations) assert.ok(cellIds.has(st.h3Index));
  for (const plot of snap.botanicalPlots) assert.ok(cellIds.has(plot.h3Index));
  for (const g of snap.gcps) assert.ok(cellIds.has(g.h3Index));

  for (const cell of snap.h3Cells) {
    assert.equal(cell.resolution, 9);
    assert.equal(isValidCell(cell.h3Index), true);
    assert.equal(getResolution(cell.h3Index), 9);
    assert.ok(Array.isArray(cell.boundary) && cell.boundary.length === 7);
    assert.deepEqual(cell.boundary[0], cell.boundary[cell.boundary.length - 1], 'H3 boundary must be closed');
    // Verify GeoJSON [lon, lat] coordinate ordering
    assert.ok(cell.boundary[0][0] < -113 && cell.boundary[0][0] > -115, 'boundary[0][0] must be longitude');
    assert.ok(cell.boundary[0][1] > 46 && cell.boundary[0][1] < 47, 'boundary[0][1] must be latitude');
  }
});

test('GET /api/ranch/snapshot filters trail camera detections accurately by yearStart and yearEnd', async () => {
  const full = await invokeApi({ url: '/api/ranch/snapshot?yearStart=2019&yearEnd=2026' });
  const sub = await invokeApi({ url: '/api/ranch/snapshot?yearStart=2023&yearEnd=2025' });

  assert.equal(sub.statusCode, 200);
  assert.deepEqual(sub.json.meta.yearRange, [2023, 2025]);

  let expectedTotal = 0;
  for (const cam of sub.json.trailCameras) {
    const expected = cam.detectionsByYear[2023] + cam.detectionsByYear[2024] + cam.detectionsByYear[2025];
    assert.equal(cam.filteredDetections, expected);
    assert.ok(cam.filteredDetections < cam.totalDetections);
    expectedTotal += expected;
  }

  assert.equal(sub.json.meta.counts.filteredTrailDetections, expectedTotal);
  assert.ok(expectedTotal < full.json.meta.counts.filteredTrailDetections);

  const h3DetectionsSum = sub.json.h3Cells.reduce((acc, c) => acc + c.trailDetections, 0);
  assert.equal(h3DetectionsSum, expectedTotal);
});

test('POST /api/ranch/query aggregates ranch AOI subsets, sparse soil probe note, and 5x5 spectral grid', async () => {
  const fullBbox = [MPG_RANCH_BOUNDS.west, MPG_RANCH_BOUNDS.south, MPG_RANCH_BOUNDS.east, MPG_RANCH_BOUNDS.north];
  const res = await invokeApi({
    method: 'POST',
    url: '/api/ranch/query',
    body: {
      bbox: fullBbox,
      yearStart: 2022,
      yearEnd: 2025,
      flightId: 'mpg-2025-05-snowmelt',
    },
  });

  assert.equal(res.statusCode, 200);
  const q = res.json;
  assert.ok(q.areaHectares > 5000 && q.areaHectares < 9000);
  assert.equal(q.counts.trailCameras, 12);
  assert.equal(q.counts.weatherStations, 8);
  assert.equal(q.counts.soilProbeStations, 3);
  assert.equal(q.counts.weatherOnlyStations, 5);
  assert.equal(q.counts.botanicalPlots, 8);
  assert.equal(q.counts.gcps, 12);

  const speciesSum = Object.values(q.speciesTotals).reduce((a, b) => a + b, 0);
  assert.equal(speciesSum, q.counts.trailDetections);

  assert.equal(typeof q.vegetation.meanNativeCoverPct, 'number');
  assert.equal(typeof q.vegetation.meanInvasiveCoverPct, 'number');
  assert.equal(typeof q.vegetation.meanShrubHeightCm, 'number');

  assert.equal(typeof q.weatherSoil.meanTempC, 'number');
  assert.equal(typeof q.weatherSoil.meanSoilVwcPct, 'number');
  assert.match(q.weatherSoil.probeCoverageNote, /3 of 8/i);
  assert.match(q.weatherSoil.probeCoverageNote, /weather-only/i);

  assert.equal(q.spectral.sampleCount, 25);
  assert.equal(q.spectral.flightId, 'mpg-2025-05-snowmelt');
  assert.ok(q.spectral.meanNdvi > 0.2 && q.spectral.meanNdvi < 0.9);
  assert.ok(q.spectral.meanNdre > 0.1 && q.spectral.meanNdre < 0.8);
  assert.ok(q.spectral.meanChmM > 0.5 && q.spectral.meanChmM < 25);
  assert.ok(Array.isArray(q.records) && q.records.length === 12 + 8 + 8 + 12);

  // Weather-only upper Baldy sub-bbox: 0 physical soil probes -> meanSoilVwcPct must be null
  const upperBaldyRes = await invokeApi({
    method: 'POST',
    url: '/api/ranch/query',
    body: {
      bbox: [-114.010, 46.695, -113.982, 46.725],
      yearStart: 2024,
      yearEnd: 2026,
      flightId: 'mpg-2024-08-summer',
    },
  });
  assert.equal(upperBaldyRes.statusCode, 200);
  assert.ok(upperBaldyRes.json.counts.weatherStations >= 2);
  assert.equal(upperBaldyRes.json.counts.soilProbeStations, 0);
  assert.equal(upperBaldyRes.json.weatherSoil.meanSoilVwcPct, null);
  assert.match(upperBaldyRes.json.weatherSoil.probeCoverageNote, /0 of \d+/i);
  assert.match(upperBaldyRes.json.weatherSoil.probeCoverageNote, /estimated/i);
});

test('POST /api/ranch/query enforces bbox validation (400) and 64 KB body limit (413)', async () => {
  const badBbox = await invokeApi({
    method: 'POST',
    url: '/api/ranch/query',
    body: { bbox: [-114.0, 46.72, -114.05, 46.68] }, // inverted west > east
  });
  assert.equal(badBbox.statusCode, 400);

  const hugePayload = JSON.stringify({
    bbox: [-114.06, 46.68, -114.0, 46.72],
    padding: 'x'.repeat(70 * 1024),
  });
  const tooLarge = await invokeApi({
    method: 'POST',
    url: '/api/ranch/query',
    body: hugePayload,
  });
  assert.equal(tooLarge.statusCode, 413);
});

test('runAoiQuery includes GridVeg plots whose polygon ring intersects AOI even when centroid is outside', async () => {
  const snap = await getRanchSnapshot();
  const plot = snap.botanicalPlots[0]; // gv-101
  const corner = plot.ring[0];
  // Construct tiny bbox around only one corner of the plot ring, excluding plot centroid
  const tinyBbox = [corner[0] - 0.0002, corner[1] - 0.0002, corner[0] + 0.0002, corner[1] + 0.0002];
  const result = runAoiQuery(snap, { bbox: tinyBbox });
  assert.ok(result.features.botanicalPlots.some((p) => p.id === plot.id));
});

test('TiTiler STAC items, status, PNG tiles inside ranch, 204 outside ranch, and point sampling', async () => {
  const statusRes = await invokeApi({ url: '/api/titiler/status' });
  assert.equal(statusRes.statusCode, 200);
  assert.equal(statusRes.json.ok, true);
  assert.equal(statusRes.json.rawClientCogParamsForbidden, true);

  const stacRes = await invokeApi({ url: '/api/titiler/stac/items' });
  assert.equal(stacRes.statusCode, 200);
  assert.equal(stacRes.json.items.length, 3);
  assert.deepEqual(
    stacRes.json.items.map((i) => i.id),
    ['mpg-2025-05-snowmelt', 'mpg-2024-08-summer', 'mpg-2023-06-spring']
  );
  for (const item of stacRes.json.items) {
    assert.equal(item.crs, 'EPSG:32612');
    assert.equal(item.verticalDatum, 'NAVD88');
    assert.equal(item.gsdCm, 1.3);
    assert.equal(item.gcpVerified, true);
  }

  // Tile intersecting center of MPG Ranch (-114.025, 46.705) at z=12
  const { z, x, y } = lonLatToTile(-114.025, 46.705, 12);
  for (const product of VALID_PRODUCTS) {
    const tileRes = await invokeApi({
      url: `/api/titiler/tiles/mpg-2025-05-snowmelt/${product}/${z}/${x}/${y}.png`,
    });
    assert.equal(tileRes.statusCode, 200, `Expected 200 for ${product} tile`);
    assert.equal(tileRes.headers['content-type'], 'image/png');
    assert.equal(tileRes.headers['cache-control'], 'private, max-age=300');
    // Check PNG signature 89 50 4E 47 0D 0A 1A 0A
    assert.deepEqual([...tileRes.buffer.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    // Verify IHDR width=256 and height=256
    assert.equal(tileRes.buffer.readUInt32BE(16), 256);
    assert.equal(tileRes.buffer.readUInt32BE(20), 256);
  }

  // Tile completely outside MPG Ranch returns 204
  const outsideRes = await invokeApi({
    url: '/api/titiler/tiles/mpg-2025-05-snowmelt/ndvi/12/0/0.png',
  });
  assert.equal(outsideRes.statusCode, 204);
  assert.equal(outsideRes.buffer.length, 0);
  assert.equal(renderTilePng('mpg-2025-05-snowmelt', 'ndvi', 12, 0, 0), null);

  // Point sampling: Bitterroot floodplain (west) vs Mount Baldy (east)
  const riparianPt = await invokeApi({
    url: '/api/titiler/point/mpg-2025-05-snowmelt/ndvi?lon=-114.054&lat=46.710',
  });
  const baldyPt = await invokeApi({
    url: '/api/titiler/point/mpg-2025-05-snowmelt/ndvi?lon=-113.988&lat=46.718',
  });
  assert.equal(riparianPt.statusCode, 200);
  assert.equal(baldyPt.statusCode, 200);
  assert.ok(
    baldyPt.json.elevationM > riparianPt.json.elevationM + 600,
    `Mount Baldy (${baldyPt.json.elevationM}m) should be >600m higher than floodplain (${riparianPt.json.elevationM}m)`
  );
  assert.ok(riparianPt.json.ndvi > 0.5, 'Riparian corridor should have high NDVI');

  // Seasonal contrast: South Draw bench should show stronger NDRE in May 2025 snowmelt than Aug 2024 summer
  const springBench = evaluateRanchPixel('mpg-2025-05-snowmelt', 'ndre', -114.035, 46.692);
  const summerBench = evaluateRanchPixel('mpg-2024-08-summer', 'ndre', -114.035, 46.692);
  assert.ok(springBench.ndre > summerBench.ndre, 'Spring snowmelt NDRE should exceed late-summer dry-down on South Draw');
});

test('SSRF protection rejects raw client ?url=, ?cog=, ?src= params with 400 and validates COG allowlist strictly', async () => {
  const { z, x, y } = lonLatToTile(-114.025, 46.705, 12);

  for (const param of ['url=http://169.254.169.254/latest/meta-data', 'cog=https://evil.example/a.tif', 'src=file:///etc/passwd']) {
    const tileBlocked = await invokeApi({
      url: `/api/titiler/tiles/mpg-2025-05-snowmelt/ndvi/${z}/${x}/${y}.png?${param}`,
    });
    assert.equal(tileBlocked.statusCode, 400, `Expected 400 on tiles with ${param}`);

    const ptBlocked = await invokeApi({
      url: `/api/titiler/point/mpg-2025-05-snowmelt/ndvi?lon=-114.02&lat=46.70&${param}`,
    });
    assert.equal(ptBlocked.statusCode, 400, `Expected 400 on point with ${param}`);

    const stacBlocked = await invokeApi({
      url: `/api/titiler/stac/items?${param}`,
    });
    assert.equal(stacBlocked.statusCode, 400, `Expected 400 on stac with ${param}`);
  }

  // Unit tests for isAllowedCogUrl
  const allowed = ['https://storage.googleapis.com/mpg-ranch-odm/'];
  assert.equal(isAllowedCogUrl('https://storage.googleapis.com/mpg-ranch-odm/2025/ndvi.tif', allowed), true);
  assert.equal(isAllowedCogUrl('https://storage.googleapis.com/mpg-ranch-odm/2025/ndvi.tif', []), false);
  assert.equal(isAllowedCogUrl('http://storage.googleapis.com/mpg-ranch-odm/2025/ndvi.tif', allowed), false);
  assert.equal(isAllowedCogUrl('https://storage.googleapis.com/other-bucket/ndvi.tif', allowed), false);
  assert.equal(isAllowedCogUrl('https://storage.googleapis.com/mpg-ranch-odm/../other/ndvi.tif', allowed), false);
  assert.equal(isAllowedCogUrl('https://user:pass@storage.googleapis.com/mpg-ranch-odm/ndvi.tif', allowed), false);
  assert.equal(isAllowedCogUrl('https://169.254.169.254/latest/meta-data/', ['https://169.254.169.254/']), false);
  assert.equal(isAllowedCogUrl('https://localhost/mpg-ranch-odm/ndvi.tif', ['https://localhost/']), false);
  assert.equal(ODM_FLIGHTS.length, 3);
});

test('createMpgApiPlugin returns a Vite plugin with configureServer and configurePreviewServer hooks', () => {
  const plugin = createMpgApiPlugin();
  assert.equal(plugin.name, 'mpg-ranch-api');
  assert.equal(typeof plugin.configureServer, 'function');
  assert.equal(typeof plugin.configurePreviewServer, 'function');
});

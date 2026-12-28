import { deflateSync } from 'node:zlib';

/**
 * Annually-GCP-verified DJI Mavic 3 Multispectral OpenDroneMap (ODM) flights
 * over MPG Ranch (EPSG:32612 / NAVD88).
 */
export const ODM_FLIGHTS = Object.freeze([
  Object.freeze({
    id: 'mpg-2025-05-snowmelt',
    title: 'MPG Ranch Spring Snowmelt (May 2025)',
    season: 'spring-snowmelt',
    acquiredAt: '2025-05-18T17:15:00Z',
    platform: 'DJI Mavic 3 Multispectral',
    crs: 'EPSG:32612',
    verticalDatum: 'NAVD88',
    gsdCm: 1.3,
    gcpVerified: true,
    gcpCount: 12,
    bbox: Object.freeze([-114.065, 46.674, -113.984, 46.736]),
    products: Object.freeze(['rgb', 'ndvi', 'ndre', 'chm']),
    notes: 'Peak snowmelt moisture on lower floodplain and upland benches; upper Baldy green-up beginning.',
  }),
  Object.freeze({
    id: 'mpg-2024-08-summer',
    title: 'MPG Ranch Late Summer Senescence (Aug 2024)',
    season: 'late-summer',
    acquiredAt: '2024-08-21T16:40:00Z',
    platform: 'DJI Mavic 3 Multispectral',
    crs: 'EPSG:32612',
    verticalDatum: 'NAVD88',
    gsdCm: 1.3,
    gcpVerified: true,
    gcpCount: 12,
    bbox: Object.freeze([-114.065, 46.674, -113.984, 46.736]),
    products: Object.freeze(['rgb', 'ndvi', 'ndre', 'chm']),
    notes: 'Late-summer dry-down on south-facing bunchgrass slopes; riparian cottonwoods and north conifer draws retain chlorophyll.',
  }),
  Object.freeze({
    id: 'mpg-2023-06-spring',
    title: 'MPG Ranch Early Summer Green-Up (Jun 2023)',
    season: 'early-summer',
    acquiredAt: '2023-06-14T17:05:00Z',
    platform: 'DJI Mavic 3 Multispectral',
    crs: 'EPSG:32612',
    verticalDatum: 'NAVD88',
    gsdCm: 1.3,
    gcpVerified: true,
    gcpCount: 12,
    bbox: Object.freeze([-114.065, 46.674, -113.984, 46.736]),
    products: Object.freeze(['rgb', 'ndvi', 'ndre', 'chm']),
    notes: 'Peak early-summer productivity across Bitterroot floodplain, South Draw restoration, and mid-elevation fescue benches.',
  }),
]);

export const VALID_PRODUCTS = Object.freeze(['rgb', 'ndvi', 'ndre', 'chm']);

const FLIGHT_BY_ID = new Map(ODM_FLIGHTS.map((f) => [f.id, f]));

const SEASON_PARAMS = Object.freeze({
  'mpg-2025-05-snowmelt': { ndviShift: 0.05, ndreShift: 0.04, southDryness: 0.14, upperLag: 0.12, chmScale: 1.0 },
  'mpg-2024-08-summer': { ndviShift: -0.11, ndreShift: -0.1, southDryness: 0.34, upperLag: 0.03, chmScale: 1.01 },
  'mpg-2023-06-spring': { ndviShift: 0.09, ndreShift: 0.07, southDryness: 0.18, upperLag: 0.05, chmScale: 0.98 },
});

const PRODUCT_UNITS = Object.freeze({
  ndvi: 'index',
  ndre: 'index',
  chm: 'm',
  rgb: 'srgb',
});

// Precomputed CRC32 table for fast, zero-dependency PNG chunk encoding
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const TILE_CACHE = new Map();
const MAX_TILE_CACHE = 96;

export function getFlightById(itemId) {
  return FLIGHT_BY_ID.get(itemId) || null;
}

function clamp(v, min, max) {
  return v < min ? min : v > max ? max : v;
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

/**
 * Deterministic multi-octave trigonometric micro-texture (zero allocations).
 */
function terrainNoise(u, v) {
  const n1 = Math.sin(u * 14.3 + v * 9.7) * Math.cos(u * 6.1 - v * 11.4);
  const n2 = Math.sin(u * 31.7 - v * 23.1 + 1.4) * 0.5;
  const n3 = Math.cos(u * 67.2 + v * 53.9 - 0.8) * 0.25;
  return (n1 + n2 + n3) / 1.75;
}

/**
 * Core physical surface model for MPG Ranch.
 * West (~ -114.062) = Bitterroot River (~975 m) & lush riparian cottonwoods.
 * Center = terraced bunchgrass benches, South Draw (drier south-facing) & North Draw (cooler conifer draw).
 * East (~ -113.984) = Mount Baldy (~1,860 m) timberline & subalpine ridge.
 */
function computeSurfaceMetrics(flightId, lon, lat, out) {
  const params = SEASON_PARAMS[flightId] || SEASON_PARAMS['mpg-2025-05-snowmelt'];

  // Normalized coordinates across MPG Ranch footprint [0..1]
  const easting = clamp((lon - (-114.065)) / (-113.984 - (-114.065)), 0, 1);
  const northing = clamp((lat - 46.674) / (46.736 - 46.674), 0, 1);

  // Bitterroot River meandering channel near western edge
  const riverCenterEasting = 0.085 + 0.025 * Math.sin(northing * Math.PI * 3.1 + 0.4);
  const distRiver = Math.abs(easting - riverCenterEasting);
  const isWater = distRiver < 0.018;
  const riparianWeight = Math.exp(-Math.pow((distRiver - 0.018) / 0.095, 2));

  // Major east-west draws carved into Mount Baldy's west flank:
  // South Draw (~northing 0.28) and North Draw (~northing 0.72)
  const southDrawAxis = 0.28 + 0.06 * Math.sin(easting * 4.5);
  const northDrawAxis = 0.72 - 0.05 * Math.cos(easting * 4.1);
  const southDrawDepth = Math.exp(-Math.pow((northing - southDrawAxis) / 0.11, 2)) * clamp((easting - 0.15) / 0.65, 0, 1);
  const northDrawDepth = Math.exp(-Math.pow((northing - northDrawAxis) / 0.13, 2)) * clamp((easting - 0.18) / 0.65, 0, 1);

  // Aspect proxy: north-facing slopes of draws retain snow/moisture & support Douglas-fir/ponderosa pine
  const northFacingConifer =
    clamp((northing < northDrawAxis ? northDrawDepth * 1.15 : northDrawDepth * 0.65), 0, 1) +
    clamp((northing < southDrawAxis ? southDrawDepth * 0.55 : 0), 0, 1) * 0.65;
  const southFacingExposure =
    clamp((northing > southDrawAxis && northing < 0.54 ? (1 - easting * 0.2) * (0.55 + southDrawDepth * 0.6) : 0.25), 0, 1);

  const fine = terrainNoise(easting, northing);
  const micro = Math.sin(easting * 115.0 + northing * 89.0) * 0.5 + Math.cos(easting * 73.0 - northing * 131.0) * 0.5;

  // Elevation model: 975 m at Bitterroot River climbing nonlinearly to ~1,860 m near Mount Baldy summit
  const baldyPeak = Math.exp(-Math.pow((easting - 0.94) / 0.36, 2) - Math.pow((northing - 0.58) / 0.42, 2));
  const baseElev = 975 + Math.pow(easting, 1.32) * 760 + baldyPeak * 155 - southDrawDepth * 55 - northDrawDepth * 65 + fine * 18;
  const elevationM = clamp(baseElev, 972, 1875);

  const elevFactor = clamp((elevationM - 975) / 885, 0, 1);
  const coniferCanopy = clamp(
    northFacingConifer * 0.85 +
      clamp((elevFactor - 0.42) * 0.75, 0, 0.55) * (1 - southFacingExposure * 0.45) +
      fine * 0.14,
    0,
    1
  );

  // NDVI
  let ndvi;
  if (isWater) {
    ndvi = -0.08 + fine * 0.04;
  } else {
    ndvi =
      0.38 +
      riparianWeight * 0.44 +
      coniferCanopy * 0.28 -
      southFacingExposure * params.southDryness -
      Math.max(0, elevFactor - 0.68) * params.upperLag +
      params.ndviShift +
      fine * 0.09 +
      micro * 0.025;
    ndvi = clamp(ndvi, 0.05, 0.92);
  }

  // NDRE (Red Edge chlorophyll / early moisture stress sensitivity)
  let ndre;
  if (isWater) {
    ndre = -0.04 + fine * 0.02;
  } else {
    ndre =
      ndvi * 0.72 -
      0.04 +
      coniferCanopy * 0.1 +
      riparianWeight * 0.08 -
      southFacingExposure * (params.southDryness * 0.52) +
      params.ndreShift +
      fine * 0.045;
    ndre = clamp(ndre, 0.02, 0.78);
  }

  // Canopy Height Model (CHM = DSM - DTM, in meters)
  let chmM;
  if (isWater) {
    chmM = 0.0;
  } else {
    const cottonwoodHeight = riparianWeight * (15.5 + Math.max(0, fine) * 8.5 + Math.max(0, micro) * 3.2);
    const coniferHeight = Math.pow(coniferCanopy, 1.35) * (19.0 + Math.max(0, fine) * 7.0 + Math.max(0, micro) * 2.5);
    const sageBunchgrassHeight = (0.35 + (1 - southFacingExposure) * 0.65 + Math.max(0, fine) * 0.5) * (1 - Math.max(riparianWeight, coniferCanopy) * 0.6);
    chmM = clamp((Math.max(cottonwoodHeight, coniferHeight) + sageBunchgrassHeight) * params.chmScale, 0.1, 28.5);
  }

  // Natural orthomosaic RGB tones
  let r;
  let g;
  let b;
  if (isWater) {
    r = 46 + fine * 10;
    g = 86 + fine * 14;
    b = 116 + fine * 16;
  } else {
    // Base bunchgrass / foothill soil-sage palette modulated by seasonal greenness
    const dryness = clamp(1 - (ndvi - 0.15) / 0.65, 0, 1);
    const grassR = lerp(84, 168, dryness);
    const grassG = lerp(124, 146, dryness);
    const grassB = lerp(64, 96, dryness);

    // Blend lush riparian cottonwoods
    let cr = lerp(grassR, 52, riparianWeight * 0.78);
    let cg = lerp(grassG, 118, riparianWeight * 0.78);
    let cb = lerp(grassB, 56, riparianWeight * 0.78);

    // Blend dark conifer draws (Douglas-fir / Ponderosa)
    cr = lerp(cr, 38, coniferCanopy * 0.72);
    cg = lerp(cg, 66, coniferCanopy * 0.72);
    cb = lerp(cb, 46, coniferCanopy * 0.72);

    // Subtle rocky Baldy alpine ridge tint above 1,680 m
    const scree = clamp((elevationM - 1680) / 190, 0, 1) * (1 - coniferCanopy * 0.7);
    cr = lerp(cr, 162, scree * 0.55);
    cg = lerp(cg, 156, scree * 0.55);
    cb = lerp(cb, 146, scree * 0.55);

    // Hillshade relief cue from draws & micro-texture
    const shade = 1 + fine * 0.11 + micro * 0.04;
    r = clamp(Math.round(cr * shade), 12, 242);
    g = clamp(Math.round(cg * shade), 16, 242);
    b = clamp(Math.round(cb * shade), 14, 242);
  }

  out.ndvi = ndvi;
  out.ndre = ndre;
  out.chmM = chmM;
  out.elevationM = elevationM;
  out.r = r | 0;
  out.g = g | 0;
  out.b = b | 0;
  return out;
}

/**
 * Evaluate a deterministic, geographically coherent physical pixel over MPG Ranch.
 */
export function evaluateRanchPixel(itemId, product, lon, lat) {
  const flight = getFlightById(itemId) || ODM_FLIGHTS[0];
  const resolvedProduct = VALID_PRODUCTS.includes(product) ? product : 'ndvi';
  const [west, south, east, north] = flight.bbox;
  const inBounds = lon >= west && lon <= east && lat >= south && lat <= north;

  const metrics = { ndvi: 0, ndre: 0, chmM: 0, elevationM: 0, r: 0, g: 0, b: 0 };
  computeSurfaceMetrics(flight.id, lon, lat, metrics);

  const ndvi = Number(metrics.ndvi.toFixed(3));
  const ndre = Number(metrics.ndre.toFixed(3));
  const chmM = Number(metrics.chmM.toFixed(2));
  const elevationM = Math.round(metrics.elevationM);
  const rgb = [metrics.r, metrics.g, metrics.b];

  let value;
  if (resolvedProduct === 'ndvi') value = ndvi;
  else if (resolvedProduct === 'ndre') value = ndre;
  else if (resolvedProduct === 'chm') value = chmM;
  else value = rgb;

  return {
    itemId: flight.id,
    product: resolvedProduct,
    lon: Number(lon.toFixed(6)),
    lat: Number(lat.toFixed(6)),
    inBounds,
    value,
    units: PRODUCT_UNITS[resolvedProduct],
    ndvi,
    ndre,
    chmM,
    elevationM,
    rgb,
  };
}

/**
 * Piecewise-linear RGB ramp interpolation.
 */
function sampleRamp(stops, t, outRgba, offset) {
  const clamped = clamp(t, 0, 1);
  for (let i = 0; i < stops.length - 1; i++) {
    const s0 = stops[i];
    const s1 = stops[i + 1];
    if (clamped >= s0[0] && clamped <= s1[0]) {
      const f = s1[0] === s0[0] ? 0 : (clamped - s0[0]) / (s1[0] - s0[0]);
      outRgba[offset] = Math.round(s0[1] + (s1[1] - s0[1]) * f);
      outRgba[offset + 1] = Math.round(s0[2] + (s1[2] - s0[2]) * f);
      outRgba[offset + 2] = Math.round(s0[3] + (s1[3] - s0[3]) * f);
      outRgba[offset + 3] = 255;
      return;
    }
  }
  const last = stops[stops.length - 1];
  outRgba[offset] = last[1];
  outRgba[offset + 1] = last[2];
  outRgba[offset + 2] = last[3];
  outRgba[offset + 3] = 255;
}

// Scientific colormaps: [stop, R, G, B]
const NDVI_RAMP = [
  [0.0, 56, 98, 134],    // Water / bare low
  [0.15, 140, 90, 50],   // Earthy brown
  [0.35, 201, 155, 75],  // Ochre dry bunchgrass
  [0.58, 178, 206, 74],  // Yellow-green sage/forbs
  [0.80, 44, 152, 68],   // Vibrant emerald
  [1.0, 11, 94, 42],     // Deep dense canopy
];

const NDRE_RAMP = [
  [0.0, 128, 36, 24],    // Deep rust stress
  [0.25, 204, 92, 24],   // Deep amber
  [0.48, 242, 168, 48],  // Warm gold transition
  [0.70, 154, 212, 88],  // Lime active chlorophyll
  [0.88, 34, 126, 56],   // Forest green
  [1.0, 10, 68, 32],     // Deep chlorophyll
];

const CHM_RAMP = [
  [0.0, 30, 41, 59],     // Dark slate bare earth
  [0.12, 51, 65, 85],    // Low bunchgrass
  [0.30, 15, 118, 110],  // Teal sagebrush / shrub
  [0.58, 20, 184, 166],  // Mid conifer / riparian
  [0.82, 34, 211, 238],  // Bright cyan tall canopy
  [1.0, 250, 204, 21],   // Gold tallest cottonwood/conifer crowns
];

function tileToLon(x, z) {
  return (x / Math.pow(2, z)) * 360 - 180;
}

function tileToLat(y, z) {
  const n = Math.PI - (2 * Math.PI * y) / Math.pow(2, z);
  return (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.allocUnsafe(4);
  lenBuf.writeUInt32BE(data.length, 0);

  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.allocUnsafe(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);

  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodeRgbaPng(width, height, rgba) {
  // Build raw scanlines with filter byte 0 (None) before each row
  const stride = width * 4;
  const raw = Buffer.allocUnsafe((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0;
    rgba.copy(raw, rowStart + 1, y * stride, (y + 1) * stride);
  }

  const ihdr = Buffer.allocUnsafe(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type: RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const idat = deflateSync(raw, { level: 4 });
  return Buffer.concat([
    PNG_SIGNATURE,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', idat),
    makePngChunk('IEND', Buffer.alloc(0)),
  ]);
}

/**
 * Renders a crisp 256x256 RGBA PNG buffer for an XYZ tile, or returns null
 * (caller returns HTTP 204) if the tile does not intersect the flight bbox.
 */
export function renderTilePng(itemId, product, z, x, y) {
  const flight = getFlightById(itemId);
  if (!flight || !VALID_PRODUCTS.includes(product)) {
    return null;
  }

  const tileWest = tileToLon(x, z);
  const tileEast = tileToLon(x + 1, z);
  const tileNorth = tileToLat(y, z);
  const tileSouth = tileToLat(y + 1, z);

  const [fWest, fSouth, fEast, fNorth] = flight.bbox;

  // Non-intersecting tile -> HTTP 204
  if (tileEast <= fWest || tileWest >= fEast || tileNorth <= fSouth || tileSouth >= fNorth) {
    return null;
  }

  const cacheKey = `${flight.id}:${product}:${z}:${x}:${y}`;
  const cached = TILE_CACHE.get(cacheKey);
  if (cached) return cached;

  const size = 256;
  const rgba = Buffer.alloc(size * size * 4);
  const metrics = { ndvi: 0, ndre: 0, chmM: 0, elevationM: 0, r: 0, g: 0, b: 0 };

  // Precompute longitudes and latitudes per column/row in Mercator space
  const lons = new Float64Array(size);
  const lats = new Float64Array(size);
  for (let px = 0; px < size; px++) {
    lons[px] = tileToLon(x + (px + 0.5) / size, z);
  }
  for (let py = 0; py < size; py++) {
    lats[py] = tileToLat(y + (py + 0.5) / size, z);
  }

  for (let py = 0; py < size; py++) {
    const lat = lats[py];
    if (lat < fSouth || lat > fNorth) continue;

    const rowOffset = py * size * 4;
    for (let px = 0; px < size; px++) {
      const lon = lons[px];
      if (lon < fWest || lon > fEast) continue;

      computeSurfaceMetrics(flight.id, lon, lat, metrics);
      const offset = rowOffset + px * 4;

      if (product === 'rgb') {
        rgba[offset] = metrics.r;
        rgba[offset + 1] = metrics.g;
        rgba[offset + 2] = metrics.b;
        rgba[offset + 3] = 255;
      } else if (product === 'ndvi') {
        sampleRamp(NDVI_RAMP, (metrics.ndvi + 0.1) / 1.0, rgba, offset);
      } else if (product === 'ndre') {
        sampleRamp(NDRE_RAMP, (metrics.ndre + 0.04) / 0.78, rgba, offset);
      } else if (product === 'chm') {
        sampleRamp(CHM_RAMP, metrics.chmM / 24.0, rgba, offset);
      }
    }
  }

  const png = encodeRgbaPng(size, size, rgba);
  if (TILE_CACHE.size >= MAX_TILE_CACHE) {
    const oldestKey = TILE_CACHE.keys().next().value;
    TILE_CACHE.delete(oldestKey);
  }
  TILE_CACHE.set(cacheKey, png);
  return png;
}

function isPrivateOrBlockedHost(hostname) {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (
    host === 'localhost' ||
    host === 'metadata.google.internal' ||
    host === 'metadata' ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    return true;
  }
  // IPv6 loopback / link-local / unique-local
  if (host === '::1' || host === '::' || host.startsWith('fe80:') || host.startsWith('fc') || host.startsWith('fd')) {
    return true;
  }
  // IPv4 literals
  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4Match) {
    const [a, b] = [Number(ipv4Match[1]), Number(ipv4Match[2])];
    if (a === 127 || a === 10 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }
  return false;
}

/**
 * Strict SSRF allowlist validator for upstream COG URLs when MPG_TITILER_URL is configured.
 * Fails closed whenever allowedPrefixes is empty or the URL violates origin/path/host rules.
 */
export function isAllowedCogUrl(url, allowedPrefixes) {
  if (typeof url !== 'string' || !url.trim()) return false;

  const prefixes = Array.isArray(allowedPrefixes)
    ? allowedPrefixes
    : typeof allowedPrefixes === 'string'
      ? allowedPrefixes.split(',').map((s) => s.trim()).filter(Boolean)
      : [];

  if (prefixes.length === 0) return false;

  let parsed;
  try {
    parsed = new URL(url.trim());
  } catch {
    return false;
  }

  if (parsed.protocol !== 'https:') return false;
  if (parsed.username || parsed.password) return false;
  if (isPrivateOrBlockedHost(parsed.hostname)) return false;

  // Reject encoded path traversal attempts
  const decodedPath = decodeURIComponent(parsed.pathname);
  if (decodedPath.includes('..') || parsed.pathname.includes('\\')) return false;

  for (const rawPrefix of prefixes) {
    let prefixUrl;
    try {
      prefixUrl = new URL(rawPrefix);
    } catch {
      continue;
    }
    if (prefixUrl.protocol !== 'https:') continue;
    if (isPrivateOrBlockedHost(prefixUrl.hostname)) continue;
    if (parsed.origin !== prefixUrl.origin) continue;
    if (parsed.pathname.startsWith(prefixUrl.pathname) && parsed.href.startsWith(prefixUrl.href)) {
      return true;
    }
  }
  return false;
}

export function getStacItems(env = process.env) {
  const mode = env.MPG_TITILER_URL ? 'live-titiler' : 'local-synthetic';
  return {
    type: 'FeatureCollection',
    mode,
    items: ODM_FLIGHTS,
    features: ODM_FLIGHTS.map((flight) => {
      const [w, s, e, n] = flight.bbox;
      return {
        type: 'Feature',
        id: flight.id,
        bbox: flight.bbox,
        geometry: {
          type: 'Polygon',
          coordinates: [[[w, s], [e, s], [e, n], [w, n], [w, s]]],
        },
        properties: {
          title: flight.title,
          datetime: flight.acquiredAt,
          season: flight.season,
          platform: flight.platform,
          crs: flight.crs,
          verticalDatum: flight.verticalDatum,
          gsdCm: flight.gsdCm,
          gcpVerified: flight.gcpVerified,
          gcpCount: flight.gcpCount,
          products: flight.products,
          notes: flight.notes,
        },
      };
    }),
  };
}

export function getTitilerStatus(env = process.env) {
  const liveUrl = env.MPG_TITILER_URL || null;
  const allowedPrefixes = (env.MPG_COG_ALLOWED_PREFIXES || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  return {
    ok: true,
    service: 'mpg-titiler-proxy',
    mode: liveUrl ? 'live-titiler' : 'local-synthetic',
    liveTitilerConfigured: Boolean(liveUrl),
    allowedPrefixCount: allowedPrefixes.length,
    rawClientCogParamsForbidden: true,
    flights: ODM_FLIGHTS.map((f) => ({
      id: f.id,
      title: f.title,
      acquiredAt: f.acquiredAt,
      crs: f.crs,
      verticalDatum: f.verticalDatum,
      gsdCm: f.gsdCm,
      gcpVerified: f.gcpVerified,
      products: f.products,
    })),
  };
}

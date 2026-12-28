import { getRanchSnapshot, getRanchStatus } from './ranchData.js';
import {
  evaluateRanchPixel,
  getFlightById,
  getStacItems,
  getTitilerStatus,
  isAllowedCogUrl,
  renderTilePng,
  VALID_PRODUCTS,
} from './titilerProxy.js';
import { runAoiQuery } from './aoiQuery.js';

const MAX_JSON_BODY_BYTES = 64 * 1024; // 64 KB cap for POST /api/ranch/query
const FORBIDDEN_COG_PARAMS = new Set(['url', 'cog', 'src']);

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  const body = Buffer.from(JSON.stringify(payload));
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Length', body.length);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'no-store');
  for (const [k, v] of Object.entries(extraHeaders)) {
    res.setHeader(k, v);
  }
  res.end(body);
}

function sendEmpty(res, statusCode, extraHeaders = {}) {
  res.statusCode = statusCode;
  res.setHeader('X-Content-Type-Options', 'nosniff');
  for (const [k, v] of Object.entries(extraHeaders)) {
    res.setHeader(k, v);
  }
  res.end();
}

function hasForbiddenCogQueryParam(searchParams) {
  for (const key of searchParams.keys()) {
    if (FORBIDDEN_COG_PARAMS.has(key.toLowerCase())) {
      return key;
    }
  }
  return null;
}

function readJsonBody(req, maxBytes = MAX_JSON_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    if (req.body !== undefined && typeof req.body === 'object' && req.body !== null) {
      resolve(req.body);
      return;
    }

    const chunks = [];
    let totalBytes = 0;
    let settled = false;

    const fail = (statusCode, message) => {
      if (settled) return;
      settled = true;
      const err = new Error(message);
      err.statusCode = statusCode;
      reject(err);
    };

    req.on('data', (chunk) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      totalBytes += buf.length;
      if (totalBytes > maxBytes) {
        fail(413, `Request payload exceeds ${maxBytes} byte limit.`);
        return;
      }
      chunks.push(buf);
    });

    req.on('end', () => {
      if (settled) return;
      settled = true;
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(raw);
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
          const err = new Error('JSON body must be an object.');
          err.statusCode = 400;
          reject(err);
          return;
        }
        resolve(parsed);
      } catch {
        const err = new Error('Malformed JSON request body.');
        err.statusCode = 400;
        reject(err);
      }
    });

    req.on('error', (err) => {
      fail(400, err.message || 'Error reading request body.');
    });
  });
}

function parseOptionalInt(val) {
  if (val === null || val === undefined || val === '') return undefined;
  const n = Number(val);
  if (!Number.isInteger(n)) return NaN;
  return n;
}

async function tryProxyLiveTitilerTile({ env, flight, product, z, x, y }) {
  const titilerBase = env?.MPG_TITILER_URL;
  const prefixes = env?.MPG_COG_ALLOWED_PREFIXES;
  if (!titilerBase || !prefixes) return null;

  const firstPrefix = prefixes
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)[0];
  if (!firstPrefix) return null;

  const candidateCogUrl = `${firstPrefix.replace(/\/$/, '')}/${flight.id}/${product}.tif`;
  if (!isAllowedCogUrl(candidateCogUrl, prefixes)) {
    return null;
  }

  const target = new URL(
    `/cog/tiles/WebMercatorQuad/${z}/${x}/${y}.png`,
    titilerBase.endsWith('/') ? titilerBase : `${titilerBase}/`
  );
  target.searchParams.set('url', candidateCogUrl);

  const headers = {};
  if (env.MPG_TITILER_TOKEN) {
    headers.Authorization = `Bearer ${env.MPG_TITILER_TOKEN}`;
  }

  try {
    const upstream = await fetch(target, { headers });
    if (upstream.status === 204 || upstream.status === 404) {
      return { status: 204, buffer: null };
    }
    if (!upstream.ok) return null;
    const arrayBuf = await upstream.arrayBuffer();
    return { status: 200, buffer: Buffer.from(arrayBuf) };
  } catch {
    return null;
  }
}

/**
 * Core HTTP request handler for all `/api/*` endpoints.
 * Returns `true` if the request matched `/api/*` and was handled, `false` otherwise.
 */
export async function handleApiRequest(req, res, options = {}) {
  const rawUrl = req.url || '/';
  if (!rawUrl.startsWith('/api/')) {
    return false;
  }

  const env = options.env || process.env;
  const method = (req.method || 'GET').toUpperCase();

  let parsedUrl;
  try {
    parsedUrl = new URL(rawUrl, 'http://127.0.0.1');
  } catch {
    sendJson(res, 400, { error: 'Invalid request URL.' });
    return true;
  }

  const { pathname, searchParams } = parsedUrl;

  try {
    // 1. GET /api/ranch/status
    if (pathname === '/api/ranch/status') {
      if (method !== 'GET') {
        sendJson(res, 405, { error: 'Method not allowed; use GET.' });
        return true;
      }
      sendJson(res, 200, getRanchStatus(env));
      return true;
    }

    // 2. GET /api/ranch/snapshot?yearStart=...&yearEnd=...
    if (pathname === '/api/ranch/snapshot') {
      if (method !== 'GET') {
        sendJson(res, 405, { error: 'Method not allowed; use GET.' });
        return true;
      }
      const yearStart = parseOptionalInt(searchParams.get('yearStart'));
      const yearEnd = parseOptionalInt(searchParams.get('yearEnd'));
      if (Number.isNaN(yearStart) || Number.isNaN(yearEnd)) {
        sendJson(res, 400, { error: 'yearStart and yearEnd must be integer years (2019-2026).' });
        return true;
      }
      const snapshot = await getRanchSnapshot({ yearStart, yearEnd, env });
      sendJson(res, 200, snapshot);
      return true;
    }

    // 3. POST /api/ranch/query
    if (pathname === '/api/ranch/query') {
      if (method !== 'POST') {
        sendJson(res, 405, { error: 'Method not allowed; use POST.' });
        return true;
      }
      const body = await readJsonBody(req, MAX_JSON_BODY_BYTES);
      const yearStart = body.yearStart !== undefined ? Number(body.yearStart) : 2019;
      const yearEnd = body.yearEnd !== undefined ? Number(body.yearEnd) : 2026;
      const flightId = typeof body.flightId === 'string' && body.flightId ? body.flightId : 'mpg-2025-05-snowmelt';

      const snapshot = await getRanchSnapshot({ yearStart, yearEnd, env });
      const result = runAoiQuery(snapshot, {
        bbox: body.bbox,
        yearStart,
        yearEnd,
        flightId,
      });
      sendJson(res, 200, result);
      return true;
    }

    // SSRF guard on ALL /api/titiler/* routes: forbid raw client url/cog/src query params
    if (pathname.startsWith('/api/titiler/')) {
      const forbiddenParam = hasForbiddenCogQueryParam(searchParams);
      if (forbiddenParam) {
        sendJson(res, 400, {
          error: `Raw client COG parameter "${forbiddenParam}" is forbidden for SSRF protection. Use a registered flight itemId instead.`,
        });
        return true;
      }
    }

    // 4. GET /api/titiler/status
    if (pathname === '/api/titiler/status') {
      if (method !== 'GET') {
        sendJson(res, 405, { error: 'Method not allowed; use GET.' });
        return true;
      }
      sendJson(res, 200, getTitilerStatus(env));
      return true;
    }

    // 5. GET /api/titiler/stac/items
    if (pathname === '/api/titiler/stac/items') {
      if (method !== 'GET') {
        sendJson(res, 405, { error: 'Method not allowed; use GET.' });
        return true;
      }
      sendJson(res, 200, getStacItems(env));
      return true;
    }

    // 6. GET /api/titiler/tiles/:itemId/:product/:z/:x/:y.png
    const tileMatch = /^\/api\/titiler\/tiles\/([^/]+)\/([^/]+)\/(\d+)\/(\d+)\/(\d+)\.png$/.exec(pathname);
    if (tileMatch) {
      if (method !== 'GET') {
        sendJson(res, 405, { error: 'Method not allowed; use GET.' });
        return true;
      }
      const [, rawItemId, rawProduct, zStr, xStr, yStr] = tileMatch;
      const itemId = decodeURIComponent(rawItemId);
      const product = decodeURIComponent(rawProduct).toLowerCase();
      const z = Number(zStr);
      const x = Number(xStr);
      const y = Number(yStr);

      const flight = getFlightById(itemId);
      if (!flight) {
        sendJson(res, 404, { error: `Unknown ODM flight itemId: "${itemId}".` });
        return true;
      }
      if (!VALID_PRODUCTS.includes(product)) {
        sendJson(res, 400, {
          error: `Unsupported product "${product}". Expected one of: ${VALID_PRODUCTS.join(', ')}.`,
        });
        return true;
      }
      const maxIndex = Math.pow(2, z);
      if (!Number.isInteger(z) || z < 0 || z > 22 || x < 0 || y < 0 || x >= maxIndex || y >= maxIndex) {
        sendJson(res, 400, { error: 'Invalid XYZ tile coordinates.' });
        return true;
      }

      // Optional live TiTiler proxy if configured & allowlisted
      if (env?.MPG_TITILER_URL) {
        const liveTile = await tryProxyLiveTitilerTile({ env, flight, product, z, x, y });
        if (liveTile) {
          if (liveTile.status === 204 || !liveTile.buffer) {
            sendEmpty(res, 204, { 'Cache-Control': 'private, max-age=300' });
            return true;
          }
          res.statusCode = 200;
          res.setHeader('Content-Type', 'image/png');
          res.setHeader('Content-Length', liveTile.buffer.length);
          res.setHeader('Cache-Control', 'private, max-age=300');
          res.setHeader('X-Content-Type-Options', 'nosniff');
          res.end(liveTile.buffer);
          return true;
        }
      }

      const png = renderTilePng(flight.id, product, z, x, y);
      if (!png) {
        sendEmpty(res, 204, { 'Cache-Control': 'private, max-age=300' });
        return true;
      }

      res.statusCode = 200;
      res.setHeader('Content-Type', 'image/png');
      res.setHeader('Content-Length', png.length);
      res.setHeader('Cache-Control', 'private, max-age=300');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.end(png);
      return true;
    }

    // 7. GET /api/titiler/point/:itemId/:product?lon=...&lat=...
    const pointMatch = /^\/api\/titiler\/point\/([^/]+)\/([^/]+)$/.exec(pathname);
    if (pointMatch) {
      if (method !== 'GET') {
        sendJson(res, 405, { error: 'Method not allowed; use GET.' });
        return true;
      }
      const itemId = decodeURIComponent(pointMatch[1]);
      const product = decodeURIComponent(pointMatch[2]).toLowerCase();

      const flight = getFlightById(itemId);
      if (!flight) {
        sendJson(res, 404, { error: `Unknown ODM flight itemId: "${itemId}".` });
        return true;
      }
      if (!VALID_PRODUCTS.includes(product)) {
        sendJson(res, 400, {
          error: `Unsupported product "${product}". Expected one of: ${VALID_PRODUCTS.join(', ')}.`,
        });
        return true;
      }

      const lon = Number(searchParams.get('lon'));
      const lat = Number(searchParams.get('lat'));
      if (
        searchParams.get('lon') === null ||
        searchParams.get('lat') === null ||
        !Number.isFinite(lon) ||
        !Number.isFinite(lat) ||
        lon < -180 ||
        lon > 180 ||
        lat < -90 ||
        lat > 90
      ) {
        sendJson(res, 400, { error: 'Valid numeric lon and lat query parameters are required.' });
        return true;
      }

      const sample = evaluateRanchPixel(flight.id, product, lon, lat);
      sendJson(res, 200, sample);
      return true;
    }

    sendJson(res, 404, { error: `Unknown API endpoint: ${pathname}` });
    return true;
  } catch (err) {
    const status = err?.statusCode && Number.isInteger(err.statusCode) ? err.statusCode : 500;
    sendJson(res, status, { error: err?.message || 'Internal server error.' });
    return true;
  }
}

/**
 * Vite plugin wiring the private MPG Ranch & TiTiler API proxy into both
 * `vite dev` (configureServer) and `vite preview` (configurePreviewServer).
 */
export function createMpgApiPlugin(options = {}) {
  const attachMiddleware = (server) => {
    server.middlewares.use((req, res, next) => {
      if (!req.url || !req.url.startsWith('/api/')) {
        next();
        return;
      }
      handleApiRequest(req, res, options).catch((err) => {
        if (!res.writableEnded) {
          sendJson(res, 500, { error: err?.message || 'Unhandled API error.' });
        }
      });
    });
  };

  return {
    name: 'mpg-ranch-api',
    configureServer: attachMiddleware,
    configurePreviewServer: attachMiddleware,
  };
}

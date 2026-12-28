import { evaluateRanchPixel, getFlightById, ODM_FLIGHTS } from './titilerProxy.js';
import { normalizeYearRange } from './ranchData.js';

function createValidationError(message) {
  const err = new Error(message);
  err.statusCode = 400;
  return err;
}

export function validateBbox(bbox) {
  if (!Array.isArray(bbox) || bbox.length !== 4) {
    throw createValidationError('bbox must be a 4-element array: [west, south, east, north].');
  }
  const nums = bbox.map(Number);
  if (nums.some((n) => !Number.isFinite(n))) {
    throw createValidationError('bbox coordinates must all be finite numbers.');
  }
  const [west, south, east, north] = nums;
  if (west < -180 || east > 180 || south < -90 || north > 90) {
    throw createValidationError('bbox coordinates are out of valid WGS84 longitude/latitude bounds.');
  }
  if (west >= east || south >= north) {
    throw createValidationError('bbox must satisfy west < east and south < north.');
  }
  return [west, south, east, north];
}

function pointInBbox(lon, lat, bbox) {
  const [west, south, east, north] = bbox;
  return lon >= west && lon <= east && lat >= south && lat <= north;
}

function pointInRing(lon, lat, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0];
    const yi = ring[i][1];
    const xj = ring[j][0];
    const yj = ring[j][1];
    const intersect = yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi + 1e-15) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function segmentsIntersect(a, b, c, d) {
  const orient = (p, q, r) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const onSegment = (p, q, r) =>
    q[0] <= Math.max(p[0], r[0]) &&
    q[0] >= Math.min(p[0], r[0]) &&
    q[1] <= Math.max(p[1], r[1]) &&
    q[1] >= Math.min(p[1], r[1]);

  const o1 = orient(a, b, c);
  const o2 = orient(a, b, d);
  const o3 = orient(c, d, a);
  const o4 = orient(c, d, b);

  if (o1 * o2 < 0 && o3 * o4 < 0) return true;
  if (o1 === 0 && onSegment(a, c, b)) return true;
  if (o2 === 0 && onSegment(a, d, b)) return true;
  if (o3 === 0 && onSegment(c, a, d)) return true;
  if (o4 === 0 && onSegment(c, b, d)) return true;
  return false;
}

function ringIntersectsBbox(ring, bbox) {
  if (!Array.isArray(ring) || ring.length < 3) return false;
  const [west, south, east, north] = bbox;

  // 1. Any polygon vertex inside bbox
  for (const [lon, lat] of ring) {
    if (pointInBbox(lon, lat, bbox)) return true;
  }

  // 2. Any bbox corner inside polygon ring
  const bboxCorners = [
    [west, south],
    [east, south],
    [east, north],
    [west, north],
  ];
  for (const [lon, lat] of bboxCorners) {
    if (pointInRing(lon, lat, ring)) return true;
  }

  // 3. Any polygon edge crosses any bbox edge
  const bboxEdges = [
    [bboxCorners[0], bboxCorners[1]],
    [bboxCorners[1], bboxCorners[2]],
    [bboxCorners[2], bboxCorners[3]],
    [bboxCorners[3], bboxCorners[0]],
  ];
  for (let i = 0; i < ring.length - 1; i++) {
    const p1 = ring[i];
    const p2 = ring[i + 1];
    for (const [b1, b2] of bboxEdges) {
      if (segmentsIntersect(p1, p2, b1, b2)) return true;
    }
  }
  return false;
}

function computeAreaHectares([west, south, east, north]) {
  const midLatRad = (((south + north) / 2) * Math.PI) / 180;
  const heightM = (north - south) * 111132.92;
  const widthM = (east - west) * 111319.49 * Math.cos(midLatRad);
  return Number(((widthM * heightM) / 10000).toFixed(2));
}

function meanOrNull(values, decimals = 1) {
  if (!values.length) return null;
  const avg = values.reduce((acc, v) => acc + v, 0) / values.length;
  return Number(avg.toFixed(decimals));
}

function computeFilteredCameraDetections(cam, yearStart, yearEnd) {
  let filtered = 0;
  for (const [yrStr, count] of Object.entries(cam.detectionsByYear || {})) {
    const yr = Number(yrStr);
    if (yr >= yearStart && yr <= yearEnd) {
      filtered += count;
    }
  }
  const total = cam.totalDetections || 0;
  const species = { elk: 0, deer: 0, bear: 0, predator: 0 };
  if (filtered > 0 && total > 0 && cam.speciesBreakdown) {
    const ratio = filtered / total;
    const keys = Object.keys(species);
    let allocated = 0;
    const remainders = [];
    for (const k of keys) {
      const exact = (cam.speciesBreakdown[k] || 0) * ratio;
      const floored = Math.floor(exact);
      species[k] = floored;
      allocated += floored;
      remainders.push({ k, frac: exact - floored });
    }
    let leftover = filtered - allocated;
    remainders.sort((a, b) => b.frac - a.frac);
    for (let i = 0; i < leftover && i < remainders.length; i++) {
      species[remainders[i].k] += 1;
    }
  }
  return { filteredDetections: filtered, filteredSpeciesBreakdown: species };
}

function buildProbeCoverageNote(totalStations, probeCount, weatherOnlyCount) {
  if (totalStations === 0) {
    return 'No Zentra ZL6 stations fall inside this AOI; soil moisture must be estimated from terrain aspect, slope, precipitation, and Mavic 3M NDRE.';
  }
  if (probeCount === 0) {
    return `0 of ${totalStations} Zentra ZL6 stations in this AOI have physical buried soil moisture probes (${weatherOnlyCount} weather-only); soil moisture is estimated from slope, aspect, precipitation, and NDRE rather than direct probe telemetry.`;
  }
  if (weatherOnlyCount === 0) {
    return `${probeCount} of ${totalStations} Zentra ZL6 stations in this AOI have physical buried TEROS 12 soil moisture probes; meanSoilVwcPct reflects direct probe measurements.`;
  }
  return `Sparse soil probe coverage: ${probeCount} of ${totalStations} Zentra ZL6 stations in this AOI have physical buried soil moisture probes (${weatherOnlyCount} weather-only). meanSoilVwcPct averages probe-verified stations only; weather-only sites use estimated moisture.`;
}

/**
 * Runs a unified cross-dataset spatial query over an AOI bounding box on MPG Ranch.
 */
export function runAoiQuery(
  snapshot,
  { bbox, yearStart = 2019, yearEnd = 2026, flightId = 'mpg-2025-05-snowmelt' } = {}
) {
  const validBbox = validateBbox(bbox);
  const [yStart, yEnd] = normalizeYearRange(yearStart, yearEnd);
  const flight = getFlightById(flightId) || ODM_FLIGHTS[0];

  const areaHectares = computeAreaHectares(validBbox);

  // Filter trail cameras & compute detections within [yStart, yEnd]
  const matchedCameras = (snapshot?.trailCameras || [])
    .filter((cam) => pointInBbox(cam.lon, cam.lat, validBbox))
    .map((cam) => {
      const { filteredDetections, filteredSpeciesBreakdown } = computeFilteredCameraDetections(cam, yStart, yEnd);
      return {
        ...cam,
        filteredDetections,
        filteredSpeciesBreakdown,
      };
    });

  // Filter Zentra ZL6 stations
  const matchedStations = (snapshot?.weatherStations || []).filter((st) =>
    pointInBbox(st.lon, st.lat, validBbox)
  );

  // Filter GridVeg botanical plots (centroid OR ring intersects bbox)
  const matchedPlots = (snapshot?.botanicalPlots || []).filter(
    (plot) => pointInBbox(plot.lon, plot.lat, validBbox) || ringIntersectsBbox(plot.ring, validBbox)
  );

  // Filter Emlid Reach RS2 GCPs
  const matchedGcps = (snapshot?.gcps || []).filter((g) => pointInBbox(g.lon, g.lat, validBbox));

  // Filter H3 Res-9 cells (centroid or boundary intersects bbox)
  const matchedH3 = (snapshot?.h3Cells || []).filter(
    (cell) => pointInBbox(cell.lon, cell.lat, validBbox) || ringIntersectsBbox(cell.boundary, validBbox)
  );

  // Wildlife species aggregation
  const speciesTotals = { elk: 0, deer: 0, bear: 0, predator: 0 };
  let totalTrailDetections = 0;
  for (const cam of matchedCameras) {
    totalTrailDetections += cam.filteredDetections;
    for (const group of Object.keys(speciesTotals)) {
      speciesTotals[group] += cam.filteredSpeciesBreakdown[group] || 0;
    }
  }

  // Vegetation aggregation
  const byTreatment = { restored: 0, control: 0, 'invasive-watch': 0, exclosure: 0 };
  for (const plot of matchedPlots) {
    if (plot.treatment in byTreatment) byTreatment[plot.treatment] += 1;
  }
  const vegetation = {
    meanNativeCoverPct: meanOrNull(matchedPlots.map((p) => p.nativeCoverPct), 1),
    meanInvasiveCoverPct: meanOrNull(matchedPlots.map((p) => p.invasiveCoverPct), 1),
    meanShrubHeightCm: meanOrNull(matchedPlots.map((p) => p.shrubHeightCm), 1),
    byTreatment,
  };

  // Weather & sparse soil probe aggregation
  const probeStations = matchedStations.filter((s) => s.hasSoilProbe && typeof s.soilVwcPct === 'number');
  const weatherOnlyStations = matchedStations.filter((s) => !s.hasSoilProbe);
  const weatherSoil = {
    meanTempC: meanOrNull(matchedStations.map((s) => s.tempC), 1),
    meanRhPct: meanOrNull(matchedStations.map((s) => s.rhPct), 1),
    meanWindMps: meanOrNull(matchedStations.map((s) => s.windMps), 1),
    meanPrecipMm24h: meanOrNull(matchedStations.map((s) => s.precipMm24h), 1),
    meanSoilVwcPct: meanOrNull(probeStations.map((s) => s.soilVwcPct), 1),
    meanSoilTempC: meanOrNull(probeStations.map((s) => s.soilTempC), 1),
    probeStationCount: probeStations.length,
    weatherOnlyStationCount: weatherOnlyStations.length,
    probeCoverageNote: buildProbeCoverageNote(
      matchedStations.length,
      probeStations.length,
      weatherOnlyStations.length
    ),
  };

  // Spectral & Canopy Height sampling on a 5x5 grid inside bbox
  const [west, south, east, north] = validBbox;
  const gridN = 5;
  const ndviVals = [];
  const ndreVals = [];
  const chmVals = [];
  const elevVals = [];

  for (let iy = 0; iy < gridN; iy++) {
    const lat = south + ((iy + 0.5) / gridN) * (north - south);
    for (let ix = 0; ix < gridN; ix++) {
      const lon = west + ((ix + 0.5) / gridN) * (east - west);
      const px = evaluateRanchPixel(flight.id, 'ndvi', lon, lat);
      ndviVals.push(px.ndvi);
      ndreVals.push(px.ndre);
      chmVals.push(px.chmM);
      elevVals.push(px.elevationM);
    }
  }

  const spectral = {
    flightId: flight.id,
    flightTitle: flight.title,
    sampleCount: gridN * gridN,
    meanNdvi: meanOrNull(ndviVals, 3),
    meanNdre: meanOrNull(ndreVals, 3),
    meanChmM: meanOrNull(chmVals, 2),
    minElevationM: Math.min(...elevVals),
    maxElevationM: Math.max(...elevVals),
  };

  // Flat records for 1-click CSV / JSON research export
  const records = [
    ...matchedCameras.map((c) => ({
      dataset: 'trail_camera',
      id: c.id,
      name: c.name,
      lat: c.lat,
      lon: c.lon,
      elevationM: c.elevationM,
      h3Index: c.h3Index,
      category: c.speciesGroup,
      primaryMetric: c.filteredDetections,
      units: `detections (${yStart}-${yEnd})`,
      summary: `${c.habitat}; latest ${c.latestSpecies}`,
    })),
    ...matchedStations.map((s) => ({
      dataset: 'zentra_station',
      id: s.device_sn,
      name: s.device_name,
      lat: s.lat,
      lon: s.lon,
      elevationM: s.elevationM,
      h3Index: s.h3Index,
      category: s.hasSoilProbe ? 'soil-probe' : 'weather-only',
      primaryMetric: s.hasSoilProbe ? s.soilVwcPct : s.tempC,
      units: s.hasSoilProbe ? '% VWC (probe)' : '°C air (moisture estimated)',
      summary: `${s.aspect} ${s.slopeDeg}° slope; ${s.tempC}°C, ${s.rhPct}% RH`,
    })),
    ...matchedPlots.map((p) => ({
      dataset: 'gridveg_plot',
      id: p.survey_ID,
      name: p.name,
      lat: p.lat,
      lon: p.lon,
      elevationM: p.elevationM,
      h3Index: p.h3Index,
      category: p.treatment,
      primaryMetric: p.nativeCoverPct,
      units: '% native cover',
      summary: `Invasive ${p.invasiveCoverPct}%; ${p.dominantSpecies}`,
    })),
    ...matchedGcps.map((g) => ({
      dataset: 'emlid_gcp',
      id: g.id,
      name: g.name,
      lat: g.lat,
      lon: g.lon,
      elevationM: g.elevationM,
      h3Index: g.h3Index,
      category: g.crs,
      primaryMetric: g.elevationM,
      units: `m (${g.verticalDatum})`,
      summary: `${g.instrument} (${g.surveyedYear})`,
    })),
  ];

  const matchedFeatures = {
    trailCameras: matchedCameras,
    weatherStations: matchedStations,
    botanicalPlots: matchedPlots,
    gcps: matchedGcps,
    h3Cells: matchedH3,
  };

  return {
    query: {
      bbox: validBbox,
      yearStart: yStart,
      yearEnd: yEnd,
      flightId: flight.id,
      executedAt: new Date().toISOString(),
    },
    areaHectares,
    counts: {
      trailCameras: matchedCameras.length,
      trailDetections: totalTrailDetections,
      weatherStations: matchedStations.length,
      soilProbeStations: probeStations.length,
      weatherOnlyStations: weatherOnlyStations.length,
      botanicalPlots: matchedPlots.length,
      gcps: matchedGcps.length,
      h3Cells: matchedH3.length,
    },
    speciesTotals,
    wildlife: {
      cameraCount: matchedCameras.length,
      totalDetections: totalTrailDetections,
      speciesTotals,
    },
    vegetation: {
      ...vegetation,
      plotCount: matchedPlots.length,
    },
    weatherSoil,
    weather: {
      ...weatherSoil,
      stationCount: matchedStations.length,
      directSoilProbeCount: probeStations.length,
      weatherOnlyCount: weatherOnlyStations.length,
      soilMoistureNote: weatherSoil.probeCoverageNote,
    },
    spectral,
    records,
    features: matchedFeatures,
    matches: matchedFeatures,
  };
}

/**
 * Inspector renderers, hover tooltip formatters, ecological pixel interpretations,
 * and client-side CSV / JSON export helpers for MPG Ranch Mirror World.
 */

export const BAND_META = {
  rgb: {
    code: 'RGB',
    title: 'True-Color Orthomosaic',
    caption: '1.3 cm GSD true-color aerial orthomosaic locked to Emlid Reach RS2 annual GCPs.',
    legendClass: '',
    ticks: null,
  },
  ndvi: {
    code: 'NDVI',
    title: 'Normalized Difference Vegetation Index',
    caption: 'NDVI (NIR − Red) maps live green biomass across riparian cottonwoods and upland bunchgrass.',
    legendClass: 'legend-ndvi',
    ticks: ['0.05 Bare', '0.45 Steppe', '0.88 Canopy'],
  },
  ndre: {
    code: 'NDRE',
    title: 'Normalized Difference Red Edge',
    caption: 'NDRE Red Edge flags early chlorophyll & moisture stress before NDVI drops.',
    legendClass: 'legend-ndre',
    ticks: ['0.05 Stress', '0.32 Mid', '0.68 Vigorous'],
  },
  chm: {
    code: 'CHM',
    title: 'Canopy Height Model (DSM − DTM)',
    caption: 'CHM measures vegetation structure height (m) from low bunchgrass to tall cottonwood & fir crowns.',
    legendClass: 'legend-chm',
    ticks: ['0 m Bare', '10 m Shrub/Pine', '24 m+ Canopy'],
  },
};

export const SPECIES_LABELS = {
  elk: 'Rocky Mountain Elk',
  deer: 'Mule / Whitetail Deer',
  bear: 'Black Bear',
  predator: 'Predators (Cougar / Coyote)',
};

export function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function formatNum(value, decimals = 1, fallback = '—') {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return value.toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

export function formatInt(value, fallback = '—') {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.round(value).toLocaleString('en-US');
}

export function normalizeTreatment(treatment) {
  const t = String(treatment || '').toLowerCase();
  if (t.includes('invasive')) return 'invasive';
  if (t.includes('exclosure')) return 'exclosure';
  if (t.includes('control')) return 'control';
  return 'restored';
}

function treatmentBadgeInfo(treatment) {
  const norm = normalizeTreatment(treatment);
  if (norm === 'restored') return { label: 'Restored', cls: 'badge-sage' };
  if (norm === 'invasive') return { label: 'Invasive Watch', cls: 'badge-terracotta' };
  if (norm === 'exclosure') return { label: 'Ungulate Exclosure', cls: 'badge-ochre' };
  return { label: 'Control Reference', cls: '' };
}

export function interpretSpectralSample(sample) {
  const { product, ndvi, ndre, chmM, inBounds } = sample;
  if (inBounds === false) {
    return 'Point lies outside the GCP-verified Mavic 3M flight footprint; values are extrapolated along the ranch edge.';
  }
  if (product === 'ndre') {
    if (ndre < 0.16) return 'Low Red Edge chlorophyll signal — bare scree, water, or senescing south-facing dry bunchgrass.';
    if (ndre < 0.34) return 'Moderate Red Edge chlorophyll — active foothill bunchgrass steppe with early seasonal dry-down watch.';
    if (ndre < 0.50) return 'Strong Red Edge signal — vigorous restored fescue/forb benches or mixed shrub understory.';
    return 'Peak Red Edge chlorophyll — dense riparian cottonwood gallery or shaded north-aspect Douglas-fir canopy.';
  }
  if (product === 'ndvi') {
    if (ndvi < 0.1) return 'Water channel or exposed rock/soil with minimal photosynthetic cover.';
    if (ndvi < 0.38) return 'Sparse foothill grassland or late-season cured bunchgrass bench.';
    if (ndvi < 0.62) return 'Healthy native perennial steppe and shrubland productivity.';
    return 'Dense, high-biomass riparian or conifer forest canopy.';
  }
  if (product === 'chm') {
    if (chmM < 0.6) return 'Open herbaceous bunchgrass, bare ground, or river channel (< 0.6 m).';
    if (chmM < 3.0) return 'Sagebrush, snowberry, or regenerating aspen shrub layer (0.6 – 3 m).';
    if (chmM < 12.0) return 'Mid-story conifer or young riparian woody canopy (3 – 12 m).';
    return 'Mature Douglas-fir, ponderosa pine, or Bitterroot cottonwood canopy (> 12 m).';
  }
  return `True-color orthomosaic pixel (NDVI ${formatNum(ndvi, 3)}, NDRE ${formatNum(ndre, 3)}, CHM ${formatNum(chmM, 1)} m).`;
}

export function formatHoverTooltip(kind, record, activeWeatherMetric) {
  if (!record) return '';
  if (kind === 'trail-camera') {
    return `<strong>${escapeHtml(record.name)}</strong><br/><span class="mono">${formatInt(record.filteredDetections)} detections · ${escapeHtml(record.latestSpecies || record.speciesGroup)}</span>`;
  }
  if (kind === 'weather-station') {
    let metricStr = `${formatNum(record.tempC, 1)} °C`;
    if (activeWeatherMetric === 'soilVwc') {
      metricStr = record.hasSoilProbe
        ? `${formatNum(record.soilVwcPct, 1)}% VWC (Direct Probe)`
        : 'Weather-only proxy (no probe)';
    } else if (activeWeatherMetric === 'wind') {
      metricStr = `${formatNum(record.windMps, 1)} m/s wind`;
    } else if (activeWeatherMetric === 'precip') {
      metricStr = `${formatNum(record.precipMm24h, 1)} mm (24h)`;
    }
    const probeTag = record.hasSoilProbe ? 'Direct Soil Probe' : 'Weather-Only Proxy';
    return `<strong>${escapeHtml(record.device_name)}</strong><br/><span class="mono">${escapeHtml(record.device_sn)} · ${escapeHtml(probeTag)}</span><br/><span class="mono">${escapeHtml(metricStr)}</span>`;
  }
  if (kind === 'plot') {
    return `<strong>${escapeHtml(record.name)}</strong><br/><span class="mono">${escapeHtml(record.survey_ID)} · Native ${formatNum(record.nativeCoverPct, 1)}% / Invasive ${formatNum(record.invasiveCoverPct, 1)}%</span>`;
  }
  if (kind === 'gcp') {
    return `<strong>${escapeHtml(record.name)}</strong><br/><span class="mono">${escapeHtml(record.id)} · ${formatNum(record.elevationM, 1)} m NAVD88</span>`;
  }
  if (kind === 'h3') {
    const soilTxt = typeof record.meanSoilVwcPct === 'number' ? `${formatNum(record.meanSoilVwcPct, 1)}% VWC` : 'No probe';
    return `<strong>H3 Cell</strong> <span class="mono">${escapeHtml(record.h3Index)}</span><br/><span class="mono">Det: ${formatInt(record.trailDetections)} · NDRE ${formatNum(record.meanNdre, 3)} · ${soilTxt}</span>`;
  }
  return '';
}

function renderSpeciesBars(breakdown, total) {
  const entries = [
    { key: 'elk', label: 'Elk', value: breakdown?.elk || 0, cls: '' },
    { key: 'deer', label: 'Deer', value: breakdown?.deer || 0, cls: 'fill-sage' },
    { key: 'bear', label: 'Black Bear', value: breakdown?.bear || 0, cls: 'fill-terracotta' },
    { key: 'predator', label: 'Predator', value: breakdown?.predator || 0, cls: 'fill-glacial' },
  ];
  const maxVal = Math.max(1, ...entries.map((e) => e.value));
  const denom = Math.max(1, total || entries.reduce((a, b) => a + b.value, 0));

  return `
    <div class="bar-list">
      ${entries
        .map((e) => {
          const pctWidth = Math.round((e.value / maxVal) * 100);
          const share = Math.round((e.value / denom) * 100);
          return `
            <div class="bar-row">
              <div class="bar-row-head">
                <span class="bar-row-label">${escapeHtml(e.label)}</span>
                <span class="bar-row-val mono">${formatInt(e.value)} (${share}%)</span>
              </div>
              <div class="bar-track">
                <div class="bar-fill ${e.cls}" style="width: ${pctWidth}%"></div>
              </div>
            </div>
          `;
        })
        .join('')}
    </div>
  `;
}

function renderYearSparkBars(detectionsByYear, yearRange) {
  const years = [2019, 2020, 2021, 2022, 2023, 2024, 2025, 2026];
  const values = years.map((y) => Number(detectionsByYear?.[y] || 0));
  const maxVal = Math.max(1, ...values);
  const [yStart, yEnd] = yearRange;

  return `
    <div class="year-chart" aria-label="Detections by year 2019 to 2026">
      ${years
        .map((yr, idx) => {
          const val = values[idx];
          const heightPct = val > 0 ? Math.max(6, Math.round((val / maxVal) * 100)) : 2;
          const outside = yr < yStart || yr > yEnd;
          return `
            <div class="year-col ${outside ? 'is-outside' : ''}" title="${yr}: ${val} detections">
              <div class="year-col-bar-wrap">
                <div class="year-col-bar" style="height: ${heightPct}%"></div>
              </div>
              <span class="year-col-label mono">${String(yr).slice(2)}</span>
            </div>
          `;
        })
        .join('')}
    </div>
  `;
}

export function renderTrailCameraInspector(cam, yearRange) {
  const [yStart, yEnd] = yearRange;
  const breakdown = cam.filteredSpeciesBreakdown || cam.speciesBreakdown || {};
  return {
    kicker: `TRAIL CAMERA · ${cam.id.toUpperCase()}`,
    kickerClass: 'kicker-ochre',
    title: cam.name,
    html: `
      <div class="meta-strip">
        <span class="badge badge-ochre">${escapeHtml(cam.habitat)}</span>
        <span class="badge mono">${formatInt(cam.elevationM)} m</span>
        <span class="badge mono">${escapeHtml(cam.h3Index)}</span>
      </div>

      <div class="kpi-grid">
        <div class="kpi-cell">
          <span class="kpi-label">Window (${yStart}–${yEnd})</span>
          <span class="kpi-value">${formatInt(cam.filteredDetections)}</span>
          <span class="kpi-sub">detections</span>
        </div>
        <div class="kpi-cell">
          <span class="kpi-label">All-Time (2019–26)</span>
          <span class="kpi-value">${formatInt(cam.totalDetections)}</span>
          <span class="kpi-sub">Latest: ${escapeHtml(cam.latestSpecies || '—')}</span>
        </div>
      </div>

      <div class="insp-block">
        <h3 class="insp-block-title">Species Breakdown (${yStart}–${yEnd})</h3>
        ${renderSpeciesBars(breakdown, cam.filteredDetections)}
      </div>

      <div class="insp-block">
        <h3 class="insp-block-title">Annual Detections (2019–2026)</h3>
        ${renderYearSparkBars(cam.detectionsByYear, yearRange)}
      </div>

      ${cam.notes ? `<div class="note-box">${escapeHtml(cam.notes)}</div>` : ''}
    `,
  };
}

export function renderWeatherStationInspector(st) {
  const isProbe = Boolean(st.hasSoilProbe);
  const badgeHtml = isProbe
    ? `<span class="badge badge-glacial"><span class="dot-solid-cyan"></span> Direct Soil Probe (TEROS 12)</span>`
    : `<span class="badge"><span class="dot-hollow-cyan"></span> Weather-Only Proxy (No Soil Probe)</span>`;

  const soilVwcDisplay = isProbe ? `${formatNum(st.soilVwcPct, 1)} % VWC` : 'Not instrumented (proxy)';
  const soilTempDisplay = isProbe ? `${formatNum(st.soilTempC, 1)} °C` : 'Not instrumented';

  return {
    kicker: `ZENTRA ZL6 · ${st.device_sn}`,
    kickerClass: 'kicker-glacial',
    title: st.device_name,
    html: `
      <div class="meta-strip">
        ${badgeHtml}
        <span class="badge mono">${formatInt(st.elevationM)} m</span>
        <span class="badge mono">${escapeHtml(st.aspect || '—')} · ${formatNum(st.slopeDeg, 1)}°</span>
      </div>

      <div class="insp-block">
        <h3 class="insp-block-title">Zentra Telemetry Readings</h3>
        <table class="data-table">
          <tbody>
            <tr><th>Air Temperature</th><td>${formatNum(st.tempC, 1)} °C</td></tr>
            <tr><th>Relative Humidity</th><td>${formatNum(st.rhPct, 1)} %</td></tr>
            <tr><th>Wind Speed</th><td>${formatNum(st.windMps, 1)} m/s</td></tr>
            <tr><th>Precipitation (24h)</th><td>${formatNum(st.precipMm24h, 1)} mm</td></tr>
            <tr><th>Soil Moisture (VWC)</th><td>${escapeHtml(soilVwcDisplay)}</td></tr>
            <tr><th>Soil Temperature</th><td>${escapeHtml(soilTempDisplay)}</td></tr>
          </tbody>
        </table>
      </div>

      <div class="meta-strip">
        <span class="badge mono">H3: ${escapeHtml(st.h3Index)}</span>
        <span class="badge mono">${formatNum(st.lat, 4)}°N, ${formatNum(Math.abs(st.lon), 4)}°W</span>
      </div>

      <div class="note-box ${isProbe ? 'note-glacial' : ''}">
        ${escapeHtml(
          st.notes ||
            (isProbe
              ? 'Direct buried TEROS 12 volumetric water content sensor.'
              : 'Weather-only ZL6 station; soil moisture is estimated from slope, aspect, recent precipitation, and NDRE.')
        )}
      </div>
    `,
  };
}

export function renderPlotInspector(plot) {
  const badge = treatmentBadgeInfo(plot.treatment);
  const nativePct = Math.max(0, Math.min(100, Number(plot.nativeCoverPct) || 0));
  const invasivePct = Math.max(0, Math.min(100 - nativePct, Number(plot.invasiveCoverPct) || 0));
  const otherPct = Math.max(0, Number((100 - nativePct - invasivePct).toFixed(1)));

  return {
    kicker: `GRIDVEG PLOT · ${plot.survey_ID}`,
    kickerClass: normalizeTreatment(plot.treatment) === 'invasive' ? 'kicker-terracotta' : '',
    title: plot.name,
    html: `
      <div class="meta-strip">
        <span class="badge ${badge.cls}">${escapeHtml(badge.label)}</span>
        <span class="badge mono">Seq ${escapeHtml(plot.survey_sequence)}</span>
        <span class="badge mono">${formatInt(plot.elevationM)} m</span>
      </div>

      <div class="insp-block">
        <h3 class="insp-block-title">Canopy Composition</h3>
        <div class="proportion-bar" role="img" aria-label="Native ${nativePct}%, Invasive ${invasivePct}%, Bare or litter ${otherPct}%">
          <div class="prop-native" style="width: ${nativePct}%"></div>
          <div class="prop-invasive" style="width: ${invasivePct}%"></div>
          <div class="prop-bare" style="width: ${otherPct}%"></div>
        </div>
        <div class="prop-legend mono">
          <span style="color: var(--sage)">Native ${formatNum(nativePct, 1)}%</span>
          <span style="color: var(--terracotta)">Invasive ${formatNum(invasivePct, 1)}%</span>
          <span>Other ${formatNum(otherPct, 1)}%</span>
        </div>
      </div>

      <div class="kpi-grid">
        <div class="kpi-cell">
          <span class="kpi-label">Shrub Height</span>
          <span class="kpi-value">${formatInt(plot.shrubHeightCm)} cm</span>
        </div>
        <div class="kpi-cell">
          <span class="kpi-label">Survey Year</span>
          <span class="kpi-value">${escapeHtml(plot.surveyYear || '—')}</span>
        </div>
      </div>

      <div class="insp-block">
        <h3 class="insp-block-title">Dominant Species</h3>
        <div class="note-box">${escapeHtml(plot.dominantSpecies || '—')}</div>
      </div>

      <div class="meta-strip">
        <span class="badge mono">H3: ${escapeHtml(plot.h3Index)}</span>
      </div>

      ${plot.notes ? `<div class="note-box">${escapeHtml(plot.notes)}</div>` : ''}
    `,
  };
}

export function renderGcpInspector(gcp) {
  return {
    kicker: `EMLID REACH RS2 · ${gcp.id.toUpperCase()}`,
    kickerClass: '',
    title: gcp.name,
    html: `
      <div class="meta-strip">
        <span class="badge badge-sage">Annual Geodetic Lock</span>
        <span class="badge mono">${escapeHtml(gcp.crs || 'EPSG:32612')}</span>
        <span class="badge mono">${escapeHtml(gcp.verticalDatum || 'NAVD88')}</span>
      </div>

      <table class="data-table">
        <tbody>
          <tr><th>Elevation</th><td>${formatNum(gcp.elevationM, 1)} m</td></tr>
          <tr><th>Latitude</th><td>${formatNum(gcp.lat, 6)}° N</td></tr>
          <tr><th>Longitude</th><td>${formatNum(gcp.lon, 6)}°</td></tr>
          <tr><th>Survey Year</th><td>${escapeHtml(gcp.surveyedYear || 2025)}</td></tr>
          <tr><th>Instrument</th><td>${escapeHtml(gcp.instrument || 'Emlid Reach RS2')}</td></tr>
          <tr><th>H3 Cell (Res 9)</th><td>${escapeHtml(gcp.h3Index || '—')}</td></tr>
        </tbody>
      </table>

      <div class="note-box">
        Permanent annual ground control point anchoring Mavic 3M ODM orthomosaics and canopy height models across seasons.
      </div>
    `,
  };
}

export function renderH3Inspector(cell) {
  const soilVal = typeof cell.meanSoilVwcPct === 'number' ? `${formatNum(cell.meanSoilVwcPct, 1)}%` : 'No probe';
  return {
    kicker: 'H3 KNOWLEDGE HEX · RES 9',
    kickerClass: '',
    title: cell.h3Index,
    html: `
      <div class="kpi-grid cols-3">
        <div class="kpi-cell">
          <span class="kpi-label">Mean NDVI</span>
          <span class="kpi-value">${formatNum(cell.meanNdvi, 3)}</span>
        </div>
        <div class="kpi-cell">
          <span class="kpi-label">Mean NDRE</span>
          <span class="kpi-value">${formatNum(cell.meanNdre, 3)}</span>
        </div>
        <div class="kpi-cell">
          <span class="kpi-label">Mean CHM</span>
          <span class="kpi-value">${formatNum(cell.meanChmM, 1)} m</span>
        </div>
      </div>

      <table class="data-table">
        <tbody>
          <tr><th>Trail Cam Detections</th><td>${formatInt(cell.trailDetections)}</td></tr>
          <tr><th>Direct Soil Probes</th><td>${formatInt(cell.soilProbeCount)}</td></tr>
          <tr><th>Mean Probe Soil VWC</th><td>${escapeHtml(soilVal)}</td></tr>
          <tr><th>GridVeg Plots</th><td>${formatInt(cell.plotCount)}</td></tr>
          <tr><th>Emlid Annual GCPs</th><td>${formatInt(cell.gcpCount)}</td></tr>
          <tr><th>Cell Center</th><td>${formatNum(cell.lat, 4)}°N, ${formatNum(Math.abs(cell.lon), 4)}°W</td></tr>
        </tbody>
      </table>
    `,
  };
}

export function renderSpectralPointInspector(sample, flightMeta) {
  const bandInfo = BAND_META[sample.product] || BAND_META.ndre;
  let primaryReadout = '—';
  if (sample.product === 'chm') primaryReadout = `${formatNum(sample.chmM, 2)} m`;
  else if (sample.product === 'rgb') primaryReadout = `rgb(${(sample.rgb || []).join(', ')})`;
  else primaryReadout = formatNum(sample.value, 3);

  return {
    kicker: `ODM PIXEL SAMPLE · ${bandInfo.code}`,
    kickerClass: '',
    title: flightMeta?.title || sample.itemId,
    html: `
      <div class="meta-strip">
        <span class="badge badge-sage">${escapeHtml(bandInfo.code)} · ${escapeHtml(flightMeta?.crs || 'EPSG:32612')}</span>
        <span class="badge mono">${formatInt(sample.elevationM)} m</span>
      </div>

      <div class="kpi-grid">
        <div class="kpi-cell">
          <span class="kpi-label">Active (${escapeHtml(bandInfo.code)})</span>
          <span class="kpi-value">${escapeHtml(primaryReadout)}</span>
          <span class="kpi-sub">${escapeHtml(bandInfo.title)}</span>
        </div>
        <div class="kpi-cell">
          <span class="kpi-label">Elevation</span>
          <span class="kpi-value">${formatInt(sample.elevationM)} m</span>
          <span class="kpi-sub">NAVD88 surface</span>
        </div>
      </div>

      <div class="kpi-grid cols-3">
        <div class="kpi-cell">
          <span class="kpi-label">NDVI</span>
          <span class="kpi-value">${formatNum(sample.ndvi, 3)}</span>
        </div>
        <div class="kpi-cell">
          <span class="kpi-label">NDRE</span>
          <span class="kpi-value">${formatNum(sample.ndre, 3)}</span>
        </div>
        <div class="kpi-cell">
          <span class="kpi-label">CHM</span>
          <span class="kpi-value">${formatNum(sample.chmM, 1)} m</span>
        </div>
      </div>

      <div class="insp-block">
        <h3 class="insp-block-title">Ecological Interpretation</h3>
        <div class="note-box">${escapeHtml(interpretSpectralSample(sample))}</div>
      </div>

      <div class="meta-strip">
        <span class="badge mono">${formatNum(sample.lat, 5)}° N, ${formatNum(Math.abs(sample.lon), 5)}° W</span>
      </div>
    `,
  };
}

/**
 * Normalizes the POST /api/ranch/query response from server/aoiQuery.js.
 */
function normalizeAoiSummary(raw, bbox) {
  const counts = raw?.counts || {};
  const speciesTotals = raw?.speciesTotals || { elk: 0, deer: 0, bear: 0, predator: 0 };
  const veg = raw?.vegetation || {};
  const ws = raw?.weatherSoil || {};
  const spectral = raw?.spectral || {};

  const areaHa = raw?.areaHectares ?? computeBboxHectares(bbox);
  const cameraCount = counts.trailCameras ?? raw?.features?.trailCameras?.length ?? 0;
  const totalDetections =
    counts.trailDetections ??
    (speciesTotals.elk || 0) +
      (speciesTotals.deer || 0) +
      (speciesTotals.bear || 0) +
      (speciesTotals.predator || 0);

  const plotCount = counts.botanicalPlots ?? raw?.features?.botanicalPlots?.length ?? 0;
  const meanNativeCoverPct = veg.meanNativeCoverPct ?? null;
  const meanInvasiveCoverPct = veg.meanInvasiveCoverPct ?? null;
  const meanShrubHeightCm = veg.meanShrubHeightCm ?? null;

  const stationCount = counts.weatherStations ?? raw?.features?.weatherStations?.length ?? 0;
  const directSoilProbeCount = ws.probeStationCount ?? counts.soilProbeStations ?? 0;
  const weatherOnlyCount = ws.weatherOnlyStationCount ?? counts.weatherOnlyStations ?? Math.max(0, stationCount - directSoilProbeCount);
  const meanTempC = ws.meanTempC ?? null;
  const meanSoilVwcPct = ws.meanSoilVwcPct ?? null;
  const soilNote =
    ws.probeCoverageNote ||
    (directSoilProbeCount > 0
      ? `${directSoilProbeCount}/${stationCount} station(s) in AOI have physical buried TEROS 12 soil probes.`
      : 'No direct soil probes in this AOI; moisture is estimated from terrain, precipitation & NDRE.');

  const meanNdvi = spectral.meanNdvi ?? null;
  const meanNdre = spectral.meanNdre ?? null;
  const meanChmM = spectral.meanChmM ?? null;
  const minElevationM = spectral.minElevationM ?? null;
  const maxElevationM = spectral.maxElevationM ?? null;

  const gcpCount = counts.gcps ?? raw?.features?.gcps?.length ?? 0;
  const h3Count = counts.h3Cells ?? raw?.features?.h3Cells?.length ?? 0;

  return {
    areaHa,
    cameraCount,
    totalDetections,
    speciesTotals,
    plotCount,
    meanNativeCoverPct,
    meanInvasiveCoverPct,
    meanShrubHeightCm,
    stationCount,
    directSoilProbeCount,
    weatherOnlyCount,
    meanTempC,
    meanSoilVwcPct,
    soilNote,
    meanNdvi,
    meanNdre,
    meanChmM,
    minElevationM,
    maxElevationM,
    gcpCount,
    h3Count,
    records: Array.isArray(raw?.records) ? raw.records : [],
    raw,
  };
}

function computeBboxHectares(bbox) {
  if (!Array.isArray(bbox) || bbox.length !== 4) return 0;
  const [w, s, e, n] = bbox;
  const midLatRad = (((s + n) / 2) * Math.PI) / 180;
  const widthM = Math.abs(e - w) * 111320 * Math.cos(midLatRad);
  const heightM = Math.abs(n - s) * 111133;
  return Number(((widthM * heightM) / 10000).toFixed(1));
}

export function renderAoiQueryInspector(queryResult, bbox, yearRange, flightMeta) {
  const norm = normalizeAoiSummary(queryResult, bbox);
  const [yStart, yEnd] = yearRange;

  const hasVeg = typeof norm.meanNativeCoverPct === 'number';
  const nat = hasVeg ? norm.meanNativeCoverPct : 0;
  const inv = hasVeg ? (norm.meanInvasiveCoverPct || 0) : 0;
  const other = hasVeg ? Math.max(0, Number((100 - nat - inv).toFixed(1))) : 0;
  const elevSpan =
    typeof norm.minElevationM === 'number' && typeof norm.maxElevationM === 'number'
      ? `${formatInt(norm.minElevationM)}–${formatInt(norm.maxElevationM)} m`
      : null;

  return {
    kicker: 'RESEARCH AOI QUERY SUMMARY',
    kickerClass: 'kicker-glacial',
    title: `${formatNum(norm.areaHa, 1)} ha Selected Area`,
    html: `
      <div class="meta-strip">
        <span class="badge badge-glacial mono">${formatNum(norm.areaHa, 1)} ha</span>
        ${elevSpan ? `<span class="badge mono">${escapeHtml(elevSpan)}</span>` : ''}
        <span class="badge mono">${yStart}–${yEnd}</span>
        <span class="badge mono">${escapeHtml(flightMeta?.id || 'ODM')}</span>
      </div>

      <div class="kpi-grid cols-3">
        <div class="kpi-cell">
          <span class="kpi-label">Mean NDVI</span>
          <span class="kpi-value">${formatNum(norm.meanNdvi, 3)}</span>
        </div>
        <div class="kpi-cell">
          <span class="kpi-label">Mean NDRE</span>
          <span class="kpi-value">${formatNum(norm.meanNdre, 3)}</span>
        </div>
        <div class="kpi-cell">
          <span class="kpi-label">Mean CHM</span>
          <span class="kpi-value">${formatNum(norm.meanChmM, 1)} m</span>
        </div>
      </div>

      <div class="insp-block">
        <h3 class="insp-block-title">Wildlife Detections (${norm.cameraCount} Cams · ${yStart}–${yEnd})</h3>
        ${
          norm.totalDetections > 0
            ? renderSpeciesBars(norm.speciesTotals, norm.totalDetections)
            : `<div class="note-box">No trail cameras fall inside this bounding box. Expand the box over an adjacent draw or bench.</div>`
        }
      </div>

      <div class="insp-block">
        <h3 class="insp-block-title">GridVeg Botanical Cover (${norm.plotCount} Plots)</h3>
        ${
          hasVeg
            ? `
              <div class="proportion-bar">
                <div class="prop-native" style="width: ${nat}%"></div>
                <div class="prop-invasive" style="width: ${inv}%"></div>
                <div class="prop-bare" style="width: ${other}%"></div>
              </div>
              <div class="prop-legend mono">
                <span style="color: var(--sage)">Native ${formatNum(nat, 1)}%</span>
                <span style="color: var(--terracotta)">Invasive ${formatNum(inv, 1)}%</span>
                <span>Other ${formatNum(other, 1)}%</span>
              </div>
            `
            : `<div class="note-box">No GridVeg plots intersect this query area.</div>`
        }
      </div>

      <div class="insp-block">
        <h3 class="insp-block-title">Zentra Weather &amp; Sparse Soil (${norm.stationCount} Stations)</h3>
        <table class="data-table">
          <tbody>
            <tr><th>Mean Air Temp</th><td>${typeof norm.meanTempC === 'number' ? `${formatNum(norm.meanTempC, 1)} °C` : '—'}</td></tr>
            <tr><th>Direct Soil Probes</th><td>${norm.directSoilProbeCount} / ${norm.stationCount}</td></tr>
            <tr><th>Mean Probe Soil VWC</th><td>${typeof norm.meanSoilVwcPct === 'number' ? `${formatNum(norm.meanSoilVwcPct, 1)} %` : 'Proxy / None'}</td></tr>
            <tr><th>Emlid Annual GCPs</th><td>${formatInt(norm.gcpCount)}</td></tr>
            <tr><th>H3 Res-9 Cells</th><td>${formatInt(norm.h3Count)}</td></tr>
          </tbody>
        </table>
        <div class="note-box note-glacial">${escapeHtml(norm.soilNote)}</div>
      </div>

      <div class="insp-block">
        <h3 class="insp-block-title">Research Export</h3>
        <div class="export-actions">
          <button id="btn-export-csv" class="export-btn" type="button">Export CSV</button>
          <button id="btn-export-json" class="export-btn secondary" type="button">Export JSON</button>
        </div>
      </div>
    `,
  };
}

function triggerDownload(filename, content, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function csvCell(value) {
  const str = String(value ?? '');
  if (str.includes(',') || str.includes('"') || str.includes('\n')) {
    return `"${str.replaceAll('"', '""')}"`;
  }
  return str;
}

export function exportAoiCsv(queryResult, bbox, yearRange, flightMeta) {
  const norm = normalizeAoiSummary(queryResult, bbox);
  const [yStart, yEnd] = yearRange;
  const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
  const rows = [
    ['dataset', 'id', 'name', 'lat', 'lon', 'elevation_m', 'h3_index', 'category', 'primary_metric', 'units', 'summary'],
    [
      'aoi_summary',
      'mpg-aoi',
      `MPG Ranch AOI (${norm.areaHa} ha)`,
      '',
      '',
      norm.minElevationM != null ? `${norm.minElevationM}-${norm.maxElevationM}` : '',
      '',
      `${yStart}-${yEnd}`,
      norm.meanNdre ?? '',
      'mean NDRE',
      `bbox=[${(bbox || []).join(' ')}] | flight=${flightMeta?.id || ''} | NDVI=${norm.meanNdvi ?? ''} | CHM=${norm.meanChmM ?? ''}m | Detections=${norm.totalDetections} (elk=${norm.speciesTotals.elk}, deer=${norm.speciesTotals.deer}, bear=${norm.speciesTotals.bear}, predator=${norm.speciesTotals.predator}) | Native=${norm.meanNativeCoverPct ?? ''}% | Invasive=${norm.meanInvasiveCoverPct ?? ''}% | ${norm.soilNote}`,
    ],
  ];

  for (const r of norm.records) {
    rows.push([
      r.dataset,
      r.id,
      r.name,
      r.lat,
      r.lon,
      r.elevationM,
      r.h3Index,
      r.category,
      r.primaryMetric,
      r.units,
      r.summary,
    ]);
  }

  const csv = rows.map((r) => r.map(csvCell).join(',')).join('\n');
  triggerDownload(`mpg-ranch-aoi-${stamp}.csv`, csv, 'text/csv;charset=utf-8');
}

export function exportAoiJson(queryResult, bbox, yearRange, flightMeta) {
  const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
  const payload = {
    exportedAt: new Date().toISOString(),
    ranch: 'MPG Ranch (Western Montana)',
    bbox,
    yearRange,
    flight: flightMeta || null,
    result: queryResult,
  };
  triggerDownload(
    `mpg-ranch-aoi-${stamp}.json`,
    JSON.stringify(payload, null, 2),
    'application/json;charset=utf-8'
  );
}

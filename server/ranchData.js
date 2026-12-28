import { cellToBoundary, cellToLatLng, latLngToCell } from 'h3-js';
import { evaluateRanchPixel } from './titilerProxy.js';

export const MPG_RANCH_BOUNDS = Object.freeze({
  west: -114.075,
  south: 46.665,
  east: -113.975,
  north: 46.745,
});

export const AVAILABLE_YEARS = Object.freeze([2019, 2020, 2021, 2022, 2023, 2024, 2025, 2026]);
const H3_RESOLUTION = 9;

function makePlotRing(lon, lat, widthM, heightM, tiltDeg = 0) {
  // Approximate meters-per-degree at 46.7° N
  const mPerDegLat = 111133;
  const mPerDegLon = 111320 * Math.cos((lat * Math.PI) / 180);
  const halfW = widthM / 2;
  const halfH = heightM / 2;
  const rad = (tiltDeg * Math.PI) / 180;
  const cosR = Math.cos(rad);
  const sinR = Math.sin(rad);

  const corners = [
    [-halfW, -halfH],
    [halfW, -halfH],
    [halfW, halfH],
    [-halfW, halfH],
  ];

  const ring = corners.map(([dx, dy]) => {
    const rx = dx * cosR - dy * sinR;
    const ry = dx * sinR + dy * cosR;
    return [
      Number((lon + rx / mPerDegLon).toFixed(6)),
      Number((lat + ry / mPerDegLat).toFixed(6)),
    ];
  });
  // Close polygon ring
  ring.push([ring[0][0], ring[0][1]]);
  return ring;
}

function sumDetections(detectionsByYear, yearStart = 2019, yearEnd = 2026) {
  let total = 0;
  for (const [yrStr, count] of Object.entries(detectionsByYear)) {
    const yr = Number(yrStr);
    if (yr >= yearStart && yr <= yearEnd) {
      total += count;
    }
  }
  return total;
}

function scaleSpeciesBreakdown(speciesBreakdown, totalDetections, filteredDetections) {
  if (filteredDetections === totalDetections) {
    return { ...speciesBreakdown };
  }
  if (filteredDetections <= 0 || totalDetections <= 0) {
    return { elk: 0, deer: 0, bear: 0, predator: 0 };
  }

  const ratio = filteredDetections / totalDetections;
  const keys = Object.keys(speciesBreakdown);
  const scaled = {};
  const remainders = [];
  let sum = 0;

  for (const k of keys) {
    const exact = speciesBreakdown[k] * ratio;
    const floored = Math.floor(exact);
    scaled[k] = floored;
    sum += floored;
    remainders.push({ k, frac: exact - floored });
  }

  let leftover = filteredDetections - sum;
  remainders.sort((a, b) => b.frac - a.frac);
  for (let i = 0; i < leftover && i < remainders.length; i++) {
    scaled[remainders[i].k] += 1;
  }
  return scaled;
}

/**
 * 12 Trail Cameras across MPG Ranch (2019-2026), spanning Bitterroot River riparian
 * corridors through upland bunchgrass benches to Mount Baldy timberline.
 */
const RAW_TRAIL_CAMERAS = [
  {
    id: 'tc-01',
    name: 'Floodplain Cottonwood North',
    lat: 46.7248,
    lon: -114.0576,
    elevationM: 981,
    habitat: 'Riparian Cottonwood',
    yearStart: 2019,
    latestSpecies: 'Whitetail Deer',
    speciesGroup: 'deer',
    detectionsByYear: { 2019: 142, 2020: 158, 2021: 164, 2022: 149, 2023: 171, 2024: 186, 2025: 194, 2026: 82 },
    speciesBreakdown: { elk: 148, deer: 964, bear: 86, predator: 48 },
    notes: 'High-traffic whitetail corridor along braided Bitterroot cottonwood gallery.',
  },
  {
    id: 'tc-02',
    name: 'Bitterroot Oxbow Crossing',
    lat: 46.6962,
    lon: -114.0598,
    elevationM: 978,
    habitat: 'Riparian Wetland',
    yearStart: 2019,
    latestSpecies: 'Black Bear',
    speciesGroup: 'bear',
    detectionsByYear: { 2019: 74, 2020: 81, 2021: 93, 2022: 88, 2023: 102, 2024: 115, 2025: 109, 2026: 44 },
    speciesBreakdown: { elk: 72, deer: 318, bear: 264, predator: 52 },
    notes: 'Seasonal black bear travelway during spring green-up and autumn hawthorn mast.',
  },
  {
    id: 'tc-03',
    name: 'South Draw Lower Pinch',
    lat: 46.6874,
    lon: -114.0372,
    elevationM: 1128,
    habitat: 'Bunchgrass Steppe',
    yearStart: 2019,
    latestSpecies: 'Rocky Mountain Elk',
    speciesGroup: 'elk',
    detectionsByYear: { 2019: 185, 2020: 198, 2021: 214, 2022: 206, 2023: 229, 2024: 241, 2025: 256, 2026: 118 },
    speciesBreakdown: { elk: 1164, deer: 368, bear: 54, predator: 61 },
    notes: 'Primary winter-spring elk herd funnel moving between benchland forage and cover.',
  },
  {
    id: 'tc-04',
    name: 'South Draw Aspen Seep',
    lat: 46.6928,
    lon: -114.0226,
    elevationM: 1284,
    habitat: 'Aspen Seep',
    yearStart: 2019,
    latestSpecies: 'Mountain Lion',
    speciesGroup: 'predator',
    detectionsByYear: { 2019: 61, 2020: 68, 2021: 72, 2022: 64, 2023: 79, 2024: 83, 2025: 91, 2026: 39 },
    speciesBreakdown: { elk: 156, deer: 198, bear: 68, predator: 135 },
    notes: 'Perennial spring seep frequented by cougar, bobcat, and summering mule deer.',
  },
  {
    id: 'tc-05',
    name: 'Baldy Bench Bunchgrass',
    lat: 46.7068,
    lon: -114.0314,
    elevationM: 1218,
    habitat: 'Native Bunchgrass Bench',
    yearStart: 2019,
    latestSpecies: 'Rocky Mountain Elk',
    speciesGroup: 'elk',
    detectionsByYear: { 2019: 210, 2020: 224, 2021: 196, 2022: 238, 2023: 252, 2024: 264, 2025: 279, 2026: 127 },
    speciesBreakdown: { elk: 1320, deer: 342, bear: 44, predator: 84 },
    notes: 'Open bluebunch wheatgrass bench monitoring post-restoration elk grazing pressure.',
  },
  {
    id: 'tc-06',
    name: 'North Draw Douglas-Fir',
    lat: 46.7204,
    lon: -114.0168,
    elevationM: 1392,
    habitat: 'Douglas-Fir Draw',
    yearStart: 2019,
    latestSpecies: 'Black Bear',
    speciesGroup: 'bear',
    detectionsByYear: { 2019: 88, 2020: 94, 2021: 105, 2022: 99, 2023: 112, 2024: 118, 2025: 126, 2026: 54 },
    speciesBreakdown: { elk: 232, deer: 228, bear: 266, predator: 70 },
    notes: 'Cool north-aspect conifer draw providing thermal bedding cover and bear movement.',
  },
  {
    id: 'tc-07',
    name: 'Davis Creek Riparian',
    lat: 46.7312,
    lon: -114.0418,
    elevationM: 1046,
    habitat: 'Creek Riparian',
    yearStart: 2020,
    latestSpecies: 'Mule Deer',
    speciesGroup: 'deer',
    detectionsByYear: { 2019: 0, 2020: 112, 2021: 124, 2022: 119, 2023: 136, 2024: 142, 2025: 148, 2026: 65 },
    speciesBreakdown: { elk: 162, deer: 528, bear: 94, predator: 62 },
    notes: 'Installed in 2020 to track north-boundary mule deer and riparian predator movement.',
  },
  {
    id: 'tc-08',
    name: 'Upper Baldy Saddle',
    lat: 46.7124,
    lon: -113.9972,
    elevationM: 1648,
    habitat: 'Subalpine Timberline',
    yearStart: 2019,
    latestSpecies: 'Rocky Mountain Elk',
    speciesGroup: 'elk',
    detectionsByYear: { 2019: 118, 2020: 131, 2021: 126, 2022: 144, 2023: 158, 2024: 162, 2025: 171, 2026: 72 },
    speciesBreakdown: { elk: 726, deer: 214, bear: 76, predator: 66 },
    notes: 'High-elevation ridge saddle tracking late-spring ascent of elk herds toward Mount Baldy.',
  },
  {
    id: 'tc-09',
    name: 'Exclosure Fence Corner',
    lat: 46.7016,
    lon: -114.0124,
    elevationM: 1456,
    habitat: 'Idaho Fescue Slope',
    yearStart: 2020,
    latestSpecies: 'Mule Deer',
    speciesGroup: 'deer',
    detectionsByYear: { 2019: 0, 2020: 96, 2021: 108, 2022: 104, 2023: 116, 2024: 129, 2025: 134, 2026: 59 },
    speciesBreakdown: { elk: 254, deer: 406, bear: 38, predator: 48 },
    notes: 'Paired with GridVeg ungulate exclosure to quantify browse avoidance outside fence.',
  },
  {
    id: 'tc-10',
    name: 'Orchard Edge Game Trail',
    lat: 46.6788,
    lon: -114.0486,
    elevationM: 1018,
    habitat: 'Terrace Edge & Shrub',
    yearStart: 2019,
    latestSpecies: 'Black Bear',
    speciesGroup: 'bear',
    detectionsByYear: { 2019: 109, 2020: 117, 2021: 132, 2022: 121, 2023: 140, 2024: 151, 2025: 144, 2026: 62 },
    speciesBreakdown: { elk: 124, deer: 412, bear: 368, predator: 72 },
    notes: 'South terrace transition zone with high autumn bear foraging and whitetail activity.',
  },
  {
    id: 'tc-11',
    name: 'East Ridge Timberline',
    lat: 46.7222,
    lon: -113.9896,
    elevationM: 1794,
    habitat: 'Conifer Ridge',
    yearStart: 2021,
    latestSpecies: 'Mountain Lion',
    speciesGroup: 'predator',
    detectionsByYear: { 2019: 0, 2020: 0, 2021: 54, 2022: 61, 2023: 68, 2024: 74, 2025: 82, 2026: 35 },
    speciesBreakdown: { elk: 122, deer: 104, bear: 42, predator: 106 },
    notes: 'Mount Baldy ridgeline pinch monitoring cougar, coyote, and occasional wolf transit.',
  },
  {
    id: 'tc-12',
    name: 'Whitetail Meadow Slough',
    lat: 46.7116,
    lon: -114.0542,
    elevationM: 989,
    habitat: 'Floodplain Meadow',
    yearStart: 2019,
    latestSpecies: 'Coyote',
    speciesGroup: 'predator',
    detectionsByYear: { 2019: 131, 2020: 144, 2021: 138, 2022: 152, 2023: 161, 2024: 156, 2025: 168, 2026: 74 },
    speciesBreakdown: { elk: 194, deer: 598, bear: 88, predator: 244 },
    notes: 'Meadow edge monitoring coyote hunting bouts alongside heavy floodplain deer use.',
  },
];

/**
 * 8 Zentra ZL6 Weather & Sparse Soil Stations aligned to samsoe/zentra-bigquery-etl.
 * CRITICAL REAL-WORLD CONSTRAINT:
 * - EXACTLY 3 stations have physical buried TEROS 12 soil moisture probes (hasSoilProbe: true).
 * - The remaining 5 stations are weather-only (hasSoilProbe: false, soilVwcPct: null,
 *   soilTempC: null, moistureConfidence: 'estimated').
 */
const RAW_WEATHER_STATIONS = [
  {
    device_sn: 'z6-00412',
    device_name: 'Floodplain Met + Soil',
    lat: 46.7118,
    lon: -114.0540,
    elevationM: 988,
    aspect: 'Flat',
    slopeDeg: 1.5,
    hasSoilProbe: true,
    moistureConfidence: 'probe',
    tempC: 14.8,
    rhPct: 58.2,
    windMps: 2.1,
    precipMm24h: 3.4,
    soilVwcPct: 28.6,
    soilTempC: 11.4,
    observedAt: '2026-05-18T16:00:00Z',
    notes: 'ATMOS 41 all-in-one weather + buried TEROS 12 soil moisture probe at 15 cm in alluvial silt loam.',
  },
  {
    device_sn: 'z6-00418',
    device_name: 'South Draw Bench Soil',
    lat: 46.6876,
    lon: -114.0369,
    elevationM: 1134,
    aspect: 'S',
    slopeDeg: 11.2,
    hasSoilProbe: true,
    moistureConfidence: 'probe',
    tempC: 14.1,
    rhPct: 49.6,
    windMps: 3.4,
    precipMm24h: 2.8,
    soilVwcPct: 16.4,
    soilTempC: 13.1,
    observedAt: '2026-05-18T16:00:00Z',
    notes: 'ATMOS 41 + buried TEROS 12 probe monitoring dry-down in South Draw bluebunch restoration.',
  },
  {
    device_sn: 'z6-00425',
    device_name: 'North Draw Conifer Soil',
    lat: 46.7202,
    lon: -114.0170,
    elevationM: 1388,
    aspect: 'N',
    slopeDeg: 16.8,
    hasSoilProbe: true,
    moistureConfidence: 'probe',
    tempC: 11.2,
    rhPct: 64.5,
    windMps: 2.6,
    precipMm24h: 4.9,
    soilVwcPct: 24.9,
    soilTempC: 8.7,
    observedAt: '2026-05-18T16:00:00Z',
    notes: 'ATMOS 41 + buried TEROS 12 probe beneath north-facing Douglas-fir canopy.',
  },
  {
    device_sn: 'z6-00431',
    device_name: 'Bitterroot Terrace Met',
    lat: 46.6789,
    lon: -114.0484,
    elevationM: 1019,
    aspect: 'W',
    slopeDeg: 4.1,
    hasSoilProbe: false,
    moistureConfidence: 'estimated',
    tempC: 14.6,
    rhPct: 54.1,
    windMps: 2.7,
    precipMm24h: 3.0,
    soilVwcPct: null,
    soilTempC: null,
    observedAt: '2026-05-18T16:00:00Z',
    notes: 'Weather-only ZL6 station (no buried soil probe); moisture inferred from slope, aspect, precip, and NDRE.',
  },
  {
    device_sn: 'z6-00439',
    device_name: 'Baldy Bench Weather',
    lat: 46.7066,
    lon: -114.0312,
    elevationM: 1221,
    aspect: 'SW',
    slopeDeg: 9.4,
    hasSoilProbe: false,
    moistureConfidence: 'estimated',
    tempC: 13.4,
    rhPct: 50.8,
    windMps: 4.2,
    precipMm24h: 3.1,
    soilVwcPct: null,
    soilTempC: null,
    observedAt: '2026-05-18T16:00:00Z',
    notes: 'Weather-only ZL6 station (no buried soil probe); exposed SW bench dries faster than floodplain.',
  },
  {
    device_sn: 'z6-00444',
    device_name: 'Davis Creek Meadow Met',
    lat: 46.7310,
    lon: -114.0416,
    elevationM: 1048,
    aspect: 'NW',
    slopeDeg: 5.8,
    hasSoilProbe: false,
    moistureConfidence: 'estimated',
    tempC: 13.9,
    rhPct: 59.4,
    windMps: 2.3,
    precipMm24h: 3.8,
    soilVwcPct: null,
    soilTempC: null,
    observedAt: '2026-05-18T16:00:00Z',
    notes: 'Weather-only ZL6 station (no buried soil probe) tracking north-boundary cold-air drainage.',
  },
  {
    device_sn: 'z6-00452',
    device_name: 'Upper South Ridge Met',
    lat: 46.6974,
    lon: -114.0068,
    elevationM: 1542,
    aspect: 'S',
    slopeDeg: 18.6,
    hasSoilProbe: false,
    moistureConfidence: 'estimated',
    tempC: 10.6,
    rhPct: 46.3,
    windMps: 5.5,
    precipMm24h: 4.4,
    soilVwcPct: null,
    soilTempC: null,
    observedAt: '2026-05-18T16:00:00Z',
    notes: 'Weather-only ZL6 station (no buried soil probe) on windswept upper south slope.',
  },
  {
    device_sn: 'z6-00461',
    device_name: 'Mount Baldy Summit Wind',
    lat: 46.7168,
    lon: -113.9874,
    elevationM: 1846,
    aspect: 'W',
    slopeDeg: 14.2,
    hasSoilProbe: false,
    moistureConfidence: 'estimated',
    tempC: 7.4,
    rhPct: 52.7,
    windMps: 7.8,
    precipMm24h: 6.2,
    soilVwcPct: null,
    soilTempC: null,
    observedAt: '2026-05-18T16:00:00Z',
    notes: 'High-elevation weather-only ZL6 station near Mount Baldy summit; no soil probe due to rocky scree.',
  },
];

function buildZentraMeasurements(st) {
  const measurements = [
    { measurement_type: 'Air Temperature', value: st.tempC, units: '°C', sensor_name: 'ATMOS 41' },
    { measurement_type: 'Relative Humidity', value: st.rhPct, units: '%', sensor_name: 'ATMOS 41' },
    { measurement_type: 'Wind Speed', value: st.windMps, units: 'm/s', sensor_name: 'ATMOS 41' },
    { measurement_type: 'Precipitation', value: st.precipMm24h, units: 'mm', sensor_name: 'ATMOS 41' },
  ];
  if (st.hasSoilProbe) {
    measurements.push(
      { measurement_type: 'Water Content', value: st.soilVwcPct, units: '% VWC', sensor_name: 'TEROS 12' },
      { measurement_type: 'Soil Temperature', value: st.soilTempC, units: '°C', sensor_name: 'TEROS 12' }
    );
  }
  return measurements;
}

/**
 * 8 GridVeg Botanical & Restoration Plots aligned to samsoe/mpg_data_warehouse.
 * Each plot carries a closed [lon, lat] polygon ring ~180–320 m across.
 */
const RAW_BOTANICAL_PLOTS = [
  {
    id: 'gv-101',
    survey_ID: 'GV-2025-101',
    survey_sequence: '2024-25',
    name: 'South Draw Bluebunch Restoration',
    treatment: 'restored',
    lat: 46.6892,
    lon: -114.0348,
    elevationM: 1148,
    widthM: 260,
    heightM: 220,
    tiltDeg: 14,
    nativeCoverPct: 71.4,
    invasiveCoverPct: 11.2,
    shrubHeightCm: 46,
    dominantSpecies: 'Pseudoroegneria spicata (Bluebunch wheatgrass)',
    surveyYear: 2025,
    notes: 'Drill-seeded native bunchgrass restoration showing sustained knapweed suppression.',
  },
  {
    id: 'gv-102',
    survey_ID: 'GV-2025-102',
    survey_sequence: '2024-25',
    name: 'Floodplain Cottonwood Understory Control',
    treatment: 'control',
    lat: 46.7236,
    lon: -114.0568,
    elevationM: 983,
    widthM: 240,
    heightM: 210,
    tiltDeg: -8,
    nativeCoverPct: 62.8,
    invasiveCoverPct: 19.6,
    shrubHeightCm: 138,
    dominantSpecies: 'Symphoricarpos albus (Common snowberry)',
    surveyYear: 2025,
    notes: 'Unmanipulated riparian benchmark tracking reed canarygrass and snowberry canopy.',
  },
  {
    id: 'gv-103',
    survey_ID: 'GV-2025-103',
    survey_sequence: '2024-25',
    name: 'Lower Bench Cheatgrass Watch',
    treatment: 'invasive-watch',
    lat: 46.6952,
    lon: -114.0442,
    elevationM: 1054,
    widthM: 290,
    heightM: 240,
    tiltDeg: 6,
    nativeCoverPct: 29.5,
    invasiveCoverPct: 48.3,
    shrubHeightCm: 28,
    dominantSpecies: 'Bromus tectorum (Cheatgrass)',
    surveyYear: 2025,
    notes: 'Priority early-spring indaziflam treatment candidate flagged by high annual grass cover.',
  },
  {
    id: 'gv-104',
    survey_ID: 'GV-2025-104',
    survey_sequence: '2024-25',
    name: 'Mid-Slope Ungulate Exclosure',
    treatment: 'exclosure',
    lat: 46.7018,
    lon: -114.0126,
    elevationM: 1458,
    widthM: 210,
    heightM: 195,
    tiltDeg: 18,
    nativeCoverPct: 83.2,
    invasiveCoverPct: 6.4,
    shrubHeightCm: 74,
    dominantSpecies: 'Festuca idahoensis (Idaho fescue)',
    surveyYear: 2025,
    notes: 'Long-term fenced ungulate exclosure demonstrating vigorous native forb and shrub recovery.',
  },
  {
    id: 'gv-105',
    survey_ID: 'GV-2025-105',
    survey_sequence: '2024-25',
    name: 'North Draw Fescue & Lupine Restored',
    treatment: 'restored',
    lat: 46.7186,
    lon: -114.0246,
    elevationM: 1316,
    widthM: 270,
    heightM: 230,
    tiltDeg: -15,
    nativeCoverPct: 76.9,
    invasiveCoverPct: 8.7,
    shrubHeightCm: 58,
    dominantSpecies: 'Festuca idahoensis & Lupinus sericeus',
    surveyYear: 2025,
    notes: 'High-diversity native forb inter-seeding with strong pollinator and elk calf cover.',
  },
  {
    id: 'gv-106',
    survey_ID: 'GV-2024-106',
    survey_sequence: '2023-24',
    name: 'Baldy Bench Leafy Spurge Watch',
    treatment: 'invasive-watch',
    lat: 46.7082,
    lon: -114.0366,
    elevationM: 1172,
    widthM: 300,
    heightM: 250,
    tiltDeg: 10,
    nativeCoverPct: 38.4,
    invasiveCoverPct: 41.2,
    shrubHeightCm: 34,
    dominantSpecies: 'Euphorbia esula (Leafy spurge)',
    surveyYear: 2024,
    notes: 'Active biocontrol flea-beetle release zone monitored annually via Mavic 3M NDRE.',
  },
  {
    id: 'gv-107',
    survey_ID: 'GV-2025-107',
    survey_sequence: '2024-25',
    name: 'Upper Baldy Subalpine Control',
    treatment: 'control',
    lat: 46.7138,
    lon: -113.9964,
    elevationM: 1664,
    widthM: 230,
    heightM: 205,
    tiltDeg: -12,
    nativeCoverPct: 79.1,
    invasiveCoverPct: 5.1,
    shrubHeightCm: 62,
    dominantSpecies: 'Festuca campestris (Rough fescue)',
    surveyYear: 2025,
    notes: 'Intact high-elevation rough fescue reference community near Mount Baldy ridge.',
  },
  {
    id: 'gv-108',
    survey_ID: 'GV-2024-108',
    survey_sequence: '2023-24',
    name: 'Davis Creek Aspen Exclosure',
    treatment: 'exclosure',
    lat: 46.7294,
    lon: -114.0352,
    elevationM: 1126,
    widthM: 220,
    heightM: 190,
    tiltDeg: 5,
    nativeCoverPct: 86.5,
    invasiveCoverPct: 7.3,
    shrubHeightCm: 164,
    dominantSpecies: 'Populus tremuloides (Quaking aspen)',
    surveyYear: 2024,
    notes: 'Fenced aspen clone showing rapid sucker recruitment compared to browsed exterior.',
  },
];

/**
 * 12 Real Emlid Reach RS2 Annual Upland GCPs anchored to real coordinates from
 * samsoe/mpg_aerial_survey/gcp_kmls/upland_gcps_100m.csv (-114.049146, 46.668251 walking
 * north along the 100 m upland transect) + Mount Baldy upper-elevation control points.
 */
const RAW_GCPS = [
  { id: 'gcp-u01', name: 'Upland Transect 01 (South Anchor)', lon: -114.049146, lat: 46.668251, elevationM: 1004.2 },
  { id: 'gcp-u02', name: 'Upland Transect 02 (+100m N)', lon: -114.049092, lat: 46.669151, elevationM: 1007.8 },
  { id: 'gcp-u03', name: 'Upland Transect 03 (+200m N)', lon: -114.049038, lat: 46.670052, elevationM: 1011.4 },
  { id: 'gcp-u04', name: 'Upland Transect 04 (+300m N)', lon: -114.048981, lat: 46.670953, elevationM: 1014.9 },
  { id: 'gcp-u05', name: 'Upland Transect 05 (+400m N)', lon: -114.048914, lat: 46.671854, elevationM: 1018.6 },
  { id: 'gcp-u06', name: 'Upland Transect 06 (+500m N)', lon: -114.048842, lat: 46.672756, elevationM: 1022.1 },
  { id: 'gcp-u07', name: 'Upland Transect 07 (Terrace Mid)', lon: -114.048120, lat: 46.678640, elevationM: 1026.5 },
  { id: 'gcp-u08', name: 'Upland Transect 08 (Bench North)', lon: -114.046280, lat: 46.691420, elevationM: 1044.8 },
  { id: 'gcp-b09', name: 'Baldy Lower Control (South Draw)', lon: -114.028410, lat: 46.691180, elevationM: 1236.4 },
  { id: 'gcp-b10', name: 'Baldy Mid Control (North Bench)', lon: -114.021850, lat: 46.712460, elevationM: 1352.7 },
  { id: 'gcp-b11', name: 'Baldy Upper Saddle Control', lon: -114.002140, lat: 46.709840, elevationM: 1612.3 },
  { id: 'gcp-b12', name: 'Mount Baldy Ridge Summit Control', lon: -113.988620, lat: 46.718240, elevationM: 1848.9 },
];

/**
 * Additional ranch draw/ridge coordinates to round out the unified H3 Res-9 grid
 * to ~36–39 rich hexagons spanning Bitterroot River to Mount Baldy.
 */
const SURROUNDING_H3_ANCHORS = [
  [46.7042, -114.0575], // Bitterroot River central floodplain
  [46.6836, -114.0558], // Lower Bitterroot oxbow
  [46.7182, -114.0472], // Cottonwood bench transition
  [46.6994, -114.0378], // Mid-bench steppe
  [46.6844, -114.0252], // South Draw mid-canyon
  [46.7034, -114.0228], // Central Baldy bench
  [46.7154, -114.0342], // North-west bunchgrass slope
  [46.7252, -114.0268], // North Draw lower conifer
  [46.7068, -114.0062], // Upper bench timberline
  [46.7262, -114.0044], // North Baldy conifer draw
  [46.6922, -113.9984], // Upper South Draw headwaters
  [46.7152, -113.9868], // Mount Baldy west crest
];

function buildBaseDatasets() {
  const trailCameras = RAW_TRAIL_CAMERAS.map((cam) => {
    const totalDetections = sumDetections(cam.detectionsByYear, 2019, 2026);
    const h3Index = latLngToCell(cam.lat, cam.lon, H3_RESOLUTION);
    return {
      ...cam,
      totalDetections,
      filteredDetections: totalDetections,
      filteredSpeciesBreakdown: { ...cam.speciesBreakdown },
      h3Index,
    };
  });

  const weatherStations = RAW_WEATHER_STATIONS.map((st) => {
    const h3Index = latLngToCell(st.lat, st.lon, H3_RESOLUTION);
    return {
      id: st.device_sn,
      ...st,
      h3Index,
      measurements: buildZentraMeasurements(st),
    };
  });

  const botanicalPlots = RAW_BOTANICAL_PLOTS.map((plot) => {
    const { widthM, heightM, tiltDeg, ...rest } = plot;
    const h3Index = latLngToCell(plot.lat, plot.lon, H3_RESOLUTION);
    return {
      ...rest,
      ring: makePlotRing(plot.lon, plot.lat, widthM, heightM, tiltDeg),
      h3Index,
    };
  });

  const gcps = RAW_GCPS.map((g) => ({
    ...g,
    verticalDatum: 'NAVD88',
    crs: 'EPSG:32612',
    surveyedYear: 2025,
    instrument: 'Emlid Reach RS2',
    h3Index: latLngToCell(g.lat, g.lon, H3_RESOLUTION),
  }));

  return { trailCameras, weatherStations, botanicalPlots, gcps };
}

const BASE_DATASETS = buildBaseDatasets();

function buildH3Grid(trailCameras, weatherStations, botanicalPlots, gcps) {
  const cellSet = new Set();

  for (const cam of trailCameras) cellSet.add(cam.h3Index);
  for (const st of weatherStations) cellSet.add(st.h3Index);
  for (const plot of botanicalPlots) cellSet.add(plot.h3Index);
  for (const g of gcps) cellSet.add(g.h3Index);

  for (const [lat, lon] of SURROUNDING_H3_ANCHORS) {
    if (cellSet.size >= 38) break;
    cellSet.add(latLngToCell(lat, lon, H3_RESOLUTION));
  }

  const cells = [];
  for (const h3Index of cellSet) {
    const [lat, lon] = cellToLatLng(h3Index);
    const rawBoundary = cellToBoundary(h3Index, true);
    const boundary = rawBoundary.map(([bLon, bLat]) => [
      Number(bLon.toFixed(6)),
      Number(bLat.toFixed(6)),
    ]);
    // Guarantee closed ring in [lon, lat] GeoJSON order
    const first = boundary[0];
    const last = boundary[boundary.length - 1];
    if (first[0] !== last[0] || first[1] !== last[1]) {
      boundary.push([first[0], first[1]]);
    }

    const trailDetections = trailCameras
      .filter((c) => c.h3Index === h3Index)
      .reduce((acc, c) => acc + c.filteredDetections, 0);

    const probeStations = weatherStations.filter(
      (s) => s.h3Index === h3Index && s.hasSoilProbe && typeof s.soilVwcPct === 'number'
    );
    const soilProbeCount = probeStations.length;
    const meanSoilVwcPct =
      soilProbeCount > 0
        ? Number((probeStations.reduce((acc, s) => acc + s.soilVwcPct, 0) / soilProbeCount).toFixed(1))
        : null;

    const plotCount = botanicalPlots.filter((p) => p.h3Index === h3Index).length;
    const gcpCount = gcps.filter((g) => g.h3Index === h3Index).length;

    const pixel = evaluateRanchPixel('mpg-2025-05-snowmelt', 'ndvi', lon, lat);

    cells.push({
      h3Index,
      resolution: H3_RESOLUTION,
      lat: Number(lat.toFixed(6)),
      lon: Number(lon.toFixed(6)),
      boundary,
      trailDetections,
      meanNdre: pixel.ndre,
      meanNdvi: pixel.ndvi,
      meanChmM: pixel.chmM,
      soilProbeCount,
      meanSoilVwcPct,
      plotCount,
      gcpCount,
    });
  }

  cells.sort((a, b) => a.h3Index.localeCompare(b.h3Index));
  return cells;
}

export function normalizeYearRange(yearStart = 2019, yearEnd = 2026) {
  let yStart = Number.isFinite(Number(yearStart)) ? Math.trunc(Number(yearStart)) : 2019;
  let yEnd = Number.isFinite(Number(yearEnd)) ? Math.trunc(Number(yearEnd)) : 2026;
  yStart = Math.max(2019, Math.min(2026, yStart));
  yEnd = Math.max(2019, Math.min(2026, yEnd));
  if (yStart > yEnd) {
    [yStart, yEnd] = [yEnd, yStart];
  }
  return [yStart, yEnd];
}

export function buildFixtureSnapshot({ yearStart = 2019, yearEnd = 2026, dataMode = 'fixture', fallbackReason = null } = {}) {
  const [yStart, yEnd] = normalizeYearRange(yearStart, yearEnd);

  const trailCameras = BASE_DATASETS.trailCameras.map((cam) => {
    const filteredDetections = sumDetections(cam.detectionsByYear, yStart, yEnd);
    const filteredSpeciesBreakdown = scaleSpeciesBreakdown(
      cam.speciesBreakdown,
      cam.totalDetections,
      filteredDetections
    );
    return {
      ...cam,
      detectionsByYear: { ...cam.detectionsByYear },
      speciesBreakdown: { ...cam.speciesBreakdown },
      filteredDetections,
      filteredSpeciesBreakdown,
    };
  });

  const weatherStations = BASE_DATASETS.weatherStations.map((st) => ({
    ...st,
    measurements: st.measurements.map((m) => ({ ...m })),
  }));

  const botanicalPlots = BASE_DATASETS.botanicalPlots.map((p) => ({
    ...p,
    ring: p.ring.map((pt) => [pt[0], pt[1]]),
  }));

  const gcps = BASE_DATASETS.gcps.map((g) => ({ ...g }));
  const h3Cells = buildH3Grid(trailCameras, weatherStations, botanicalPlots, gcps);

  const soilProbeStations = weatherStations.filter((s) => s.hasSoilProbe).length;
  const filteredTrailDetections = trailCameras.reduce((acc, c) => acc + c.filteredDetections, 0);

  return {
    meta: {
      ranch: 'MPG Ranch',
      region: 'Bitterroot Valley, Western Montana',
      bounds: MPG_RANCH_BOUNDS,
      yearRange: [yStart, yEnd],
      availableYears: AVAILABLE_YEARS,
      dataMode,
      ...(fallbackReason ? { fallbackReason } : {}),
      generatedAt: new Date().toISOString(),
      counts: {
        trailCameras: trailCameras.length,
        filteredTrailDetections,
        weatherStations: weatherStations.length,
        soilProbeStations,
        weatherOnlyStations: weatherStations.length - soilProbeStations,
        botanicalPlots: botanicalPlots.length,
        gcps: gcps.length,
        h3Cells: h3Cells.length,
      },
    },
    bounds: MPG_RANCH_BOUNDS,
    trailCameras,
    weatherStations,
    botanicalPlots,
    gcps,
    h3Cells,
  };
}

/**
 * Optional BigQuery REST adapter invoked only when MPG_BIGQUERY_MODE=bigquery,
 * MPG_BIGQUERY_PROJECT, and MPG_BIGQUERY_DATASET are configured.
 * Queries the configured Zentra ZL6 measurements table and merges live observations
 * into the ranch snapshot, falling back safely to fixtures if credentials are absent.
 */
async function queryBigQueryLatestZentra(env) {
  const project = env.MPG_BIGQUERY_PROJECT;
  const dataset = env.MPG_BIGQUERY_DATASET;
  const token = env.MPG_BIGQUERY_ACCESS_TOKEN;
  const table = env.MPG_BIGQUERY_ZENTRA_TABLE || 'zentra.measurements';

  if (!token) {
    return { live: false, reason: 'MPG_BIGQUERY_ACCESS_TOKEN not configured; serving fixture snapshot.' };
  }

  // Validate identifiers strictly to avoid SQL injection from misconfigured env vars
  const safeId = /^[A-Za-z0-9_.-]+$/;
  if (!safeId.test(project) || !safeId.test(dataset) || !safeId.test(table)) {
    return { live: false, reason: 'Invalid BigQuery identifier characters; falling back to fixtures.' };
  }

  const fullTable = table.includes('.') ? `\`${project}.${table}\`` : `\`${project}.${dataset}.${table}\``;
  const endpoint = `https://bigquery.googleapis.com/bigquery/v2/projects/${encodeURIComponent(project)}/queries`;
  const sql = `
    SELECT device_sn, device_name, measurement_type, value, units, sensor_name, timestamp_utc
    FROM ${fullTable}
    QUALIFY ROW_NUMBER() OVER (PARTITION BY device_sn, measurement_type ORDER BY timestamp_utc DESC) = 1
    LIMIT 128
  `;

  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ query: sql, useLegacySql: false, timeoutMs: 8000 }),
  });

  if (!response.ok) {
    return { live: false, reason: `BigQuery REST returned HTTP ${response.status}; falling back to fixtures.` };
  }

  const payload = await response.json();
  return { live: true, rows: payload.rows || [] };
}

export async function getRanchSnapshot({ yearStart = 2019, yearEnd = 2026, env = process.env } = {}) {
  const bqEnabled =
    env?.MPG_BIGQUERY_MODE === 'bigquery' &&
    Boolean(env?.MPG_BIGQUERY_PROJECT) &&
    Boolean(env?.MPG_BIGQUERY_DATASET);

  if (!bqEnabled) {
    return buildFixtureSnapshot({ yearStart, yearEnd, dataMode: 'fixture' });
  }

  try {
    const bqResult = await queryBigQueryLatestZentra(env);
    if (!bqResult.live) {
      return buildFixtureSnapshot({
        yearStart,
        yearEnd,
        dataMode: 'fixture',
        fallbackReason: bqResult.reason,
      });
    }

    const snapshot = buildFixtureSnapshot({ yearStart, yearEnd, dataMode: 'bigquery' });
    // Merge live Zentra rows into matching stations by device_sn when returned
    if (Array.isArray(bqResult.rows) && bqResult.rows.length > 0) {
      const stationMap = new Map(snapshot.weatherStations.map((s) => [s.device_sn, s]));
      for (const row of bqResult.rows) {
        const fields = row.f || [];
        const sn = fields[0]?.v;
        const mType = fields[2]?.v;
        const val = Number(fields[3]?.v);
        const ts = fields[6]?.v;
        const st = stationMap.get(sn);
        if (!st || !Number.isFinite(val)) continue;
        if (ts) st.observedAt = ts;
        if (mType === 'Air Temperature') st.tempC = val;
        else if (mType === 'Relative Humidity') st.rhPct = val;
        else if (mType === 'Wind Speed') st.windMps = val;
        else if (mType === 'Precipitation') st.precipMm24h = val;
        else if (mType === 'Water Content' && st.hasSoilProbe) st.soilVwcPct = val;
        else if (mType === 'Soil Temperature' && st.hasSoilProbe) st.soilTempC = val;
      }
    }
    return snapshot;
  } catch (err) {
    return buildFixtureSnapshot({
      yearStart,
      yearEnd,
      dataMode: 'fixture',
      fallbackReason: `BigQuery adapter error (${err.message}); serving fixture snapshot.`,
    });
  }
}

export function getRanchStatus(env = process.env) {
  const bigQueryConfigured =
    env?.MPG_BIGQUERY_MODE === 'bigquery' &&
    Boolean(env?.MPG_BIGQUERY_PROJECT) &&
    Boolean(env?.MPG_BIGQUERY_DATASET);

  return {
    ok: true,
    service: 'mpg-ranch-api',
    ranch: 'MPG Ranch',
    dataMode: bigQueryConfigured ? 'bigquery' : 'fixture',
    bigQueryConfigured,
    bounds: MPG_RANCH_BOUNDS,
    availableYears: AVAILABLE_YEARS,
    datasets: {
      trailCameras: BASE_DATASETS.trailCameras.length,
      weatherStations: BASE_DATASETS.weatherStations.length,
      soilProbeStations: BASE_DATASETS.weatherStations.filter((s) => s.hasSoilProbe).length,
      weatherOnlyStations: BASE_DATASETS.weatherStations.filter((s) => !s.hasSoilProbe).length,
      botanicalPlots: BASE_DATASETS.botanicalPlots.length,
      gcps: BASE_DATASETS.gcps.length,
    },
  };
}

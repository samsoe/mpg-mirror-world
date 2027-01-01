import { createInputLayer, smoothTowards } from './explore/input.js';

const DEFAULT_CLEARANCE_M = 2;
const DEFAULT_SPEED = 4;
const LOOKAHEAD_M = [8, 16, 24];

export function readCameraPose(map) {
  const transform = map.transform;
  const camera = transform.getCameraLngLat();
  const altitude = transform.getCameraAltitude();
  const pitch = map.getPitch();
  const bearing = map.getBearing();
  const terrain = map.queryTerrainElevation([camera.lng, camera.lat]);
  const terrainElev = Number.isFinite(terrain) ? terrain : transform.elevation || 0;
  return {
    lng: camera.lng,
    lat: camera.lat,
    altitude,
    bearing,
    pitch,
    terrainElev,
    heightAboveTerrain: altitude - terrainElev,
  };
}

function applyPose(map, pose) {
  const options = map.calculateCameraOptionsFromCameraLngLatAltRotation(
    [pose.lng, pose.lat],
    pose.altitude,
    pose.bearing,
    pose.pitch,
    0
  );
  map.jumpTo(options);
}

function terrainFloor(map, pose, clearanceM) {
  let highest = Number.isFinite(pose.terrainElev) ? pose.terrainElev : -Infinity;
  const bearingRad = (pose.bearing * Math.PI) / 180;
  const metersPerDegLon = 111320 * Math.cos((pose.lat * Math.PI) / 180);
  for (const dist of LOOKAHEAD_M) {
    const lng = pose.lng + (Math.sin(bearingRad) * dist) / metersPerDegLon;
    const lat = pose.lat + (Math.cos(bearingRad) * dist) / 110540;
    const elev = map.queryTerrainElevation([lng, lat]);
    if (Number.isFinite(elev)) highest = Math.max(highest, elev);
  }
  return highest + clearanceM;
}

export function clampCameraAboveTerrain(map, clearanceM = DEFAULT_CLEARANCE_M) {
  if (!map.getTerrain()) return readCameraPose(map);
  const pose = readCameraPose(map);
  const floor = terrainFloor(map, pose, clearanceM);
  if (!Number.isFinite(floor) || pose.altitude >= floor) return pose;
  pose.altitude = floor;
  applyPose(map, pose);
  return readCameraPose(map);
}

export function createMapFly(map, canvas, options = {}) {
  const clearanceM = options.clearanceM ?? DEFAULT_CLEARANCE_M;
  let flySpeed = options.flySpeed ?? DEFAULT_SPEED;
  let enabled = false;
  let frame = 0;
  let lastTime = 0;
  let vx = 0;
  let vy = 0;
  let vz = 0;
  const input = createInputLayer(canvas);
  let clamping = false;

  function setSpeed(next) {
    flySpeed = Math.max(1, Math.min(10, Number(next) || DEFAULT_SPEED));
    return flySpeed;
  }

  function tick(now) {
    if (!enabled) return;
    const dt = Math.min(0.05, (now - lastTime) / 1000 || 0.016);
    lastTime = now;
    const actions = input.sample();
    const pose = readCameraPose(map);
    const boost = actions.speed ? 2.2 : 1;
    const speed = (18 + flySpeed * 16) * boost;
    const bearingRad = (pose.bearing * Math.PI) / 180;
    const wishX = (Math.sin(bearingRad) * actions.moveY + Math.cos(bearingRad) * actions.moveX) * speed;
    const wishY = (Math.cos(bearingRad) * actions.moveY - Math.sin(bearingRad) * actions.moveX) * speed;
    vx = smoothTowards(vx, wishX, dt, 7);
    vy = smoothTowards(vy, wishY, dt, 7);
    const climb = (actions.climb - actions.descend) * speed * 0.55;
    vz = smoothTowards(vz, climb, dt, 6);

    pose.bearing = (pose.bearing + actions.lookX * 42 * dt + 360) % 360;
    pose.pitch = Math.max(0, Math.min(map.getMaxPitch(), pose.pitch + actions.lookY * 32 * dt));

    const metersPerDegLon = 111320 * Math.cos((pose.lat * Math.PI) / 180);
    pose.lng += (vx * dt) / metersPerDegLon;
    pose.lat += (vy * dt) / 110540;
    pose.altitude += vz * dt;

    const floor = terrainFloor(map, pose, clearanceM);
    if (Number.isFinite(floor)) {
      pose.altitude = Math.max(pose.altitude, floor);
    }
    applyPose(map, pose);
    frame = requestAnimationFrame(tick);
  }

  function setEnabled(next) {
    enabled = Boolean(next);
    if (enabled) {
      lastTime = performance.now();
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(tick);
    } else {
      cancelAnimationFrame(frame);
      frame = 0;
      vx = 0;
      vy = 0;
      vz = 0;
    }
    canvas.style.cursor = enabled ? 'grab' : '';
    return enabled;
  }

  function onMove() {
    if (clamping || enabled) return;
    clamping = true;
    try {
      clampCameraAboveTerrain(map, clearanceM);
    } finally {
      clamping = false;
    }
  }

  map.on('move', onMove);

  return {
    setEnabled,
    isEnabled: () => enabled,
    setSpeed,
    getSpeed: () => flySpeed,
    getClearance: () => clearanceM,
    readPose: () => readCameraPose(map),
    clamp: () => clampCameraAboveTerrain(map, clearanceM),
    dispose() {
      setEnabled(false);
      map.off('move', onMove);
      input.dispose();
    },
  };
}


import * as THREE from 'three/webgpu';
import { SkyMesh } from 'three/addons/objects/SkyMesh.js';
import { loadRanchHeightfield } from './heightfield.js';
import { buildTerrainChunks } from './terrain.js';
import { placeTrees } from './trees.js';
import { createInputLayer, smoothTowards } from './input.js';

const EYE_HEIGHT = 1.8;
const FLY_START_CLEARANCE = 220;

function makeTreeMeshes(trees) {
  const foliageGeo = new THREE.ConeGeometry(3.2, 11, 6);
  foliageGeo.translate(0, 7.2, 0);
  const trunkGeo = new THREE.CylinderGeometry(0.45, 0.7, 3.4, 5);
  trunkGeo.translate(0, 1.7, 0);
  const foliageMat = new THREE.MeshStandardMaterial({ color: 0x2f6a3a, roughness: 0.86 });
  const trunkMat = new THREE.MeshStandardMaterial({ color: 0x5a4030, roughness: 0.9 });
  const foliage = new THREE.InstancedMesh(foliageGeo, foliageMat, Math.max(1, trees.length));
  const trunks = new THREE.InstancedMesh(trunkGeo, trunkMat, Math.max(1, trees.length));
  foliage.count = trees.length;
  trunks.count = trees.length;
  const dummy = new THREE.Object3D();
  trees.forEach((tree, i) => {
    dummy.position.set(tree.x, tree.y, tree.z);
    dummy.rotation.set(0, tree.yaw, 0);
    dummy.scale.setScalar(tree.scale);
    dummy.updateMatrix();
    foliage.setMatrixAt(i, dummy.matrix);
    trunks.setMatrixAt(i, dummy.matrix);
  });
  foliage.instanceMatrix.needsUpdate = true;
  trunks.instanceMatrix.needsUpdate = true;
  foliage.castShadow = false;
  trunks.castShadow = false;
  const group = new THREE.Group();
  group.name = 'trees';
  group.add(trunks, foliage);
  return group;
}

function replaceCanvas(oldCanvas) {
  const next = oldCanvas.cloneNode(false);
  oldCanvas.replaceWith(next);
  return next;
}

async function createRenderer(canvas, forceWebGL) {
  const renderer = new THREE.WebGPURenderer({
    canvas,
    antialias: true,
    alpha: false,
    forceWebGL,
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
  renderer.setSize(canvas.clientWidth || window.innerWidth, canvas.clientHeight || window.innerHeight, false);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  await renderer.init();
  return renderer;
}

function canvasLooksBlank(canvas) {
  try {
    const copy = document.createElement('canvas');
    copy.width = 48;
    copy.height = 27;
    const ctx = copy.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(canvas, 0, 0, 48, 27);
    const data = ctx.getImageData(0, 0, 48, 27).data;
    let min = 255;
    let max = 0;
    for (let i = 0; i < data.length; i += 4) {
      const y = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
      if (y < min) min = y;
      if (y > max) max = y;
    }
    return max - min < 6;
  } catch {
    return false;
  }
}

function watchGpuErrors(renderer) {
  const errors = [];
  const device = renderer.backend?.device;
  if (device && typeof device.addEventListener === 'function') {
    device.addEventListener('uncapturederror', (event) => {
      errors.push(event.error?.message || 'webgpu error');
    });
  }
  return errors;
}

export async function createExploreScene(canvas, options = {}) {
  const chunkCount = Number(options.chunkCount) || 6;
  const segments = Number(options.segments) || 32;
  const treeCount = Number(options.treeCount) || 800;
  const treeSeed = Number(options.treeSeed) || 17;

  const forceWebGL = new URLSearchParams(window.location.search).get('webgl') === '1';
  let activeCanvas = canvas;
  let renderer;
  try {
    renderer = await createRenderer(activeCanvas, forceWebGL);
  } catch {
    activeCanvas = replaceCanvas(activeCanvas);
    renderer = await createRenderer(activeCanvas, true);
  }
  let gpuErrors = watchGpuErrors(renderer);
  let backend = renderer.backend?.isWebGPUBackend ? 'webgpu' : 'webgl2';

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(68, 1, 0.4, 24000);
  const heightfield = await loadRanchHeightfield({ zoom: 13 });
  const terrain = buildTerrainChunks(heightfield, { chunkCount, segments });
  scene.add(terrain.group);

  const trees = placeTrees({
    seed: treeSeed,
    count: treeCount,
    slopeLimitDeg: 28,
    sampleHeight: (x, z) => heightfield.sampleLocal(x, z),
    minX: heightfield.frame.minX + 40,
    maxX: heightfield.frame.maxX - 40,
    minZ: heightfield.frame.minZ + 40,
    maxZ: heightfield.frame.maxZ - 40,
    minElevation: heightfield.minH + 12,
    maxElevation: heightfield.maxH - 40,
  });
  const treeGroup = makeTreeMeshes(trees);
  scene.add(treeGroup);

  const sky = new SkyMesh();
  sky.scale.setScalar(18000);
  scene.add(sky);
  const sun = new THREE.Vector3();
  const phi = THREE.MathUtils.degToRad(62);
  const theta = THREE.MathUtils.degToRad(148);
  sun.setFromSphericalCoords(1, phi, theta);
  sky.sunPosition.value.copy(sun);

  const hemi = new THREE.HemisphereLight(0xc9ddf2, 0x3d4a32, 0.72);
  const sunLight = new THREE.DirectionalLight(0xfff1d6, 1.35);
  sunLight.position.copy(sun).multiplyScalar(4000);
  scene.add(hemi, sunLight);

  scene.fog = new THREE.FogExp2(0xb7c6c0, 0.00018);
  scene.background = new THREE.Color(0xb7c6c0);

  const ground0 = heightfield.sampleLocal(0, 0);
  const state = {
    mode: 'fly',
    yaw: 0.4,
    pitch: -0.28,
    x: 0,
    y: ground0 + FLY_START_CLEARANCE,
    z: 0,
    vx: 0,
    vy: 0,
    vz: 0,
    layersVisible: true,
  };

  let lastTime = performance.now();
  let frameTimeMs = 0;
  let frameIntervalMs = 0;
  let triangles = 0;
  let running = true;
  let frames = 0;

  function resize() {
    const width = activeCanvas.clientWidth || window.innerWidth;
    const height = activeCanvas.clientHeight || window.innerHeight;
    camera.aspect = width / Math.max(1, height);
    camera.updateProjectionMatrix();
    renderer.setSize(width, height, false);
  }
  resize();
  window.addEventListener('resize', resize);

  function applyCamera() {
    camera.position.set(state.x, state.y, state.z);
    const look = new THREE.Vector3(
      Math.sin(state.yaw) * Math.cos(state.pitch),
      Math.sin(state.pitch),
      -Math.cos(state.yaw) * Math.cos(state.pitch)
    );
    camera.lookAt(state.x + look.x, state.y + look.y, state.z + look.z);
  }
  applyCamera();

  if (backend === 'webgpu') {
    const onError = (event) => {
      gpuErrors.push(event.message || 'webgpu error');
    };
    window.addEventListener('error', onError);
    try {
      renderer.render(scene, camera);
      await new Promise((resolve) => setTimeout(resolve, 80));
    } catch (err) {
      gpuErrors.push(err.message || String(err));
    }
    window.removeEventListener('error', onError);
    if (gpuErrors.length > 0 || canvasLooksBlank(activeCanvas)) {
      renderer.setAnimationLoop(null);
      renderer.dispose();
      activeCanvas = replaceCanvas(activeCanvas);
      try {
        renderer = await createRenderer(activeCanvas, true);
      } catch {
        activeCanvas = replaceCanvas(activeCanvas);
        renderer = await createRenderer(activeCanvas, true);
      }
      gpuErrors = [];
      backend = 'webgl2';
      applyCamera();
      renderer.render(scene, camera);
    }
  }

  const input = createInputLayer(activeCanvas);

  function tick(now) {
    if (!running) return;
    frameIntervalMs = now - lastTime;
    const dt = Math.min(0.05, frameIntervalMs / 1000);
    lastTime = now;
    const actions = input.sample();
    if (actions.modeSwitch) {
      state.mode = state.mode === 'fly' ? 'walk' : 'fly';
      if (state.mode === 'walk') {
        state.y = heightfield.sampleLocal(state.x, state.z) + EYE_HEIGHT;
        state.vy = 0;
      }
    }
    if (actions.layerToggle) {
      state.layersVisible = !state.layersVisible;
      treeGroup.visible = state.layersVisible;
    }

    state.yaw -= actions.lookX * 1.8 * dt * 8;
    state.pitch -= actions.lookY * 1.4 * dt * 8;
    state.pitch = Math.max(-1.35, Math.min(1.2, state.pitch));

    const boost = actions.speed ? 2.4 : 1;
    const speed = (state.mode === 'fly' ? 78 : 14) * boost;
    const wishX = (Math.sin(state.yaw) * actions.moveY + Math.cos(state.yaw) * actions.moveX) * speed;
    const wishZ = (-Math.cos(state.yaw) * actions.moveY + Math.sin(state.yaw) * actions.moveX) * speed;
    state.vx = smoothTowards(state.vx, wishX, dt, 7);
    state.vz = smoothTowards(state.vz, wishZ, dt, 7);
    state.x += state.vx * dt;
    state.z += state.vz * dt;

    const ground = heightfield.sampleLocal(state.x, state.z);
    if (state.mode === 'walk') {
      state.y = ground + EYE_HEIGHT;
      state.vy = 0;
    } else {
      const climb = (actions.climb - actions.descend) * 42 * boost;
      state.vy = smoothTowards(state.vy, climb, dt, 6);
      state.y += state.vy * dt;
      const minY = ground + 4;
      if (state.y < minY) {
        state.y = minY;
        state.vy = 0;
      }
    }

    applyCamera();
    triangles = terrain.updateLod(camera.position);
    const t0 = performance.now();
    renderer.render(scene, camera);
    frameTimeMs = performance.now() - t0;
    frames += 1;

    const stats = {
      ready: frames >= 2,
      backend,
      frameTimeMs,
      frameIntervalMs,
      frames,
      triangles,
      treeCount: trees.length,
      chunkCount,
      segments,
      mode: state.mode,
      layersVisible: state.layersVisible,
    };
    window.__MIRROR_WORLD_EXPLORE__ = stats;
  }

  renderer.setAnimationLoop(tick);

  return {
    backend,
    canvas: activeCanvas,
    heightfield,
    getStats() {
      return window.__MIRROR_WORLD_EXPLORE__;
    },
    toggleMode() {
      state.mode = state.mode === 'fly' ? 'walk' : 'fly';
      if (state.mode === 'walk') {
        state.y = heightfield.sampleLocal(state.x, state.z) + EYE_HEIGHT;
        state.vy = 0;
      }
    },
    toggleLayers() {
      state.layersVisible = !state.layersVisible;
      treeGroup.visible = state.layersVisible;
    },
    dispose() {
      running = false;
      renderer.setAnimationLoop(null);
      window.removeEventListener('resize', resize);
      input.dispose();
      renderer.dispose();
    },
  };
}

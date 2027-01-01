import * as THREE from 'three/webgpu';

function colorFor(height, slope, minH, maxH, target) {
  const t = (height - minH) / Math.max(1, maxH - minH);
  const rock = Math.min(1, Math.max(0, (slope - 18) / 22));
  const high = Math.min(1, Math.max(0, (t - 0.72) / 0.28));
  const grass = new THREE.Color().setRGB(0.28 + t * 0.08, 0.42 + (1 - t) * 0.08, 0.22);
  const stone = new THREE.Color().setRGB(0.45, 0.42, 0.36);
  const peak = new THREE.Color().setRGB(0.62, 0.6, 0.52);
  target.copy(grass).lerp(stone, rock).lerp(peak, high * 0.65);
  const shade = 0.78 + 0.22 * (1 - rock);
  target.multiplyScalar(shade);
}

function buildChunkGeometry({
  heightfield,
  originX,
  originZ,
  sizeX,
  sizeZ,
  segments,
}) {
  const verts = segments + 1;
  const positions = new Float32Array(verts * verts * 3);
  const colors = new Float32Array(verts * verts * 3);
  const normals = new Float32Array(verts * verts * 3);
  const color = new THREE.Color();
  const eps = Math.max(sizeX, sizeZ) / segments;

  for (let iz = 0; iz < verts; iz += 1) {
    for (let ix = 0; ix < verts; ix += 1) {
      const i = iz * verts + ix;
      const x = originX + (ix / segments) * sizeX;
      const z = originZ + (iz / segments) * sizeZ;
      const y = heightfield.sampleLocal(x, z);
      positions[i * 3] = x;
      positions[i * 3 + 1] = y;
      positions[i * 3 + 2] = z;

      const hL = heightfield.sampleLocal(x - eps, z);
      const hR = heightfield.sampleLocal(x + eps, z);
      const hD = heightfield.sampleLocal(x, z - eps);
      const hU = heightfield.sampleLocal(x, z + eps);
      const dx = (hR - hL) / (2 * eps);
      const dz = (hU - hD) / (2 * eps);
      const nx = -dx;
      const ny = 1;
      const nz = -dz;
      const len = Math.hypot(nx, ny, nz) || 1;
      normals[i * 3] = nx / len;
      normals[i * 3 + 1] = ny / len;
      normals[i * 3 + 2] = nz / len;
      const slope = (Math.atan(Math.hypot(dx, dz)) * 180) / Math.PI;
      colorFor(y, slope, heightfield.minH, heightfield.maxH, color);
      colors[i * 3] = color.r;
      colors[i * 3 + 1] = color.g;
      colors[i * 3 + 2] = color.b;
    }
  }

  const indices = [];
  for (let iz = 0; iz < segments; iz += 1) {
    for (let ix = 0; ix < segments; ix += 1) {
      const a = iz * verts + ix;
      const b = a + 1;
      const c = a + verts;
      const d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geometry.setIndex(indices);
  geometry.computeBoundingSphere();
  return geometry;
}

export function lodSegments(baseSegments, distance, chunkSize) {
  if (distance < chunkSize * 1.6) return baseSegments;
  if (distance < chunkSize * 3.2) return Math.max(8, Math.round(baseSegments / 2));
  return Math.max(4, Math.round(baseSegments / 4));
}

export function buildTerrainChunks(heightfield, { chunkCount = 6, segments = 32 } = {}) {
  const { frame } = heightfield;
  const sizeX = frame.widthM / chunkCount;
  const sizeZ = frame.depthM / chunkCount;
  const material = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.92,
    metalness: 0.02,
    flatShading: false,
  });
  const group = new THREE.Group();
  group.name = 'terrain';
  const chunks = [];

  for (let cz = 0; cz < chunkCount; cz += 1) {
    for (let cx = 0; cx < chunkCount; cx += 1) {
      const originX = frame.minX + cx * sizeX;
      const originZ = frame.minZ + cz * sizeZ;
      const lods = {};
      const levels = [segments, Math.max(8, Math.round(segments / 2)), Math.max(4, Math.round(segments / 4))];
      for (const level of levels) {
        if (lods[level]) continue;
        const mesh = new THREE.Mesh(
          buildChunkGeometry({
            heightfield,
            originX,
            originZ,
            sizeX,
            sizeZ,
            segments: level,
          }),
          material
        );
        mesh.visible = level === segments;
        mesh.castShadow = false;
        mesh.receiveShadow = true;
        group.add(mesh);
        lods[level] = mesh;
      }
      chunks.push({
        cx,
        cz,
        originX,
        originZ,
        sizeX,
        sizeZ,
        centerX: originX + sizeX / 2,
        centerZ: originZ + sizeZ / 2,
        lods,
        current: segments,
      });
    }
  }

  function updateLod(cameraPosition) {
    let triangles = 0;
    const chunkSize = Math.max(sizeX, sizeZ);
    for (const chunk of chunks) {
      const dx = cameraPosition.x - chunk.centerX;
      const dz = cameraPosition.z - chunk.centerZ;
      const dist = Math.hypot(dx, dz);
      const want = lodSegments(segments, dist, chunkSize);
      if (want !== chunk.current) {
        for (const [level, mesh] of Object.entries(chunk.lods)) {
          mesh.visible = Number(level) === want;
        }
        chunk.current = want;
      }
      const mesh = chunk.lods[chunk.current];
      triangles += mesh.geometry.index.count / 3;
    }
    return triangles;
  }

  function triangleCount() {
    let triangles = 0;
    for (const chunk of chunks) {
      triangles += chunk.lods[chunk.current].geometry.index.count / 3;
    }
    return triangles;
  }

  return { group, chunks, material, updateLod, triangleCount, sizeX, sizeZ };
}

import type { Manifold, ManifoldToplevel } from 'manifold-3d';
import { Box3, Triangle, Vector3 } from 'three';
import { COARSER_DETAIL, type RemeshSettings } from '../core/remeshSettings';
import type { GameModel, GameModelTexture, SurfaceMesh } from '../gameData/provider';
import { alphaSignedDistance, buildAlphaMask, isAlphaOpaque, type AlphaMask, type MaskedAlphaMask } from './alphaMask';
import { hasCoincidentVertices, partCount, positionsOf } from './manifold';
import { marchingCubes, type VoxelGrid } from './marchingCubes';
import { smoothMesh } from './smoothMesh';

// Offset both sides so a sheet still spans three samples at the default detail.
const RADIUS = 1.5;
const BAND = RADIUS + 1;
const MAX_SAMPLES = 200_000_000;
// The field and flood queue use eight bytes per sample. Reserve room for extraction and WASM.
const WORKING_BYTES_PER_SAMPLE = 24;

type TriangleMasks = Array<AlphaMask | null> | null;

interface MaskedMesh {
  mesh: SurfaceMesh;
  masks: TriangleMasks;
}

export interface SolidifyOptions {
  /** Keep detached alpha-masked parts whose lowest point sits within this band above the solid's bottom (for multi-card Props). */
  groundBandMm?: number;
}

/** Rebuild a Figure or Prop in print space. Check connectivity after fusion. */
export function solidify(
  wasm: ManifoldToplevel,
  gameModel: Pick<GameModel, 'meshes' | 'textures'>,
  printScale: number,
  { voxelMm, smoothing }: RemeshSettings,
  options?: SolidifyOptions,
): Manifold {
  const { Manifold, Mesh } = wasm;
  try {
    const source: SurfaceMesh[] = smoothing
      ? gameModel.meshes.map((mesh) => smoothMesh(mesh, printScale))
      : gameModel.meshes;
    const { grid, parts: maskedMeshes, hasAlphaCutout } = distanceField(source, gameModel.textures, printScale, voxelMm);
    const { positions, indices } = marchingCubes(grid);
    const raw = new Manifold(new Mesh({ numProp: 3, vertProperties: positions, triVerts: indices }));
    let cleaned = raw;
    let keepCleaned = false;
    try {
      if (raw.status() !== 'NoError' || raw.isEmpty()) throw new Error('No printable surface was found.');
      if (hasAlphaCutout) {
        cleaned = pruneAlphaIslands(wasm, raw, maskedMeshes, printScale, voxelMm, options?.groundBandMm);
      }
      const result = simplifySurface(cleaned, voxelMm);
      keepCleaned = result === cleaned;
      return result;
    } finally {
      if (!keepCleaned) cleaned.delete();
      if (cleaned !== raw) raw.delete();
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`Could not solidify the Game Model. ${reason} ${COARSER_DETAIL}`, { cause: error });
  }
}

/**
 * Drop detached droplets that come solely from alpha-masked cards (for example
 * sub-voxel strand tips or isolated alpha flecks), while preserving any component
 * backed by opaque geometry (or grounded for Base fusion) so genuinely disconnected
 * parts are still rejected.
 */
function pruneAlphaIslands(
  wasm: ManifoldToplevel,
  surface: Manifold,
  maskedMeshes: MaskedMesh[],
  printScale: number,
  voxelMm: number,
  groundBandMm?: number,
): Manifold {
  const components = surface.decompose();
  if (components.length <= 1) {
    for (const component of components) component.delete();
    return surface;
  }

  let largestIndex = 0;
  let largestVolume = -Infinity;
  for (let i = 0; i < components.length; i++) {
    const vol = components[i]!.volume();
    if (vol > largestVolume) {
      largestVolume = vol;
      largestIndex = i;
    }
  }

  const hasOpaqueTriangles = maskedMeshes.some(({ mesh, masks }) => (
    masks ? masks.some((mask) => mask === null) : mesh.indices.length >= 3
  ));
  const groundLimit = groundBandMm !== undefined ? surface.boundingBox().min[2] + groundBandMm : -Infinity;
  // Opaque triangles thicken to RADIUS voxels; allow 0.01 voxels for marching-cubes edge clamping.
  const marginMm = (RADIUS + 0.01) * voxelMm;
  const kept: Manifold[] = [];
  const dropped: Manifold[] = [];
  try {
    for (let i = 0; i < components.length; i++) {
      const component = components[i]!;
      const keep = i === largestIndex
        || component.boundingBox().min[2] <= groundLimit
        || (hasOpaqueTriangles && touchesOpaqueTriangle(component, maskedMeshes, printScale, marginMm));
      if (keep) kept.push(component);
      else dropped.push(component);
    }
    if (kept.length === components.length) {
      for (const component of components) component.delete();
      return surface;
    }
    if (kept.length === 1) {
      for (const component of dropped) component.delete();
      return kept[0]!;
    }
    const combined = wasm.Manifold.union(kept);
    for (const component of components) component.delete();
    return combined;
  } catch (error) {
    for (const component of components) component.delete();
    throw error;
  }
}

function touchesOpaqueTriangle(
  component: Manifold,
  maskedMeshes: MaskedMesh[],
  printScale: number,
  marginMm: number,
): boolean {
  const { min, max } = component.boundingBox();
  const minX = min[0] - marginMm;
  const minY = min[1] - marginMm;
  const minZ = min[2] - marginMm;
  const maxX = max[0] + marginMm;
  const maxY = max[1] + marginMm;
  const maxZ = max[2] + marginMm;
  const marginSq = marginMm * marginMm;

  const verts = positionsOf(component.getMesh());
  const tri = new Triangle();
  const vertex = new Vector3();
  const closest = new Vector3();

  for (const { mesh: { positions, indices }, masks } of maskedMeshes) {
    for (let i = 0; i < indices.length; i += 3) {
      if (masks && masks[i / 3] !== null) continue;
      const a = indices[i]! * 3;
      const b = indices[i + 1]! * 3;
      const c = indices[i + 2]! * 3;
      const ax = positions[a]! * printScale;
      const ay = positions[a + 1]! * printScale;
      const az = positions[a + 2]! * printScale;
      const bx = positions[b]! * printScale;
      const by = positions[b + 1]! * printScale;
      const bz = positions[b + 2]! * printScale;
      const cx = positions[c]! * printScale;
      const cy = positions[c + 1]! * printScale;
      const cz = positions[c + 2]! * printScale;

      const tMinX = Math.min(ax, bx, cx);
      const tMaxX = Math.max(ax, bx, cx);
      if (tMaxX < minX || tMinX > maxX) continue;
      const tMinY = Math.min(ay, by, cy);
      const tMaxY = Math.max(ay, by, cy);
      if (tMaxY < minY || tMinY > maxY) continue;
      const tMinZ = Math.min(az, bz, cz);
      const tMaxZ = Math.max(az, bz, cz);
      if (tMaxZ < minZ || tMinZ > maxZ) continue;

      tri.a.set(ax, ay, az);
      tri.b.set(bx, by, bz);
      tri.c.set(cx, cy, cz);
      const vMinX = tMinX - marginMm;
      const vMaxX = tMaxX + marginMm;
      const vMinY = tMinY - marginMm;
      const vMaxY = tMaxY + marginMm;
      const vMinZ = tMinZ - marginMm;
      const vMaxZ = tMaxZ + marginMm;
      for (let v = 0; v < verts.length; v += 3) {
        const vx = verts[v]!;
        const vy = verts[v + 1]!;
        const vz = verts[v + 2]!;
        if (vx < vMinX || vx > vMaxX || vy < vMinY || vy > vMaxY || vz < vMinZ || vz > vMaxZ) continue;
        vertex.set(vx, vy, vz);
        tri.closestPointToPoint(vertex, closest);
        if (closest.distanceToSquared(vertex) <= marginSq) return true;
      }
    }
  }
  return false;
}

function simplifySurface(surface: Manifold, voxelMm: number): Manifold {
  let rawParts: number | undefined;
  // Collapse redundant triangles on flat regions with a sub-voxel tolerance in mm.
  for (const tolerance of [voxelMm / 5, voxelMm / 10]) {
    const simplified = surface.simplify(tolerance);
    let keep = false;
    try {
      if (
        simplified.status() === 'NoError'
        && !simplified.isEmpty()
        && !hasCoincidentVertices(positionsOf(simplified.getMesh()))
      ) {
        rawParts ??= partCount(surface);
        if (partCount(simplified) === rawParts) {
          keep = true;
          return simplified;
        }
      }
    } finally {
      // Narrow creases can collapse to touching edges or split shells. Try finer detail.
      if (!keep) simplified.delete();
    }
  }
  return surface;
}

function masksForMesh(
  mesh: SurfaceMesh,
  textures: GameModelTexture[] | undefined,
  cache: Map<number, AlphaMask>,
): TriangleMasks {
  const { uvs, materialGroups, indices } = mesh;
  if (!textures?.length || !uvs || !materialGroups?.length) return null;
  const triCount = Math.floor(indices.length / 3);
  let masks: TriangleMasks = null;
  for (const group of materialGroups) {
    if (!group.alphaTest || group.textureIndex < 0 || group.textureIndex >= textures.length) continue;
    let mask = cache.get(group.textureIndex);
    if (!mask) {
      mask = buildAlphaMask(textures[group.textureIndex]!);
      cache.set(group.textureIndex, mask);
    }
    if (mask.kind === 'opaque') continue;
    masks ??= new Array<AlphaMask | null>(triCount).fill(null);
    const start = Math.max(0, Math.floor(group.start / 3));
    const end = Math.min(triCount, Math.floor((group.start + group.count) / 3));
    for (let t = start; t < end; t++) masks[t] = mask;
  }
  return masks;
}

function distanceField(
  meshes: SurfaceMesh[], textures: GameModelTexture[] | undefined, printScale: number, voxelMm: number,
): { grid: VoxelGrid; parts: MaskedMesh[]; hasAlphaCutout: boolean } {
  const voxelsPerYard = printScale / voxelMm;
  const maskCache = new Map<number, AlphaMask>();
  const parts: MaskedMesh[] = meshes.map((mesh) => ({ mesh, masks: masksForMesh(mesh, textures, maskCache) }));
  const hasAlphaCutout = parts.some(({ masks }) => masks !== null);
  const bounds = new Box3();
  const point = new Vector3();
  for (const { mesh: { positions, indices }, masks } of parts) {
    for (let i = 0; i < indices.length; i += 3) {
      if (masks?.[i / 3]?.kind === 'transparent') continue;
      bounds.expandByPoint(point.fromArray(positions, indices[i]! * 3));
      bounds.expandByPoint(point.fromArray(positions, indices[i + 1]! * 3));
      bounds.expandByPoint(point.fromArray(positions, indices[i + 2]! * 3));
    }
  }
  if (bounds.isEmpty()) throw new Error('The Game Model has no triangles to solidify.');
  const origin = bounds.min.clone().multiplyScalar(voxelsPerYard).floor().addScalar(-Math.ceil(BAND));
  const size = bounds.max.clone().multiplyScalar(voxelsPerYard).ceil().sub(origin).addScalar(Math.ceil(BAND) + 1);
  const samples = size.x * size.y * size.z;
  const memoryBudget = process.availableMemory() / WORKING_BYTES_PER_SAMPLE;
  if (!Number.isSafeInteger(samples) || samples > Math.min(MAX_SAMPLES, memoryBudget)) {
    throw new Error('The voxel grid exceeds the memory limit.');
  }
  const grid: VoxelGrid = {
    field: new Float32Array(samples).fill(BAND),
    size, origin, voxelMm,
  };
  const triangle = new Triangle();
  for (const { mesh: { positions, indices, uvs }, masks } of parts) {
    const vertex = (v: Vector3, i: number) =>
      v.fromArray(positions, indices[i]! * 3).multiplyScalar(voxelsPerYard).sub(origin);
    for (let i = 0; i < indices.length; i += 3) {
      const mask = masks?.[i / 3] ?? null;
      if (mask?.kind === 'transparent') continue;
      vertex(triangle.a, i);
      vertex(triangle.b, i + 1);
      vertex(triangle.c, i + 2);
      if (mask?.kind === 'masked' && uvs) {
        sampleMaskedTriangle(grid, triangle, mask, uvs, indices[i]!, indices[i + 1]!, indices[i + 2]!);
      } else {
        sampleTriangle(grid, triangle);
      }
    }
  }
  fillInterior(grid);
  return { grid, parts, hasAlphaCutout };
}

/**
 * Flood the air from the padded corner, marking reachable distances negative.
 * The offset band seals closed parts, so any unreached air is inside the Figure.
 */
function fillInterior({ field, size }: VoxelGrid): void {
  const queue = new Uint32Array(field.length);
  let end = 0;
  function visit(i: number): void {
    if (field[i]! > RADIUS) {
      field[i] = -field[i]!;
      queue[end++] = i;
    }
  }
  const plane = size.x * size.y;
  visit(0);
  for (let front = 0; front < end; front++) {
    const i = queue[front]!;
    // Wrapping to the next row or plane only connects the empty padding.
    visit(i - 1);
    visit(i + 1);
    visit(i - size.x);
    visit(i + size.x);
    visit(i - plane);
    visit(i + plane);
  }
  for (let i = 0; i < field.length; i++) {
    const d = field[i]!;
    field[i] = d > RADIUS ? -1 : Math.abs(d) - RADIUS;
  }
}

/** Only distances within one voxel of the offset surface affect interpolation. */
function sampleTriangle({ field, size }: VoxelGrid, triangle: Triangle): void {
  const { min, max } = new Box3().setFromPoints([triangle.a, triangle.b, triangle.c]).expandByScalar(BAND);
  min.ceil();
  max.floor();
  const sample = new Vector3();
  const closest = new Vector3();
  for (let z = min.z; z <= max.z; z++) {
    for (let y = min.y; y <= max.y; y++) {
      let i = (z * size.y + y) * size.x + min.x;
      for (let x = min.x; x <= max.x; x++, i++) {
        sample.set(x, y, z);
        triangle.closestPointToPoint(sample, closest);
        field[i] = Math.min(field[i]!, closest.distanceTo(sample));
      }
    }
  }
}

const maskedSample = new Vector3();
const maskedClosest = new Vector3();
const maskedBary = new Vector3();
const maskedE1 = new Vector3();
const maskedE2 = new Vector3();
const maskedNormal = new Vector3();
const maskedDPdu = new Vector3();
const maskedDPdv = new Vector3();

/** Combine normal wall thickness (RADIUS) with in-plane alpha-mask signed distance. */
function sampleMaskedTriangle(
  { field, size }: VoxelGrid,
  triangle: Triangle,
  mask: MaskedAlphaMask,
  uvs: Float32Array,
  i0: number,
  i1: number,
  i2: number,
): void {
  maskedE1.subVectors(triangle.b, triangle.a);
  maskedE2.subVectors(triangle.c, triangle.a);
  maskedNormal.crossVectors(maskedE1, maskedE2);
  const normalLen = maskedNormal.length();
  if (normalLen <= 1e-12) return;
  maskedNormal.divideScalar(normalLen);

  const { min, max } = new Box3().setFromPoints([triangle.a, triangle.b, triangle.c]).expandByScalar(BAND);
  min.ceil();
  max.floor();

  const u0 = uvs[i0 * 2]!;
  const v0 = uvs[i0 * 2 + 1]!;
  const u1 = uvs[i1 * 2]!;
  const v1 = uvs[i1 * 2 + 1]!;
  const u2 = uvs[i2 * 2]!;
  const v2 = uvs[i2 * 2 + 1]!;
  const du1 = u1 - u0;
  const dv1 = v1 - v0;
  const du2 = u2 - u0;
  const dv2 = v2 - v0;
  const det = du1 * dv2 - du2 * dv1;
  const hasJacobian = Math.abs(det) > 1e-12;
  if (hasJacobian) {
    const invDet = 1 / det;
    maskedDPdu.set(
      (dv2 * maskedE1.x - dv1 * maskedE2.x) * invDet,
      (dv2 * maskedE1.y - dv1 * maskedE2.y) * invDet,
      (dv2 * maskedE1.z - dv1 * maskedE2.z) * invDet,
    );
    maskedDPdv.set(
      (-du2 * maskedE1.x + du1 * maskedE2.x) * invDet,
      (-du2 * maskedE1.y + du1 * maskedE2.y) * invDet,
      (-du2 * maskedE1.z + du1 * maskedE2.z) * invDet,
    );
  }

  const ax = triangle.a.x;
  const ay = triangle.a.y;
  const az = triangle.a.z;
  const nx = maskedNormal.x;
  const ny = maskedNormal.y;
  const nz = maskedNormal.z;

  for (let z = min.z; z <= max.z; z++) {
    for (let y = min.y; y <= max.y; y++) {
      let i = (z * size.y + y) * size.x + min.x;
      for (let x = min.x; x <= max.x; x++, i++) {
        maskedSample.set(x, y, z);
        triangle.closestPointToPoint(maskedSample, maskedClosest);
        const dGeom = maskedClosest.distanceTo(maskedSample);
        if (dGeom >= field[i]!) continue;
        if (!triangle.getBarycoord(maskedClosest, maskedBary)) continue;
        const u = maskedBary.x * u0 + maskedBary.y * u1 + maskedBary.z * u2;
        const v = maskedBary.x * v0 + maskedBary.y * v1 + maskedBary.z * v2;
        if (!hasJacobian) {
          if (isAlphaOpaque(mask, u, v)) field[i] = dGeom;
          continue;
        }
        // Account for in-plane distance past the triangle edge so opaque internal edges do not bleed into transparent gaps.
        const dNormal = Math.abs((x - ax) * nx + (y - ay) * ny + (z - az) * nz);
        const dOutside = Math.sqrt(Math.max(0, dGeom * dGeom - dNormal * dNormal));
        const sdAlpha = alphaSignedDistance(mask, u, v, maskedDPdu, maskedDPdv) + dOutside;
        const dPerp = dGeom - RADIUS;
        const sd = dPerp > 0 && sdAlpha > 0 ? Math.hypot(dPerp, sdAlpha) : Math.max(dPerp, sdAlpha);
        const mapped = RADIUS + sd;
        if (mapped < field[i]!) field[i] = mapped;
      }
    }
  }
}

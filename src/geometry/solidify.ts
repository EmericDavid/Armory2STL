import type { Manifold, ManifoldToplevel } from 'manifold-3d';
import { Box3, Triangle, Vector3 } from 'three';
import { COARSER_DETAIL, type RemeshSettings } from '../core/remeshSettings';
import type { GameModelMesh } from '../gameData/provider';
import { hasCoincidentVertices, partCount, positionsOf } from './manifold';
import { marchingCubes, type VoxelGrid } from './marchingCubes';
import { smoothMesh } from './smoothMesh';

// Offset both sides so a sheet still spans three samples at the default detail.
const RADIUS = 1.5;
const BAND = RADIUS + 1;
const MAX_SAMPLES = 200_000_000;
// The field and flood queue use eight bytes per sample. Reserve room for extraction and WASM.
const WORKING_BYTES_PER_SAMPLE = 24;

/** Rebuild a Figure or Prop in print space. Check connectivity after fusion. */
export function solidify(
  { Manifold, Mesh }: ManifoldToplevel, meshes: GameModelMesh[], printScale: number,
  { voxelMm, smoothing }: RemeshSettings,
): Manifold {
  try {
    const source = smoothing ? meshes.map((mesh) => smoothMesh(mesh, printScale)) : meshes;
    const { positions, indices } = marchingCubes(distanceField(source, printScale, voxelMm));
    const surface = new Manifold(new Mesh({ numProp: 3, vertProperties: positions, triVerts: indices }));
    let keepSurface = false;
    try {
      if (surface.status() !== 'NoError' || surface.isEmpty()) throw new Error('No printable surface was found.');
      const result = simplifySurface(surface, voxelMm);
      keepSurface = result === surface;
      return result;
    } finally {
      if (!keepSurface) surface.delete();
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`Could not solidify the Game Model. ${reason} ${COARSER_DETAIL}`, { cause: error });
  }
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

function distanceField(meshes: Array<Pick<GameModelMesh, 'positions' | 'indices'>>, printScale: number, voxelMm: number): VoxelGrid {
  const voxelsPerYard = printScale / voxelMm;
  const bounds = new Box3();
  const point = new Vector3();
  for (const { positions, indices } of meshes) {
    for (const index of indices) bounds.expandByPoint(point.fromArray(positions, index * 3));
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
  for (const { positions, indices } of meshes) {
    const vertex = (v: Vector3, i: number) =>
      v.fromArray(positions, indices[i]! * 3).multiplyScalar(voxelsPerYard).sub(origin);
    for (let i = 0; i < indices.length; i += 3) {
      vertex(triangle.a, i);
      vertex(triangle.b, i + 1);
      vertex(triangle.c, i + 2);
      sampleTriangle(grid, triangle);
    }
  }
  fillInterior(grid);
  return grid;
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

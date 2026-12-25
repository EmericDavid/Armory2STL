import type { Manifold, ManifoldToplevel } from 'manifold-3d';
import { Box3, Triangle, Vector3 } from 'three';
import type { GameModelMesh } from '../gameData/provider';
import { hasCoincidentVertices, positionsOf } from './manifold';
import { marchingCubes, type VoxelGrid } from './marchingCubes';

export const VOXEL_MM = 0.1;
// Offset both sides so a sheet still spans three samples at the default detail.
const RADIUS = 1.5;
const BAND = RADIUS + 1;

/** Rebuild a Figure or Prop in print space. Check connectivity after fusion. */
export function solidify(
  { Manifold, Mesh }: ManifoldToplevel, meshes: GameModelMesh[], printScale: number,
): Manifold {
  const { positions, indices } = marchingCubes(distanceField(meshes, printScale));
  const surface = new Manifold(new Mesh({ numProp: 3, vertProperties: positions, triVerts: indices }));
  try {
    // Collapse redundant triangles on flat regions with a sub-voxel tolerance in mm.
    const simplified = surface.simplify(VOXEL_MM / 5);
    if (!hasCoincidentVertices(positionsOf(simplified.getMesh()))) return simplified;
    // Narrow gaps can collapse to touching edges. Preserve finer detail there.
    simplified.delete();
    return surface.simplify(VOXEL_MM / 10);
  } finally {
    surface.delete();
  }
}

function distanceField(meshes: GameModelMesh[], printScale: number): VoxelGrid {
  const voxelsPerYard = printScale / VOXEL_MM;
  const bounds = new Box3();
  const point = new Vector3();
  for (const { positions, indices } of meshes) {
    for (const index of indices) bounds.expandByPoint(point.fromArray(positions, index * 3));
  }
  if (bounds.isEmpty()) throw new Error('The Game Model has no triangles to solidify.');
  const origin = bounds.min.clone().multiplyScalar(voxelsPerYard).floor().addScalar(-Math.ceil(BAND));
  const size = bounds.max.clone().multiplyScalar(voxelsPerYard).ceil().sub(origin).addScalar(Math.ceil(BAND) + 1);
  // The field and flood queue need eight bytes per sample, before triangulation.
  const samples = size.x * size.y * size.z;
  if (!Number.isSafeInteger(samples) || samples > 80_000_000) {
    throw new Error('Too large to solidify. Reduce the scale and try again.');
  }
  const grid: VoxelGrid = {
    field: new Float32Array(samples).fill(BAND),
    size, origin, voxelMm: VOXEL_MM,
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

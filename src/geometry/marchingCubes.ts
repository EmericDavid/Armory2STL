import type { Vector3 } from 'three';
import { triTable } from 'three/addons/objects/MarchingCubes.js';
import type { Solid } from './solid';

export interface VoxelGrid {
  /** X varies fastest. Distances, dimensions and origin are in voxel units. */
  field: Float32Array;
  size: Vector3;
  origin: Vector3;
  voxelMm: number;
}

// Each edge in Three's marching cubes table, given as its lower endpoint and axis.
const edges = [
  [0, 0, 0, 0], [1, 0, 0, 1], [0, 1, 0, 0], [0, 0, 0, 1],
  [0, 0, 1, 0], [1, 0, 1, 1], [0, 1, 1, 0], [0, 0, 1, 1],
  [0, 0, 0, 2], [1, 0, 0, 2], [1, 1, 0, 2], [0, 1, 0, 2],
] as const;

/** Extract an indexed zero surface from a padded field with negative distances inside. */
export function marchingCubes({ field, size, origin, voxelMm }: VoxelGrid): Solid {
  const { x: width, y: height, z: depth } = size;
  const plane = width * height;
  const strides = [1, width, plane] as const;
  const positions: number[] = [];
  const indices: number[] = [];
  // Neighbours share a vertex on every crossed edge. Only two Z planes are live at once.
  const vertices = new Int32Array(2 * plane * 3).fill(-1);
  for (let z = 0; z < depth - 1; z++) {
    const next = ((z + 1) % 2) * plane * 3;
    vertices.fill(-1, next, next + plane * 3);
    for (let y = 0; y < height - 1; y++) {
      let i = z * plane + y * width;
      for (let x = 0; x < width - 1; x++, i++) {
        // The table winds triangles outwards when set bits represent the exterior.
        let mask = 0;
        if (field[i]! > 0) mask |= 1;
        if (field[i + 1]! > 0) mask |= 2;
        if (field[i + width + 1]! > 0) mask |= 4;
        if (field[i + width]! > 0) mask |= 8;
        if (field[i + plane]! > 0) mask |= 16;
        if (field[i + plane + 1]! > 0) mask |= 32;
        if (field[i + plane + width + 1]! > 0) mask |= 64;
        if (field[i + plane + width]! > 0) mask |= 128;
        if (mask === 0 || mask === 255) continue;

        for (let j = mask * 16; triTable[j] !== -1; j++) {
          const [dx, dy, dz, axis] = edges[triTable[j]!]!;
          const start = i + dx + dy * width + dz * plane;
          const key = (start % (2 * plane)) * 3 + axis;
          if (vertices[key] === -1) {
            const a = field[start]!;
            const b = field[start + strides[axis]]!;
            // Keep distinct edge crossings apart after conversion to Float32 at grid corners.
            const t = Math.max(0.001, Math.min(0.999, a / (a - b)));
            vertices[key] = positions.length / 3;
            positions.push(
              (origin.x + x + dx + (axis === 0 ? t : 0)) * voxelMm,
              (origin.y + y + dy + (axis === 1 ? t : 0)) * voxelMm,
              (origin.z + z + dz + (axis === 2 ? t : 0)) * voxelMm,
            );
          }
          indices.push(vertices[key]!);
        }
      }
    }
  }
  return { positions: new Float32Array(positions), indices: new Uint32Array(indices) };
}

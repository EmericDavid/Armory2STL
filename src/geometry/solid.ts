/**
 * A closed triangle mesh ready to print: millimetres, Z up, triangles
 * counter-clockwise seen from outside.
 */
export interface Solid {
  /** x, y, z per vertex, in millimetres. */
  positions: Float32Array;
  /** Three vertex indices per triangle. */
  indices: Uint32Array;
}

/** The two printable pieces of a figurine. */
export interface PrintPieces {
  base: Solid;
  figure: Solid;
}

export interface FitTestPieces {
  plug: Solid;
  socket: Solid;
}

/** Bounding-box dimensions in millimetres. Supply the standing surface to exclude the Plug from height. */
export function solidSizeMm({ positions }: Solid, surfaceZ?: number): { width: number; depth: number; height: number } {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i]!;
    const y = positions[i + 1]!;
    const z = positions[i + 2]!;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  if (!Number.isFinite(minX)) return { width: 0, depth: 0, height: 0 };
  return { width: maxX - minX, depth: maxY - minY, height: maxZ - (surfaceZ ?? minZ) };
}

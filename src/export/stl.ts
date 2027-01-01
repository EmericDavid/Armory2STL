import { zipSync } from 'fflate';
import type { FitTestPieces, PrintPieces, Solid } from '../geometry/solid';

const HEADER_BYTES = 80;
const TRIANGLE_BYTES = 50;

export function writeFitTestZip({ plug, socket }: FitTestPieces): Uint8Array {
  return zipSync({
    'Plug.stl': writeBinaryStl(plug, 'Plug'),
    'Socket.stl': writeBinaryStl(socket, 'Socket'),
  });
}

export function writeStlZip({ base, figure }: PrintPieces): Uint8Array {
  return zipSync({
    'Base.stl': writeBinaryStl(base, 'Base'),
    'Figure.stl': writeBinaryStl(figure, 'Figure'),
  });
}

/**
 * Writes a binary STL. STL has no unit: slicers read the coordinates as
 * millimetres, which is what a Solid holds.
 */
export function writeBinaryStl(solid: Solid, name: string): Uint8Array {
  const { positions, indices } = solid;
  const count = indices.length / 3;
  const bytes = new Uint8Array(HEADER_BYTES + 4 + count * TRIANGLE_BYTES);
  const header = new TextEncoder().encode(`Armory2STL ${name}, millimetres`);
  bytes.set(header.subarray(0, HEADER_BYTES));
  const view = new DataView(bytes.buffer);
  view.setUint32(HEADER_BYTES, count, true);

  let offset = HEADER_BYTES + 4;
  for (let t = 0; t < count; t++) {
    const a = indices[t * 3]! * 3;
    const b = indices[t * 3 + 1]! * 3;
    const c = indices[t * 3 + 2]! * 3;
    const at = (vertex: number, axis: number): number => positions[vertex + axis]!;
    const ux = at(b, 0) - at(a, 0), uy = at(b, 1) - at(a, 1), uz = at(b, 2) - at(a, 2);
    const vx = at(c, 0) - at(a, 0), vy = at(c, 1) - at(a, 1), vz = at(c, 2) - at(a, 2);
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const length = Math.hypot(nx, ny, nz) || 1;
    nx /= length; ny /= length; nz /= length;
    for (const value of [nx, ny, nz]) {
      view.setFloat32(offset, value, true);
      offset += 4;
    }
    for (const vertex of [a, b, c]) {
      for (let axis = 0; axis < 3; axis++) {
        view.setFloat32(offset, at(vertex, axis), true);
        offset += 4;
      }
    }
    offset += 2; // attribute byte count, unused
  }
  return bytes;
}

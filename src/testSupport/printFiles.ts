import { unzipSync } from 'fflate';

// Binary STL layout, restated here so the reader stays independent of the writer.
const STL_HEADER_BYTES = 80;
const STL_TRIANGLE_BYTES = 50;
const STL_NORMAL_BYTES = 12;
const STL_VERTEX_BYTES = 12;

type Vec3 = [number, number, number];

/** One triangle mesh read back from an STL, identical vertices welded. */
export interface StlMesh {
  /** x, y, z per welded vertex. */
  vertices: number[];
  /** Three indices per triangle, in file order. */
  triangles: number[];
}

/** Unzips an exported archive into its entries, by file name. */
export function readZip(zip: Uint8Array): Map<string, Uint8Array> {
  return new Map(Object.entries(unzipSync(zip)));
}

/**
 * Reads a binary STL. Vertices with identical coordinates are welded, so
 * shared edges can be checked.
 */
export function readBinaryStl(bytes: Uint8Array): StlMesh {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = view.getUint32(STL_HEADER_BYTES, true);
  const firstTriangle = STL_HEADER_BYTES + 4;
  if (bytes.byteLength !== firstTriangle + count * STL_TRIANGLE_BYTES) {
    throw new Error(`STL size ${bytes.byteLength} does not match ${count} triangles`);
  }
  const vertices: number[] = [];
  const triangles: number[] = [];
  const index = new Map<string, number>();
  for (let t = 0; t < count; t++) {
    const corners = firstTriangle + t * STL_TRIANGLE_BYTES + STL_NORMAL_BYTES;
    for (let corner = 0; corner < 3; corner++) {
      const at = corners + corner * STL_VERTEX_BYTES;
      const x = view.getFloat32(at, true);
      const y = view.getFloat32(at + 4, true);
      const z = view.getFloat32(at + 8, true);
      const key = `${x},${y},${z}`;
      let i = index.get(key);
      if (i === undefined) {
        i = vertices.length / 3;
        index.set(key, i);
        vertices.push(x, y, z);
      }
      triangles.push(i);
    }
  }
  return { vertices, triangles };
}

/**
 * Watertight and manifold: every edge is shared by exactly two triangles that
 * run it in opposite directions, and no triangle uses the same vertex twice.
 */
export function isWatertight(mesh: StlMesh): boolean {
  const directed = new Map<string, number>();
  const { triangles } = mesh;
  for (let t = 0; t < triangles.length; t += 3) {
    const tri = [triangles[t]!, triangles[t + 1]!, triangles[t + 2]!];
    if (tri[0] === tri[1] || tri[1] === tri[2] || tri[0] === tri[2]) return false;
    for (let e = 0; e < 3; e++) {
      const key = `${tri[e]}>${tri[(e + 1) % 3]}`;
      directed.set(key, (directed.get(key) ?? 0) + 1);
    }
  }
  for (const [key, n] of directed) {
    if (n !== 1) return false;
    const [a, b] = key.split('>');
    if (directed.get(`${b}>${a}`) !== 1) return false;
  }
  return triangles.length > 0;
}

/**
 * Number of separate shells: groups of triangles connected through shared
 * vertices. A piece that prints as one solid has exactly one.
 */
export function shellCount(mesh: StlMesh): number {
  const parent = Array.from({ length: mesh.vertices.length / 3 }, (_, i) => i);
  const find = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]!]!;
      i = parent[i]!;
    }
    return i;
  };
  const { triangles } = mesh;
  for (let t = 0; t < triangles.length; t += 3) {
    const a = find(triangles[t]!);
    parent[find(triangles[t + 1]!)] = a;
    parent[find(triangles[t + 2]!)] = a;
  }
  return new Set(triangles.map(find)).size;
}

/** Signed volume: positive when the triangles face outward. */
export function volume(mesh: StlMesh): number {
  const { vertices, triangles } = mesh;
  const v = (index: number): number => vertices[index]!;
  let sum = 0;
  for (let t = 0; t < triangles.length; t += 3) {
    const a = triangles[t]! * 3;
    const b = triangles[t + 1]! * 3;
    const c = triangles[t + 2]! * 3;
    sum +=
      v(a) * (v(b + 1) * v(c + 2) - v(b + 2) * v(c + 1)) -
      v(a + 1) * (v(b) * v(c + 2) - v(b + 2) * v(c)) +
      v(a + 2) * (v(b) * v(c + 1) - v(b + 1) * v(c));
  }
  return sum / 6;
}

export interface Bounds {
  min: Vec3;
  max: Vec3;
}

export function bounds(mesh: StlMesh): Bounds {
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < mesh.vertices.length; i++) {
    const axis = i % 3;
    min[axis] = Math.min(min[axis]!, mesh.vertices[i]!);
    max[axis] = Math.max(max[axis]!, mesh.vertices[i]!);
  }
  return { min, max };
}

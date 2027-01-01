import Module, { type Manifold, type ManifoldToplevel, type Mesh } from 'manifold-3d';
import type { Solid } from './solid';

let toplevel: Promise<ManifoldToplevel> | undefined;

/** Loads the manifold-3d WASM module once and shares it; a failed load is retried. */
export function loadManifold(): Promise<ManifoldToplevel> {
  toplevel ??= Module()
    .then((wasm) => {
      wasm.setup();
      return wasm;
    })
    .catch((error: unknown) => {
      toplevel = undefined;
      throw error;
    });
  return toplevel;
}

/** The x, y, z of each vertex of a manifold-3d mesh, without its other properties. */
export function positionsOf(mesh: Mesh): Float32Array {
  const count = mesh.vertProperties.length / mesh.numProp;
  const positions = new Float32Array(count * 3);
  for (let vertex = 0; vertex < count; vertex++) {
    for (let axis = 0; axis < 3; axis++) {
      positions[vertex * 3 + axis] = mesh.vertProperties[vertex * mesh.numProp + axis]!;
    }
  }
  return positions;
}

/** Manifold groups cavities with their surrounding solid. Once we know there
 * is only one solid, the shell with the lowest point is its exterior. Omit
 * any sealed interiors, e.g. where the Base closes an open-bottomed Prop.
 */
export function exteriorOf(manifold: Manifold): Solid {
  const mesh = manifold.getMesh();
  const positions = positionsOf(mesh);
  const indices = mesh.triVerts;
  const parent = Uint32Array.from({ length: positions.length / 3 }, (_, i) => i);
  function root(i: number): number {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]!]!;
      i = parent[i]!;
    }
    return i;
  }
  for (let t = 0; t < indices.length; t += 3) {
    const a = root(indices[t]!);
    parent[root(indices[t + 1]!)] = a;
    parent[root(indices[t + 2]!)] = a;
  }
  let lowest = 0;
  for (let i = 1; i < parent.length; i++) {
    if (positions[i * 3 + 2]! < positions[lowest * 3 + 2]!) lowest = i;
  }
  const outer = root(lowest);
  const remap = new Int32Array(parent.length).fill(-1);
  let count = 0;
  for (let i = 0; i < parent.length; i++) {
    if (root(i) !== outer) continue;
    positions.copyWithin(3 * count, 3 * i, 3 * i + 3);
    remap[i] = count++;
  }
  if (count === parent.length) return { positions, indices: new Uint32Array(indices) };
  return {
    positions: positions.slice(0, 3 * count),
    indices: indices.filter(i => remap[i]! >= 0).map(i => remap[i]!),
  };
}

/** Count connected solid components and free the decomposed handles. */
export function partCount(manifold: Manifold): number {
  const parts = manifold.decompose();
  for (const part of parts) part.delete();
  return parts.length;
}

/** STL identifies vertices by Float32 position. Coincident mesh vertices
 * can therefore weld two separate edges together when a slicer reads them. */
export function hasCoincidentVertices(positions: Float32Array): boolean {
  const seen = new Set<string>();
  for (let i = 0; i < positions.length; i += 3) {
    const point = `${positions[i]},${positions[i + 1]},${positions[i + 2]}`;
    if (seen.has(point)) return true;
    seen.add(point);
  }
  return false;
}

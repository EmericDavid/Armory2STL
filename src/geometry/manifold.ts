import Module, { type ManifoldToplevel, type Mesh } from 'manifold-3d';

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

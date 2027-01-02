import { Vector3 } from 'three';
import type { SurfaceMesh } from '../gameData/provider';

const MAX_DISPLACEMENT_MM = 0.25;

/** Subdivide each face with edge midpoints curved along the surrounding surface. */
export function smoothMesh({ positions, indices, uvs, materialGroups }: SurfaceMesh, printScale: number): SurfaceMesh {
  // Use one representative vertex for coincident positions, including UV seams.
  const vertices = new Map<string, number>();
  const representatives = new Uint32Array(positions.length / 3);
  for (let vertex = 0; vertex < representatives.length; vertex++) {
    const offset = vertex * 3;
    const key = `${positions[offset]},${positions[offset + 1]},${positions[offset + 2]}`;
    const shared = vertices.get(key);
    representatives[vertex] = shared ?? vertex;
    if (shared === undefined) vertices.set(key, vertex);
  }

  const normals = new Float64Array(positions.length);
  const faceNormal = new Vector3();
  const first = new Vector3();
  const second = new Vector3();
  const third = new Vector3();
  const sharedIndices = indices.map((vertex) => representatives[vertex]!);
  for (let i = 0; i < sharedIndices.length; i += 3) {
    const a = sharedIndices[i]! * 3;
    const b = sharedIndices[i + 1]! * 3;
    const c = sharedIndices[i + 2]! * 3;
    first.fromArray(positions, a);
    second.fromArray(positions, b).sub(first);
    third.fromArray(positions, c).sub(first);
    faceNormal.crossVectors(second, third);
    for (const offset of [a, b, c]) {
      normals[offset] = normals[offset]! + faceNormal.x;
      normals[offset + 1] = normals[offset + 1]! + faceNormal.y;
      normals[offset + 2] = normals[offset + 2]! + faceNormal.z;
    }
  }

  const points = Array.from(positions);
  const uvCoords = uvs ? Array.from(uvs) : undefined;
  const midpoints = new Map<string, number>();
  const halfEdge = new Vector3();
  const midpoint = new Vector3();
  const firstNormal = new Vector3();
  const secondNormal = new Vector3();
  const correction = new Vector3();
  const maxDisplacement = MAX_DISPLACEMENT_MM / printScale;

  function splitEdge(a: number, b: number): number {
    const key = `${Math.min(a, b)},${Math.max(a, b)}`;
    const existing = midpoints.get(key);
    if (existing !== undefined) return existing;

    const ra = representatives[a]!;
    const rb = representatives[b]!;
    first.fromArray(positions, ra * 3);
    second.fromArray(positions, rb * 3);
    firstNormal.fromArray(normals, ra * 3).normalize();
    secondNormal.fromArray(normals, rb * 3).normalize();
    halfEdge.subVectors(second, first).multiplyScalar(0.5);
    // Blend toward the average projection onto the two endpoint tangent planes.
    correction.copy(firstNormal).multiplyScalar(-halfEdge.dot(firstNormal))
      .addScaledVector(secondNormal, halfEdge.dot(secondNormal))
      .multiplyScalar(0.25).clampLength(0, maxDisplacement);
    midpoint.copy(first).add(halfEdge).add(correction);
    const vertex = points.length / 3;
    points.push(midpoint.x, midpoint.y, midpoint.z);
    if (uvCoords && uvs) {
      uvCoords.push(
        (uvs[a * 2]! + uvs[b * 2]!) * 0.5,
        (uvs[a * 2 + 1]! + uvs[b * 2 + 1]!) * 0.5,
      );
    }
    midpoints.set(key, vertex);
    return vertex;
  }

  const sourceIndices = uvs ? indices : sharedIndices;
  const triangles = new Uint32Array(indices.length * 4);
  for (let i = 0; i < sourceIndices.length; i += 3) {
    const a = sourceIndices[i]!;
    const b = sourceIndices[i + 1]!;
    const c = sourceIndices[i + 2]!;
    const ab = splitEdge(a, b);
    const bc = splitEdge(b, c);
    const ca = splitEdge(c, a);
    triangles.set([a, ab, ca, ab, b, bc, ca, bc, c, ab, bc, ca], i * 4);
  }
  return {
    positions: new Float32Array(points),
    indices: triangles,
    ...(uvCoords ? { uvs: new Float32Array(uvCoords) } : {}),
    ...(materialGroups ? {
      materialGroups: materialGroups.map((group) => ({ ...group, start: group.start * 4, count: group.count * 4 })),
    } : {}),
  };
}

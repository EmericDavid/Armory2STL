import { Vector3 } from 'three';
import type { GameModelMesh } from '../gameData/provider';

type TriangleMesh = Pick<GameModelMesh, 'positions' | 'indices'>;
const MAX_DISPLACEMENT_MM = 0.25;

/** Subdivide each face with edge midpoints curved along the surrounding surface. */
export function smoothMesh({ positions, indices }: TriangleMesh, printScale: number): TriangleMesh {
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

    first.fromArray(positions, a * 3);
    second.fromArray(positions, b * 3);
    firstNormal.fromArray(normals, a * 3).normalize();
    secondNormal.fromArray(normals, b * 3).normalize();
    halfEdge.subVectors(second, first).multiplyScalar(0.5);
    // Blend toward the average projection onto the two endpoint tangent planes.
    correction.copy(firstNormal).multiplyScalar(-halfEdge.dot(firstNormal))
      .addScaledVector(secondNormal, halfEdge.dot(secondNormal))
      .multiplyScalar(0.25).clampLength(0, maxDisplacement);
    midpoint.copy(first).add(halfEdge).add(correction);
    const vertex = points.length / 3;
    points.push(midpoint.x, midpoint.y, midpoint.z);
    midpoints.set(key, vertex);
    return vertex;
  }

  const triangles = new Uint32Array(indices.length * 4);
  for (let i = 0; i < sharedIndices.length; i += 3) {
    const a = sharedIndices[i]!;
    const b = sharedIndices[i + 1]!;
    const c = sharedIndices[i + 2]!;
    const ab = splitEdge(a, b);
    const bc = splitEdge(b, c);
    const ca = splitEdge(c, a);
    triangles.set([a, ab, ca, ab, b, bc, ca, bc, c, ab, bc, ca], i * 4);
  }
  return { positions: new Float32Array(points), indices: triangles };
}

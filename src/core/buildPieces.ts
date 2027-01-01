import type { Manifold, ManifoldToplevel } from 'manifold-3d';
import { findBaseSize, suggestBaseSize, type BaseSize, type BaseSizeId } from './baseSize';
import { BASE, type Design, type Prop } from './design';
import { exteriorOf, hasCoincidentVertices, loadManifold } from '../geometry/manifold';
import type { PrintPieces, Solid } from '../geometry/solid';
import { solidify, VOXEL_MM } from '../geometry/solidify';
import type { GameDataProvider } from '../gameData/provider';

const BASE_SEGMENTS = 96;

/**
 * Turns a Design into its two printable pieces, in millimetres, Z up: the
 * Base resting on z = 0, centred on the origin, and the Figure standing on
 * its top.
 */
export async function buildPieces(design: Design, gameData: GameDataProvider): Promise<PrintPieces> {
  const wasm = await loadManifold();
  const gameModel = await gameData.assembleCharacter(design.character);
  const figure = solidify(wasm, gameModel.meshes, design.printScale);
  let standing: Manifold;
  try {
    standing = figure.translate(0, 0, BASE.height - figure.boundingBox().min[2]);
  } finally {
    figure.delete();
  }
  const figureSolid = toSolid(standing, 'Figure');
  const sizeId = design.base.sizeId ?? suggestBaseSize(figureSolid).id;
  const base = await buildBase(sizeId, design.base.props, gameData, design.printScale);
  return { base, figure: figureSolid };
}

export async function buildBase(
  sizeId: BaseSizeId,
  props: Prop[],
  gameData: GameDataProvider,
  printScale: number,
): Promise<Solid> {
  const size = findBaseSize(sizeId);
  if (!size) throw new Error(`Unknown Base size: ${sizeId}.`);
  const wasm = await loadManifold();
  const { Manifold } = wasm;
  const { height } = BASE;
  const baseSolid = createBaseSolid(wasm, size);
  const parts = [baseSolid];
  try {
    for (const prop of props) {
      const gameModel = await gameData.loadProp(prop.id);
      const solid = solidify(wasm, gameModel.meshes, printScale * prop.scale);
      const { min, max } = solid.boundingBox();
      const centred = solid.translate(-(min[0] + max[0]) / 2, -(min[1] + max[1]) / 2, -min[2]);
      const rotated = centred.rotate(0, 0, prop.rotationDeg);
      // Sink the lowest point two voxels into the top so contact has positive volume.
      parts.push(rotated.translate(prop.xMm, prop.yMm, height - 2 * VOXEL_MM));
      rotated.delete();
      centred.delete();
      solid.delete();
    }
    return toSolid(Manifold.union(parts), 'Base');
  } finally {
    for (const part of parts) part.delete();
  }
}

/** Builds a beveled round or oval Base resting on z = 0, centred on the origin. */
function createBaseSolid(wasm: ManifoldToplevel, size: BaseSize): Manifold {
  const { height, bevel } = BASE;
  const rx = size.widthMm / 2;
  const ry = size.depthMm / 2;
  const bottomStart = 2;
  const shoulderStart = bottomStart + BASE_SEGMENTS;
  const topStart = shoulderStart + BASE_SEGMENTS;
  const vertProperties = new Float32Array((2 + 3 * BASE_SEGMENTS) * 3);

  // Vertex 0: bottom centre, vertex 1: top centre.
  vertProperties[0] = 0;
  vertProperties[1] = 0;
  vertProperties[2] = 0;
  vertProperties[3] = 0;
  vertProperties[4] = 0;
  vertProperties[5] = height;

  for (let i = 0; i < BASE_SEGMENTS; i++) {
    const theta = (2 * Math.PI * i) / BASE_SEGMENTS;
    const cos = Math.cos(theta);
    const sin = Math.sin(theta);
    const ox = rx * cos;
    const oy = ry * sin;

    // Inward offset along the ellipse normal keeps the bevel 45 degrees all around.
    const nx = ry * cos;
    const ny = rx * sin;
    const nLen = Math.hypot(nx, ny);
    const tx = ox - bevel * (nx / nLen);
    const ty = oy - bevel * (ny / nLen);

    const b = (bottomStart + i) * 3;
    vertProperties[b] = ox;
    vertProperties[b + 1] = oy;
    vertProperties[b + 2] = 0;

    const s = (shoulderStart + i) * 3;
    vertProperties[s] = ox;
    vertProperties[s + 1] = oy;
    vertProperties[s + 2] = height - bevel;

    const t = (topStart + i) * 3;
    vertProperties[t] = tx;
    vertProperties[t + 1] = ty;
    vertProperties[t + 2] = height;
  }

  const triVerts = new Uint32Array(BASE_SEGMENTS * 6 * 3);
  let cursor = 0;
  for (let i = 0; i < BASE_SEGMENTS; i++) {
    const next = (i + 1) % BASE_SEGMENTS;
    const b0 = bottomStart + i;
    const b1 = bottomStart + next;
    const s0 = shoulderStart + i;
    const s1 = shoulderStart + next;
    const t0 = topStart + i;
    const t1 = topStart + next;

    triVerts[cursor++] = 0; triVerts[cursor++] = b1; triVerts[cursor++] = b0;
    triVerts[cursor++] = b0; triVerts[cursor++] = b1; triVerts[cursor++] = s1;
    triVerts[cursor++] = b0; triVerts[cursor++] = s1; triVerts[cursor++] = s0;
    triVerts[cursor++] = s0; triVerts[cursor++] = s1; triVerts[cursor++] = t1;
    triVerts[cursor++] = s0; triVerts[cursor++] = t1; triVerts[cursor++] = t0;
    triVerts[cursor++] = 1; triVerts[cursor++] = t0; triVerts[cursor++] = t1;
  }

  return new wasm.Manifold(new wasm.Mesh({ numProp: 3, vertProperties, triVerts }));
}

/** Copies a manifold into a Solid and frees it. */
function toSolid(manifold: Manifold, name: 'Base' | 'Figure'): Solid {
  try {
    const parts = manifold.decompose();
    for (const part of parts) part.delete();
    if (parts.length !== 1 || manifold.volume() <= 0) {
      throw new Error(`The ${name} is empty or has disconnected parts. Check that the parts touch.`);
    }
    const solid = exteriorOf(manifold);
    if (hasCoincidentVertices(solid.positions)) {
      throw new Error(`The ${name} has touching edges. Try a different scale.`);
    }
    return solid;
  } finally {
    manifold.delete();
  }
}

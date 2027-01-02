import type { Manifold, ManifoldToplevel, SimplePolygon } from 'manifold-3d';
import { BASE_SEGMENTS, baseRim, findBaseSize, fitsSocket, suggestBaseSize, type BaseSize, type BaseSizeId } from './baseSize';
import { BASE, type Design } from './design';
import { applyNameOnPlate } from './nameOnPlate';
import { attachPlug, contactProfile, cutSocket, PLUG_PROFILE, socketProfile } from './plug';
import { COARSER_DETAIL } from './remeshSettings';
import { exteriorOf, hasCoincidentVertices, loadManifold, partCount } from '../geometry/manifold';
import type { FitTestPieces, PrintPieces, Solid } from '../geometry/solid';
import { solidify } from '../geometry/solidify';
import type { GameDataProvider, GameModel, GameModelMesh, GameModelTexture } from '../gameData/provider';

/** Preview-only geometry and RGBA textures for the textured view. Never exported. */
export interface TexturedCharacter {
  meshes: Array<Pick<GameModelMesh, 'positions' | 'indices' | 'uvs' | 'materialGroups'>>;
  textures: GameModelTexture[];
}

export interface PreviewPieces extends PrintPieces {
  suggested: BaseSize;
}

export interface BuiltPieces extends PreviewPieces {
  /** Reuse the opening when only the Base changes, without remeshing the Figure. */
  socket: SimplePolygon;
  /** Preview-only Character meshes and composited textures for the textured view. */
  texturedCharacter: TexturedCharacter;
}

function toTexturedCharacter(gameModel: GameModel): TexturedCharacter {
  return {
    meshes: gameModel.meshes.map(({ positions, indices, uvs, materialGroups }) => ({
      positions,
      indices,
      ...(uvs ? { uvs } : {}),
      ...(materialGroups ? { materialGroups } : {}),
    })),
    textures: gameModel.textures ?? [],
  };
}

export interface BaseBuild extends Pick<Design, 'printScale' | 'remesh'>, Pick<Design['base'], 'props' | 'nameOnPlate'> {
  sizeId: BaseSizeId;
  socket: SimplePolygon;
}

export type PieceStage = 'figure' | 'base';

/**
 * Turns a Design into its two printable pieces, in millimetres, Z up: the
 * Base resting on z = 0, centred on the origin, and the Figure standing on
 * its top.
 */
export async function buildPieces(
  design: Design, gameData: GameDataProvider, onStage?: (stage: PieceStage) => void,
): Promise<BuiltPieces> {
  onStage?.('figure');
  const wasm = await loadManifold();
  const gameModel = await gameData.assembleCharacter(design.character);
  const { placement, clearanceMm, printScale, remesh } = design;
  const figure = solidify(wasm, gameModel.meshes, printScale, remesh);
  let figureSolid: Solid;
  let socket: SimplePolygon;
  try {
    const plug = contactProfile(wasm, figure, placement, remesh.voxelMm);
    socket = socketProfile(wasm, plug, clearanceMm);
    const rotated = figure.rotate(0, 0, placement.rotationDeg);
    const standing = rotated.translate(placement.xMm, placement.yMm, BASE.height - figure.boundingBox().min[2]);
    rotated.delete();
    try {
      figureSolid = toSolid(attachPlug(wasm, standing, plug), 'Figure');
    } finally {
      standing.delete();
    }
  } finally {
    figure.delete();
  }
  const suggested = suggestBaseSize(figureSolid, socket);
  const sizeId = design.base.sizeId ?? suggested.id;
  onStage?.('base');
  const base = await buildBase({ ...design.base, sizeId, printScale, remesh, socket }, gameData);
  return { base, figure: figureSolid, socket, suggested, texturedCharacter: toTexturedCharacter(gameModel) };
}

export async function buildBase(
  { sizeId, props, nameOnPlate, printScale, remesh, socket }: BaseBuild,
  gameData: GameDataProvider,
): Promise<Solid> {
  const size = findBaseSize(sizeId);
  if (!size) throw new Error(`Unknown Base size: ${sizeId}.`);
  const wasm = await loadManifold();
  const { Manifold } = wasm;
  const { height } = BASE;
  const baseSolid = createBaseSolid(wasm, size, socket);
  const parts = [baseSolid];
  try {
    if (nameOnPlate.text.trim()) {
      parts[0] = applyNameOnPlate(wasm, baseSolid, size, nameOnPlate);
      baseSolid.delete();
    }
    for (const prop of props) {
      const gameModel = await gameData.loadProp(prop.id);
      const solid = solidify(wasm, gameModel.meshes, printScale * prop.scale, remesh);
      const { min, max } = solid.boundingBox();
      const centred = solid.translate(-(min[0] + max[0]) / 2, -(min[1] + max[1]) / 2, -min[2]);
      const rotated = centred.rotate(0, 0, prop.rotationDeg);
      // Sink the lowest point two voxels into the top so contact has positive volume.
      parts.push(rotated.translate(prop.xMm, prop.yMm, height - 2 * remesh.voxelMm));
      rotated.delete();
      centred.delete();
      solid.delete();
    }
    const fused = Manifold.union(parts);
    try {
      return toSolid(cutSocket(wasm, fused, socket), 'Base');
    } finally {
      fused.delete();
    }
  } finally {
    for (const part of parts) part.delete();
  }
}

/** Use the same key and cut as the figurine, on two small, flat-backed blocks. */
export async function buildFitTest(clearanceMm: number): Promise<FitTestPieces> {
  const wasm = await loadManifold();
  const gripHeight = 2;
  const block = wasm.Manifold.cube([12, 8, BASE.height], true);
  const base = block.translate(0, 0, BASE.height / 2);
  block.delete();
  const handle = wasm.Manifold.cube([10, 6, gripHeight], true);
  const grip = handle.translate(0, 0, BASE.height + gripHeight / 2);
  handle.delete();
  try {
    const keyed = attachPlug(wasm, grip, PLUG_PROFILE);
    const flipped = keyed.rotate(180, 0, 0);
    keyed.delete();
    const printable = flipped.translate(0, 0, BASE.height + gripHeight);
    flipped.delete();
    return {
      plug: toSolid(printable, 'Plug'),
      socket: toSolid(cutSocket(wasm, base, socketProfile(wasm, PLUG_PROFILE, clearanceMm)), 'Socket'),
    };
  } finally {
    grip.delete();
    base.delete();
  }
}

/** Builds a beveled round or oval Base resting on z = 0, centred on the origin. */
function createBaseSolid(wasm: ManifoldToplevel, size: BaseSize, socket: SimplePolygon): Manifold {
  const { height, bevel } = BASE;
  const rim = baseRim(size);
  if (!fitsSocket(rim, socket)) {
    throw new Error('The Socket crosses the rim. Move the Figure inward or choose a larger Base.');
  }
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
    const { ox, oy, tx, ty } = rim[i]!;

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
function toSolid(manifold: Manifold, name: 'Base' | 'Figure' | 'Plug' | 'Socket'): Solid {
  try {
    if (partCount(manifold) !== 1 || manifold.volume() <= 0) {
      const guidance = name === 'Figure' ? ` ${COARSER_DETAIL}` : '';
      throw new Error(`The ${name} is empty or has disconnected parts. Check that the parts touch.${guidance}`);
    }
    const solid = exteriorOf(manifold);
    if (hasCoincidentVertices(solid.positions)) {
      const guidance = name === 'Figure' ? COARSER_DETAIL : 'Try a different scale.';
      throw new Error(`The ${name} has touching edges. ${guidance}`);
    }
    return solid;
  } finally {
    manifold.delete();
  }
}

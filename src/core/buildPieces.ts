import type { Manifold, ManifoldToplevel, SimplePolygon } from 'manifold-3d';
import { BASE_SEGMENTS, baseRim, findBaseSize, fitsBaseTop, suggestBaseSize, type BaseSize, type BaseSizeId } from './baseSize';
import { BASE, figureSeatHeight, type Design } from './design';
import { applyNameOnPlate } from './nameOnPlate';
import { attachPlug, cutSocket, figurePlugs, offsetPlugProfile, PLUG_PROFILE, socketBacking, type SocketSeat } from './plug';
import { poseGameModel, summarizeAnimations } from './pose';
import { COARSER_DETAIL } from './remeshSettings';
import { exteriorOf, hasCoincidentVertices, loadManifold, partCount } from '../geometry/manifold';
import type { FitTestPieces, PrintPieces, Solid } from '../geometry/solid';
import { solidify } from '../geometry/solidify';
import type { AnimationClipSummary, GameDataProvider, GameModel, GameModelTexture, SurfaceMesh } from '../gameData/provider';

/** Preview-only geometry and RGBA textures for the textured view. Never exported. */
export interface TexturedCharacter {
  meshes: SurfaceMesh[];
  textures: GameModelTexture[];
}

export interface PreviewPieces extends PrintPieces {
  suggested: BaseSize;
  figureSeatMm: number;
}

export interface BuiltPieces extends PreviewPieces {
  /** Reuse the Sockets and any Pillar for size and lettering edits. */
  sockets: SocketSeat[];
  /** Preview-only Character meshes and composited textures for the textured view. */
  texturedCharacter: TexturedCharacter;
  /** Animations available on the assembled Character. */
  animations: AnimationClipSummary[];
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
  sockets: SocketSeat[];
}

function seatFootprint(socket: SocketSeat): SimplePolygon {
  return socket.pillarOutline ?? socket.profile;
}

export type PieceStage = 'figure' | 'base';

/**
 * Pose a Character without solidifying it, for responsive textured scrubbing.
 * Uses the exact same posing path as buildPieces and export.
 */
export async function buildTexturedPose(
  design: Pick<Design, 'character' | 'pose'>,
  gameData: GameDataProvider,
): Promise<TexturedCharacter> {
  const gameModel = await gameData.assembleCharacter(design.character);
  const posed = await poseGameModel(gameModel, design.pose);
  return toTexturedCharacter(posed);
}

/**
 * Turns a Design into its two printable pieces, in millimetres, Z up: the
 * Base resting on z = 0, centred on the origin, and the Figure seated on
 * the Base, a Prop or a Pillar.
 */
export async function buildPieces(
  design: Design, gameData: GameDataProvider, onStage?: (stage: PieceStage) => void,
): Promise<BuiltPieces> {
  onStage?.('figure');
  const wasm = await loadManifold();
  const gameModel = await gameData.assembleCharacter(design.character);
  const posed = await poseGameModel(gameModel, design.pose);
  const { placement, printScale, remesh } = design;
  const figure = solidify(wasm, posed, printScale, remesh);
  const topMm = figureSeatHeight(placement);
  const rotated = figure.rotate(0, 0, placement.rotationDeg);
  const standing = rotated.translate(placement.xMm, placement.yMm, topMm - figure.boundingBox().min[2]);
  rotated.delete();
  figure.delete();
  try {
    onStage?.('base');
    return await withPlacedProps(wasm, gameData, { printScale, remesh, props: design.base.props }, props => {
      const plugs = figurePlugs(wasm, standing, props, design);
      const sockets = plugs.map(plug => plug.socket);
      const figureSolid = finishPiece('Figure', standing, plugs, (piece, { profile, socket }) =>
        attachPlug(wasm, piece, profile, socket.topMm));
      const suggested = suggestBaseSize(figureSolid, sockets.flatMap(seatFootprint));
      const sizeId = design.base.sizeId ?? suggested.id;
      const base = assembleBase(wasm, sizeId, design.base.nameOnPlate, sockets, props);
      return {
        base,
        figure: figureSolid,
        sockets,
        suggested,
        figureSeatMm: topMm,
        texturedCharacter: toTexturedCharacter(posed),
        animations: summarizeAnimations(gameModel.animations),
      };
    });
  } finally {
    standing.delete();
  }
}

async function withPlacedProps<T>(
  wasm: ManifoldToplevel, gameData: GameDataProvider,
  { props, printScale, remesh }: Pick<BaseBuild, 'props' | 'printScale' | 'remesh'>,
  build: (placed: Manifold[]) => T,
): Promise<T> {
  const placed: Manifold[] = [];
  try {
    for (const prop of props) {
      const gameModel = await gameData.loadProp(prop.id);
      const sinkMm = 2 * remesh.voxelMm;
      const solid = solidify(wasm, gameModel, printScale * prop.scale, remesh, { groundBandMm: sinkMm });
      const { min, max } = solid.boundingBox();
      const centred = solid.translate(-(min[0] + max[0]) / 2, -(min[1] + max[1]) / 2, -min[2]);
      const rotated = centred.rotate(0, 0, prop.rotationDeg);
      // Sink the lowest point two voxels into the top so contact has positive volume.
      placed.push(rotated.translate(prop.xMm, prop.yMm, BASE.height - sinkMm));
      rotated.delete();
      centred.delete();
      solid.delete();
    }
    return build(placed);
  } finally {
    for (const prop of placed) prop.delete();
  }
}

export async function buildBase(input: BaseBuild, gameData: GameDataProvider): Promise<Solid> {
  const wasm = await loadManifold();
  return withPlacedProps(wasm, gameData, input, props =>
    assembleBase(wasm, input.sizeId, input.nameOnPlate, input.sockets, props));
}

function assembleBase(
  wasm: ManifoldToplevel, sizeId: BaseSizeId, nameOnPlate: Design['base']['nameOnPlate'],
  sockets: SocketSeat[], props: Manifold[],
): Solid {
  const size = findBaseSize(sizeId);
  if (!size) throw new Error(`Unknown Base size: ${sizeId}.`);
  const { Manifold } = wasm;
  const { height } = BASE;
  const rim = baseRim(size);
  const baseSolid = createBaseSolid(wasm, rim);
  const parts = [baseSolid];
  try {
    if (nameOnPlate.text.trim()) {
      parts[0] = applyNameOnPlate(wasm, baseSolid, size, nameOnPlate);
      baseSolid.delete();
    }
    for (const socket of sockets) {
      if (!fitsBaseTop(rim, seatFootprint(socket))) {
        const feature = socket.pillarOutline ? 'Pillar' : 'Socket';
        throw new Error(`The ${feature} crosses the rim. Move the Figure inward or choose a larger Base.`);
      }
      if (!socket.pillarOutline) {
        if (socket.topMm > BASE.height) parts.push(socketBacking(wasm, socket));
        continue;
      }
      // Start inside the Base so the union joins the Pillar with positive volume.
      const bottom = height - BASE.bevel;
      const pillar = Manifold.extrude(socket.pillarOutline, socket.topMm - bottom);
      parts.push(pillar.translate(0, 0, bottom));
      pillar.delete();
    }
    for (const [index, prop] of props.entries()) {
      const sink = Math.max(...sockets.map(s => s.propSinkMm[index] ?? 0));
      parts.push(prop.translate(0, 0, -sink));
    }
    const fused = Manifold.union(parts);
    parts.push(fused);
    return finishPiece('Base', fused, sockets, (piece, socket) =>
      cutSocket(wasm, piece, socket.profile, socket.topMm));
  } finally {
    for (const part of parts) part.delete();
  }
}

/** The caller owns the original. Release each intermediate after the next boolean. */
function finishPiece<T>(
  name: 'Figure' | 'Base', original: Manifold, fittings: T[], apply: (piece: Manifold, fitting: T) => Manifold,
): Solid {
  let result: Manifold | undefined;
  for (const fitting of fittings) {
    const previous = result;
    try {
      result = apply(previous ?? original, fitting);
    } finally {
      previous?.delete();
    }
  }
  if (!result) throw new Error('The Figure needs a Plug and Socket.');
  return toSolid(result, name);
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
      socket: toSolid(cutSocket(wasm, base, offsetPlugProfile(wasm, PLUG_PROFILE, clearanceMm)), 'Socket'),
    };
  } finally {
    grip.delete();
    base.delete();
  }
}

/** Builds a beveled round or oval Base resting on z = 0, centred on the origin. */
function createBaseSolid(wasm: ManifoldToplevel, rim: ReturnType<typeof baseRim>): Manifold {
  const { height, bevel } = BASE;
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

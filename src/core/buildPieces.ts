import type { Manifold, ManifoldToplevel } from 'manifold-3d';
import type { Design } from './design';
import { DEFAULT_PRINT_SCALE } from './printScale';
import { loadManifold, positionsOf } from '../geometry/manifold';
import type { PrintPieces, Solid } from '../geometry/solid';
import type { GameDataProvider, GameModelMesh } from '../gameData/provider';

/**
 * The fixed Base of this first version: a round, beveled disc, in mm.
 * Ticket 07 brings the standard sizes, ovals and the size suggestion.
 */
const BASE = { diameter: 32, height: 4, bevel: 1, segments: 96 };

/**
 * Turns a Design into its two printable pieces, in millimetres, Z up: the
 * Base resting on z = 0, centred on the origin, and the Figure standing on
 * its top.
 */
export async function buildPieces(design: Design, gameData: GameDataProvider): Promise<PrintPieces> {
  const wasm = await loadManifold();
  const gameModel = await gameData.assembleCharacter(design.character);
  const figure = fuseFigure(wasm, gameModel.meshes, DEFAULT_PRINT_SCALE);
  let standing: Manifold;
  try {
    standing = figure.translate(0, 0, BASE.height - figure.boundingBox().min[2]);
  } finally {
    figure.delete();
  }
  const figureSolid = toSolid(standing);
  return { base: toSolid(buildBase(wasm)), figure: figureSolid };
}

/**
 * Fuses the Character's parts into one solid with an exact union, scaled from
 * yards to millimetres by the Print Scale.
 *
 * Interim: this only works on closed, manifold parts such as the fake
 * provider's. Real game parts are open and overlapping, so ticket 02 replaces
 * it with the voxel remesh of ADR-0004.
 */
function fuseFigure(wasm: ManifoldToplevel, meshes: GameModelMesh[], printScale: number): Manifold {
  const { Manifold, Mesh } = wasm;
  const parts: Manifold[] = [];
  try {
    for (const part of meshes) {
      const vertProperties = part.positions.map((coordinate) => coordinate * printScale);
      const mesh = new Mesh({ numProp: 3, vertProperties, triVerts: part.indices });
      mesh.merge();
      try {
        parts.push(new Manifold(mesh));
      } catch (error) {
        throw new Error('A Figure part is not a closed solid; open parts need the voxel remesh (ticket 02).', {
          cause: error,
        });
      }
    }
    return Manifold.union(parts);
  } finally {
    for (const part of parts) part.delete();
  }
}

function buildBase({ Manifold }: ManifoldToplevel): Manifold {
  const { diameter, height, bevel, segments } = BASE;
  const radius = diameter / 2;
  return Manifold.revolve(
    [[0, 0], [radius, 0], [radius, height - bevel], [radius - bevel, height], [0, height]],
    segments,
  );
}

/** Copies a manifold into a Solid and frees it. */
function toSolid(manifold: Manifold): Solid {
  try {
    const mesh = manifold.getMesh();
    return { positions: positionsOf(mesh), indices: new Uint32Array(mesh.triVerts) };
  } finally {
    manifold.delete();
  }
}

import type { Manifold } from 'manifold-3d';
import { BASE, type Design, type Prop } from './design';
import { DEFAULT_PRINT_SCALE } from './printScale';
import { exteriorOf, hasCoincidentVertices, loadManifold } from '../geometry/manifold';
import type { PrintPieces, Solid } from '../geometry/solid';
import { solidify, VOXEL_MM } from '../geometry/solidify';
import type { GameDataProvider } from '../gameData/provider';

/**
 * Turns a Design into its two printable pieces, in millimetres, Z up: the
 * Base resting on z = 0, centred on the origin, and the Figure standing on
 * its top.
 */
export async function buildPieces(design: Design, gameData: GameDataProvider): Promise<PrintPieces> {
  const wasm = await loadManifold();
  const base = await buildBase(design.base.props, gameData);
  const gameModel = await gameData.assembleCharacter(design.character);
  const figure = solidify(wasm, gameModel.meshes, DEFAULT_PRINT_SCALE);
  let standing: Manifold;
  try {
    standing = figure.translate(0, 0, BASE.height - figure.boundingBox().min[2]);
  } finally {
    figure.delete();
  }
  const figureSolid = toSolid(standing, 'Figure');
  return { base, figure: figureSolid };
}

export async function buildBase(props: Prop[], gameData: GameDataProvider): Promise<Solid> {
  const wasm = await loadManifold();
  const { Manifold } = wasm;
  const { diameter, height, bevel } = BASE;
  const radius = diameter / 2;
  const disc = Manifold.revolve(
    [[0, 0], [radius, 0], [radius, height - bevel], [radius - bevel, height], [0, height]],
    96,
  );
  const parts = [disc];
  try {
    for (const prop of props) {
      const gameModel = await gameData.loadProp(prop.id);
      const solid = solidify(wasm, gameModel.meshes, DEFAULT_PRINT_SCALE * prop.scale);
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

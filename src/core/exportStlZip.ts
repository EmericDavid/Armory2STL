import type { Design } from './design';
import { buildPieces } from './buildPieces';
import { writeStlZip } from '../export/stl';
import type { GameDataProvider } from '../gameData/provider';

/** Exports a Design as a zip holding one STL per piece, in millimetres. */
export async function exportStlZip(design: Design, gameData: GameDataProvider): Promise<Uint8Array> {
  return writeStlZip(await buildPieces(design, gameData));
}

import { zipSync } from 'fflate';
import type { Design } from './design';
import { buildPieces } from './buildPieces';
import { writeBinaryStl } from '../export/stl';
import type { GameDataProvider } from '../gameData/provider';

/** Exports a Design as a zip holding one STL per piece, in millimetres. */
export async function exportStlZip(design: Design, gameData: GameDataProvider): Promise<Uint8Array> {
  const pieces = await buildPieces(design, gameData);
  return zipSync({
    'Base.stl': writeBinaryStl(pieces.base, 'Base'),
    'Figure.stl': writeBinaryStl(pieces.figure, 'Figure'),
  });
}

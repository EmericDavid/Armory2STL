import type { GameDataProvider } from '../gameData/provider';
import { writeStlZip } from '../export/stl';
import { writeThreeMf } from '../export/threeMf';
import { buildPieces } from './buildPieces';
import type { Design } from './design';

/** Exports a Design in both formats from the same two printable pieces. */
export async function exportPrintFiles(
  design: Design,
  gameData: GameDataProvider,
): Promise<{ stlZip: Uint8Array; threeMf: Uint8Array }> {
  const pieces = await buildPieces(design, gameData);
  return { stlZip: writeStlZip(pieces), threeMf: writeThreeMf(pieces) };
}

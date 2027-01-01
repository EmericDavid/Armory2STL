import type { GameDataProvider } from '../gameData/provider';
import { writeFitTestZip, writeStlZip } from '../export/stl';
import { writeThreeMf } from '../export/threeMf';
import { buildFitTest, buildPieces } from './buildPieces';
import type { Design } from './design';

export async function exportFitTest(clearanceMm: number): Promise<Uint8Array> {
  return writeFitTestZip(await buildFitTest(clearanceMm));
}

/** Exports a Design in both formats from the same two printable pieces. */
export async function exportPrintFiles(
  design: Design,
  gameData: GameDataProvider,
): Promise<{ stlZip: Uint8Array; threeMf: Uint8Array }> {
  const pieces = await buildPieces(design, gameData);
  return { stlZip: writeStlZip(pieces), threeMf: writeThreeMf(pieces) };
}

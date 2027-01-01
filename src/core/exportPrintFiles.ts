import type { GameDataProvider } from '../gameData/provider';
import { writeFitTestZip, writeStlZip } from '../export/stl';
import { writeThreeMf } from '../export/threeMf';
import { buildFitTest, buildPieces, type PieceStage } from './buildPieces';
import type { Design } from './design';

export async function exportFitTest(clearanceMm: number): Promise<Uint8Array> {
  return writeFitTestZip(await buildFitTest(clearanceMm));
}

export type ExportBuildStage = PieceStage | 'stl' | '3mf';

/** Exports a Design in both formats from the same two printable pieces. */
export async function exportPrintFiles(
  design: Design,
  gameData: GameDataProvider,
  onStage?: (stage: ExportBuildStage) => void,
): Promise<{ stlZip: Uint8Array; threeMf: Uint8Array }> {
  const pieces = await buildPieces(design, gameData, onStage);
  onStage?.('stl');
  const stlZip = writeStlZip(pieces);
  onStage?.('3mf');
  return { stlZip, threeMf: writeThreeMf(pieces) };
}

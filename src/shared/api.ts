import type { PrintPieces } from '../geometry/solid';

export interface ExportPaths {
  stlZip: string;
  threeMf: string;
}

/** What the preload exposes to the renderer as `window.armory2stl`. */
export interface Armory2StlApi {
  /** Builds the Base and Figure of the current Design, in millimetres. */
  buildPieces(): Promise<PrintPieces>;
  /** Saves the current Design to a JSON file, or returns null on cancel. */
  saveDesign(): Promise<string | null>;
  /** Opens a Design and returns its preview, or returns null on cancel. */
  openDesign(): Promise<{ path: string; pieces: PrintPieces } | null>;
  /**
   * Asks where to save, then writes the zip of STLs and the matching 3MF.
   * Resolves to both saved paths, or null when the user cancels.
   */
  exportPrintFiles(): Promise<ExportPaths | null>;
}

export const IPC = {
  buildPieces: 'pieces:build',
  saveDesign: 'design:save',
  openDesign: 'design:open',
  exportPrintFiles: 'export:print-files',
} as const;

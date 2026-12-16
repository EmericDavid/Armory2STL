import type { PrintPieces } from '../geometry/solid';

/** What the preload exposes to the renderer as `window.armory2stl`. */
export interface Armory2StlApi {
  /** Builds the Base and Figure of the current Design, in millimetres. */
  buildPieces(): Promise<PrintPieces>;
  /**
   * Asks where to save, then writes the zip of STLs.
   * Resolves to the saved path, or null when the user cancels.
   */
  exportStlZip(): Promise<string | null>;
}

export const IPC = {
  buildPieces: 'pieces:build',
  exportStlZip: 'export:stl-zip',
} as const;

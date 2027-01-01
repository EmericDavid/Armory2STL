import type { Prop } from '../core/design';
import type { PropSearch } from '../gameData/provider';
import type { PrintPieces, Solid } from '../geometry/solid';

interface Preview {
  pieces: PrintPieces;
  props: Prop[];
  printScale: number;
}

export interface ExportPaths {
  stlZip: string;
  threeMf: string;
}

/** What the preload exposes to the renderer as `window.armory2stl`. */
export interface Armory2StlApi {
  /** Builds the Base and Figure of the current Design, in millimetres. */
  buildPieces(): Promise<Preview & { install?: string }>;
  chooseInstall(): Promise<{ folder: string; base?: Solid } | null>;
  searchProps(query: string, start: number): Promise<PropSearch>;
  setProps(props: Prop[]): Promise<Solid>;
  /** Updates the Design's Print Scale and returns rebuilt pieces. */
  setPrintScale(printScale: number): Promise<PrintPieces>;
  /** Saves the current Design to a JSON file, or returns null on cancel. */
  saveDesign(): Promise<string | null>;
  /** Opens a Design and returns its preview, or returns null on cancel. */
  openDesign(): Promise<(Preview & { path: string }) | null>;
  /**
   * Asks where to save, then writes the zip of STLs and the matching 3MF.
   * Resolves to both saved paths, or null when the user cancels.
   */
  exportPrintFiles(): Promise<ExportPaths | null>;
}

export const IPC = {
  buildPieces: 'pieces:build',
  chooseInstall: 'install:choose',
  searchProps: 'props:search',
  setProps: 'props:set',
  setPrintScale: 'print-scale:set',
  saveDesign: 'design:save',
  openDesign: 'design:open',
  exportPrintFiles: 'export:print-files',
} as const;

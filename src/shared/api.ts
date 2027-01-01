import type { BaseSizeId } from '../core/baseSize';
import type { NameOnPlate, Placement, Prop } from '../core/design';
import type { ExportBuildStage } from '../core/exportPrintFiles';
import type { RemeshSettings } from '../core/remeshSettings';
import type { PropSearch } from '../gameData/provider';
import type { PreviewPieces } from '../core/buildPieces';
import type { Solid } from '../geometry/solid';

interface Preview {
  pieces: PreviewPieces;
  baseSizeId: BaseSizeId | null;
  nameOnPlate: NameOnPlate;
  props: Prop[];
  printScale: number;
  placement: Placement;
  clearanceMm: number;
  remesh: RemeshSettings;
}

export type ExportStage = ExportBuildStage | 'saving';

export interface ExportPaths {
  stlZip: string;
  threeMf: string;
}

/** What the preload exposes to the renderer as `window.armory2stl`. */
export interface Armory2StlApi {
  /** Builds the Base and Figure of the current Design, in millimetres. */
  buildPieces(): Promise<Preview & { install?: string; warning?: string }>;
  chooseInstall(): Promise<{ folder: string; base?: Solid } | null>;
  searchProps(query: string, start: number): Promise<PropSearch>;
  setProps(props: Prop[]): Promise<Solid>;
  /** Sets the Base size override (or null for automatic suggestion) and returns the rebuilt Base. */
  setBaseSize(sizeId: BaseSizeId | null): Promise<Solid>;
  setNameOnPlate(name: NameOnPlate): Promise<Solid>;
  /** Updates the Design's Print Scale and returns rebuilt pieces. */
  setPrintScale(printScale: number): Promise<PreviewPieces>;
  setFigure(placement: Placement, clearanceMm: number): Promise<PreviewPieces>;
  setRemeshSettings(settings: RemeshSettings): Promise<PreviewPieces>;
  exportFitTest(): Promise<string | null>;
  /** Saves the current Design to a JSON file, or returns null on cancel. */
  saveDesign(): Promise<string | null>;
  /** Opens a Design and returns its preview, or returns null on cancel. */
  openDesign(): Promise<(Preview & { path: string }) | null>;
  /**
   * Asks where to save, then writes the zip of STLs and the matching 3MF.
   * Resolves to both saved paths, or null when the user cancels.
   */
  exportPrintFiles(): Promise<ExportPaths | null>;
  onExportStage(listener: (stage: ExportStage) => void): () => void;
}

export const IPC = {
  buildPieces: 'pieces:build',
  chooseInstall: 'install:choose',
  searchProps: 'props:search',
  setProps: 'props:set',
  setBaseSize: 'base-size:set',
  setNameOnPlate: 'name-on-plate:set',
  setPrintScale: 'print-scale:set',
  setFigure: 'figure:set',
  setRemeshSettings: 'remesh:set',
  exportFitTest: 'export:fit-test',
  saveDesign: 'design:save',
  openDesign: 'design:open',
  exportPrintFiles: 'export:print-files',
  exportStage: 'export:stage',
} as const;

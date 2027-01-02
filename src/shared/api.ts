import type { BaseSizeId } from '../core/baseSize';
import type { Character, FigurePlacement, NameOnPlate, Pose, Prop } from '../core/design';
import type { ExportBuildStage } from '../core/exportPrintFiles';
import type { RemeshSettings } from '../core/remeshSettings';
import type { AnimationClipSummary, CustomizationOption, PlayableRace, PropSearch } from '../gameData/provider';
import type { PreviewPieces, TexturedCharacter } from '../core/buildPieces';
import type { Solid } from '../geometry/solid';

export interface Preview {
  pieces: PreviewPieces;
  texturedCharacter: TexturedCharacter;
  character: Character;
  customizations: CustomizationOption[];
  pose: Pose;
  animations: AnimationClipSummary[];
  baseSizeId: BaseSizeId | null;
  nameOnPlate: NameOnPlate;
  props: Prop[];
  printScale: number;
  placement: FigurePlacement;
  clearanceMm: number;
  remesh: RemeshSettings;
}

export interface CharacterPreview {
  pieces: PreviewPieces;
  texturedCharacter: TexturedCharacter;
  character: Character;
  customizations: CustomizationOption[];
  pose: Pose;
  animations: AnimationClipSummary[];
}

export interface PosePreview {
  pieces: PreviewPieces;
  texturedCharacter: TexturedCharacter;
  pose: Pose;
}

export type ExportStage = ExportBuildStage | 'saving';

export interface ExportPaths {
  stlZip: string;
  threeMf: string;
}

/** What the preload exposes to the renderer as `window.armory2stl`. */
export interface Armory2StlApi {
  /** Builds the Base and Figure of the current Design, in millimetres. */
  buildPieces(): Promise<Preview & { races: PlayableRace[]; install?: string; warning?: string }>;
  chooseInstall(): Promise<(Preview & { folder: string; races: PlayableRace[] }) | null>;
  setCharacter(character: Character): Promise<CharacterPreview>;
  /** Pose the textured Character without solidifying, for live frame scrubbing. */
  previewPose(pose: Pose): Promise<TexturedCharacter>;
  /** Freeze the Character in a Pose and rebuild both the textured view and grey print preview. */
  setPose(pose: Pose): Promise<PosePreview>;
  searchProps(query: string, start: number): Promise<PropSearch>;
  setProps(props: Prop[]): Promise<PreviewPieces>;
  /** Sets the Base size override (or null for automatic suggestion) and returns the rebuilt Base. */
  setBaseSize(sizeId: BaseSizeId | null): Promise<Solid>;
  setNameOnPlate(name: NameOnPlate): Promise<Solid>;
  /** Updates the Design's Print Scale and returns rebuilt pieces. */
  setPrintScale(printScale: number): Promise<PreviewPieces>;
  setFigure(placement: FigurePlacement, clearanceMm: number): Promise<PreviewPieces>;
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
  setCharacter: 'character:set',
  previewPose: 'pose:preview',
  setPose: 'pose:set',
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

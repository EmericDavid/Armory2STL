import { BASE_PROFILE, type BaseSizeId } from './baseSize';
import type { RemeshSettings } from './remeshSettings';

/**
 * A Design is everything the user chose for one figurine. It holds choices
 * only (IDs and settings), never geometry or game assets.
 *
 * See designFile.ts for the on-disk format and versioning rules.
 */
export interface Design {
  character: Character;
  pose: Pose;
  base: {
    /** Standard Base preset ID, or null to follow the automatic size suggestion. */
    sizeId: BaseSizeId | null;
    props: Prop[];
    nameOnPlate: NameOnPlate;
  };
  /** Print Scale in millimetres per game yard; one ratio applies to every Figure. */
  printScale: number;
  placement: FigurePlacement;
  /** Space between the Plug and each Socket wall in millimetres. */
  clearanceMm: number;
  remesh: RemeshSettings;
}

/** Frozen stance of a Character: an animation ID and frame time in milliseconds. */
export interface Pose {
  /** AnimationData ID, e.g. 0 for Stand. */
  animationId: number;
  /** Frame time in milliseconds from the start of the animation. */
  frameTimeMs: number;
}

export const DEFAULT_POSE: Pose = { animationId: 0, frameTimeMs: 0 };

/** Shared vertical profile of every standard Base, in millimetres. */
export const BASE = BASE_PROFILE;

export interface NameOnPlate {
  text: string;
  style: 'cut-in' | 'raised';
}

export const PLAIN_RIM: NameOnPlate = { text: '', style: 'cut-in' };

/** Millimetres from the Base centre, after rotation about Z. */
export interface Placement {
  xMm: number;
  yMm: number;
  rotationDeg: number;
}

export interface FigurePlacement extends Placement {
  /** Distance from the Base top to the Figure's lowest point, before adding the Plug. */
  liftMm: number;
}

export const CENTRED: FigurePlacement = { xMm: 0, yMm: 0, rotationDeg: 0, liftMm: 0 };

export function figureSeatHeight({ liftMm }: FigurePlacement): number {
  return BASE.height + liftMm;
}

export const DEFAULT_CLEARANCE_MM = 0.15;
export const MAX_CLEARANCE_MM = 0.5;

export interface Prop extends Placement {
  /** FileDataID of the M2. */
  id: number;
  /** Multiplier on the Design's Print Scale. */
  scale: number;
}

/** Body type, as the game numbers them (0 = Body 1, 1 = Body 2). */
export type BodyType = 0 | 1;

/** A player Character, as the game data describes it: IDs only. */
export interface Character {
  /** Playable race ID (ChrRaces). */
  raceId: number;
  /** Body type, as the game numbers them. */
  bodyType: BodyType;
  /** Selected ChrCustomizationChoice IDs. Empty uses the race and body type defaults. */
  choices: number[];
}

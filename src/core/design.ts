/**
 * A Design is everything the user chose for one figurine. It holds choices
 * only (IDs and settings), never geometry or game assets.
 *
 * See designFile.ts for the on-disk format and versioning rules.
 */
export interface Design {
  character: Character;
  base: { props: Prop[] };
  /** Print Scale in millimetres per game yard; one ratio applies to every Figure. */
  printScale: number;
}

/** Dimensions of the current round Base in millimetres. */
export const BASE = { diameter: 32, height: 4, bevel: 1 } as const;

/** One placement of a Prop, centred on the Base in mm, rotated about Z. */
export interface Prop {
  /** FileDataID of the M2. */
  id: number;
  xMm: number;
  yMm: number;
  rotationDeg: number;
  /** Multiplier on the Design's Print Scale. */
  scale: number;
}

/** A player Character, as the game data describes it: IDs only. */
export interface Character {
  /** Playable race ID (ChrRaces). */
  raceId: number;
  /** Body type, as the game numbers them. */
  bodyType: 0 | 1;
}

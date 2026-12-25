/**
 * A Design is everything the user chose for one figurine. It holds choices
 * only (IDs and settings), never geometry or game assets.
 *
 * See designFile.ts for the on-disk format and versioning rules.
 */
export interface Design {
  character: Character;
}

/** A player Character, as the game data describes it: IDs only. */
export interface Character {
  /** Playable race ID (ChrRaces). */
  raceId: number;
  /** Body type, as the game numbers them. */
  bodyType: 0 | 1;
}

/**
 * A Design is everything the user chose for one figurine. It holds choices
 * only (IDs and settings), never geometry or game assets.
 *
 * Ticket 01 keeps it in memory with the fields that exist so far; saving,
 * versioning and the later fields (Mount, Pose, Base, Print Scale…) come with
 * the tickets that introduce them.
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

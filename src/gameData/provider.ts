import type { Character } from '../core/design';

/**
 * The one seam to game data. The real provider (wow.export's code reading the
 * local install or Blizzard's CDN) and the fake provider used by tests and by
 * early builds both implement it.
 *
 * Later tickets add races, Transmog, Mounts, preview textures and alpha masks.
 */
export interface GameDataProvider {
  /** Assemble a Character at bind pose. Reject unavailable choices with errors naming the missing IDs. */
  assembleCharacter(character: Character): Promise<GameModel>;
  searchProps(query: string, start?: number): Promise<PropSearch>;
  loadProp(id: number): Promise<GameModel>;
}

export interface PropSearch {
  results: PropMatch[];
  next: number | null;
}

export interface PropMatch {
  id: number;
  fileName: string;
  preview: Pick<GameModelMesh, 'positions' | 'indices'>;
}

/**
 * A Game Model: a Character, Mount or Prop as the game describes it, in game
 * units (yards), Z up, like M2 files. Particle and ribbon effects are never
 * part of it.
 */
export interface GameModel {
  meshes: GameModelMesh[];
  skeleton: Bone[];
  animations: AnimationClip[];
  attachments: Attachment[];
}

/**
 * A triangle mesh. Game meshes are not guaranteed to be closed: the pipeline
 * must not rely on it.
 */
export interface GameModelMesh {
  /** x, y, z per vertex, in yards. */
  positions: Float32Array;
  /** Three vertex indices per triangle, counter-clockwise seen from outside. */
  indices: Uint32Array;
  /** Four bone indices per vertex, as in M2 vertices. */
  boneIndices: Uint8Array;
  /** Four weights per vertex, 0–255, summing to 255. */
  boneWeights: Uint8Array;
}

export interface Bone {
  name: string;
  /** Index of the parent bone, or -1 for a root. */
  parent: number;
  /** Pivot point at bind pose, in yards. */
  pivot: Vec3;
}

export interface AnimationClip {
  /** AnimationData ID, e.g. 0 for Stand. */
  id: number;
  name: string;
  durationMs: number;
}

export interface Attachment {
  /** Attachment ID, e.g. 0 for MountMain/Shield, 1 for HandRight. */
  id: number;
  /** Index of the bone it follows. */
  bone: number;
  /** Position relative to the bone pivot, in yards. */
  position: Vec3;
}

/** x, y, z in game units. */
export type Vec3 = [number, number, number];

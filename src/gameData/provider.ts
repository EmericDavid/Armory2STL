import type { BodyType, Character } from '../core/design';

/**
 * The one seam to game data. The real provider (wow.export's code reading the
 * local install or Blizzard's CDN) and the fake provider used by tests and by
 * builds without an install both implement it.
 *
 * Later tickets add Transmog and Mounts.
 */
export interface GameDataProvider {
  /** List playable races and their body types by English name. */
  listRaces(): Promise<PlayableRace[]>;
  /** List every customization option and choice for a playable race and body type. */
  listCustomizations(raceId: number, bodyType: BodyType): Promise<CustomizationOption[]>;
  /** Assemble a Character in bind pose (before any Pose). Reject unavailable choices with errors naming the missing IDs. */
  assembleCharacter(character: Character): Promise<GameModel>;
  searchProps(query: string, start?: number): Promise<PropSearch>;
  loadProp(id: number): Promise<GameModel>;
}

export interface PlayableRace {
  id: number;
  name: string;
  bodyTypes: RaceBodyType[];
}

export interface RaceBodyType {
  id: BodyType;
  name: string;
}

export interface CustomizationOption {
  id: number;
  name: string;
  /** Default choice ID when the Character omits this option, or null if unset by default. */
  defaultChoiceId: number | null;
  choices: CustomizationChoice[];
}

export interface CustomizationChoice {
  id: number;
  name: string;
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
  /** Top-down RGBA textures used by the textured view and alpha cut-out remeshing. Never included in print exports. */
  textures?: GameModelTexture[];
  /** Lazily load per-bone animation tracks for an animation ID (including external .anim files). */
  loadAnimationTracks?(animationId: number): Promise<Array<BoneAnimationTrack | undefined>>;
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
  /** Four bone indices per vertex (Uint16Array when remapped onto skeletons with > 256 bones). */
  boneIndices: Uint8Array | Uint16Array;
  /** Four weights per vertex, 0–255, summing to 255. */
  boneWeights: Uint8Array;
  /** Optional texture coordinates (u, v per vertex) for the textured view and alpha cut-out masks. */
  uvs?: Float32Array;
  /** Optional draw groups splitting indices across textures and marking alpha-tested cut-outs. */
  materialGroups?: GameModelMaterialGroup[];
}

/** Triangle surface subset shared by smoothing, solidification and the textured view. */
export type SurfaceMesh = Pick<GameModelMesh, 'positions' | 'indices' | 'uvs' | 'materialGroups'>;

/** Top-down RGBA texture decoded from game data or composited from layers. */
export interface GameModelTexture {
  width: number;
  height: number;
  /** Row-major top-down RGBA bytes (width * height * 4). */
  rgba: Uint8Array;
  /** Horizontal wrap: true = Repeat, false = ClampToEdge. */
  wrapS: boolean;
  /** Vertical wrap: true = Repeat, false = ClampToEdge. */
  wrapT: boolean;
  /** M2 replaceable texture type (e.g. 1 = body skin, 6 = hair, 8 = skin extra). */
  textureType?: number;
  /** Source FileDataIDs composited into this texture. */
  sourceFileDataIds?: number[];
}

/** A contiguous range of triangle indices sharing one texture and alpha-cutout mode. */
export interface GameModelMaterialGroup {
  /** First element in GameModelMesh.indices (multiple of 3). */
  start: number;
  /** Number of elements in this group (multiple of 3). */
  count: number;
  /** Index into GameModel.textures. */
  textureIndex: number;
  /** True for alpha-keyed submeshes (blendingMode 1). */
  alphaTest: boolean;
  /** True for two-sided M2 materials (flags & 0x04). */
  twoSided?: boolean;
}

export interface Bone {
  name: string;
  /** Index of the parent bone, or -1 for a root. */
  parent: number;
  /** Pivot point at bind pose, in yards. */
  pivot: Vec3;
}

export type TrackInterpolation = 'step' | 'linear';

export interface KeyframeTrack<T> {
  interpolation: TrackInterpolation;
  /** Keyframe timestamps in milliseconds. */
  timestamps: number[];
  /** Keyframe values aligned with timestamps. */
  values: T[];
  /** When positive, sample time loops modulo this duration (M2 global sequence). */
  loopDurationMs?: number;
}

/** Unit quaternion [x, y, z, w]. */
export type Quat = [number, number, number, number];

/** Per-bone animation channels in Game Model space (yards, Z up, -Y forward). */
export interface BoneAnimationTrack {
  translation?: KeyframeTrack<Vec3>;
  rotation?: KeyframeTrack<Quat>;
  scale?: KeyframeTrack<Vec3>;
  /** Static scale from Stand (sequence 0) used when this animation omits a scale track. */
  fallbackScale?: Vec3;
}

export interface AnimationClip {
  /** AnimationData ID, e.g. 0 for Stand. */
  id: number;
  name: string;
  durationMs: number;
  /** True when the animation's keyframes live in an external .anim file. */
  external?: boolean;
  /** Inline per-bone tracks (indexed by skeleton bone index), when already in memory. */
  tracks?: Array<BoneAnimationTrack | undefined>;
}

/** Lightweight clip metadata sent across IPC to the Pose editor. */
export type AnimationClipSummary = Pick<AnimationClip, 'id' | 'name' | 'durationMs' | 'external'>;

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

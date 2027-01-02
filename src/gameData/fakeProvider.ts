import type { Manifold, ManifoldToplevel } from 'manifold-3d';
import { HUMAN_MALE_HEIGHT_YARDS } from '../core/printScale';
import { loadManifold, positionsOf } from '../geometry/manifold';
import type {
  AnimationClip, Attachment, Bone, BoneAnimationTrack, CustomizationOption, GameDataProvider, GameModel,
  GameModelMesh, GameModelTexture, PlayableRace, Quat, Vec3,
} from './provider';

const SYNTHETIC_RACES: PlayableRace[] = [
  {
    id: 1,
    name: 'Human',
    bodyTypes: [
      { id: 0, name: 'Body 1' },
      { id: 1, name: 'Body 2' },
    ],
  },
];

const SYNTHETIC_CUSTOMIZATIONS: CustomizationOption[] = [
  {
    id: 100,
    name: 'Hair Style',
    defaultChoiceId: 1001,
    choices: [
      { id: 1001, name: 'Short' },
      { id: 1002, name: 'Crest' },
    ],
  },
  {
    id: 101,
    name: 'Horns',
    defaultChoiceId: 1011,
    choices: [
      { id: 1011, name: 'None' },
      { id: 1012, name: 'Curved' },
    ],
  },
];

const OPTION_BY_CHOICE = new Map<number, number>(
  SYNTHETIC_CUSTOMIZATIONS.flatMap((option) => option.choices.map((choice) => [choice.id, option.id] as const)),
);

/**
 * A game data provider that returns synthetic shapes instead of game files.
 *
 * Both body types of race 1 use the same capsule-and-box humanoid, as tall as a
 * human male, feet on z = 0, facing -Y. Optional Hair Style and Horns choices
 * add synthetic head geometry. The body parts overlap, the shoulder guards are
 * open shells and the cape is a single card. No Blizzard file is involved.
 */
export function createFakeGameDataProvider(): GameDataProvider {
  return {
    async listRaces() {
      return SYNTHETIC_RACES;
    },
    async listCustomizations(raceId, bodyType) {
      if (raceId !== 1) throw new Error(`Character race ID ${raceId} is missing from the game data.`);
      if (bodyType !== 0 && bodyType !== 1) {
        throw new Error(`Character body type ${bodyType} for race ID ${raceId} is missing from the game data.`);
      }
      return SYNTHETIC_CUSTOMIZATIONS;
    },
    async assembleCharacter({ raceId, bodyType, choices }) {
      if (raceId !== 1) throw new Error(`Character race ID ${raceId} is missing from the game data.`);
      const selected = new Map<number, number>();
      for (const choiceId of choices) {
        const optionId = OPTION_BY_CHOICE.get(choiceId);
        if (optionId === undefined) {
          throw new Error(`Character customization choice ID ${choiceId} is missing for race ID ${raceId} body type ${bodyType}.`);
        }
        const previous = selected.get(optionId);
        if (previous !== undefined && previous !== choiceId) {
          throw new Error(`Character customization choice IDs ${previous} and ${choiceId} apply to the same option.`);
        }
        selected.set(optionId, choiceId);
      }
      const activeChoices = new Set(selected.values());
      return buildHumanoid(await loadManifold(), activeChoices);
    },
    async searchProps(query) {
      if (!'crate.m2'.includes(query.toLowerCase())) return { results: [], next: null };
      const crate = await this.loadProp(1);
      return { results: [{ id: 1, fileName: 'crate.m2', preview: crate.meshes[0]! }], next: null };
    },
    async loadProp(id) {
      if (id !== 1) throw new Error(`Prop ID ${id} is missing from the game data.`);
      // An open crate, with its origin at a corner rather than the centre.
      const crate = rigidPart([
        0, 0, 0, 0.3, 0, 0, 0.3, 0.15, 0, 0, 0.15, 0,
        0, 0, 0.2, 0.3, 0, 0.2, 0.3, 0.15, 0.2, 0, 0.15, 0.2,
      ], [
        0, 2, 1, 0, 3, 2, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5,
        2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7,
      ]);
      return { meshes: [crate], skeleton: [SKELETON[0]!], animations: [], attachments: [] };
    },
  };
}

const SKELETON: Bone[] = [
  { name: 'Root', parent: -1, pivot: [0, 0, 0] },
  { name: 'Waist', parent: 0, pivot: [0, 0, 1.0] },
  { name: 'Spine', parent: 1, pivot: [0, 0, 1.3] },
  { name: 'Head', parent: 2, pivot: [0, 0, 1.72] },
  { name: 'ArmL', parent: 2, pivot: [0.3, 0, 1.55] },
  { name: 'ArmR', parent: 2, pivot: [-0.3, 0, 1.55] },
  { name: 'LegL', parent: 1, pivot: [0.12, 0, 0.95] },
  { name: 'LegR', parent: 1, pivot: [-0.12, 0, 0.95] },
];

function bone(name: string): number {
  const index = SKELETON.findIndex((b) => b.name === name);
  if (index < 0) throw new Error(`The fake skeleton has no bone named ${name}`);
  return index;
}

const ATTACHMENTS: Attachment[] = [
  { id: 1, bone: bone('ArmR'), position: [-0.06, 0, -0.6] }, // HandRight
  { id: 2, bone: bone('ArmL'), position: [0.06, 0, -0.6] }, // HandLeft
  { id: 11, bone: bone('Head'), position: [0, 0, 0.3] }, // Head (helm)
];

function rotX(deg: number): Quat {
  const half = (deg * Math.PI) / 360;
  return [Math.sin(half), 0, 0, Math.cos(half)];
}

function buildTracks(entries: Record<string, BoneAnimationTrack>): Array<BoneAnimationTrack | undefined> {
  const tracks: Array<BoneAnimationTrack | undefined> = new Array(SKELETON.length).fill(undefined);
  for (const [name, track] of Object.entries(entries)) {
    tracks[bone(name)] = track;
  }
  return tracks;
}

const STAND_TRACKS = buildTracks({
  Spine: {
    rotation: {
      interpolation: 'linear',
      timestamps: [0, 1000, 2000],
      values: [rotX(0), rotX(4), rotX(0)],
    },
  },
});

const WALK_TRACKS = buildTracks({
  ArmL: {
    rotation: {
      interpolation: 'linear',
      timestamps: [0, 250, 500, 750, 1000],
      values: [rotX(0), rotX(-35), rotX(0), rotX(35), rotX(0)],
    },
  },
  ArmR: {
    rotation: {
      interpolation: 'linear',
      timestamps: [0, 250, 500, 750, 1000],
      values: [rotX(0), rotX(35), rotX(0), rotX(-35), rotX(0)],
    },
  },
  LegL: {
    rotation: {
      interpolation: 'linear',
      timestamps: [0, 250, 500, 750, 1000],
      values: [rotX(0), rotX(20), rotX(0), rotX(-20), rotX(0)],
    },
  },
  LegR: {
    rotation: {
      interpolation: 'linear',
      timestamps: [0, 250, 500, 750, 1000],
      values: [rotX(0), rotX(-20), rotX(0), rotX(20), rotX(0)],
    },
  },
});

const WAVE_TRACKS = buildTracks({
  ArmR: {
    rotation: {
      interpolation: 'linear',
      timestamps: [0, 1000, 2000],
      values: [rotX(0), rotX(-120), rotX(0)],
    },
  },
});

const MOUNT_TRACKS = buildTracks({
  LegL: {
    rotation: { interpolation: 'linear', timestamps: [0, 2000], values: [rotX(-50), rotX(-50)] },
  },
  LegR: {
    rotation: { interpolation: 'linear', timestamps: [0, 2000], values: [rotX(-50), rotX(-50)] },
  },
});

const SYNTHETIC_ANIMATIONS: AnimationClip[] = [
  { id: 0, name: 'Stand', durationMs: 2000, tracks: STAND_TRACKS },
  { id: 4, name: 'Walk', durationMs: 1000, tracks: WALK_TRACKS },
  { id: 67, name: 'EmoteWave', durationMs: 2000, external: true },
  { id: 91, name: 'Mount', durationMs: 2000, tracks: MOUNT_TRACKS },
];

const EXTERNAL_TRACKS = new Map<number, Array<BoneAnimationTrack | undefined>>([
  [67, WAVE_TRACKS],
]);

function buildHumanoid(wasm: ManifoldToplevel, activeChoices: Set<number>): GameModel {
  const { Manifold } = wasm;

  /** Moves a fresh shape into place and frees the original. */
  const placed = (shape: Manifold, offset: Vec3): Manifold => {
    const moved = shape.translate(offset);
    shape.delete();
    return moved;
  };
  const capsule = (from: Vec3, to: Vec3, radius: number): Manifold => {
    const a = placed(Manifold.sphere(radius, 24), from);
    const b = placed(Manifold.sphere(radius, 24), to);
    const hull = Manifold.hull([a, b]);
    a.delete();
    b.delete();
    return hull;
  };
  const box = (min: Vec3, max: Vec3): Manifold =>
    placed(Manifold.cube([max[0] - min[0], max[1] - min[1], max[2] - min[2]]), min);

  const headTop = HUMAN_MALE_HEIGHT_YARDS;
  const parts: Array<{ shape: Manifold; boneName: string; textureIndex: number }> = [
    { shape: box([0.05, -0.2, 0], [0.19, 0.1, 0.08]), boneName: 'LegL', textureIndex: 0 }, // left foot
    { shape: box([-0.19, -0.2, 0], [-0.05, 0.1, 0.08]), boneName: 'LegR', textureIndex: 0 }, // right foot
    { shape: capsule([0.12, 0, 0.12], [0.12, 0, 0.92], 0.09), boneName: 'LegL', textureIndex: 0 },
    { shape: capsule([-0.12, 0, 0.12], [-0.12, 0, 0.92], 0.09), boneName: 'LegR', textureIndex: 0 },
    { shape: box([-0.21, -0.12, 0.9], [0.21, 0.12, 1.1]), boneName: 'Waist', textureIndex: 0 }, // pelvis
    { shape: box([-0.25, -0.14, 1.05], [0.25, 0.14, 1.6]), boneName: 'Spine', textureIndex: 0 }, // torso
    { shape: capsule([0, 0, 1.55], [0, 0, 1.75], 0.06), boneName: 'Head', textureIndex: 0 }, // neck
    { shape: capsule([0, 0, 1.8], [0, 0, headTop - 0.15], 0.15), boneName: 'Head', textureIndex: 0 },
    { shape: capsule([0.3, 0, 1.55], [0.36, 0, 0.98], 0.07), boneName: 'ArmL', textureIndex: 0 },
    { shape: capsule([-0.3, 0, 1.55], [-0.36, 0, 0.98], 0.07), boneName: 'ArmR', textureIndex: 0 },
  ];

  if (activeChoices.has(1002)) {
    // Hair crest rising cleanly out of the top of the head.
    parts.push({ shape: capsule([0, -0.02, headTop - 0.08], [0, 0.08, headTop + 0.14], 0.06), boneName: 'Head', textureIndex: 1 });
  }
  if (activeChoices.has(1012)) {
    // Curved horns emerging from both temples.
    parts.push({ shape: capsule([0.1, -0.02, headTop - 0.12], [0.3, -0.08, headTop + 0.04], 0.04), boneName: 'Head', textureIndex: 2 });
    parts.push({ shape: capsule([-0.1, -0.02, headTop - 0.12], [-0.3, -0.08, headTop + 0.04], 0.04), boneName: 'Head', textureIndex: 2 });
  }

  const meshes = parts.map(({ shape, boneName, textureIndex }) => {
    try {
      const mesh = shape.getMesh();
      return texturedPart(positionsOf(mesh), mesh.triVerts, bone(boneName), textureIndex);
    } finally {
      shape.delete();
    }
  });

  meshes.push(
    texturedShoulder(1, 3),
    texturedShoulder(-1, 3),
    texturedCape(bone('Spine'), 3),
  );

  return {
    meshes,
    skeleton: SKELETON,
    animations: SYNTHETIC_ANIMATIONS,
    attachments: ATTACHMENTS,
    textures: syntheticTextures(),
    async loadAnimationTracks(animationId) {
      return EXTERNAL_TRACKS.get(animationId) ?? [];
    },
  };
}

function syntheticTextures(): GameModelTexture[] {
  const solid = (r: number, g: number, b: number, textureType: number): GameModelTexture => {
    const rgba = new Uint8Array(4 * 4 * 4);
    for (let i = 0; i < rgba.length; i += 4) {
      rgba[i] = r; rgba[i + 1] = g; rgba[i + 2] = b; rgba[i + 3] = 255;
    }
    return { width: 4, height: 4, rgba, wrapS: false, wrapT: false, textureType };
  };
  // Simple banded body skin texture so the synthetic preview is clearly textured.
  const skin = new Uint8Array(16 * 16 * 4);
  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 16; x++) {
      const idx = (y * 16 + x) * 4;
      const v = 1 - y / 15;
      const band = v > 0.78 ? [214, 174, 138] : v > 0.45 ? [72, 108, 168] : [66, 56, 48];
      skin[idx] = band[0]!;
      skin[idx + 1] = band[1]!;
      skin[idx + 2] = band[2]!;
      skin[idx + 3] = 255;
    }
  }
  return [
    { width: 16, height: 16, rgba: skin, wrapS: false, wrapT: false, textureType: 1 },
    solid(96, 68, 42, 6), // hair crest
    solid(198, 186, 152, 0), // horns
    solid(118, 46, 46, 2), // shoulders and cape
  ];
}

function texturedPart(
  positions: ArrayLike<number>, indices: ArrayLike<number>, boneIndex: number, textureIndex: number,
): GameModelMesh {
  const mesh = rigidPart(positions, indices, boneIndex);
  const count = mesh.positions.length / 3;
  const uvs = new Float32Array(count * 2);
  for (let i = 0; i < count; i++) {
    const x = mesh.positions[i * 3]!;
    const z = mesh.positions[i * 3 + 2]!;
    uvs[i * 2] = Math.min(1, Math.max(0, x + 0.5));
    uvs[i * 2 + 1] = Math.min(1, Math.max(0, 1 - z / HUMAN_MALE_HEIGHT_YARDS));
  }
  mesh.uvs = uvs;
  mesh.materialGroups = [{ start: 0, count: mesh.indices.length, textureIndex, alphaTest: false }];
  return mesh;
}

/** Bent armour with an open underside and an outer lip. */
function texturedShoulder(side: 1 | -1, textureIndex: number): GameModelMesh {
  const positions = [
    side * 0.2, -0.12, 1.58, side * 0.2, 0.12, 1.58,
    side * 0.34, -0.16, 1.68, side * 0.34, 0.16, 1.68,
    side * 0.46, -0.13, 1.6, side * 0.46, 0.13, 1.6,
    side * 0.49, -0.12, 1.49, side * 0.49, 0.12, 1.49,
  ];
  const indices = [0, 2, 1, 1, 2, 3, 2, 4, 3, 3, 4, 5, 4, 6, 5, 5, 6, 7];
  if (side === -1) indices.reverse();
  return texturedPart(positions, indices, bone(side === 1 ? 'ArmL' : 'ArmR'), textureIndex);
}

/** A zero-thickness cape, sloping out from inside the back of the torso. */
function texturedCape(boneIndex: number, textureIndex: number): GameModelMesh {
  return texturedPart([
    -0.22, 0.11, 1.55, 0.22, 0.11, 1.55, 0.28, 0.36, 0.52, -0.28, 0.36, 0.52,
  ], [0, 1, 2, 0, 2, 3], boneIndex, textureIndex);
}

/** Bind a synthetic part to one bone, defaulting to the root for standalone fixtures. */
export function rigidPart(positions: ArrayLike<number>, indices: ArrayLike<number>, boneIndex = 0): GameModelMesh {
  const vertexCount = positions.length / 3;
  const boneIndices = new Uint8Array(vertexCount * 4);
  const boneWeights = new Uint8Array(vertexCount * 4);
  for (let vertex = 0; vertex < vertexCount; vertex++) {
    boneIndices[vertex * 4] = boneIndex;
    boneWeights[vertex * 4] = 255;
  }
  return { positions: new Float32Array(positions), indices: new Uint32Array(indices), boneIndices, boneWeights };
}

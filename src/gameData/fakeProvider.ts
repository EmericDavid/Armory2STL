import type { Manifold, ManifoldToplevel } from 'manifold-3d';
import { HUMAN_MALE_HEIGHT_YARDS } from '../core/printScale';
import { loadManifold, positionsOf } from '../geometry/manifold';
import type { Attachment, Bone, GameDataProvider, GameModel, GameModelMesh, Vec3 } from './provider';

/**
 * A game data provider that returns synthetic shapes instead of game files.
 *
 * Both body types of race 1 use the same capsule-and-box humanoid, as tall as a
 * human male, feet on z = 0, facing -Y. The body parts overlap, the shoulder
 * guards are open shells and the cape is a single card. No Blizzard file is involved.
 */
export function createFakeGameDataProvider(): GameDataProvider {
  return {
    async assembleCharacter({ raceId }) {
      if (raceId !== 1) throw new Error(`Character race ID ${raceId} is missing from the game data.`);
      return buildHumanoid(await loadManifold());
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

function buildHumanoid(wasm: ManifoldToplevel): GameModel {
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
  const parts: Array<[Manifold, string]> = [
    [box([0.05, -0.2, 0], [0.19, 0.1, 0.08]), 'LegL'], // left foot
    [box([-0.19, -0.2, 0], [-0.05, 0.1, 0.08]), 'LegR'], // right foot
    [capsule([0.12, 0, 0.12], [0.12, 0, 0.92], 0.09), 'LegL'],
    [capsule([-0.12, 0, 0.12], [-0.12, 0, 0.92], 0.09), 'LegR'],
    [box([-0.21, -0.12, 0.9], [0.21, 0.12, 1.1]), 'Waist'], // pelvis
    [box([-0.25, -0.14, 1.05], [0.25, 0.14, 1.6]), 'Spine'], // torso
    [capsule([0, 0, 1.55], [0, 0, 1.75], 0.06), 'Head'], // neck
    [capsule([0, 0, 1.8], [0, 0, headTop - 0.15], 0.15), 'Head'],
    [capsule([0.3, 0, 1.55], [0.36, 0, 0.98], 0.07), 'ArmL'],
    [capsule([-0.3, 0, 1.55], [-0.36, 0, 0.98], 0.07), 'ArmR'],
  ];

  const meshes = parts.map(([part, boneName]) => {
    try {
      const mesh = part.getMesh();
      return rigidPart(positionsOf(mesh), mesh.triVerts, bone(boneName));
    } finally {
      part.delete();
    }
  });

  meshes.push(shoulderGuard(1), shoulderGuard(-1));
  // A zero-thickness cape, sloping out from inside the back of the torso.
  meshes.push(rigidPart([
    -0.22, 0.11, 1.55, 0.22, 0.11, 1.55, 0.28, 0.36, 0.52, -0.28, 0.36, 0.52,
  ], [0, 1, 2, 0, 2, 3], bone('Spine')));

  return {
    meshes,
    skeleton: SKELETON,
    animations: [
      { id: 0, name: 'Stand', durationMs: 2000 },
      { id: 4, name: 'Walk', durationMs: 1000 },
      { id: 91, name: 'Mount', durationMs: 2000 },
    ],
    attachments: ATTACHMENTS,
  };
}

/** Bent armour with an open underside and an outer lip. */
function shoulderGuard(side: 1 | -1): GameModelMesh {
  const positions = [
    side * 0.2, -0.12, 1.58, side * 0.2, 0.12, 1.58,
    side * 0.34, -0.16, 1.68, side * 0.34, 0.16, 1.68,
    side * 0.46, -0.13, 1.6, side * 0.46, 0.13, 1.6,
    side * 0.49, -0.12, 1.49, side * 0.49, 0.12, 1.49,
  ];
  const indices = [0, 2, 1, 1, 2, 3, 2, 4, 3, 3, 4, 5, 4, 6, 5, 5, 6, 7];
  if (side === -1) indices.reverse();
  return rigidPart(positions, indices, bone(side === 1 ? 'ArmL' : 'ArmR'));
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

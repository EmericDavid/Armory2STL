import { describe, expect, it } from 'vitest';
import { poseGameModel } from '../core/pose';
import { loadRiggedM2, loadStaticModel } from './wowExport/m2.js';
import { listRigAnimations, loadRigAnimationTracks, loadSkeleton } from './wowExport/skel.js';

function chunk(fourCC: string, body: Buffer): Buffer {
  const header = Buffer.alloc(8);
  header.write(fourCC, 0, 'ascii');
  header.writeUInt32LE(body.length, 4);
  return Buffer.concat([header, body]);
}

function mapFileReader(files: Map<number, Buffer>): (fdid: number) => Promise<Buffer> {
  return async (fdid: number) => {
    const data = files.get(fdid);
    if (!data) throw new Error(`Missing synthetic file ${fdid}`);
    return data;
  };
}

interface SyntheticM2Options {
  coords: Array<[number, number, number]>;
  uvs?: Array<[number, number]>;
  materials: Array<{ flags: number; blendingMode: number }>;
  textures?: Array<{ type: number; flags: number; fileDataID: number }>;
  subMeshes: Array<{ id: number; start: number; count: number; materialIndex: number; textureComboIndex?: number }>;
  emitters?: boolean;
}

/** Builds a minimal chunked M2 + SKIN pair for M2 loader tests. */
function buildSyntheticM2({
  coords, uvs, materials, textures = [], subMeshes, emitters = false,
}: SyntheticM2Options): { m2: Buffer; skin: Buffer } {
  const vertOfs = 304;
  const texOfs = vertOfs + coords.length * 48;
  const matOfs = texOfs + textures.length * 16;
  const comboOfs = matOfs + materials.length * 4;
  const emitterOfs = comboOfs + textures.length * 2;
  const md20 = Buffer.alloc(emitterOfs + (emitters ? 128 : 0));
  md20.write('MD20', 0, 'ascii');
  md20.writeUInt32LE(274, 4);
  md20.writeUInt32LE(coords.length, 60);
  md20.writeUInt32LE(vertOfs, 64);
  md20.writeUInt32LE(1, 68);
  if (textures.length) {
    md20.writeUInt32LE(textures.length, 80);
    md20.writeUInt32LE(texOfs, 84);
    md20.writeUInt32LE(textures.length, 128);
    md20.writeUInt32LE(comboOfs, 132);
  }
  md20.writeUInt32LE(materials.length, 112);
  md20.writeUInt32LE(matOfs, 116);
  if (emitters) {
    md20.writeUInt32LE(2, 288); // ribbon_emitters
    md20.writeUInt32LE(emitterOfs, 292);
    md20.writeUInt32LE(3, 296); // particle_emitters
    md20.writeUInt32LE(emitterOfs + 64, 300);
  }

  for (let i = 0; i < coords.length; i++) {
    const pos = vertOfs + i * 48;
    md20.writeFloatLE(coords[i]![0], pos);
    md20.writeFloatLE(coords[i]![1], pos + 4);
    md20.writeFloatLE(coords[i]![2], pos + 8);
    md20.writeUInt8(255, pos + 12);
    md20.writeUInt8(0, pos + 16);
    if (uvs?.[i]) {
      md20.writeFloatLE(uvs[i]![0], pos + 32);
      md20.writeFloatLE(uvs[i]![1], pos + 36);
    }
  }
  for (let i = 0; i < textures.length; i++) {
    md20.writeUInt32LE(textures[i]!.type, texOfs + i * 16);
    md20.writeUInt32LE(textures[i]!.flags, texOfs + i * 16 + 4);
    md20.writeUInt16LE(i, comboOfs + i * 2);
  }
  for (let i = 0; i < materials.length; i++) {
    md20.writeUInt16LE(materials[i]!.flags, matOfs + i * 4);
    md20.writeUInt16LE(materials[i]!.blendingMode, matOfs + i * 4 + 2);
  }

  const sfid = Buffer.alloc(4);
  sfid.writeUInt32LE(999, 0);
  const chunks = [chunk('MD21', md20), chunk('SFID', sfid)];
  if (textures.length) {
    const txid = Buffer.alloc(textures.length * 4);
    for (let i = 0; i < textures.length; i++) txid.writeUInt32LE(textures[i]!.fileDataID, i * 4);
    chunks.push(chunk('TXID', txid));
  }
  if (emitters) chunks.push(chunk('PFDC', Buffer.alloc(32, 0xff)));
  const m2 = Buffer.concat(chunks);

  const vertCount = coords.length;
  const indicesOfs = 44;
  const trianglesOfs = indicesOfs + vertCount * 2;
  const subMeshesOfs = trianglesOfs + vertCount * 2;
  const texUnitsOfs = subMeshesOfs + subMeshes.length * 48;
  const skin = Buffer.alloc(texUnitsOfs + subMeshes.length * 24);
  skin.write('SKIN', 0, 'ascii');
  skin.writeUInt32LE(vertCount, 4);
  skin.writeUInt32LE(indicesOfs, 8);
  skin.writeUInt32LE(vertCount, 12);
  skin.writeUInt32LE(trianglesOfs, 16);
  skin.writeUInt32LE(subMeshes.length, 28);
  skin.writeUInt32LE(subMeshesOfs, 32);
  skin.writeUInt32LE(subMeshes.length, 36);
  skin.writeUInt32LE(texUnitsOfs, 40);

  for (let i = 0; i < vertCount; i++) {
    skin.writeUInt16LE(i, indicesOfs + i * 2);
    skin.writeUInt16LE(i, trianglesOfs + i * 2);
  }
  for (let i = 0; i < subMeshes.length; i++) {
    const sub = subMeshes[i]!;
    skin.writeUInt16LE(sub.id, subMeshesOfs + i * 48);
    skin.writeUInt16LE(sub.start, subMeshesOfs + i * 48 + 8);
    skin.writeUInt16LE(sub.count, subMeshesOfs + i * 48 + 10);
    skin.writeUInt16LE(i, texUnitsOfs + i * 24 + 4);
    skin.writeUInt16LE(sub.materialIndex, texUnitsOfs + i * 24 + 10);
    skin.writeUInt16LE(sub.textureComboIndex ?? 0, texUnitsOfs + i * 24 + 16);
  }

  return { m2, skin };
}

describe('M2 loader effect filtering', () => {
  it('never turns particle emitters, ribbon emitters or additive glow submeshes into printable geometry', async () => {
    const { m2, skin } = buildSyntheticM2({
      coords: [
        [0, 0, 0], [1, 0, 0], [0, 1, 0], // opaque submesh 0
        [0, 0, 2], [1, 0, 2], [0, 1, 2], // additive-glow submesh 2501
      ],
      materials: [
        { flags: 0, blendingMode: 0 }, // OPAQUE
        { flags: 0, blendingMode: 4 }, // ADDITIVE
      ],
      subMeshes: [
        { id: 0, start: 0, count: 3, materialIndex: 0 },
        { id: 2501, start: 3, count: 3, materialIndex: 1 },
      ],
      emitters: true,
    });
    const getFile = mapFileReader(new Map([[100, m2], [999, skin]]));

    const rigged = await loadRiggedM2(getFile, 100);
    expect(rigged.skin.subMeshes).toEqual([
      { submeshID: 0, triangleStart: 0, triangleCount: 3, printable: true, textureComboIndex: 0, alphaTest: false, twoSided: false },
      { submeshID: 2501, triangleStart: 3, triangleCount: 3, printable: false, textureComboIndex: 0, alphaTest: false, twoSided: false },
    ]);
    // Only the 6 skin vertices exist; emitters never synthesize geometry.
    expect(rigged.positions.length).toBe(6 * 3);

    const prop = await loadStaticModel(getFile, 100);
    expect(prop.meshes).toHaveLength(1);
    expect(prop.meshes[0]!.positions.length).toBe(6 * 3);
    expect(prop.meshes[0]!.indices.length).toBe(6);
  });

  it('loads alpha-tested material groups and decoded BLP masks for static Props', async () => {
    const { m2, skin } = buildSyntheticM2({
      coords: [
        [0, 0, 0], [1, 0, 0], [0, 1, 0],
        [0, 0, 1], [1, 0, 1], [0, 1, 1],
      ],
      uvs: [[0, 0], [1, 0], [0, 0], [1, 1], [0, 1], [1, 1]],
      materials: [
        { flags: 0, blendingMode: 0 }, // OPAQUE
        { flags: 0x04, blendingMode: 1 }, // ALPHA_KEY + twoSided
      ],
      textures: [{ type: 0, flags: 1, fileDataID: 777 }], // wrapS only
      subMeshes: [
        { id: 0, start: 0, count: 3, materialIndex: 0 },
        { id: 0, start: 3, count: 3, materialIndex: 1, textureComboIndex: 0 },
      ],
    });

    // 2x1 uncompressed BGRA BLP2: pixel 0 opaque, pixel 1 transparent.
    const blp = Buffer.alloc(148 + 8);
    blp.write('BLP2', 0, 'ascii');
    blp.writeUInt32LE(1, 4);
    blp.writeUInt8(3, 8);
    blp.writeUInt8(8, 9);
    blp.writeUInt32LE(2, 12);
    blp.writeUInt32LE(1, 16);
    blp.writeUInt32LE(148, 20);
    blp.writeUInt32LE(8, 84);
    blp.set([10, 20, 30, 255, 40, 50, 60, 0], 148);

    const prop = await loadStaticModel(mapFileReader(new Map([[100, m2], [999, skin], [777, blp]])), 100);
    expect(prop.textures).toHaveLength(1);
    expect(prop.textures![0]).toMatchObject({ width: 2, height: 1, wrapS: true, wrapT: false });
    expect(prop.textures![0]!.rgba[3]).toBe(255);
    expect(prop.textures![0]!.rgba[7]).toBe(0);
    expect(prop.meshes[0]!.materialGroups).toEqual([
      { start: 3, count: 3, textureIndex: 0, alphaTest: true, twoSided: true },
    ]);
  });
});

function writeCompQuat(buf: Buffer, pos: number, q: [number, number, number, number]): void {
  for (let i = 0; i < 4; i++) {
    const v = Math.max(-1, Math.min(1, q[i]!));
    const encoded = v >= 0 ? Math.round(v * 32767) - 32768 : Math.round(v * 32767) + 32767;
    buf.writeInt16LE(Math.max(-32768, Math.min(32767, encoded)), pos + i * 2);
  }
}

describe('SKEL and external ANIM track loading', () => {
  it('names animations including external .anim files, resolves aliases, and interpolates keyframes in Game Model space', async () => {
    // Build a 2-bone .skel with 3 sequences:
    //   0: Stand (id 0, inline 0x20, duration 1000) - scale [1, 2, 1] on bone 1 (becomes [2, 1, 1] in faceFront)
    //   1: EmoteWave (id 67, external flags 0x81, duration 2000, AFID -> 5001)
    //   2: EmoteCheer (id 68, alias 0x40 -> index 1, duration 2000)
    // External AFSB file 5001 moves bone 1 by M2 translation [0, 0, 0] -> [1, 0, 0] (0..2000 ms)
    // and rotates bone 1 by +90 deg around M2 +Z (at t=2000 ms).
    // In faceFront ([y, -x, z]), M2 translation [1, 0, 0] becomes [0, -1, 0] (forward -Y).

    // External AFSB buffer layout:
    // 0: trans timestamps [0, 2000] (8 bytes)
    // 8: trans values [[0,0,0], [1,0,0]] (24 bytes)
    // 32: rot timestamps [0, 2000] (8 bytes)
    // 40: rot values [[0,0,0,1], [0,0,sin(45°),cos(45°)]] (16 bytes)
    const afsb = Buffer.alloc(56);
    afsb.writeUInt32LE(0, 0);
    afsb.writeUInt32LE(2000, 4);
    afsb.writeFloatLE(0, 8); afsb.writeFloatLE(0, 12); afsb.writeFloatLE(0, 16);
    afsb.writeFloatLE(1, 20); afsb.writeFloatLE(0, 24); afsb.writeFloatLE(0, 28);
    afsb.writeUInt32LE(0, 32);
    afsb.writeUInt32LE(2000, 36);
    const s45 = Math.SQRT1_2;
    writeCompQuat(afsb, 40, [0, 0, 0, 1]);
    writeCompQuat(afsb, 48, [0, 0, s45, s45]);
    const animFile = chunk('AFSB', afsb);

    // SKS1 chunk: 0 global loops, 3 sequences (64 bytes each)
    const sks1 = Buffer.alloc(16 + 3 * 64);
    sks1.writeUInt32LE(0, 0); // globalLoopCount
    sks1.writeUInt32LE(16, 4);
    sks1.writeUInt32LE(3, 8); // animCount
    sks1.writeUInt32LE(16, 12); // animOfs
    const seqs = [
      { id: 0, variation: 0, duration: 1000, flags: 0x20, aliasNext: 0 },
      { id: 67, variation: 0, duration: 2000, flags: 0x81, aliasNext: 1 },
      { id: 68, variation: 0, duration: 0, flags: 0x40, aliasNext: 1 },
    ];
    for (let i = 0; i < seqs.length; i++) {
      const p = 16 + i * 64;
      sks1.writeUInt16LE(seqs[i]!.id, p);
      sks1.writeUInt16LE(seqs[i]!.variation, p + 2);
      sks1.writeUInt32LE(seqs[i]!.duration, p + 4);
      sks1.writeUInt32LE(seqs[i]!.flags, p + 12);
      sks1.writeUInt16LE(seqs[i]!.aliasNext, p + 62);
    }

    // AFID chunk: 1 entry (anim 67, sub 0 -> fdid 5001)
    const afid = Buffer.alloc(8);
    afid.writeUInt16LE(67, 0);
    afid.writeUInt16LE(0, 2);
    afid.writeUInt32LE(5001, 4);

    // SKB1 chunk: 2 bones (root + child at M2 pivot [0, 1, 0] -> faceFront [1, 0, 0])
    const boneOfs = 8;
    const arrOfs = boneOfs + 2 * 88;
    // Track arrays for bone 1:
    // transTsArr (3*8=24), transValArr (24), rotTsArr (24), rotValArr (24), scaleTsArr (24), scaleValArr (24)
    const dataOfs = arrOfs + 6 * 24;
    // Inline scale data for seq 0: 1 uint32 timestamp (4) + 1 vec3 [1, 2, 1] (12)
    const skb1 = Buffer.alloc(dataOfs + 16);
    skb1.writeUInt32LE(2, 0);
    skb1.writeUInt32LE(boneOfs, 4);

    // Bone 0 (root)
    skb1.writeInt32LE(26, boneOfs); // Root
    skb1.writeInt16LE(-1, boneOfs + 8);

    // Bone 1 (child of 0, M2 pivot [0, 1, 0])
    const b1 = boneOfs + 88;
    skb1.writeInt32LE(0, b1); // ArmL
    skb1.writeInt16LE(0, b1 + 8);
    // translation track (linear, globalSeq -1)
    const writeTrackHeader = (pos: number, tsArr: number, valArr: number) => {
      skb1.writeUInt16LE(1, pos); // linear
      skb1.writeInt16LE(-1, pos + 2); // no global seq
      skb1.writeUInt32LE(3, pos + 4);
      skb1.writeUInt32LE(tsArr, pos + 8);
      skb1.writeUInt32LE(3, pos + 12);
      skb1.writeUInt32LE(valArr, pos + 16);
    };
    writeTrackHeader(b1 + 16, arrOfs, arrOfs + 24);
    writeTrackHeader(b1 + 36, arrOfs + 48, arrOfs + 72);
    writeTrackHeader(b1 + 56, arrOfs + 96, arrOfs + 120);
    skb1.writeFloatLE(0, b1 + 76);
    skb1.writeFloatLE(1, b1 + 80);
    skb1.writeFloatLE(0, b1 + 84);

    // External track offsets at sequence index 1 (pointing into AFSB)
    skb1.writeUInt32LE(2, arrOfs + 1 * 8); skb1.writeUInt32LE(0, arrOfs + 1 * 8 + 4);
    skb1.writeUInt32LE(2, arrOfs + 24 + 1 * 8); skb1.writeUInt32LE(8, arrOfs + 24 + 1 * 8 + 4);
    skb1.writeUInt32LE(2, arrOfs + 48 + 1 * 8); skb1.writeUInt32LE(32, arrOfs + 48 + 1 * 8 + 4);
    skb1.writeUInt32LE(2, arrOfs + 72 + 1 * 8); skb1.writeUInt32LE(40, arrOfs + 72 + 1 * 8 + 4);

    // Inline scale at sequence index 0: [1, 2, 1] in M2 space
    skb1.writeUInt32LE(1, arrOfs + 96); skb1.writeUInt32LE(dataOfs, arrOfs + 96 + 4);
    skb1.writeUInt32LE(1, arrOfs + 120); skb1.writeUInt32LE(dataOfs + 4, arrOfs + 120 + 4);
    skb1.writeUInt32LE(0, dataOfs);
    skb1.writeFloatLE(1, dataOfs + 4);
    skb1.writeFloatLE(2, dataOfs + 8);
    skb1.writeFloatLE(1, dataOfs + 12);

    const skelBuf = Buffer.concat([chunk('SKS1', sks1), chunk('SKB1', skb1), chunk('AFID', afid)]);

    const reads: number[] = [];
    const files = new Map<number, Buffer>([[4001, skelBuf], [5001, animFile]]);
    const getFile = async (fdid: number) => {
      reads.push(fdid);
      const data = files.get(fdid);
      if (!data) throw new Error(`Missing synthetic file ${fdid}`);
      return data;
    };

    const rig = await loadSkeleton(getFile, { skeletonFileID: 4001, bones: [], animations: [], attachments: [], flags: 0 });
    // Loading the skeleton must NOT eagerly read external .anim files.
    expect(reads).toEqual([4001]);

    const animations = listRigAnimations(rig);
    expect(animations).toEqual([
      { id: 0, name: 'Stand', durationMs: 1000, external: false },
      { id: 68, name: 'EmoteCheer', durationMs: 2000, external: true },
      { id: 67, name: 'EmoteWave', durationMs: 2000, external: true },
    ]);

    // Vertex at faceFront [2, 0, 0] (+1 along X from bone 1 pivot [1, 0, 0]), bound to bone 1.
    const model = {
      meshes: [{
        positions: new Float32Array([2, 0, 0]),
        indices: new Uint32Array([0, 0, 0]),
        boneIndices: new Uint8Array([1, 0, 0, 0]),
        boneWeights: new Uint8Array([255, 0, 0, 0]),
      }],
      skeleton: [
        { name: 'Root', parent: -1, pivot: [0, 0, 0] as [number, number, number] },
        { name: 'ArmL', parent: 0, pivot: [1, 0, 0] as [number, number, number] },
      ],
      animations,
      attachments: [],
      loadAnimationTracks: (id: number) => loadRigAnimationTracks(getFile, rig, id),
    };

    // Mid-frame (1000 ms) of EmoteWave:
    // fallbackScale [2, 1, 1] scales offset (+1, 0, 0) to (+2, 0, 0),
    // +45 deg around +Z rotates (+2, 0, 0) to (sqrt(2), sqrt(2), 0),
    // translation at 50% is [0, -0.5, 0], plus pivot [1, 0, 0] -> [1 + sqrt(2), sqrt(2) - 0.5, 0].
    const mid = await poseGameModel(model, { animationId: 67, frameTimeMs: 1000 });
    expect(reads).toEqual([4001, 5001]);
    expect(mid.meshes[0]!.positions[0]).toBeCloseTo(1 + Math.SQRT2, 3);
    expect(mid.meshes[0]!.positions[1]).toBeCloseTo(Math.SQRT2 - 0.5, 3);
    expect(mid.meshes[0]!.positions[2]).toBeCloseTo(0, 3);

    // Alias EmoteCheer (68 -> 67) reuses the cached .anim without re-reading file 5001.
    const aliased = await poseGameModel(model, { animationId: 68, frameTimeMs: 2000 });
    expect(reads).toEqual([4001, 5001]);
    // At 2000 ms: scale (+2,0,0) rotated +90 deg around +Z -> (0, 2, 0), + trans [0, -1, 0] + pivot [1, 0, 0] = [1, 1, 0].
    expect(aliased.meshes[0]!.positions[0]).toBeCloseTo(1, 3);
    expect(aliased.meshes[0]!.positions[1]).toBeCloseTo(1, 3);
    expect(aliased.meshes[0]!.positions[2]).toBeCloseTo(0, 3);
  });
});

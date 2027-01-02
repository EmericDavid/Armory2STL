import { describe, expect, it } from 'vitest';
import { loadRiggedM2, loadStaticModel } from './wowExport/m2.js';

/** Builds a minimal chunked M2 + SKIN with one opaque triangle, one additive-glow
 * triangle, and non-zero particle and ribbon emitter tables in the MD20 header. */
function buildSyntheticM2WithEffects(): { m2: Buffer; skin: Buffer } {
  // MD20 header is 304 bytes; put 6 vertices (6 * 48 = 288 bytes) at 304,
  // 2 materials (2 * 4 = 8 bytes) at 592, and dummy emitter payload at 600.
  const vertOfs = 304;
  const matOfs = vertOfs + 6 * 48;
  const emitterOfs = matOfs + 8;
  const md20 = Buffer.alloc(emitterOfs + 128);
  md20.write('MD20', 0, 'ascii');
  md20.writeUInt32LE(274, 4); // version
  md20.writeUInt32LE(6, 60); // verticesCount
  md20.writeUInt32LE(vertOfs, 64); // verticesOfs
  md20.writeUInt32LE(1, 68); // viewCount
  md20.writeUInt32LE(2, 112); // materialsCount
  md20.writeUInt32LE(matOfs, 116); // materialsOfs
  // Non-zero ribbon_emitters (288) and particle_emitters (296) tables
  md20.writeUInt32LE(2, 288);
  md20.writeUInt32LE(emitterOfs, 292);
  md20.writeUInt32LE(3, 296);
  md20.writeUInt32LE(emitterOfs + 64, 300);

  const coords = [
    [0, 0, 0], [1, 0, 0], [0, 1, 0], // opaque submesh 0
    [0, 0, 2], [1, 0, 2], [0, 1, 2], // additive-glow submesh 2501
  ];
  for (let i = 0; i < coords.length; i++) {
    const pos = vertOfs + i * 48;
    md20.writeFloatLE(coords[i]![0]!, pos);
    md20.writeFloatLE(coords[i]![1]!, pos + 4);
    md20.writeFloatLE(coords[i]![2]!, pos + 8);
    md20.writeUInt8(255, pos + 12); // weight 0
    md20.writeUInt8(0, pos + 16); // bone 0
  }
  // Material 0: OPAQUE (blendingMode 0), Material 1: ADDITIVE (blendingMode 4)
  md20.writeUInt16LE(0, matOfs);
  md20.writeUInt16LE(0, matOfs + 2);
  md20.writeUInt16LE(0, matOfs + 4);
  md20.writeUInt16LE(4, matOfs + 6);

  // Wrap MD20 + SFID (skin FileDataID = 999) + dummy PFID chunk (particle data)
  const chunk = (fourCC: string, body: Buffer) => {
    const header = Buffer.alloc(8);
    header.write(fourCC, 0, 'ascii');
    header.writeUInt32LE(body.length, 4);
    return Buffer.concat([header, body]);
  };
  const sfid = Buffer.alloc(4);
  sfid.writeUInt32LE(999, 0);
  const m2 = Buffer.concat([
    chunk('MD21', md20),
    chunk('SFID', sfid),
    chunk('PFDC', Buffer.alloc(32, 0xff)),
  ]);

  // SKIN file: header 44 bytes, 6 lookup indices (12), 6 triangle indices (12),
  // 2 submeshes (96), 2 texture units (48).
  const indicesOfs = 44;
  const trianglesOfs = indicesOfs + 12;
  const subMeshesOfs = trianglesOfs + 12;
  const texUnitsOfs = subMeshesOfs + 96;
  const skin = Buffer.alloc(texUnitsOfs + 48);
  skin.write('SKIN', 0, 'ascii');
  skin.writeUInt32LE(6, 4);
  skin.writeUInt32LE(indicesOfs, 8);
  skin.writeUInt32LE(6, 12);
  skin.writeUInt32LE(trianglesOfs, 16);
  skin.writeUInt32LE(2, 28);
  skin.writeUInt32LE(subMeshesOfs, 32);
  skin.writeUInt32LE(2, 36);
  skin.writeUInt32LE(texUnitsOfs, 40);

  for (let i = 0; i < 6; i++) {
    skin.writeUInt16LE(i, indicesOfs + i * 2);
    skin.writeUInt16LE(i, trianglesOfs + i * 2);
  }
  // Submesh 0: ID 0, start 0, count 3
  skin.writeUInt16LE(0, subMeshesOfs);
  skin.writeUInt16LE(0, subMeshesOfs + 8);
  skin.writeUInt16LE(3, subMeshesOfs + 10);
  // Submesh 1: ID 2501, start 3, count 3
  skin.writeUInt16LE(2501, subMeshesOfs + 48);
  skin.writeUInt16LE(3, subMeshesOfs + 48 + 8);
  skin.writeUInt16LE(3, subMeshesOfs + 48 + 10);

  // Texture unit 0 -> submesh 0, material 0 (OPAQUE)
  skin.writeUInt16LE(0, texUnitsOfs + 4);
  skin.writeUInt16LE(0, texUnitsOfs + 10);
  // Texture unit 1 -> submesh 1, material 1 (ADDITIVE)
  skin.writeUInt16LE(1, texUnitsOfs + 24 + 4);
  skin.writeUInt16LE(1, texUnitsOfs + 24 + 10);

  return { m2, skin };
}

describe('M2 loader effect filtering', () => {
  it('never turns particle emitters, ribbon emitters or additive glow submeshes into printable geometry', async () => {
    const { m2, skin } = buildSyntheticM2WithEffects();
    const files = new Map<number, Buffer>([[100, m2], [999, skin]]);
    const getFile = async (fdid: number) => {
      const data = files.get(fdid);
      if (!data) throw new Error(`Missing synthetic file ${fdid}`);
      return data;
    };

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
});

import { describe, expect, it } from 'vitest';
import { loadRiggedM2, loadStaticModel } from './wowExport/m2.js';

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

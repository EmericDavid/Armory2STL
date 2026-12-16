import { beforeAll, describe, expect, it } from 'vitest';
import type { Design } from './design';
import { exportStlZip } from './exportStlZip';
import { createFakeGameDataProvider } from '../gameData/fakeProvider';
import type { GameDataProvider } from '../gameData/provider';
import { bounds, isWatertight, readBinaryStl, readZip, shellCount, volume } from '../testSupport/printFiles';

const humanMale: Design = { character: { raceId: 1, bodyType: 0 } };

describe('exporting a Design as a zip of STLs', () => {
  let entries: Map<string, Uint8Array>;
  beforeAll(async () => {
    entries = readZip(await exportStlZip(humanMale, createFakeGameDataProvider()));
  });

  it('writes exactly two STLs, one for the Base and one for the Figure', () => {
    expect([...entries.keys()].sort()).toEqual(['Base.stl', 'Figure.stl']);
    for (const bytes of entries.values()) {
      expect(readBinaryStl(bytes).triangles.length).toBeGreaterThan(0);
    }
  });

  it.each(['Base.stl', 'Figure.stl'])('makes %s one watertight solid with positive volume', (name) => {
    const piece = readBinaryStl(entries.get(name)!);
    expect(isWatertight(piece)).toBe(true);
    expect(shellCount(piece)).toBe(1);
    expect(volume(piece)).toBeGreaterThan(0);
  });

  it('writes both pieces in millimetres, the Figure standing on the Base', () => {
    const base = bounds(readBinaryStl(entries.get('Base.stl')!));
    const figure = bounds(readBinaryStl(entries.get('Figure.stl')!));

    // The fixed round Base of this first version: 32 mm across, resting on the plate.
    expect(base.max[0] - base.min[0]).toBeCloseTo(32, 1);
    expect(base.max[1] - base.min[1]).toBeCloseTo(32, 1);
    expect(base.min[2]).toBeCloseTo(0, 3);

    // The spec's default Print Scale prints a human male about 54 mm tall.
    expect(figure.max[2] - figure.min[2]).toBeCloseTo(54, 0);
    expect(figure.min[2]).toBeCloseTo(base.max[2], 3);
    for (const axis of [0, 1]) {
      expect(figure.min[axis]).toBeGreaterThan(base.min[axis]!);
      expect(figure.max[axis]).toBeLessThan(base.max[axis]!);
    }
  });
});

describe('exporting a Character made of open parts', () => {
  // Until the voxel remesh of ticket 02, open parts cannot be fused: the export
  // must say so instead of writing a broken Figure.
  const openShell: GameDataProvider = {
    async assembleCharacter() {
      return {
        meshes: [
          {
            positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]),
            indices: new Uint32Array([0, 1, 3, 0, 3, 2, 1, 2, 3]), // a tetrahedron missing its floor
            boneIndices: new Uint8Array(16),
            boneWeights: new Uint8Array([255, 0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0]),
          },
        ],
        skeleton: [{ name: 'Root', parent: -1, pivot: [0, 0, 0] }],
        animations: [],
        attachments: [],
      };
    },
  };

  it('fails with a message naming the open part', async () => {
    await expect(exportStlZip(humanMale, openShell)).rejects.toThrow(/not a closed solid/);
  });
});

describe('the print file checks themselves', () => {
  const tetrahedron = {
    vertices: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1],
    triangles: [0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3],
  };

  it('accept a closed, outward-facing solid', () => {
    expect(isWatertight(tetrahedron)).toBe(true);
    expect(shellCount(tetrahedron)).toBe(1);
    expect(volume(tetrahedron)).toBeCloseTo(1 / 6);
  });

  it('reject an open mesh', () => {
    const open = { ...tetrahedron, triangles: tetrahedron.triangles.slice(3) };
    expect(isWatertight(open)).toBe(false);
  });

  it('count two separate solids as two shells', () => {
    const shifted = tetrahedron.vertices.map((c, i) => (i % 3 === 0 ? c + 5 : c));
    const two = {
      vertices: [...tetrahedron.vertices, ...shifted],
      triangles: [...tetrahedron.triangles, ...tetrahedron.triangles.map((i) => i + 4)],
    };
    expect(shellCount(two)).toBe(2);
  });
});

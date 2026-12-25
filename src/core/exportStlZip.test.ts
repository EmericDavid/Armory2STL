import { beforeAll, describe, expect, it } from 'vitest';
import type { Design } from './design';
import { exportStlZip } from './exportStlZip';
import { createFakeGameDataProvider, rigidPart } from '../gameData/fakeProvider';
import type { GameDataProvider, GameModelMesh } from '../gameData/provider';
import { bounds, isWatertight, readBinaryStl, readZip, shellCount, type StlMesh, volume } from '../testSupport/printFiles';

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
    expectSingleSolid(readBinaryStl(entries.get(name)!));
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

  it('keeps the open shoulder guards and zero-thickness cape fused to the overlapping body parts', () => {
    const figure = readBinaryStl(entries.get('Figure.stl')!);
    const { min, max } = bounds(figure);
    // At print size only the guards reach 12.5 mm to each side and the cape reaches 9 mm behind.
    expect(min[0]).toBeLessThan(-12.5);
    expect(max[0]).toBeGreaterThan(12.5);
    expect(max[1]).toBeGreaterThan(9);
    expect(shellCount(figure)).toBe(1);
  });
});

describe('solidifying Game Model parts for export', () => {
  it('gives an open shell thickness and seals its rim', async () => {
    const shell = rigidPart(
      [0, 0, 0, 0.2, 0, 0, 0, 0.2, 0, 0, 0, 0.2],
      [0, 1, 3, 0, 3, 2, 1, 2, 3], // tetrahedron missing its floor
    );
    expectSingleSolid(await exportFigure([shell]));
  });

  it('fills overlapping parts without leaving internal shells or counting the overlap twice', async () => {
    const box = (x: number) => rigidPart([
      x, 0, 0, x + 0.2, 0, 0, x + 0.2, 0.2, 0, x, 0.2, 0,
      x, 0, 0.2, x + 0.2, 0, 0.2, x + 0.2, 0.2, 0.2, x, 0.2, 0.2,
    ], [
      0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4,
      1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7,
    ]);
    const figure = await exportFigure([box(0), box(0.1)]);
    expectSingleSolid(figure);
    // At default Print Scale the union measures 8.02 x 5.35 x 5.35 mm before thickening.
    expect(volume(figure)).toBeGreaterThan(225);
    expect(volume(figure)).toBeLessThan(275);
  });

  it('gives a zero-thickness card a printable wall even between voxel planes', async () => {
    const card = rigidPart([
      -0.1, 0.002, 0, 0.1, 0.002, 0, 0.1, 0.002, 0.2, -0.1, 0.002, 0.2,
    ], [0, 1, 2, 0, 2, 3]);
    const figure = await exportFigure([card]);
    const { min, max } = bounds(figure);
    expectSingleSolid(figure);
    // Three 0.1 mm voxels through the sheet at print size.
    expect(max[1] - min[1]).toBeCloseTo(0.3, 1);
  });

  it('refuses to export unrelated islands as one Figure', async () => {
    const sheet = (z: number) => rigidPart([0, 0, z, 0.1, 0, z, 0, 0.1, z], [0, 1, 2]);
    await expect(exportFigure([sheet(0), sheet(0.2)])).rejects.toThrow(/disconnected/i);
  });
});

function expectSingleSolid(piece: StlMesh): void {
  expect(isWatertight(piece)).toBe(true);
  expect(shellCount(piece)).toBe(1);
  expect(volume(piece)).toBeGreaterThan(0);
}

async function exportFigure(meshes: GameModelMesh[]): Promise<StlMesh> {
  const provider: GameDataProvider = {
    async assembleCharacter() {
      return {
        meshes,
        skeleton: [{ name: 'Root', parent: -1, pivot: [0, 0, 0] }],
        animations: [],
        attachments: [],
      };
    },
  };
  const files = readZip(await exportStlZip(humanMale, provider));
  return readBinaryStl(files.get('Figure.stl')!);
}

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

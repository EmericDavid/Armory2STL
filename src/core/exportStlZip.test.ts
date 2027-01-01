import { Ray, Vector3 } from 'three';
import { beforeAll, describe, expect, it } from 'vitest';
import { BASE_SIZES, type BaseSizeId } from './baseSize';
import { BASE, PLAIN_RIM, type Design, type NameOnPlate } from './design';
import { exportStlZip } from './exportStlZip';
import { exportFitTest } from './exportPrintFiles';
import { DEFAULT_PRINT_SCALE, HUMAN_MALE_HEIGHT_YARDS, printScaleForHumanMaleHeight } from './printScale';
import { DEFAULT_REMESH } from './remeshSettings';
import { createFakeGameDataProvider, rigidPart } from '../gameData/fakeProvider';
import type { GameDataProvider, GameModelMesh } from '../gameData/provider';
import { bounds, isWatertight, readBinaryStl, readZip, shellCount, type StlMesh, volume } from '../testSupport/printFiles';

const humanMale: Design = {
  character: { raceId: 1, bodyType: 0, choices: [] },
  base: { nameOnPlate: PLAIN_RIM, sizeId: null, props: [] },
  printScale: DEFAULT_PRINT_SCALE,
  placement: { xMm: 0, yMm: 0, rotationDeg: 0 },
  clearanceMm: 0.15,
  remesh: DEFAULT_REMESH,
};

describe('exporting a Design as a zip of STLs', () => {
  it('solidifies two open crates and fuses both transformed Props into one watertight Base', async () => {
    const design: Design = {
      ...humanMale,
      base: {
        nameOnPlate: PLAIN_RIM,
        sizeId: 'round-32',
        props: [
          { id: 1, xMm: 10, yMm: 3, rotationDeg: 90, scale: 1 },
          { id: 1, xMm: -9, yMm: 0, rotationDeg: 0, scale: 0.5 },
        ],
      },
    };
    const files = readZip(await exportStlZip(design, createFakeGameDataProvider()));
    expect([...files.keys()].sort()).toEqual(['Base.stl', 'Figure.stl']);
    const base = readBinaryStl(files.get('Base.stl')!);
    expectSingleSolid(base);

    // At 54 mm human height the long side is 8 mm and the short side is 4 mm.
    // Only the rotated crate reaches above 8 mm. Both rise above the 4 mm Base.
    const above = (z: number) => base.vertices.filter((_, i, v) => v[i - i % 3 + 2]! > z);
    const tall = bounds({ vertices: above(8), triangles: [] });
    expect(tall.min[0]).toBeCloseTo(8, 0);
    expect(tall.max[0]).toBeCloseTo(12, 0);
    expect(tall.min[1]).toBeCloseTo(-1, 0);
    expect(tall.max[1]).toBeCloseTo(7, 0);
    expect(tall.max[2]).toBeCloseTo(9.35, 0);
    expect(bounds({ vertices: above(5), triangles: [] }).min[0]).toBeCloseTo(-11, 0);
  });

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

  it('leaves the plain Base unchanged for blank raised text', { timeout: 15_000 }, async () => {
    const design: Design = {
      ...humanMale, base: { ...humanMale.base, nameOnPlate: { text: '   ', style: 'raised' } },
    };
    const files = readZip(await exportStlZip(design, createFakeGameDataProvider()));
    expect(files.get('Base.stl')).toEqual(entries.get('Base.stl'));
  });

  it.each([
    ['W'.repeat(40), /shorten.*larger Base/i],
    ['A🐉', /cannot print.*🐉/],
  ] as const)('reports unprintable text %s instead of silently changing it', async (text, error) => {
    await expect(exportBase('round-25', { text, style: 'cut-in' })).rejects.toThrow(error);
  });

  it.each(['round-25', 'oval-60x35'] as const)(
    'cuts into or raises the Name on the plate on one watertight %s Base', { timeout: 15_000 }, async (sizeId) => {
      const plain = await exportBase(sizeId, PLAIN_RIM);
      const text = 'OOOOOOOOO';
      const cut = await exportBase(sizeId, { text, style: 'cut-in' });
      const raised = await exportBase(sizeId, { text, style: 'raised' });
      expect(volume(cut)).toBeLessThan(volume(plain) - 1);
      expect(volume(raised)).toBeGreaterThan(volume(plain) + 1);

      // The centre O leaves the original wall visible through its opening.
      for (const base of [cut, raised]) {
        expect(frontAt(base, 0, 1.5)).toBeCloseTo(frontAt(plain, 0, 1.5), 3);
      }
      // Each O has two strokes at mid-height, even out on the curved ends.
      for (const side of [-1, 1]) {
        let strokes = 0;
        let onStroke = false;
        for (let i = 0; i <= 105; i++) {
          const x = side * i / 10;
          const wall = frontAt(plain, x, 1.5);
          const ink = frontAt(cut, x, 1.5) > wall + 0.15 && frontAt(raised, x, 1.5) < wall - 0.15;
          if (ink && !onStroke) strokes++;
          onStroke = ink;
        }
        expect(strokes).toBe(9);
      }
    },
  );

  it('fits a capital accent and a descender between the foot and bevel of the smallest Base', async () => {
    const base = await exportBase('round-25', { text: 'Ágnes', style: 'raised' });
    const heights = base.vertices.filter((z, i, v) => i % 3 === 2 && Math.hypot(v[i - 2]!, v[i - 1]!) > 12.6);
    expect(Math.min(...heights)).toBeGreaterThan(0);
    expect(Math.max(...heights)).toBeLessThan(3);
    expect(Math.max(...heights) - Math.min(...heights)).toBeGreaterThan(2);
  });

  it('rejects a Socket that would break through the bevel of the chosen Base', { timeout: 15_000 }, async () => {
    const design: Design = {
      ...humanMale, base: { nameOnPlate: PLAIN_RIM, sizeId: 'round-25', props: [] },
      placement: { xMm: 8, yMm: 0, rotationDeg: 0 },
    };
    const exportFiles = exportStlZip(design, createFakeGameDataProvider());
    await expect(exportFiles.then(() => 'exported')).rejects.toThrow(/Socket.*larger Base/);
  });

  it('places the Figure and its keyed Plug over a matching Socket with clearance on every wall', { timeout: 15_000 }, async () => {
    const design = { ...humanMale, placement: { xMm: 4, yMm: -2, rotationDeg: 90 }, clearanceMm: 0.27 };
    const files = readZip(await exportStlZip(design, createFakeGameDataProvider()));
    const figure = readBinaryStl(files.get('Figure.stl')!);
    const base = readBinaryStl(files.get('Base.stl')!);
    expectSingleSolid(figure);
    expectSingleSolid(base);
    // The shoulders now span Y and the feet centre (0, -1.34) rotates to (1.34, 0).
    expect(bounds(figure).max[1]).toBeCloseTo(11.25, 0);
    expect(bounds(figure).min[1]).toBeCloseTo(-15.25, 0);
    const plug = pointsAt(figure, bounds(figure).min[2]);
    expect(centre(plug)[0]).toBeCloseTo(5.34, 1);
    expect(centre(plug)[1]).toBeCloseTo(-2, 1);
    expectKeyedFit(figure, base, 0.27);
  });

  it('writes both pieces in millimetres, the Figure standing on the Base', () => {
    const base = bounds(readBinaryStl(entries.get('Base.stl')!));
    const figure = bounds(readBinaryStl(entries.get('Figure.stl')!));

    // At the default Print Scale the human male auto-suggests the 32 mm round Base, resting on z = 0.
    expect(base.max[0] - base.min[0]).toBeCloseTo(32, 1);
    expect(base.max[1] - base.min[1]).toBeCloseTo(32, 1);
    expect(base.min[2]).toBeCloseTo(0, 3);

    // The spec's default Print Scale prints a human male about 54 mm tall.
    expect(figure.max[2] - base.max[2]).toBeCloseTo(54, 0);
    expectKeyedFit(readBinaryStl(entries.get('Figure.stl')!), readBinaryStl(entries.get('Base.stl')!), 0.15);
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

  it('changes the exported Figure geometry when customization choices add hair and horns', { timeout: 15_000 }, async () => {
    const plain = readBinaryStl(entries.get('Figure.stl')!);
    const customized = readBinaryStl(readZip(await exportStlZip({
      ...humanMale,
      character: { raceId: 1, bodyType: 0, choices: [1002, 1012] },
    }, createFakeGameDataProvider())).get('Figure.stl')!);

    expectSingleSolid(customized);
    expect(bounds(customized).max[2]).toBeGreaterThan(bounds(plain).max[2] + 2);
    expect(volume(customized)).toBeGreaterThan(volume(plain) + 10);
  });

  it.each([
    ['32 mm preset', printScaleForHumanMaleHeight(32), 32, 25],
    ['75 mm preset', printScaleForHumanMaleHeight(75), 75, 40],
    ['custom scale', 20, 20 * HUMAN_MALE_HEIGHT_YARDS, 25],
  ])('scales the exported Figure height and suggests the smallest fitting Base for the %s', { timeout: 15_000 }, async (_label, printScale, expectedHeightMm, expectedBaseMm) => {
    const files = readZip(await exportStlZip({ ...humanMale, printScale }, createFakeGameDataProvider()));
    const base = bounds(readBinaryStl(files.get('Base.stl')!));
    const figure = bounds(readBinaryStl(files.get('Figure.stl')!));
    expect(figure.max[2] - base.max[2]).toBeCloseTo(expectedHeightMm, 0);
    expect(base.max[0] - base.min[0]).toBeCloseTo(expectedBaseMm, 1);
    expect(base.max[1] - base.min[1]).toBeCloseTo(expectedBaseMm, 1);
  });

  it.each(BASE_SIZES.map((size) => [size.id, size] as const))(
    'exports a watertight, uniformly beveled %s Base with the exact dimensions',
    { timeout: 15_000 },
    async (_id, size) => {
      const files = readZip(await exportStlZip(
        { ...humanMale, base: { nameOnPlate: PLAIN_RIM, sizeId: size.id, props: [] } },
        createFakeGameDataProvider(),
      ));
      const base = readBinaryStl(files.get('Base.stl')!);
      expectSingleSolid(base);
      const outer = bounds(base);
      expect(outer.min[2]).toBeCloseTo(0, 3);
      expect(outer.max[2]).toBeCloseTo(BASE.height, 3);
      expect(outer.max[0] - outer.min[0]).toBeCloseTo(size.widthMm, 2);
      expect(outer.max[1] - outer.min[1]).toBeCloseTo(size.depthMm, 2);

      // The flat top face sits inset by BASE.bevel all around the perimeter.
      const topVertices = base.vertices.filter((_, i, v) => Math.abs(v[i - i % 3 + 2]! - BASE.height) < 1e-3);
      const top = bounds({ vertices: topVertices, triangles: [] });
      expect(top.max[0] - top.min[0]).toBeCloseTo(size.widthMm - 2 * BASE.bevel, 2);
      expect(top.max[1] - top.min[1]).toBeCloseTo(size.depthMm - 2 * BASE.bevel, 2);

      // Every bottom perimeter vertex lies on the chosen circular or elliptical outline.
      const rx = size.widthMm / 2;
      const ry = size.depthMm / 2;
      let bottomRimCount = 0;
      for (let i = 0; i < base.vertices.length; i += 3) {
        const x = base.vertices[i]!;
        const y = base.vertices[i + 1]!;
        const z = base.vertices[i + 2]!;
        if (Math.abs(z) < 1e-3 && Math.hypot(x, y) > 1e-3) {
          bottomRimCount++;
          expect((x * x) / (rx * rx) + (y * y) / (ry * ry)).toBeCloseTo(1, 3);
        }
      }
      expect(bottomRimCount).toBeGreaterThanOrEqual(48);

      // Every top perimeter vertex sits one bevel width (BASE.bevel) inside the outer ellipse.
      let topRimCount = 0;
      for (let i = 0; i < topVertices.length; i += 3) {
        const u = Math.abs(topVertices[i]!);
        const v = Math.abs(topVertices[i + 1]!);
        // Exclude the central Socket rim, well inside even the smallest Base.
        if (Math.hypot(u, v) < 6) continue;
        topRimCount++;
        let t = Math.atan2(rx * v, ry * u);
        for (let step = 0; step < 8; step++) {
          const cos = Math.cos(t);
          const sin = Math.sin(t);
          const f = (rx * rx - ry * ry) * cos * sin - u * rx * sin + v * ry * cos;
          const df = (rx * rx - ry * ry) * (cos * cos - sin * sin) - u * rx * cos - v * ry * sin;
          if (Math.abs(df) < 1e-12) break;
          t = Math.max(0, Math.min(Math.PI / 2, t - f / df));
        }
        expect(Math.hypot(rx * Math.cos(t) - u, ry * Math.sin(t) - v)).toBeCloseTo(BASE.bevel, 3);
      }
      expect(topRimCount).toBeGreaterThanOrEqual(48);
    },
  );

  it('updates the suggested Base when the Figure footprint changes', { timeout: 15_000 }, async () => {
    const longBox = rigidPart([
      -0.3, -0.8, 0, 0.3, -0.8, 0, 0.3, 0.8, 0, -0.3, 0.8, 0,
      -0.3, -0.8, 0.4, 0.3, -0.8, 0.4, 0.3, 0.8, 0.4, -0.3, 0.8, 0.4,
    ], [
      0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4,
      1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7,
    ]);
    const provider: GameDataProvider = {
      ...createFakeGameDataProvider(),
      async assembleCharacter() {
        return {
          meshes: [longBox],
          skeleton: [{ name: 'Root', parent: -1, pivot: [0, 0, 0] }],
          animations: [],
          attachments: [],
        };
      },
    };
    const files = readZip(await exportStlZip(humanMale, provider));
    const base = bounds(readBinaryStl(files.get('Base.stl')!));
    // At default Print Scale the box reaches roughly ±8 mm in X and ±21.5 mm in Y, fitting oval-60x35.
    expect(base.max[0] - base.min[0]).toBeCloseTo(35, 1);
    expect(base.max[1] - base.min[1]).toBeCloseTo(60, 1);
  });
});

it.each([[0.15, 25], [0.5, 32]])('sizes the automatic Base for a Socket with %f mm clearance', async (clearanceMm, width) => {
  const design = {
    ...humanMale, printScale: 5, placement: { xMm: 7.5, yMm: 0, rotationDeg: 0 }, clearanceMm,
  };
  const files = readZip(await exportStlZip(design, createFakeGameDataProvider()));
  const base = readBinaryStl(files.get('Base.stl')!);
  expect(bounds(base).max[0] - bounds(base).min[0]).toBeCloseTo(width);
  expectKeyedFit(readBinaryStl(files.get('Figure.stl')!), base, clearanceMm);
});

it('anchors the Plug under a sole when the feet are farther apart than the Plug spans', { timeout: 15_000 }, async () => {
  const gameData = createFakeGameDataProvider();
  const wide = await gameData.assembleCharacter(humanMale.character);
  for (const { positions } of wide.meshes) {
    for (let i = 0; i < positions.length; i += 3) positions[i] = positions[i]! * 8;
  }
  const files = readZip(await exportStlZip({ ...humanMale, printScale: 10 }, {
    ...gameData, async assembleCharacter() { return wide; },
  }));
  const figure = readBinaryStl(files.get('Figure.stl')!);
  expectSingleSolid(figure);
  const [x] = centre(pointsAt(figure, bounds(figure).min[2]));
  // The soles span 4 to 15.2 mm either side of the origin.
  expect(Math.abs(x)).toBeCloseTo(9.6, 1);
  expectKeyedFit(figure, readBinaryStl(files.get('Base.stl')!), 0.15);
});

it.each([0, 0.15, 0.32, 0.5])('exports a small Fit Test with %f mm clearance per side', async (clearance) => {
  const files = readZip(await exportFitTest(clearance));
  expect([...files.keys()].sort()).toEqual(['Plug.stl', 'Socket.stl']);
  const plug = readBinaryStl(files.get('Plug.stl')!);
  const socket = readBinaryStl(files.get('Socket.stl')!);
  for (const piece of [plug, socket]) {
    expectSingleSolid(piece);
    const { min, max } = bounds(piece);
    expect(min[2]).toBe(0);
    expect(max[0] - min[0]).toBeLessThanOrEqual(12);
    expect(max[1] - min[1]).toBeLessThanOrEqual(10);
  }
  // Both pieces print flat. Flip the 2 mm grip onto the Socket to test assembly.
  plug.vertices = plug.vertices.map((c, i) => [c, -c, 6 - c][i % 3]!);
  expectKeyedFit(plug, socket, clearance);
});

describe('solidifying Game Model parts for export', () => {
  it('rejects a Prop blocking the Socket opening in the Base', { timeout: 15_000 }, async () => {
    const prop = { id: 1, xMm: 0, yMm: -1, rotationDeg: 0, scale: 1.5 };
    const design: Design = { ...humanMale, base: { nameOnPlate: PLAIN_RIM, sizeId: 'round-32', props: [prop] } };
    const exportFiles = exportStlZip(design, createFakeGameDataProvider());
    await expect(exportFiles.then(() => 'exported')).rejects.toThrow(/Prop.*Socket/);
  });

  it('fills a cavity when the Base seals the opening of an upside-down crate', async () => {
    const data = createFakeGameDataProvider();
    const crate = await data.loadProp(1);
    for (const { positions } of crate.meshes) {
      for (let z = 2; z < positions.length; z += 3) positions[z] = -positions[z]!;
    }
    const prop = { id: 1, xMm: 10, yMm: 0, rotationDeg: 0, scale: 1 };
    const files = await exportStlZip({ ...humanMale, base: { nameOnPlate: PLAIN_RIM, sizeId: 'round-32', props: [prop] } }, {
      ...data, async loadProp() { return crate; },
    });
    expectSingleSolid(readBinaryStl(readZip(files).get('Base.stl')!));
  });

  it('refuses to export a Prop detached from the Base', async () => {
    const prop = { id: 1, xMm: 23, yMm: 0, rotationDeg: 0, scale: 1 };
    await expect(exportStlZip({ ...humanMale, base: { nameOnPlate: PLAIN_RIM, sizeId: 'round-32', props: [prop] } }, createFakeGameDataProvider()))
      .rejects.toThrow(/Base.*disconnected/);
  });

  it('explains how to resize a Prop too large to remesh', async () => {
    const prop = { id: 1, xMm: 0, yMm: 0, rotationDeg: 0, scale: 1e6 };
    await expect(exportStlZip({ ...humanMale, base: { nameOnPlate: PLAIN_RIM, sizeId: 'round-32', props: [prop] } }, createFakeGameDataProvider()))
      .rejects.toThrow(/reduce.*scale/i);
  });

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
    // Exclude the 45 mm³ Plug below the soles.
    expect(volume(figure) - 45).toBeGreaterThan(225);
    expect(volume(figure) - 45).toBeLessThan(275);
  });

  it('gives a zero-thickness card a printable wall even between voxel planes', async () => {
    const card = rigidPart([
      -0.1, 0.002, 0, 0.1, 0.002, 0, 0.1, 0.002, 0.2, -0.1, 0.002, 0.2,
    ], [0, 1, 2, 0, 2, 3]);
    const figure = await exportFigure([card]);
    const abovePlug = figure.vertices.filter((_, i, v) => v[i - i % 3 + 2]! > BASE.height + 1);
    const { min, max } = bounds({ vertices: abovePlug, triangles: [] });
    expectSingleSolid(figure);
    // Three 0.1 mm voxels through the sheet at print size.
    expect(max[1] - min[1]).toBeCloseTo(0.3, 1);
  });

  it('refuses to export unrelated islands as one Figure', async () => {
    const sheet = (z: number) => rigidPart([0, 0, z, 0.1, 0, z, 0, 0.1, z], [0, 1, 2]);
    await expect(exportFigure([sheet(0), sheet(0.2)])).rejects.toThrow(/disconnected.*coarser Detail/);
  });
});

type Point = [number, number];

async function exportBase(sizeId: BaseSizeId, nameOnPlate: NameOnPlate): Promise<StlMesh> {
  const design = { ...humanMale, printScale: 5, base: { sizeId, props: [], nameOnPlate } };
  const files = readZip(await exportStlZip(design, createFakeGameDataProvider()));
  const base = readBinaryStl(files.get('Base.stl')!);
  expectSingleSolid(base);
  return base;
}

/** First surface seen looking straight at the front of the exported Base. */
function frontAt({ vertices, triangles }: StlMesh, x: number, z: number): number {
  const ray = new Ray(new Vector3(x, -100, z), new Vector3(0, 1, 0));
  const point = new Vector3();
  const a = new Vector3(), b = new Vector3(), c = new Vector3();
  let front = Infinity;
  for (let t = 0; t < triangles.length; t += 3) {
    a.fromArray(vertices, 3 * triangles[t]!);
    b.fromArray(vertices, 3 * triangles[t + 1]!);
    c.fromArray(vertices, 3 * triangles[t + 2]!);
    if (ray.intersectTriangle(a, b, c, false, point)) front = Math.min(front, point.y);
  }
  return front;
}

function pointsAt({ vertices }: StlMesh, height: number): Point[] {
  const points: Point[] = [];
  for (let i = 0; i < vertices.length; i += 3) {
    if (Math.abs(vertices[i + 2]! - height) < 0.0001) points.push([vertices[i]!, vertices[i + 1]!]);
  }
  return points;
}

function centre(points: Point[]): Point {
  const midpoint = (values: number[]) => (Math.min(...values) + Math.max(...values)) / 2;
  return [midpoint(points.map(([x]) => x)), midpoint(points.map(([, y]) => y))];
}

function expectKeyedFit(figure: StlMesh, base: StlMesh, clearance: number): void {
  const bottom = bounds(figure).min[2];
  const floor = Math.min(...base.vertices.filter((z, i) => i % 3 === 2 && z > 0));
  expect(floor).toBeLessThan(bottom);
  expect(bottom).toBeLessThan(bounds(base).max[2]);
  const plug = pointsAt(figure, bottom);
  const socket = pointsAt(base, floor);
  expect(plug).toHaveLength(5);
  expect(socket).toHaveLength(5);
  const [cx, cy] = centre(plug);
  const angle = ([x, y]: Point) => Math.atan2(y - cy, x - cx);
  socket.sort((a, b) => angle(a) - angle(b));
  // Signed perpendicular distance from the closest Plug corner to each Socket wall.
  const gaps = (corners: Point[]) => socket.map(([x, y], i) => {
    const [u, v] = socket[(i + 1) % socket.length]!;
    return Math.min(...corners.map(([a, b]) =>
      ((u - x) * (b - y) - (v - y) * (a - x)) / Math.hypot(u - x, v - y)));
  });
  for (const gap of gaps(plug)) expect(gap).toBeCloseTo(clearance, 4);
  expect(Math.min(...gaps(plug.map(([x, y]) => [cx - (y - cy), cy + (x - cx)])))).toBeLessThan(0);
  expect(Math.min(...gaps(plug.map(([x, y]) => [2 * cx - x, 2 * cy - y])))).toBeLessThan(0);
}

function expectSingleSolid(piece: StlMesh): void {
  expect(isWatertight(piece)).toBe(true);
  expect(shellCount(piece)).toBe(1);
  expect(volume(piece)).toBeGreaterThan(0);
}

async function exportFigure(meshes: GameModelMesh[]): Promise<StlMesh> {
  const provider: GameDataProvider = {
    ...createFakeGameDataProvider(),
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

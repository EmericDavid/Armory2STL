import { Ray, Vector3 } from 'three';
import { beforeAll, describe, expect, it } from 'vitest';
import { BASE_SIZES, type BaseSizeId } from './baseSize';
import { buildPieces } from './buildPieces';
import { BASE, DEFAULT_POSE, PLAIN_RIM, type Design, type NameOnPlate } from './design';
import { exportStlZip } from './exportStlZip';
import { exportFitTest } from './exportPrintFiles';
import { DEFAULT_PRINT_SCALE, HUMAN_MALE_HEIGHT_YARDS, printScaleForHumanMaleHeight } from './printScale';
import { DEFAULT_REMESH } from './remeshSettings';
import { createFakeGameDataProvider, rigidPart } from '../gameData/fakeProvider';
import { loadManifold } from '../geometry/manifold';
import type { GameDataProvider, GameModelMesh, GameModelTexture } from '../gameData/provider';
import { bounds, isWatertight, readBinaryStl, readZip, shellCount, type StlMesh, volume } from '../testSupport/printFiles';

const humanMale: Design = {
  character: { raceId: 1, bodyType: 0, choices: [] },
  pose: DEFAULT_POSE,
  base: { nameOnPlate: PLAIN_RIM, sizeId: null, props: [] },
  printScale: DEFAULT_PRINT_SCALE,
  placement: { xMm: 0, yMm: 0, rotationDeg: 0, liftMm: 0 },
  clearanceMm: 0.15,
  remesh: DEFAULT_REMESH,
};

describe('exporting a Design as a zip of STLs', () => {
  // Remeshing the Figure and both Props took 5.9–6.6 s on Windows CI.
  it('solidifies two open crates and fuses both transformed Props into one watertight Base', { timeout: 15_000 }, async () => {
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
      placement: { ...humanMale.placement, xMm: 8 },
    };
    const exportFiles = exportStlZip(design, createFakeGameDataProvider());
    await expect(exportFiles.then(() => 'exported')).rejects.toThrow(/Socket.*larger Base/);
  });

  it('places the Figure and its keyed Plug over a matching Socket with clearance on every wall', { timeout: 15_000 }, async () => {
    const design = { ...humanMale, placement: { xMm: 4, yMm: -2, rotationDeg: 90, liftMm: 0 }, clearanceMm: 0.27 };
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

  it.each([0.75, 8])('exports a fitted Pillar for a Figure lifted %s mm', { timeout: 15_000 }, async (liftMm) => {
    const design = { ...humanMale, placement: { xMm: 4, yMm: -2, rotationDeg: 90, liftMm }, clearanceMm: 0.27 };
    const files = readZip(await exportStlZip(design, createFakeGameDataProvider()));
    expect([...files.keys()].sort()).toEqual(['Base.stl', 'Figure.stl']);
    const figure = readBinaryStl(files.get('Figure.stl')!);
    const base = readBinaryStl(files.get('Base.stl')!);
    expectSingleSolid(base);
    expectSingleSolid(figure);
    const seat = BASE.height + liftMm;
    expect(bounds(base).min[2]).toBe(0);
    expect(bounds(base).max[2]).toBeCloseTo(seat, 4);
    expect(bounds(figure).min[2]).toBeCloseTo(seat - 2, 4);
    const grounded = readBinaryStl(entries.get('Figure.stl')!);
    expect(bounds(figure).max[2] - seat).toBeCloseTo(bounds(grounded).max[2] - BASE.height, 4);
    const [x, y] = centre(pointsAt(figure, seat - 2));
    expect(x).toBeCloseTo(5.34, 1);
    expect(y).toBeCloseTo(-2, 1);
    expectKeyedFit(figure, base, 0.27, seat - 2.2);
  });

  it('writes both pieces in millimetres, the Figure standing on the Base', () => {
    const base = bounds(readBinaryStl(entries.get('Base.stl')!));
    const figure = bounds(readBinaryStl(entries.get('Figure.stl')!));

    // At the default Print Scale the human male auto-suggests the 32 mm round Base, resting on z = 0.
    expect(base.max[0] - base.min[0]).toBeCloseTo(32, 1);
    expect(base.max[1] - base.min[1]).toBeCloseTo(32, 1);
    expect(base.min[2]).toBeCloseTo(0, 3);
    expect(base.max[2]).toBeCloseTo(BASE.height, 4);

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

  it('moves the expected parts in the exported Figure and preview for a chosen animation frame', { timeout: 30_000 }, async () => {
    const gameData = createFakeGameDataProvider();
    const stand = readBinaryStl(entries.get('Figure.stl')!);
    const walkA = readBinaryStl(readZip(await exportStlZip({
      ...humanMale, pose: { animationId: 4, frameTimeMs: 250 },
    }, gameData)).get('Figure.stl')!);
    const walkB = readBinaryStl(readZip(await exportStlZip({
      ...humanMale, pose: { animationId: 4, frameTimeMs: 750 },
    }, gameData)).get('Figure.stl')!);
    const waveDesign: Design = { ...humanMale, pose: { animationId: 67, frameTimeMs: 1000 } };
    const waveBuilt = await buildPieces(waveDesign, gameData);
    const wave = readBinaryStl(readZip(await exportStlZip(waveDesign, gameData)).get('Figure.stl')!);

    expectSingleSolid(walkA);
    expectSingleSolid(walkB);
    expectSingleSolid(wave);

    const armBounds = (mesh: StlMesh, side: 'left' | 'right') => {
      const verts: number[] = [];
      for (let i = 0; i < mesh.vertices.length; i += 3) {
        const x = mesh.vertices[i]!;
        const z = mesh.vertices[i + 2]!;
        if (z < BASE.height + 24) continue;
        if ((side === 'left' && x > 8.0) || (side === 'right' && x < -8.0)) {
          verts.push(x, mesh.vertices[i + 1]!, z);
        }
      }
      return bounds({ vertices: verts, triangles: [] });
    };

    const standLeft = armBounds(stand, 'left');
    const standRight = armBounds(stand, 'right');
    const walkALeft = armBounds(walkA, 'left');
    const walkARight = armBounds(walkA, 'right');
    const walkBLeft = armBounds(walkB, 'left');
    const walkBRight = armBounds(walkB, 'right');

    // Walk at 250 ms swings the left arm forward (-Y) and right arm back (+Y); 750 ms swaps them.
    expect(walkALeft.min[1]).toBeLessThan(standLeft.min[1] - 4);
    expect(walkARight.max[1]).toBeGreaterThan(standRight.max[1] + 4);
    expect(walkBRight.min[1]).toBeLessThan(standRight.min[1] - 4);
    expect(walkBLeft.max[1]).toBeGreaterThan(standLeft.max[1] + 4);

    // EmoteWave (external track) raises the right arm forward and up while leaving the left arm still.
    const waveLeft = armBounds(wave, 'left');
    const waveRight = armBounds(wave, 'right');
    expect(waveRight.min[1]).toBeLessThan(standRight.min[1] - 8);
    expect(waveRight.max[2]).toBeGreaterThan(standRight.max[2] + 4);
    expect(waveLeft.min[1]).toBeCloseTo(standLeft.min[1], 0);
    expect(waveLeft.max[2]).toBeCloseTo(standLeft.max[2], 0);

    // The textured view receives the exact same frozen animation frame as the exported Figure.
    let texturedRightMinY = Infinity;
    for (const mesh of waveBuilt.texturedCharacter.meshes) {
      for (let i = 0; i < mesh.positions.length; i += 3) {
        if (mesh.positions[i]! * DEFAULT_PRINT_SCALE < -8.0) {
          texturedRightMinY = Math.min(texturedRightMinY, mesh.positions[i + 1]! * DEFAULT_PRINT_SCALE);
        }
      }
    }
    expect(texturedRightMinY).toBeCloseTo(waveRight.min[1], 0);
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
    ...humanMale, printScale: 5, placement: { ...humanMale.placement, xMm: 7.5 }, clearanceMm,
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

describe('fitting a Figure to a Prop', () => {
  async function expectAssembly(files: Map<string, Uint8Array>) {
    const base = readBinaryStl(files.get('Base.stl')!);
    const figure = readBinaryStl(files.get('Figure.stl')!);
    expectSingleSolid(base);
    expectSingleSolid(figure);
    const { Mesh, Manifold } = await loadManifold();
    const solid = ({ vertices, triangles }: StlMesh) => new Manifold(new Mesh({
      numProp: 3, vertProperties: new Float32Array(vertices), triVerts: new Uint32Array(triangles),
    }));
    const baseSolid = solid(base);
    const seated = solid(figure);
    const intersection = baseSolid.intersect(seated);
    const interference = intersection.volume();
    intersection.delete();
    baseSolid.delete();
    seated.delete();
    expect(interference).toBeCloseTo(0, 4);
    return { base, figure };
  }

  it.each([[2, 8.1], [2.025, 8.2]])('cuts into a crate scaled by %s beneath both feet without a Pillar', async (scale, liftMm) => {
    const prop = { id: 1, xMm: 3, yMm: -2, rotationDeg: 90, scale };
    const design = {
      ...humanMale, printScale: 20, clearanceMm: 0.26,
      placement: { xMm: 2, yMm: -2, rotationDeg: 90, liftMm },
      base: { ...humanMale.base, props: [prop] },
    };
    const files = readZip(await exportStlZip(design, await withInvertedCrate()));
    const { base, figure } = await expectAssembly(files);
    // A Pillar around this Socket would widen the crate to over 7 mm.
    const above = base.vertices.filter((_, i, v) => v[i - i % 3 + 2]! > BASE.height);
    const { min, max } = bounds({ vertices: above, triangles: [] });
    expect(max[0] - min[0]).toBeLessThan(7);
    expect(bounds(figure).min[2]).toBeCloseTo(2 + liftMm, 4);
    expectKeyedFit(figure, base, 0.26, 1.8 + liftMm);
  });

  it('keeps keyed walls and a floor when the soles rest on the rim of an open crate', async () => {
    const prop = { id: 1, xMm: 0, yMm: -1, rotationDeg: 0, scale: 1.5 };
    const design = {
      ...humanMale, printScale: 20, placement: { ...humanMale.placement, liftMm: 6.1 },
      base: { ...humanMale.base, props: [prop] },
    };
    const files = readZip(await exportStlZip(design, createFakeGameDataProvider()));
    const { base, figure } = await expectAssembly(files);
    expectKeyedFit(figure, base, 0.15, 7.9);
  });

  it.each([
    { printScale: 20, footX: 6, rotationDeg: 0, clearanceMm: 0.23 },
    { printScale: 20, footX: 4.1, rotationDeg: 0, clearanceMm: 0.23 },
    { printScale: 25, footX: 3, rotationDeg: 90, clearanceMm: 0.23 },
    { printScale: 20, footX: 2.4, rotationDeg: 90, clearanceMm: 0.5 },
    { printScale: 20, footX: 2.2, rotationDeg: 90, clearanceMm: 0.15, crateOffset: 0.7 },
  ])('fits both feet on the Base and crate at x = ±$footX mm', { timeout: 15_000 }, async (example) => {
    const { printScale, footX, rotationDeg, clearanceMm } = example;
    const data = await withInvertedCrate();
    const character = await data.assembleCharacter(humanMale.character);
    // Keep the hips fixed and lift the left sole to the 6.1 mm crate top.
    const spread = footX / printScale - 0.12;
    for (const { positions, boneIndices } of character.meshes) {
      const leg = character.skeleton[boneIndices[0]!]!.name;
      if (leg !== 'LegL' && leg !== 'LegR') continue;
      for (let i = 0; i < positions.length; i += 3) {
        const weight = Math.min(1, Math.max(0, (0.9 - positions[i + 2]!) / 0.65));
        positions[i] = positions[i]! + (leg === 'LegL' ? spread : -spread) * weight;
        if (leg === 'LegL') positions[i + 2] = positions[i + 2]! + 6.1 / printScale * weight;
      }
    }
    const prop = {
      id: 1, xMm: footX + (example.crateOffset ?? 0), yMm: -0.05 * printScale, rotationDeg, scale: 30 / printScale,
    };
    const design = {
      ...humanMale, printScale, clearanceMm, base: { ...humanMale.base, props: [prop] },
    };
    const files = readZip(await exportStlZip(design, { ...data, assembleCharacter: async () => character }));
    const { base, figure } = await expectAssembly(files);
    expectKeyedFit(figure, base, clearanceMm, 1.8);
    expectKeyedFit(figure, base, clearanceMm, 7.9, 8.1);
    expect(Math.abs(centre(pointsAt(figure, 2))[0] + footX)).toBeLessThan(1);
    expect(Math.abs(centre(pointsAt(figure, 8.1))[0] - footX)).toBeLessThan(1);
  });
});

async function withInvertedCrate(): Promise<GameDataProvider> {
  const data = createFakeGameDataProvider();
  const crate = await data.loadProp(1);
  for (const { positions } of crate.meshes) {
    for (let z = 2; z < positions.length; z += 3) positions[z] = -positions[z]!;
  }
  return { ...data, async loadProp() { return crate; } };
}

describe('solidifying Game Model parts for export', () => {
  it('rejects a Prop blocking the Socket opening in the Base', { timeout: 15_000 }, async () => {
    const prop = { id: 1, xMm: 0, yMm: -1, rotationDeg: 0, scale: 1.5 };
    const design: Design = { ...humanMale, base: { nameOnPlate: PLAIN_RIM, sizeId: 'round-32', props: [prop] } };
    const exportFiles = exportStlZip(design, createFakeGameDataProvider());
    await expect(exportFiles.then(() => 'exported')).rejects.toThrow(/Prop.*Socket/);
  });

  it('fills a cavity when the Base seals the opening of an upside-down crate', async () => {
    const prop = { id: 1, xMm: 10, yMm: 0, rotationDeg: 0, scale: 1 };
    const files = await exportStlZip(
      { ...humanMale, base: { nameOnPlate: PLAIN_RIM, sizeId: 'round-32', props: [prop] } }, await withInvertedCrate(),
    );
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

  it('keeps transparent gaps on an alpha-masked card while leaving opaque cards solid', async () => {
    const widthMm = 12;
    const heightMm = 10;
    const widthYards = widthMm / DEFAULT_PRINT_SCALE;
    const heightYards = heightMm / DEFAULT_PRINT_SCALE;
    const texture = alphaTexture(120, 100, (u, v) => {
      const xMm = (u - 0.5) * widthMm;
      const zMm = (1 - v) * heightMm;
      if (zMm < 2.5) return true; // Solid root anchored to the Plug.
      const inGap = (xMm > -3.5 && xMm < -1.5) || (xMm > 1.5 && xMm < 3.5);
      const inWindow = Math.abs(xMm) < 0.7 && zMm > 5.5 && zMm < 7.5;
      return !inGap && !inWindow;
    });
    const cutout = await exportFigure([alphaCard(widthYards, heightYards, true)], [texture]);
    const slab = await exportFigure([alphaCard(widthYards, heightYards, false)], [texture]);

    expectSingleSolid(cutout);
    expectSingleSolid(slab);
    expect(volume(cutout)).toBeLessThan(volume(slab) - 5);

    // Rays pass straight through the transparent gaps and interior window on the alpha-masked card.
    const zTop = BASE.height + 7;
    const zWindow = BASE.height + 6.5;
    expect(frontAt(cutout, -2.5, zTop)).toBe(Infinity);
    expect(frontAt(cutout, 2.5, zTop)).toBe(Infinity);
    expect(frontAt(cutout, 0, zWindow)).toBe(Infinity);

    // Opaque strands stay solid with a ~0.3 mm wall.
    for (const [x, z] of [[-4.75, zTop], [0, BASE.height + 9], [4.75, zTop]] as const) {
      expect(frontAt(cutout, x, z)).toBeLessThan(0);
    }
    const abovePlug = cutout.vertices.filter((_, i, v) => v[i - i % 3 + 2]! > BASE.height + 3);
    const strandBounds = bounds({ vertices: abovePlug, triangles: [] });
    expect(strandBounds.max[1] - strandBounds.min[1]).toBeCloseTo(0.3, 1);

    // Without alphaTest, the same texture prints as an uncut slab.
    expect(frontAt(slab, -2.5, zTop)).toBeLessThan(0);
    expect(frontAt(slab, 0, zWindow)).toBeLessThan(0);
  });

  it('keeps cut-out bits thinner than the detail size watertight', async () => {
    const sizeYards = 10 / DEFAULT_PRINT_SCALE;
    const cases = [
      // 0.03 mm opaque strands (0.3 voxels wide at 0.1 mm detail) on a rotated card.
      {
        card: alphaCard(sizeYards, sizeYards, true, { rotationDeg: 37 }),
        texture: alphaTexture(333, 333, (u, v) => v > 0.7 || Math.abs(u - 0.3) < 0.0015 || Math.abs(u - 0.7) < 0.0015),
      },
      // 0.05 mm diagonal strands on a rotated card that alias across voxel centres.
      {
        card: alphaCard(sizeYards, sizeYards, true, { rotationDeg: 23 }),
        texture: alphaTexture(200, 200, (u, v) => v > 0.7 || ((((u - v) * 200) % 40) + 40) % 40 < 1),
      },
      // 0.04 mm transparent slit (0.4 voxels wide) on a rotated card.
      {
        card: alphaCard(sizeYards, sizeYards, true, { rotationDeg: 19 }),
        texture: alphaTexture(250, 250, (u, v) => !(Math.abs(u - 0.5) < 0.002 && v > 0.15 && v < 0.85)),
      },
      // 0.05 mm checkerboard (half a voxel per square).
      {
        card: alphaCard(sizeYards, sizeYards, true),
        texture: alphaTexture(200, 200, (u, v) => ((Math.floor(u * 200) + Math.floor(v * 200)) & 1) === 0),
      },
    ];
    for (const { card, texture } of cases) {
      expectSingleSolid(await exportFigure([card], [texture]));
    }
  });

  it('keeps cut-out gaps with repeating UVs and when smoothing is enabled', async () => {
    const widthMm = 12;
    const heightMm = 10;
    const card = alphaCard(widthMm / DEFAULT_PRINT_SCALE, heightMm / DEFAULT_PRINT_SCALE, true, { uvScale: 2 });
    // One vertical transparent notch in the upper half of each tile; uvScale=2 repeats it twice across X.
    const texture = alphaTexture(
      64, 64,
      (u, v) => v > 0.7 || u < 0.35 || u > 0.65,
      true, true,
    );
    const smoothed = await exportFigure([card], [texture], { remesh: { voxelMm: 0.1, smoothing: true } });
    expectSingleSolid(smoothed);

    // Upper half (tile v in [0, 0.5], i.e. z in [9, 14] mm) has two transparent gaps at x = -3 mm and x = +3 mm.
    const zGap = BASE.height + 8;
    expect(frontAt(smoothed, -3, zGap)).toBe(Infinity);
    expect(frontAt(smoothed, 3, zGap)).toBe(Infinity);
    expect(frontAt(smoothed, 0, zGap)).toBeLessThan(0);
    expect(frontAt(smoothed, -5.5, zGap)).toBeLessThan(0);
    expect(frontAt(smoothed, 5.5, zGap)).toBeLessThan(0);
  });

  it('still refuses unrelated opaque islands when an alpha-masked card is present', async () => {
    const widthYards = 10 / DEFAULT_PRINT_SCALE;
    const heightYards = 6 / DEFAULT_PRINT_SCALE;
    const card = alphaCard(widthYards, heightYards, true);
    const texture = alphaTexture(64, 64, (u, v) => v > 0.5 || Math.abs(u - 0.5) > 0.2);
    const floatingOpaque = rigidPart([0, 0, 0.5, 0.1, 0, 0.5, 0, 0.1, 0.5], [0, 1, 2]);
    await expect(exportFigure([card, floatingOpaque], [texture])).rejects.toThrow(/disconnected.*coarser Detail/);
  });

  it('keeps narrow transparent slits open across internal mesh edges and prunes nearby floating flecks', async () => {
    const widthMm = 10;
    const heightMm = 10;
    const widthYards = widthMm / DEFAULT_PRINT_SCALE;
    const heightYards = heightMm / DEFAULT_PRINT_SCALE;
    // Split the card into three strips whose internal edges sit at x = -0.15 mm and +0.15 mm,
    // immediately outside a 0.28 mm transparent slit (x in (-0.14, +0.14) mm).
    const xs = [-5, -0.15, 0.15, 5].map((x) => x / DEFAULT_PRINT_SCALE);
    const us = [0, 0.485, 0.515, 1];
    const positions: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];
    for (let i = 0; i < 4; i++) {
      positions.push(xs[i]!, 0, 0, xs[i]!, 0, heightYards);
      uvs.push(us[i]!, 1, us[i]!, 0);
    }
    for (let strip = 0; strip < 3; strip++) {
      const b = strip * 2;
      indices.push(b, b + 2, b + 3, b, b + 3, b + 1);
    }
    const splitCard = rigidPart(positions, indices);
    splitCard.uvs = new Float32Array(uvs);
    splitCard.materialGroups = [{ start: 0, count: indices.length, textureIndex: 0, alphaTest: true }];
    const slitTexture = alphaTexture(1000, 100, (u, v) => {
      const xMm = (u - 0.5) * widthMm;
      const zMm = (1 - v) * heightMm;
      return zMm < 2.5 || Math.abs(xMm) >= 0.14;
    });
    for (const smoothing of [false, true]) {
      const figure = await exportFigure([splitCard], [slitTexture], { remesh: { voxelMm: 0.1, smoothing } });
      expectSingleSolid(figure);
      expect(frontAt(figure, 0, BASE.height + 6)).toBe(Infinity);
      expect(frontAt(figure, -1, BASE.height + 6)).toBeLessThan(0);
      expect(frontAt(figure, 1, BASE.height + 6)).toBeLessThan(0);
    }

    // An alpha card hovering 0.38 mm off an opaque wall with a detached alpha fleck stays one solid.
    const opaqueWall = rigidPart([
      -widthYards / 2, 0, 0, widthYards / 2, 0, 0,
      widthYards / 2, 0, heightYards, -widthYards / 2, 0, heightYards,
    ], [0, 1, 2, 0, 2, 3]);
    const yOffset = 0.38 / DEFAULT_PRINT_SCALE;
    const hoveringCard = rigidPart([
      -widthYards / 2, yOffset, 0, widthYards / 2, yOffset, 0,
      widthYards / 2, yOffset, heightYards, -widthYards / 2, yOffset, heightYards,
    ], [0, 1, 2, 0, 2, 3]);
    hoveringCard.uvs = new Float32Array([0, 1, 1, 1, 1, 0, 0, 0]);
    hoveringCard.materialGroups = [{ start: 0, count: 6, textureIndex: 0, alphaTest: true }];
    const fleckTexture = alphaTexture(100, 100, (u, v) => Math.abs(u - 0.5) < 0.015 && Math.abs(v - 0.5) < 0.015);
    expectSingleSolid(await exportFigure([opaqueWall, hoveringCard], [fleckTexture]));
  });

  it('keeps symmetric 1-texel gaps and stretched-UV cutouts accurate', async () => {
    // 10-texel-wide texture on a 10 mm card: 1 texel = 1 mm; 1-texel transparent gap at u in [0.5, 0.6] (x in [0, 1] mm).
    const card = alphaCard(10 / DEFAULT_PRINT_SCALE, 10 / DEFAULT_PRINT_SCALE, true);
    const coarseTex = alphaTexture(10, 10, (u, v) => v > 0.7 || u < 0.5 || u >= 0.6);
    const figure = await exportFigure([card], [coarseTex]);
    expectSingleSolid(figure);
    expect(frontAt(figure, 0.5, BASE.height + 6)).toBe(Infinity);
    expect(frontAt(figure, -0.5, BASE.height + 6)).toBeLessThan(0);
    expect(frontAt(figure, 1.5, BASE.height + 6)).toBeLessThan(0);

    // 10:1 stretched card (20 mm wide x 2 mm tall above a 2 mm root -> 20 x 4 mm) with a horizontal gap.
    const stretchedCard = alphaCard(20 / DEFAULT_PRINT_SCALE, 4 / DEFAULT_PRINT_SCALE, true);
    const stretchedTex = alphaTexture(100, 100, (u, v) => {
      // Bottom half (v >= 0.5) solid root; upper half has a centered 1.2 mm horizontal window in V.
      if (v >= 0.5) return true;
      return !(Math.abs(u - 0.5) < 0.3 && v > 0.1 && v < 0.4);
    });
    const stretched = await exportFigure([stretchedCard], [stretchedTex]);
    expectSingleSolid(stretched);
    expect(frontAt(stretched, 0, BASE.height + 3)).toBe(Infinity);
    expect(frontAt(stretched, -8, BASE.height + 3)).toBeLessThan(0);
    expect(frontAt(stretched, 8, BASE.height + 3)).toBeLessThan(0);
  });

  it('keeps transparent gaps and preserves multiple cards on an alpha-masked Prop fused into the Base', { timeout: 15_000 }, async () => {
    const widthMm = 8;
    const heightMm = 6;
    const half = widthMm / 2 / DEFAULT_PRINT_SCALE;
    const h = heightMm / DEFAULT_PRINT_SCALE;
    const yOff = 1.5 / DEFAULT_PRINT_SCALE;
    const makePropCard = (y: number, alphaTest: boolean) => {
      const m = rigidPart([-half, y, 0, half, y, 0, half, y, h, -half, y, h], [0, 1, 2, 0, 2, 3]);
      m.uvs = new Float32Array([0, 1, 1, 1, 1, 0, 0, 0]);
      m.materialGroups = [{ start: 0, count: 6, textureIndex: 0, alphaTest }];
      return m;
    };
    const propTex = alphaTexture(80, 60, (u, v) => {
      const xMm = (u - 0.5) * widthMm;
      const zMm = (1 - v) * heightMm;
      return zMm < 2 || Math.abs(xMm) > 1.2;
    });
    const figureBlock = rigidPart([
      -0.15, -0.08, 0, 0.15, -0.08, 0, 0.15, 0.08, 0, -0.15, 0.08, 0,
      -0.15, -0.08, 0.2, 0.15, -0.08, 0.2, 0.15, 0.08, 0.2, -0.15, 0.08, 0.2,
    ], [
      0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4,
      1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7,
    ]);
    const exportBaseWithProp = async (alphaTest: boolean, xMm: number) => {
      const propModel = {
        meshes: [makePropCard(-yOff, alphaTest), makePropCard(yOff, alphaTest)],
        skeleton: [{ name: 'Root', parent: -1, pivot: [0, 0, 0] as [number, number, number] }],
        animations: [],
        attachments: [],
        textures: [propTex],
      };
      const files = await exportStlZip({
        ...humanMale,
        base: { nameOnPlate: PLAIN_RIM, sizeId: 'round-32', props: [{ id: 1, xMm, yMm: 0, rotationDeg: 0, scale: 1 }] },
      }, {
        ...createFakeGameDataProvider(),
        assembleCharacter: async () => ({ meshes: [figureBlock], skeleton: [], animations: [], attachments: [] }),
        loadProp: async () => propModel,
      });
      return readBinaryStl(readZip(files).get('Base.stl')!);
    };

    const cutoutBase = await exportBaseWithProp(true, 9);
    const slabBase = await exportBaseWithProp(false, 9);
    expectSingleSolid(cutoutBase);
    expect(volume(cutoutBase)).toBeLessThan(volume(slabBase) - 1);

    // Both cards at y = -1.5 mm and y = +1.5 mm remain fused above the 4 mm Base top.
    const aboveTop = cutoutBase.vertices.filter((_, i, v) => v[i - i % 3 + 2]! > BASE.height + 1);
    const propBounds = bounds({ vertices: aboveTop, triangles: [] });
    expect(propBounds.min[1]).toBeLessThan(-1.2);
    expect(propBounds.max[1]).toBeGreaterThan(1.2);
    // Transparent centre gap at x = 9 mm passes straight through both cards.
    expect(frontAt(cutoutBase, 9, BASE.height + 4)).toBe(Infinity);
    expect(frontAt(slabBase, 9, BASE.height + 4)).toBeLessThan(0);

    // A pure alpha-masked Prop placed off the Base is still rejected as disconnected.
    await expect(exportBaseWithProp(true, 23)).rejects.toThrow(/Base.*disconnected/);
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

function expectKeyedFit(
  figure: StlMesh, base: StlMesh, clearance: number, socketFloor?: number, bottom = bounds(figure).min[2],
): void {
  const floor = socketFloor ?? Math.min(...base.vertices.filter((z, i) => i % 3 === 2 && z > 0));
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

function alphaTexture(
  width: number,
  height: number,
  isOpaque: (u: number, v: number) => boolean,
  wrapS = false,
  wrapT = false,
): GameModelTexture {
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      rgba[i] = 180;
      rgba[i + 1] = 180;
      rgba[i + 2] = 180;
      rgba[i + 3] = isOpaque((x + 0.5) / width, (y + 0.5) / height) ? 255 : 0;
    }
  }
  return { width, height, rgba, wrapS, wrapT };
}

function alphaCard(
  widthYards: number,
  heightYards: number,
  alphaTest: boolean,
  { rotationDeg = 0, uvScale = 1 }: { rotationDeg?: number; uvScale?: number } = {},
): GameModelMesh {
  const half = widthYards / 2;
  const rad = (rotationDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const corners: Array<[number, number, number]> = [
    [-half, 0, 0], [half, 0, 0], [half, 0, heightYards], [-half, 0, heightYards],
  ];
  const positions = corners.flatMap(([x, y, z]) => [x * cos - y * sin, x * sin + y * cos, z]);
  const mesh = rigidPart(positions, [0, 1, 2, 0, 2, 3]);
  mesh.uvs = new Float32Array([0, uvScale, uvScale, uvScale, uvScale, 0, 0, 0]);
  mesh.materialGroups = [{ start: 0, count: 6, textureIndex: 0, alphaTest }];
  return mesh;
}

async function exportFigure(
  meshes: GameModelMesh[],
  textures?: GameModelTexture[],
  overrides?: Partial<Design>,
): Promise<StlMesh> {
  const provider: GameDataProvider = {
    ...createFakeGameDataProvider(),
    async assembleCharacter() {
      return {
        meshes,
        skeleton: [{ name: 'Root', parent: -1, pivot: [0, 0, 0] }],
        animations: [],
        attachments: [],
        ...(textures ? { textures } : {}),
      };
    },
  };
  const files = readZip(await exportStlZip({ ...humanMale, ...overrides }, provider));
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

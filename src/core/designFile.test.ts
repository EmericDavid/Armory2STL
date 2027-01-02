import { describe, expect, it } from 'vitest';
import { createFakeGameDataProvider } from '../gameData/fakeProvider';
import { readZip } from '../testSupport/printFiles';
import { DEFAULT_POSE, PLAIN_RIM, type Design } from './design';
import { loadDesign, serializeDesign } from './designFile';
import { exportStlZip } from './exportStlZip';
import { DEFAULT_PRINT_SCALE, printScaleForHumanMaleHeight } from './printScale';

const prop = { id: 1, xMm: 8, yMm: -2, rotationDeg: 31, scale: 0.75 };
const legacyBase = { sizeId: 'oval-60x35', props: [prop] } as const;
const legacyCharacter = { raceId: 1, bodyType: 1 } as const;
const design: Design = {
  character: { raceId: 1, bodyType: 1, choices: [1002, 1012] },
  pose: { animationId: 4, frameTimeMs: 250 },
  base: { sizeId: 'oval-60x35', props: [prop], nameOnPlate: { text: 'Brígida', style: 'raised' } },
  placement: { xMm: -3, yMm: 1.25, rotationDeg: 37, liftMm: 8 },
  clearanceMm: 0.23,
  remesh: { voxelMm: 0.075, smoothing: true },
  printScale: printScaleForHumanMaleHeight(32),
};

// Loading builds the full preview. Different cases took 5.1–5.8 s on Windows CI.
describe('saving, loading and exporting a Design', { timeout: 15_000 }, () => {
  // Both exports and the loaded preview each remesh the full Figure.
  it('preserves the choices and both exported pieces after reloading', { timeout: 30_000 }, async () => {
    const gameData = createFakeGameDataProvider();
    const before = readZip(await exportStlZip(design, gameData));
    const loaded = await loadDesign(serializeDesign(design), gameData);
    const after = readZip(await exportStlZip(loaded.design, gameData));

    expect(loaded.design).toEqual(design);
    expect(loaded.pieces.figureSeatMm).toBe(12);
    expect(after).toEqual(before);
  });

  it('identifies the missing race when the game data cannot assemble the saved Character', async () => {
    const unavailableRace: Design = { ...design, character: { raceId: 9999, bodyType: 0, choices: [] } };

    await expect(loadDesign(serializeDesign(unavailableRace), createFakeGameDataProvider()))
      .rejects.toThrow('Character race ID 9999 is missing from the game data.');
  });

  it('identifies an unavailable customization choice ID instead of dropping it', async () => {
    const unavailableChoice: Design = { ...design, character: { raceId: 1, bodyType: 0, choices: [99999] } };

    await expect(loadDesign(serializeDesign(unavailableChoice), createFakeGameDataProvider()))
      .rejects.toThrow(/choice ID 99999/);
  });

  it('identifies an unavailable animation ID instead of silently falling back', async () => {
    const unavailablePose: Design = { ...design, pose: { animationId: 9999, frameTimeMs: 100 } };

    await expect(loadDesign(serializeDesign(unavailablePose), createFakeGameDataProvider()))
      .rejects.toThrow(/Animation ID 9999/);
  });

  it('preserves an automatic Base choice (null) across save and reload', async () => {
    const autoBase: Design = { ...design, base: { sizeId: null, props: [], nameOnPlate: PLAIN_RIM } };
    const loaded = await loadDesign(serializeDesign(autoBase), createFakeGameDataProvider());
    expect(loaded.design.base.sizeId).toBeNull();
  });

  it('writes only versioned choices even if the input carries other data', () => {
    const designWithAssets = {
      ...design,
      placement: { ...design.placement, mesh: 'synthetic' },
      base: {
        ...design.base, props: [{ ...prop, meshes: ['synthetic'] }],
        nameOnPlate: { ...design.base.nameOnPlate, outlines: ['synthetic'] },
      },
      character: { ...design.character, texture: 'synthetic texture' },
      pose: { ...design.pose, matrices: [1, 0, 0, 0] },
      printScale: design.printScale,
      geometry: [0, 0, 0],
    };

    expect(JSON.parse(serializeDesign(designWithAssets))).toEqual({
      version: 10,
      placement: design.placement,
      clearanceMm: 0.23,
      remesh: { voxelMm: 0.075, smoothing: true },
      character: { raceId: 1, bodyType: 1, choices: [1002, 1012] },
      pose: { animationId: 4, frameTimeMs: 250 },
      base: design.base,
      printScale: design.printScale,
    });
  });

  it('opens a version 1 Design with a 32 mm round plain Base and the default Print Scale', async () => {
    const file = '{"version":1,"character":{"raceId":1,"bodyType":0}}';
    const loaded = await loadDesign(file, createFakeGameDataProvider());
    expect(loaded.design.base).toEqual({ sizeId: 'round-32', props: [], nameOnPlate: PLAIN_RIM });
    expect(loaded.design.printScale).toBeCloseTo(DEFAULT_PRINT_SCALE);
  });

  it('opens a version 2 Design with its Props, a 32 mm round Base and the default Print Scale', async () => {
    const file = JSON.stringify({ version: 2, character: { raceId: 1, bodyType: 0 }, base: { props: [prop] } });
    const loaded = await loadDesign(file, createFakeGameDataProvider());
    expect(loaded.design.base).toEqual({ sizeId: 'round-32', props: [prop], nameOnPlate: PLAIN_RIM });
    expect(loaded.design.printScale).toBeCloseTo(DEFAULT_PRINT_SCALE);
  });

  it('opens a version 3 Design with its Props, Print Scale and the legacy 32 mm round Base', async () => {
    const file = JSON.stringify({
      version: 3,
      character: { raceId: 1, bodyType: 0 },
      base: { props: [prop] },
      printScale: printScaleForHumanMaleHeight(32),
    });
    const loaded = await loadDesign(file, createFakeGameDataProvider());
    expect(loaded.design.base).toEqual({ sizeId: 'round-32', props: [prop], nameOnPlate: PLAIN_RIM });
    expect(loaded.design.printScale).toBeCloseTo(printScaleForHumanMaleHeight(32));
  });

  it.each(['hex-40', 32, undefined])(
    'rejects invalid Base size %o before building the preview', async (sizeId) => {
      const file = JSON.stringify({ version: 4, ...design, base: { sizeId, props: [] } });
      await expect(loadDesign(file, createFakeGameDataProvider())).rejects.toThrow(/Base size/);
    },
  );

  it.each([0, -10, '54', null])(
    'rejects invalid Print Scale %o before building the preview', async (printScale) => {
      const file = JSON.stringify({ version: 4, ...design, printScale });
      await expect(loadDesign(file, createFakeGameDataProvider())).rejects.toThrow(/Print Scale/);
    },
  );

  it('rejects non-finite Print Scale when serializing a Design', () => {
    expect(() => serializeDesign({ ...design, printScale: Number.NaN })).toThrow(/Print Scale/);
  });

  it('identifies an unavailable Prop instead of silently opening a plain Base', async () => {
    const file = serializeDesign({ ...design, base: { ...design.base, props: [{ ...prop, id: 9876 }] } });
    await expect(loadDesign(file, createFakeGameDataProvider())).rejects.toThrow(/Prop ID 9876/);
  });

  it.each([{ id: -1 }, { scale: 0 }, { xMm: null }, { rotationDeg: '90' }])(
    'rejects invalid Prop choices %o before building the preview', async (invalid) => {
      const file = JSON.stringify({ version: 4, ...design, base: { sizeId: 'round-32', props: [{ ...prop, ...invalid }] } });
      await expect(loadDesign(file, createFakeGameDataProvider())).rejects.toThrow(/Prop/);
    },
  );

  it('opens version 4 centred and unrotated with 0.15 mm clearance per side', async () => {
    const file = JSON.stringify({
      version: 4, character: legacyCharacter, base: legacyBase, printScale: design.printScale,
    });
    const loaded = await loadDesign(file, createFakeGameDataProvider());
    expect(loaded.design.character.choices).toEqual([]);
    expect(loaded.design.placement).toEqual({ xMm: 0, yMm: 0, rotationDeg: 0, liftMm: 0 });
    expect(loaded.design.clearanceMm).toBe(0.15);
    expect(loaded.design.base.nameOnPlate).toEqual(PLAIN_RIM);
  });

  it('opens version 5 at 0.1 mm with smoothing off', async () => {
    const file = JSON.stringify({
      version: 5, character: legacyCharacter, base: legacyBase, printScale: design.printScale,
      placement: design.placement, clearanceMm: design.clearanceMm,
    });
    const loaded = await loadDesign(file, createFakeGameDataProvider());
    expect(loaded.design).toEqual({
      ...design,
      character: { ...legacyCharacter, choices: [] },
      pose: DEFAULT_POSE,
      base: { ...design.base, nameOnPlate: PLAIN_RIM },
      placement: { ...design.placement, liftMm: 0 },
      remesh: { voxelMm: 0.1, smoothing: false },
    });
  });

  it('opens version 6 with a plain rim and preserves the surface settings', async () => {
    const file = JSON.stringify({ version: 6, ...design, character: legacyCharacter, base: legacyBase });
    const loaded = await loadDesign(file, createFakeGameDataProvider());
    expect(loaded.design.character.choices).toEqual([]);
    expect(loaded.design.base.nameOnPlate).toEqual({ text: '', style: 'cut-in' });
    expect(loaded.design.remesh).toEqual(design.remesh);
  });

  it('opens version 7 with default customization choices and preserves the Name on the plate', async () => {
    const file = JSON.stringify({ version: 7, ...design, character: legacyCharacter });
    const loaded = await loadDesign(file, createFakeGameDataProvider());
    expect(loaded.design.character).toEqual({ raceId: 1, bodyType: 1, choices: [] });
    expect(loaded.design.base.nameOnPlate).toEqual(design.base.nameOnPlate);
  });

  it('opens version 8 with the Figure touching the Base', async () => {
    const { xMm, yMm, rotationDeg } = design.placement;
    const file = JSON.stringify({ ...design, version: 8, placement: { xMm, yMm, rotationDeg } });
    const loaded = await loadDesign(file, createFakeGameDataProvider());
    expect(loaded.design.placement).toEqual({ xMm, yMm, rotationDeg, liftMm: 0 });
    expect(loaded.design.pose).toEqual(DEFAULT_POSE);
  });

  it('opens version 9 in frame 0 of Stand', async () => {
    const { pose: _omitted, ...v9 } = design;
    const file = JSON.stringify({ ...v9, version: 9 });
    const loaded = await loadDesign(file, createFakeGameDataProvider());
    expect(loaded.design.pose).toEqual(DEFAULT_POSE);
  });

  it.each([
    undefined,
    null,
    { animationId: -1, frameTimeMs: 0 },
    { animationId: 1.5, frameTimeMs: 0 },
    { animationId: '0', frameTimeMs: 0 },
    { animationId: 0, frameTimeMs: -1 },
    { animationId: 0, frameTimeMs: '100' },
  ])('rejects invalid Pose %o before building the preview', async (pose) => {
    const file = JSON.stringify({ ...design, version: 10, pose });
    await expect(loadDesign(file, createFakeGameDataProvider())).rejects.toThrow(/Pose/);
  });

  it.each([undefined, -1, null, '8'])('rejects invalid Figure lift %o', async (liftMm) => {
    const file = JSON.stringify({ ...design, version: 9, placement: { ...design.placement, liftMm } });
    await expect(loadDesign(file, createFakeGameDataProvider())).rejects.toThrow(/Figure lift/);
  });

  it.each([undefined, '1002', [-1], [1.5], [1002, 1002]])(
    'rejects invalid Character customization choices %o before building the preview', async (choices) => {
      const file = JSON.stringify({ version: 8, ...design, character: { raceId: 1, bodyType: 0, choices } });
      await expect(loadDesign(file, createFakeGameDataProvider())).rejects.toThrow(/customization choice/);
    },
  );

  it.each([undefined, { text: 42, style: 'cut-in' }, { text: 'Ada', style: 'paint' }])(
    'rejects invalid Name on the plate choices %o', async (nameOnPlate) => {
      const file = JSON.stringify({ version: 7, ...design, character: legacyCharacter, base: { ...design.base, nameOnPlate } });
      await expect(loadDesign(file, createFakeGameDataProvider())).rejects.toThrow(/Name on the plate/);
    },
  );

  it.each([0, 11])('explains why format version %i cannot be opened', async (version) => {
    const file = JSON.stringify({ version, ...design });

    await expect(loadDesign(file, createFakeGameDataProvider()))
      .rejects.toThrow(`Unsupported Design format version ${version}. This app supports versions 1 to 10.`);
  });

  it.each([undefined, { voxelMm: 0.01, smoothing: false }, { voxelMm: 0.1, smoothing: 'false' }])(
    'rejects invalid remesh settings %o before building the preview', async (remesh) => {
      const file = JSON.stringify({ ...design, version: 6, remesh });
      await expect(loadDesign(file, createFakeGameDataProvider())).rejects.toThrow(/detail|smoothing/i);
    },
  );

  it.each([
    { clearanceMm: -0.01 }, { clearanceMm: null }, { clearanceMm: 0.51 },
    { placement: { xMm: 1, yMm: 0 } }, { placement: { ...design.placement, xMm: '0' } },
  ])('rejects invalid Figure settings %o before building the preview', async (invalid) => {
    const file = JSON.stringify({ version: 5, ...design, ...invalid });
    await expect(loadDesign(file, createFakeGameDataProvider())).rejects.toThrow(/clearance|Figure/);
  });

  it.each([
    ['{', 'The Design file is not valid JSON.'],
    ['{}', 'The Design file needs an integer format version.'],
    ['{"version":1}', 'The Design file needs a Character.'],
    ['{"version":1,"character":{"raceId":"1","bodyType":0}}', 'The Character race ID must be a positive integer.'],
    ['{"version":1,"character":{"raceId":1,"bodyType":2}}', 'The Character body type must be 0 or 1.'],
  ])('reports what is invalid in %s', async (file, message) => {
    await expect(loadDesign(file, createFakeGameDataProvider())).rejects.toThrow(message);
  });
});

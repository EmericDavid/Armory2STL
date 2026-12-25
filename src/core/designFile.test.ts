import { describe, expect, it } from 'vitest';
import { createFakeGameDataProvider } from '../gameData/fakeProvider';
import { readZip } from '../testSupport/printFiles';
import type { Design } from './design';
import { loadDesign, serializeDesign } from './designFile';
import { exportStlZip } from './exportStlZip';

const design: Design = { character: { raceId: 1, bodyType: 1 } };

describe('saving, loading and exporting a Design', () => {
  // Both exports and the loaded preview each remesh the full Figure.
  it('preserves the choices and both exported pieces after reloading', { timeout: 30_000 }, async () => {
    const gameData = createFakeGameDataProvider();
    const before = readZip(await exportStlZip(design, gameData));
    const loaded = await loadDesign(serializeDesign(design), gameData);
    const after = readZip(await exportStlZip(loaded.design, gameData));

    expect(loaded.design).toEqual(design);
    expect(after).toEqual(before);
  });

  it('identifies the missing race when the game data cannot assemble the saved Character', async () => {
    const unavailableRace: Design = { character: { raceId: 9999, bodyType: 0 } };

    await expect(loadDesign(serializeDesign(unavailableRace), createFakeGameDataProvider()))
      .rejects.toThrow('Character race ID 9999 is missing from the game data.');
  });

  it('writes only versioned choices even if the input carries other data', () => {
    const designWithAssets = {
      character: { ...design.character, texture: 'synthetic texture' },
      geometry: [0, 0, 0],
    };

    expect(JSON.parse(serializeDesign(designWithAssets))).toEqual({
      version: 1,
      character: { raceId: 1, bodyType: 1 },
    });
  });

  it.each([0, 2])('explains why format version %i cannot be opened', async (version) => {
    const file = JSON.stringify({ version, ...design });

    await expect(loadDesign(file, createFakeGameDataProvider()))
      .rejects.toThrow(`Unsupported Design format version ${version}. This app supports version 1.`);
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

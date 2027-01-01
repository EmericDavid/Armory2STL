import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PLAIN_RIM } from '../core/design';
import { exportStlZip } from '../core/exportStlZip';
import { DEFAULT_PRINT_SCALE } from '../core/printScale';
import { DEFAULT_REMESH } from '../core/remeshSettings';
import { bounds, isWatertight, readBinaryStl, readZip, shellCount } from '../testSupport/printFiles';
import { createLocalGameDataProvider, findRetailInstall } from './localProvider';

const optIn = process.env.ARMORY2STL_REAL_DATA === '1' && !process.env.CI && !process.env.GITHUB_ACTIONS;
const install = optIn ? await findRetailInstall(process.env.WOW_INSTALL) : undefined;

describe.skipIf(!install)('local retail game data', () => {
  const gameData = createLocalGameDataProvider(install, join(tmpdir(), 'Armory2STL-tests'));

  it.each(['crate', 'barrel', 'skull', 'banner'])('searches and loads %s Props', { timeout: 180_000 }, async (query) => {
    const { results } = await gameData.searchProps(query);
    expect(results.length, query).toBeGreaterThan(0);
    for (const { id, fileName, preview } of results) {
      expect(fileName.toLowerCase()).toContain(query);
      expect(fileName).toMatch(/\.m2$/i);
      const prop = await gameData.loadProp(id);
      expect(preview.indices.length).toBeGreaterThan(0);
      expect(prop.skeleton.length).toBeGreaterThan(0);
      expect(prop.animations.length).toBeGreaterThan(0);
      expect(prop.meshes.length).toBeGreaterThan(0);
      for (const mesh of prop.meshes) {
        expect(mesh.positions.every(Number.isFinite)).toBe(true);
        expect(mesh.indices.length).toBeGreaterThan(0);
        expect(mesh.indices.length % 3).toBe(0);
        expect(mesh.indices.every(i => i < mesh.positions.length / 3)).toBe(true);
      }
    }
  });

  it('leaves buildings and map pieces out of Prop search', async () => {
    for (const query of ['.wmo', 'building', 'bridge', 'terrain', 'murloc_hut', 'witch_hut', 'guardshack', 'rural_shed']) {
      expect((await gameData.searchProps(query)).results.map(prop => prop.fileName), query).toEqual([]);
    }
  });

  it.each([
    ['crate', 0.25],
    ['battlegladebanner1', 0.13],
    ['karazahnbarrel02', 0.14],
  ] as const)('fuses %s into a single watertight Base', { timeout: 30_000 }, async (name, scale) => {
    const { results } = await gameData.searchProps(name);
    const prop = { id: results[0]!.id, xMm: 10, yMm: 0, rotationDeg: 0, scale };
    const files = await exportStlZip({
      character: { raceId: 1, bodyType: 0 },
      base: { nameOnPlate: PLAIN_RIM, sizeId: 'round-32', props: [prop] },
      printScale: DEFAULT_PRINT_SCALE,
      placement: { xMm: 0, yMm: 0, rotationDeg: 0 },
      clearanceMm: 0.15,
      remesh: DEFAULT_REMESH,
    }, gameData);
    const base = readBinaryStl(readZip(files).get('Base.stl')!);
    expect(bounds(base).max[2]).toBeGreaterThan(4);
    expect(isWatertight(base)).toBe(true);
    expect(shellCount(base)).toBe(1);
  });
});

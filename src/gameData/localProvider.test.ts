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

  it('lists playable races and body types by English name and assembles every combination', { timeout: 180_000 }, async () => {
    const races = await gameData.listRaces();
    expect(races.length).toBeGreaterThanOrEqual(24);
    expect(races.map(r => r.name)).toEqual(expect.arrayContaining([
      'Human', 'Orc', 'Dwarf', 'Night Elf', 'Undead', 'Tauren', 'Gnome', 'Troll',
      'Goblin', 'Blood Elf', 'Draenei', 'Worgen', 'Pandaren', 'Dracthyr', 'Earthen',
    ]));

    for (const race of races) {
      expect(race.name.length).toBeGreaterThan(0);
      expect(race.bodyTypes.length).toBeGreaterThan(0);
      for (const body of race.bodyTypes) {
        expect(body.name).toMatch(/^Body [12]$/);
        const options = await gameData.listCustomizations(race.id, body.id);
        expect(options.length, `${race.name} ${body.name}`).toBeGreaterThan(0);
        const character = await gameData.assembleCharacter({ raceId: race.id, bodyType: body.id, choices: [] });
        expect(character.skeleton.length, `${race.name} ${body.name} skeleton`).toBeGreaterThan(0);
        expect(character.animations.length, `${race.name} ${body.name} animations`).toBeGreaterThan(0);
        expect(character.meshes.length, `${race.name} ${body.name} meshes`).toBeGreaterThan(0);
        for (const mesh of character.meshes) {
          expect(mesh.positions.length).toBeGreaterThan(0);
          expect(mesh.positions.every(Number.isFinite)).toBe(true);
          expect(mesh.indices.length).toBeGreaterThan(0);
          expect(mesh.indices.length % 3).toBe(0);
          expect(mesh.indices.every(i => i < mesh.positions.length / 3)).toBe(true);
        }
      }
    }
  });

  it('composites a body texture with no missing layers for every playable race and body type and updates on skin/face/marking changes', { timeout: 240_000 }, async () => {
    const races = await gameData.listRaces();
    for (const race of races) {
      for (const body of race.bodyTypes) {
        const label = `${race.name} ${body.name}`;
        const character = await gameData.assembleCharacter({ raceId: race.id, bodyType: body.id, choices: [] });
        const textures = character.textures ?? [];
        const bodyTex = textures.find(t => t.textureType === 1);
        expect(bodyTex, `${label} body texture`).toBeDefined();
        expect(bodyTex!.width, `${label} width`).toBeGreaterThan(0);
        expect(bodyTex!.height, `${label} height`).toBeGreaterThan(0);
        expect(bodyTex!.rgba.length, `${label} rgba bytes`).toBe(bodyTex!.width * bodyTex!.height * 4);
        expect(bodyTex!.sourceFileDataIds?.length ?? 0, `${label} source layers`).toBeGreaterThan(0);

        // Verify the body texture was actually painted from layers (not all neutral grey 128).
        let nonNeutral = 0;
        for (let i = 0; i < bodyTex!.rgba.length; i += 4) {
          if (bodyTex!.rgba[i] !== 128 || bodyTex!.rgba[i + 1] !== 128 || bodyTex!.rgba[i + 2] !== 128) {
            nonNeutral++;
            if (nonNeutral >= 100) break;
          }
        }
        expect(nonNeutral, `${label} painted body pixels`).toBeGreaterThanOrEqual(100);

        let coveredGroups = 0;
        for (const mesh of character.meshes) {
          if (mesh.materialGroups?.length) {
            expect(mesh.uvs?.length, `${label} uvs`).toBe((mesh.positions.length / 3) * 2);
            for (const group of mesh.materialGroups) {
              expect(group.textureIndex, `${label} textureIndex`).toBeGreaterThanOrEqual(0);
              expect(group.textureIndex, `${label} textureIndex bounds`).toBeLessThan(textures.length);
              expect(group.start + group.count, `${label} group range`).toBeLessThanOrEqual(mesh.indices.length);
              coveredGroups++;
            }
          }
        }
        expect(coveredGroups, `${label} material groups`).toBeGreaterThan(0);
      }
    }

    // Verify skin color, face and tattoo/marking choices change the composited body texture.
    const bodyOf = (gameModel: Awaited<ReturnType<typeof gameData.assembleCharacter>>) =>
      gameModel.textures!.find(t => t.textureType === 1)!;
    const samePixels = (a: Uint8Array, b: Uint8Array) =>
      a.length === b.length && a.every((v, i) => v === b[i]);

    const humanOptions = await gameData.listCustomizations(1, 0);
    const skin = humanOptions.find(opt => opt.name === 'Skin Color')!;
    const face = humanOptions.find(opt => opt.name === 'Face')!;
    const baseHuman = await gameData.assembleCharacter({ raceId: 1, bodyType: 0, choices: [] });
    const otherSkin = await gameData.assembleCharacter({ raceId: 1, bodyType: 0, choices: [skin.choices[1]!.id] });
    const otherFace = await gameData.assembleCharacter({ raceId: 1, bodyType: 0, choices: [face.choices[1]!.id] });
    expect(samePixels(bodyOf(baseHuman).rgba, bodyOf(otherSkin).rgba)).toBe(false);
    expect(samePixels(bodyOf(baseHuman).rgba, bodyOf(otherFace).rgba)).toBe(false);

    const nelfOptions = await gameData.listCustomizations(4, 1);
    const markings = nelfOptions.find(opt => opt.name === 'Markings')!;
    const markingsColor = nelfOptions.find(opt => opt.name === 'Markings Color')!;
    const plainNelf = await gameData.assembleCharacter({
      raceId: 4, bodyType: 1, choices: [markings.choices[0]!.id, markingsColor.choices[0]!.id],
    });
    const markedNelf = await gameData.assembleCharacter({
      raceId: 4, bodyType: 1, choices: [markings.choices[1]!.id, markingsColor.choices[1]!.id],
    });
    expect(samePixels(bodyOf(plainNelf).rgba, bodyOf(markedNelf).rgba)).toBe(false);
  });

  it('changes Character geometry for hair, beard, horns, ears, posture and skinned upgrades and exports a watertight standing Figure', { timeout: 90_000 }, async () => {
    const triCount = (gameModel: Awaited<ReturnType<typeof gameData.assembleCharacter>>) =>
      gameModel.meshes.reduce((n, part) => n + part.indices.length / 3, 0);
    const sameGeometry = (
      a: Awaited<ReturnType<typeof gameData.assembleCharacter>>,
      b: Awaited<ReturnType<typeof gameData.assembleCharacter>>,
    ) => a.meshes.length === b.meshes.length && a.meshes.every((mesh, index) => {
      const other = b.meshes[index]!;
      return mesh.positions.length === other.positions.length
        && mesh.indices.length === other.indices.length
        && mesh.positions.every((value, i) => value === other.positions[i])
        && mesh.indices.every((value, i) => value === other.indices[i]);
    });
    const maxZ = (gameModel: Awaited<ReturnType<typeof gameData.assembleCharacter>>) => {
      let top = -Infinity;
      for (const mesh of gameModel.meshes) {
        for (let i = 2; i < mesh.positions.length; i += 3) {
          if (mesh.positions[i]! > top) top = mesh.positions[i]!;
        }
      }
      return top;
    };

    // Hair & beard (Human Body 1)
    const humanOptions = await gameData.listCustomizations(1, 0);
    const hair = humanOptions.find(opt => opt.name === 'Hair Style')!;
    const beard = humanOptions.find(opt => opt.name === 'Beard')!;
    expect(hair.choices.length).toBeGreaterThan(2);
    expect(beard.choices.length).toBeGreaterThan(2);
    const bald = await gameData.assembleCharacter({
      raceId: 1, bodyType: 0, choices: [hair.choices[0]!.id, beard.choices[0]!.id],
    });
    const styled = await gameData.assembleCharacter({
      raceId: 1, bodyType: 0, choices: [hair.choices[2]!.id, beard.choices[2]!.id],
    });
    expect(triCount(styled)).toBeGreaterThan(triCount(bald));

    // Horns (Tauren Body 1)
    const taurenOptions = await gameData.listCustomizations(6, 0);
    const horns = taurenOptions.find(opt => opt.name === 'Horn Style')!;
    const taurenA = await gameData.assembleCharacter({ raceId: 6, bodyType: 0, choices: [horns.choices[0]!.id] });
    const taurenB = await gameData.assembleCharacter({ raceId: 6, bodyType: 0, choices: [horns.choices[1]!.id] });
    expect(sameGeometry(taurenA, taurenB)).toBe(false);

    // Ears (Night Elf Body 1)
    const nightElfOptions = await gameData.listCustomizations(4, 0);
    const ears = nightElfOptions.find(opt => opt.name === 'Ears')!;
    const nelfA = await gameData.assembleCharacter({ raceId: 4, bodyType: 0, choices: [ears.choices[0]!.id] });
    const nelfB = await gameData.assembleCharacter({ raceId: 4, bodyType: 0, choices: [ears.choices[1]!.id] });
    expect(sameGeometry(nelfA, nelfB)).toBe(false);

    // Conditional model swap: Upright Orc (Orc Body 1)
    const orcOptions = await gameData.listCustomizations(2, 0);
    const upright = orcOptions.find(opt => opt.name === 'Upright')!;
    const hunchedOrc = await gameData.assembleCharacter({ raceId: 2, bodyType: 0, choices: [upright.choices[0]!.id] });
    const uprightOrc = await gameData.assembleCharacter({ raceId: 2, bodyType: 0, choices: [upright.choices[1]!.id] });
    expect(maxZ(uprightOrc)).toBeGreaterThan(maxZ(hunchedOrc) + 0.15);

    // Skinned customization model (Mechagnome Body 1 Arm Upgrade)
    const mechaOptions = await gameData.listCustomizations(37, 0);
    const arms = mechaOptions.find(opt => opt.name === 'Arm Upgrade')!;
    const mechaA = await gameData.assembleCharacter({ raceId: 37, bodyType: 0, choices: [arms.choices[0]!.id] });
    const mechaB = await gameData.assembleCharacter({ raceId: 37, bodyType: 0, choices: [arms.choices[1]!.id] });
    expect(sameGeometry(mechaA, mechaB)).toBe(false);

    // Floating glow-only customization (Lightforged Draenei forehead Rune) never becomes geometry.
    const lfOptions = await gameData.listCustomizations(30, 0);
    const rune = lfOptions.find(opt => opt.name === 'Rune')!;
    const lfRune0 = await gameData.assembleCharacter({ raceId: 30, bodyType: 0, choices: [rune.choices[0]!.id] });
    const lfRune1 = await gameData.assembleCharacter({ raceId: 30, bodyType: 0, choices: [rune.choices[1]!.id] });
    expect(sameGeometry(lfRune1, lfRune0)).toBe(true);

    // Watertight standing Figure export
    const files = await exportStlZip({
      character: { raceId: 1, bodyType: 0, choices: [hair.choices[2]!.id, beard.choices[2]!.id] },
      base: { nameOnPlate: PLAIN_RIM, sizeId: null, props: [] },
      printScale: DEFAULT_PRINT_SCALE,
      placement: { xMm: 0, yMm: 0, rotationDeg: 0 },
      clearanceMm: 0.15,
      remesh: DEFAULT_REMESH,
    }, gameData);
    const figure = readBinaryStl(readZip(files).get('Figure.stl')!);
    expect(isWatertight(figure)).toBe(true);
    expect(shellCount(figure)).toBe(1);
    // Standing Human male is ~54 mm above the 4 mm Base at default Print Scale.
    const box = bounds(figure);
    expect(box.max[2] - 4).toBeGreaterThan(48);
    expect(box.max[2] - 4).toBeLessThan(62);
  });

  it.each([
    ['crate', 0.25],
    ['battlegladebanner1', 0.13],
    ['karazahnbarrel02', 0.14],
  ] as const)('fuses %s into a single watertight Base', { timeout: 30_000 }, async (name, scale) => {
    const { results } = await gameData.searchProps(name);
    const prop = { id: results[0]!.id, xMm: 10, yMm: 0, rotationDeg: 0, scale };
    const files = await exportStlZip({
      character: { raceId: 1, bodyType: 0, choices: [] },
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

import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Ray, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { DEFAULT_POSE, PLAIN_RIM } from '../core/design';
import { exportStlZip } from '../core/exportStlZip';
import { poseGameModel } from '../core/pose';
import { DEFAULT_PRINT_SCALE } from '../core/printScale';
import { DEFAULT_REMESH } from '../core/remeshSettings';
import { bounds, isWatertight, readBinaryStl, readZip, shellCount, type StlMesh, volume } from '../testSupport/printFiles';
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

    // Conditional model swap: Upright Orc (Orc Body 1) stands taller once posed in Stand frame 0.
    const orcOptions = await gameData.listCustomizations(2, 0);
    const upright = orcOptions.find(opt => opt.name === 'Upright')!;
    const hunchedOrc = await poseGameModel(
      await gameData.assembleCharacter({ raceId: 2, bodyType: 0, choices: [upright.choices[0]!.id] }),
      DEFAULT_POSE,
    );
    const uprightOrc = await poseGameModel(
      await gameData.assembleCharacter({ raceId: 2, bodyType: 0, choices: [upright.choices[1]!.id] }),
      DEFAULT_POSE,
    );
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
      pose: DEFAULT_POSE,
      base: { nameOnPlate: PLAIN_RIM, sizeId: null, props: [] },
      printScale: DEFAULT_PRINT_SCALE,
      placement: { xMm: 0, yMm: 0, rotationDeg: 0, liftMm: 0 },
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

  it('keeps alpha cut-out shapes on real Characters with hair cards and multi-layer overlays', { timeout: 120_000 }, async () => {
    const exportFromGameModel = async (assembled: Awaited<ReturnType<typeof gameData.assembleCharacter>>, disableAlpha: boolean) => {
      const gameModel = disableAlpha
        ? {
            ...assembled,
            meshes: assembled.meshes.map((mesh) => ({
              ...mesh,
              ...(mesh.materialGroups
                ? { materialGroups: mesh.materialGroups.map((group) => ({ ...group, alphaTest: false })) }
                : {}),
            })),
          }
        : assembled;
      const files = await exportStlZip({
        character: { raceId: 1, bodyType: 0, choices: [] },
        pose: DEFAULT_POSE,
        base: { nameOnPlate: PLAIN_RIM, sizeId: null, props: [] },
        printScale: DEFAULT_PRINT_SCALE,
        placement: { xMm: 0, yMm: 0, rotationDeg: 0, liftMm: 0 },
        clearanceMm: 0.15,
        remesh: DEFAULT_REMESH,
      }, { ...gameData, assembleCharacter: async () => gameModel });
      return readBinaryStl(readZip(files).get('Figure.stl')!);
    };

    const isInside = (mesh: StlMesh, origin: Vector3) => {
      const ray = new Ray(origin, new Vector3(0.7319, 0.5173, 0.4437).normalize());
      const hit = new Vector3();
      const a = new Vector3(), b = new Vector3(), c = new Vector3();
      let hits = 0;
      for (let t = 0; t < mesh.triangles.length; t += 3) {
        a.fromArray(mesh.vertices, 3 * mesh.triangles[t]!);
        b.fromArray(mesh.vertices, 3 * mesh.triangles[t + 1]!);
        c.fromArray(mesh.vertices, 3 * mesh.triangles[t + 2]!);
        if (ray.intersectTriangle(a, b, c, false, hit)) hits++;
      }
      return (hits & 1) === 1;
    };

    const verifyCardCutouts = async (
      assembled: Awaited<ReturnType<typeof gameData.assembleCharacter>>,
      cutout: StlMesh,
      slab: StlMesh,
      targetTextureType: number,
    ) => {
      const posed = await poseGameModel(assembled, DEFAULT_POSE);
      let rawMinZ = Infinity;
      for (const mesh of posed.meshes) {
        for (let i = 2; i < mesh.positions.length; i += 3) rawMinZ = Math.min(rawMinZ, mesh.positions[i]!);
      }
      // Standing Figure rests at z = 4 mm after thickening its lowest point by 1.5 voxels (0.15 mm).
      const zShift = 4 - (rawMinZ * DEFAULT_PRINT_SCALE - 0.15);
      const transparentSamples: Vector3[] = [];
      const opaqueSamples: Vector3[] = [];
      const mesh = posed.meshes[0]!;
      for (const group of mesh.materialGroups ?? []) {
        if (!group.alphaTest) continue;
        const tex = assembled.textures?.[group.textureIndex];
        if (!tex || tex.textureType !== targetTextureType || !mesh.uvs) continue;
        for (let i = group.start; i < group.start + group.count; i += 3) {
          const i0 = mesh.indices[i]!, i1 = mesh.indices[i + 1]!, i2 = mesh.indices[i + 2]!;
          for (const [w0, w1, w2] of [[0.7, 0.15, 0.15], [0.15, 0.7, 0.15], [0.15, 0.15, 0.7]] as const) {
            let u = w0 * mesh.uvs[i0 * 2]! + w1 * mesh.uvs[i1 * 2]! + w2 * mesh.uvs[i2 * 2]!;
            let v = w0 * mesh.uvs[i0 * 2 + 1]! + w1 * mesh.uvs[i1 * 2 + 1]! + w2 * mesh.uvs[i2 * 2 + 1]!;
            u = tex.wrapS ? ((u % 1) + 1) % 1 : Math.max(0, Math.min(1, u));
            v = tex.wrapT ? ((v % 1) + 1) % 1 : Math.max(0, Math.min(1, v));
            const px = Math.min(tex.width - 1, Math.floor(u * tex.width));
            const py = Math.min(tex.height - 1, Math.floor(v * tex.height));
            const alpha = tex.rgba[(py * tex.width + px) * 4 + 3]!;
            const point = new Vector3(
              (w0 * mesh.positions[i0 * 3]! + w1 * mesh.positions[i1 * 3]! + w2 * mesh.positions[i2 * 3]!) * DEFAULT_PRINT_SCALE,
              (w0 * mesh.positions[i0 * 3 + 1]! + w1 * mesh.positions[i1 * 3 + 1]! + w2 * mesh.positions[i2 * 3 + 1]!) * DEFAULT_PRINT_SCALE,
              (w0 * mesh.positions[i0 * 3 + 2]! + w1 * mesh.positions[i1 * 3 + 2]! + w2 * mesh.positions[i2 * 3 + 2]!) * DEFAULT_PRINT_SCALE + zShift,
            );
            if (alpha < 128 && transparentSamples.length < 40) transparentSamples.push(point);
            else if (alpha >= 128 && opaqueSamples.length < 40) opaqueSamples.push(point);
          }
        }
      }
      expect(transparentSamples.length).toBeGreaterThan(0);
      expect(opaqueSamples.length).toBeGreaterThan(0);
      const clearedGaps = transparentSamples.filter((pt) => isInside(slab, pt) && !isInside(cutout, pt)).length;
      const keptStrands = opaqueSamples.filter((pt) => isInside(cutout, pt)).length;
      expect(clearedGaps).toBeGreaterThan(0);
      expect(keptStrands / opaqueSamples.length).toBeGreaterThan(0.8);
    };

    // Dwarf Body 1 hair and beard cards use ALPHA_KEY (textureType 6) with frayed tips.
    const dwarfOpts = await gameData.listCustomizations(3, 0);
    const soldierHair = dwarfOpts.find(opt => opt.name === 'Hair Style')!.choices.find(c => c.name === 'Soldier')!;
    const dwarfBeard = dwarfOpts.find(opt => opt.name === 'Beard')!.choices[2]!;
    const dwarf = await gameData.assembleCharacter({
      raceId: 3, bodyType: 0, choices: [soldierHair.id, dwarfBeard.id],
    });
    const dwarfCutout = await exportFromGameModel(dwarf, false);
    const dwarfSlab = await exportFromGameModel(dwarf, true);
    expect(isWatertight(dwarfCutout)).toBe(true);
    expect(shellCount(dwarfCutout)).toBe(1);
    expect(volume(dwarfCutout)).toBeLessThan(volume(dwarfSlab) - 3);
    await verifyCardCutouts(dwarf, dwarfCutout, dwarfSlab, 6);

    // Night Elf Body 2 woven hair vines use ALPHA_KEY (textureType 10) with cutout leaf cards.
    const nelfOpts = await gameData.listCustomizations(4, 1);
    const wovenVines = nelfOpts.find(opt => opt.name === 'Vines')!.choices[1]!;
    const nelf = await gameData.assembleCharacter({
      raceId: 4, bodyType: 1, choices: [wovenVines.id],
    });
    const nelfCutout = await exportFromGameModel(nelf, false);
    const nelfSlab = await exportFromGameModel(nelf, true);
    expect(isWatertight(nelfCutout)).toBe(true);
    expect(shellCount(nelfCutout)).toBe(1);
    expect(volume(nelfCutout)).toBeLessThan(volume(nelfSlab) - 5);
    await verifyCardCutouts(nelf, nelfCutout, nelfSlab, 10);

    // Goblin Body 1 has an ALPHA_KEY submesh whose fine alpha fringe must still stay one watertight solid.
    const goblin = await gameData.assembleCharacter({ raceId: 9, bodyType: 0, choices: [] });
    const goblinFigure = await exportFromGameModel(goblin, false);
    expect(isWatertight(goblinFigure)).toBe(true);
    expect(shellCount(goblinFigure)).toBe(1);

    // Human Body 1 Eyesight overlays onto Eye Color (textureType 19) without erasing the eyeball alpha mask.
    const humanOpts = await gameData.listCustomizations(1, 0);
    const blindRight = humanOpts.find(opt => opt.name === 'Eyesight')!.choices[1]!;
    const humanEyes = await gameData.assembleCharacter({ raceId: 1, bodyType: 0, choices: [blindRight.id] });
    const eyeTex = humanEyes.textures!.find(t => t.textureType === 19)!;
    expect(eyeTex.sourceFileDataIds?.length ?? 0).toBeGreaterThanOrEqual(2);
    let transparentEyePixels = 0;
    for (let i = 3; i < eyeTex.rgba.length; i += 4) {
      if (eyeTex.rgba[i]! < 128) transparentEyePixels++;
    }
    expect(transparentEyePixels / (eyeTex.width * eyeTex.height)).toBeLessThan(0.1);
  });

  it.each([
    ['crate', 0.25],
    ['battlegladebanner1', 0.13],
    ['karazahnbarrel02', 0.14],
  ] as const)('fuses %s into a single watertight Base', { timeout: 30_000 }, async (name, scale) => {
    const { results } = await gameData.searchProps(name);
    const prop = { id: results[0]!.id, xMm: 10, yMm: 0, rotationDeg: 0, scale };
    const design = {
      character: { raceId: 1, bodyType: 0 as const, choices: [] },
      pose: DEFAULT_POSE,
      base: { nameOnPlate: PLAIN_RIM, sizeId: 'round-32' as const, props: [prop] },
      printScale: DEFAULT_PRINT_SCALE,
      placement: { xMm: 0, yMm: 0, rotationDeg: 0, liftMm: 0 },
      clearanceMm: 0.15,
      remesh: DEFAULT_REMESH,
    };
    const files = await exportStlZip(design, gameData);
    const base = readBinaryStl(readZip(files).get('Base.stl')!);
    expect(bounds(base).max[2]).toBeGreaterThan(4);
    expect(isWatertight(base)).toBe(true);
    expect(shellCount(base)).toBe(1);

    if (name === 'battlegladebanner1') {
      const loaded = await gameData.loadProp(prop.id);
      const hasAlphaGroup = loaded.meshes.some((mesh) => mesh.materialGroups?.some((group) => group.alphaTest));
      expect(hasAlphaGroup).toBe(true);
      const uncut = {
        ...loaded,
        meshes: loaded.meshes.map((mesh) => ({
          ...mesh,
          ...(mesh.materialGroups
            ? { materialGroups: mesh.materialGroups.map((group) => ({ ...group, alphaTest: false })) }
            : {}),
        })),
      };
      const slabFiles = await exportStlZip(design, { ...gameData, loadProp: async () => uncut });
      const slabBase = readBinaryStl(readZip(slabFiles).get('Base.stl')!);
      expect(volume(base)).toBeLessThan(volume(slabBase) - 0.5);
    }
  });

  it('lists named animations including external .anim files and samples frames from several real animations', { timeout: 120_000 }, async () => {
    const maxDisplacement = (
      a: Awaited<ReturnType<typeof poseGameModel>>,
      b: Awaited<ReturnType<typeof poseGameModel>>,
    ) => {
      let best = 0;
      for (let m = 0; m < a.meshes.length; m++) {
        const pa = a.meshes[m]!.positions;
        const pb = b.meshes[m]!.positions;
        for (let i = 0; i < pa.length; i += 3) {
          const d = Math.hypot(pa[i]! - pb[i]!, pa[i + 1]! - pb[i + 1]!, pa[i + 2]! - pb[i + 2]!);
          if (d > best) best = d;
        }
      }
      return best;
    };

    const human = await gameData.assembleCharacter({ raceId: 1, bodyType: 0, choices: [] });
    const byName = new Map(human.animations.map((anim) => [anim.name, anim]));
    expect(byName.get('Stand')).toBeDefined();
    expect(byName.get('Walk')).toBeDefined();
    expect(byName.get('Attack1H')).toBeDefined();
    expect(byName.get('EmoteWave')?.external).toBe(true);
    expect(byName.get('EmoteBow')?.external).toBe(true);
    expect(byName.get('EmoteDance')?.external).toBe(true);

    const stand0 = await poseGameModel(human, DEFAULT_POSE);
    for (const animName of ['Walk', 'Attack1H', 'EmoteWave', 'EmoteBow', 'EmoteDance'] as const) {
      const clip = byName.get(animName)!;
      expect(clip.durationMs, animName).toBeGreaterThan(0);
      const start = await poseGameModel(human, { animationId: clip.id, frameTimeMs: 0 });
      const mid = await poseGameModel(human, { animationId: clip.id, frameTimeMs: Math.round(clip.durationMs / 2) });
      const late = await poseGameModel(human, { animationId: clip.id, frameTimeMs: Math.round(clip.durationMs * 0.75) });
      for (const sample of [start, mid, late]) {
        for (const mesh of sample.meshes) {
          expect(mesh.positions.every(Number.isFinite), `${animName} finite`).toBe(true);
        }
      }
      // Mid-frame moves vertices relative to Stand frame 0 and relative to frame 0 of the same clip.
      expect(maxDisplacement(stand0, mid), `${animName} vs Stand`).toBeGreaterThan(0.1);
      expect(Math.max(maxDisplacement(start, mid), maxDisplacement(start, late)), `${animName} motion`).toBeGreaterThan(0.05);
    }

    // Export a real Character frozen in an external animation (EmoteWave mid-frame) as a watertight Figure.
    const wave = byName.get('EmoteWave')!;
    const wavePose = { animationId: wave.id, frameTimeMs: Math.round(wave.durationMs / 2) };
    const wavePosed = await poseGameModel(human, wavePose);
    const waveFiles = await exportStlZip({
      character: { raceId: 1, bodyType: 0, choices: [] },
      pose: wavePose,
      base: { nameOnPlate: PLAIN_RIM, sizeId: null, props: [] },
      printScale: DEFAULT_PRINT_SCALE,
      placement: { xMm: 0, yMm: 0, rotationDeg: 0, liftMm: 0 },
      clearanceMm: 0.15,
      remesh: DEFAULT_REMESH,
    }, gameData);
    const waveFigure = readBinaryStl(readZip(waveFiles).get('Figure.stl')!);
    expect(isWatertight(waveFigure)).toBe(true);
    expect(shellCount(waveFigure)).toBe(1);
    const posedBounds = bounds({ vertices: Array.from(wavePosed.meshes[0]!.positions), triangles: [] });
    const exportedHeight = bounds(waveFigure).max[2] - 4;
    const expectedHeight = (posedBounds.max[2] - posedBounds.min[2]) * DEFAULT_PRINT_SCALE;
    expect(exportedHeight).toBeCloseTo(expectedHeight, 0);

    // Child + parent .skel character (Upright Orc) also samples external animations cleanly.
    const orcOptions = await gameData.listCustomizations(2, 0);
    const upright = orcOptions.find((opt) => opt.name === 'Upright')!;
    const uprightOrc = await gameData.assembleCharacter({ raceId: 2, bodyType: 0, choices: [upright.choices[1]!.id] });
    const orcWave = uprightOrc.animations.find((anim) => anim.name === 'EmoteWave')!;
    expect(orcWave.external).toBe(true);
    const orcStand = await poseGameModel(uprightOrc, DEFAULT_POSE);
    const orcWaveMid = await poseGameModel(uprightOrc, { animationId: orcWave.id, frameTimeMs: Math.round(orcWave.durationMs / 2) });
    expect(orcWaveMid.meshes.every((m) => m.positions.every(Number.isFinite))).toBe(true);
    expect(maxDisplacement(orcStand, orcWaveMid)).toBeGreaterThan(0.1);
  });
});

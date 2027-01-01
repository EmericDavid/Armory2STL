import { stat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { Box3, Vector3 } from 'three';
import { createDbDefsStore } from './dbDefs';
import { createFakeGameDataProvider } from './fakeProvider';
import { propNames } from './listfile';
import type { GameDataProvider, GameModel, PropMatch } from './provider';
import { openCASC, retailBuild } from './wowExport/casc.js';
import { loadCharacterTables } from './wowExport/character.js';
import { loadStaticModel } from './wowExport/m2.js';

/** Accept the shared installation directory or its retail subdirectory. */
export async function findRetailInstall(folder?: string): Promise<string | undefined> {
  const candidates = folder ? [folder] : [
    join(process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'World of Warcraft'),
    join(process.env.ProgramFiles ?? 'C:\\Program Files', 'World of Warcraft'),
  ];
  for (const candidate of candidates) {
    const root = basename(candidate).toLowerCase() === '_retail_' ? dirname(candidate) : candidate;
    try {
      if (!(await stat(join(root, 'Data', 'data'))).isDirectory()) continue;
      await retailBuild(root);
      return root;
    } catch {
      // Not an accessible retail install. Try the next default location.
    }
  }
}

const PAGE_SIZE = 6;
const MAX_PROP_YARDS = 6;

/** Lazy so a plain Design still works without an install, listfile or table definitions. */
export function createLocalGameDataProvider(folder: string | undefined, cacheDir: string): GameDataProvider {
  const fake = createFakeGameDataProvider();
  const dbDefs = createDbDefsStore(cacheDir);

  let cascPromise: ReturnType<typeof openCASC> | undefined;
  let propNamesPromise: ReturnType<typeof propNames> | undefined;
  let charactersPromise: ReturnType<typeof loadCharacterTables> | undefined;

  function casc() {
    if (!folder) throw new Error('Choose a retail World of Warcraft folder to use game Characters and Props.');
    cascPromise ??= openCASC(folder, cacheDir).catch((error: unknown) => {
      cascPromise = undefined;
      throw error;
    });
    return cascPromise;
  }

  function names() {
    if (!folder) throw new Error('Choose a retail World of Warcraft folder to use Props.');
    propNamesPromise ??= propNames(cacheDir).catch((error: unknown) => {
      propNamesPromise = undefined;
      throw error;
    });
    return propNamesPromise;
  }

  function characters() {
    charactersPromise ??= casc().then((getFile) => loadCharacterTables(getFile, dbDefs)).catch((error: unknown) => {
      charactersPromise = undefined;
      throw error;
    });
    return charactersPromise;
  }

  async function loadProp(id: number): Promise<GameModel> {
    const [getFile, propMap] = await Promise.all([casc(), names()]);
    if (!propMap.has(id)) throw new Error(`Prop ID ${id} is missing from the Prop list.`);
    try {
      const gameModel = await loadStaticModel(getFile, id);
      const bounds = new Box3().setFromArray(gameModel.meshes[0]!.positions);
      const size = bounds.getSize(new Vector3());
      const extent = Math.max(size.x, size.y, size.z);
      if (!(extent > 0 && extent <= MAX_PROP_YARDS)) throw new Error('Outside the size range for Props.');
      return gameModel;
    } catch (cause) {
      throw new Error('Prop ID ' + id + ' is unavailable in this retail install.', { cause });
    }
  }

  return {
    async listRaces() {
      if (!folder) return fake.listRaces();
      return (await characters()).listRaces();
    },
    async listCustomizations(raceId, bodyType) {
      if (!folder) return fake.listCustomizations(raceId, bodyType);
      return (await characters()).listCustomizations(raceId, bodyType);
    },
    async assembleCharacter(character) {
      if (!folder) return fake.assembleCharacter(character);
      return (await characters()).assembleCharacter(character);
    },
    loadProp,
    async searchProps(query, start = 0) {
      const propMap = await names();
      const term = query.toLowerCase().trim();
      const results: PropMatch[] = [];
      let index = 0;
      for (const [id, fileName] of propMap) {
        const current = index++;
        if (current < start || !fileName.includes(term)) continue;
        try {
          const gameModel = await loadProp(id);
          if (results.length === PAGE_SIZE) return { results, next: current };
          const { positions, indices } = gameModel.meshes[0]!;
          results.push({ id, fileName, preview: { positions, indices } });
        } catch {
          // A listfile covers many builds. Only offer locally readable, small Props.
        }
      }
      return { results, next: null };
    },
  };
}

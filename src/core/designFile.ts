import type { GameDataProvider } from '../gameData/provider';
import type { PrintPieces } from '../geometry/solid';
import { buildPieces } from './buildPieces';
import type { Design } from './design';

/**
 * Version 1 stores `version` and `character` at the root of a UTF-8 JSON file.
 * When adding persisted Design choices, increment the version, explicitly list
 * the new fields in the serializer, and validate them in the reader. To keep
 * an older version readable, decode its original shape and supply documented
 * defaults for new choices before building its pieces. Otherwise, report the
 * unsupported version. Add a fixture for each older version the reader keeps.
 * Game data and generated pieces stay out of the file.
 */
const VERSION = 1;

export function serializeDesign({ character: { raceId, bodyType } }: Design): string {
  return `${JSON.stringify({ version: VERSION, character: { raceId, bodyType } }, null, 2)}\n`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readDesign(json: string): Design {
  let document: unknown;
  try {
    document = JSON.parse(json);
  } catch (error) {
    throw new Error('The Design file is not valid JSON.', { cause: error });
  }

  if (!isRecord(document) || typeof document.version !== 'number' || !Number.isSafeInteger(document.version)) {
    throw new Error('The Design file needs an integer format version.');
  }
  if (document.version !== VERSION) {
    throw new Error(`Unsupported Design format version ${document.version}. This app supports version ${VERSION}.`);
  }

  const { character } = document;
  if (!isRecord(character)) throw new Error('The Design file needs a Character.');
  const { raceId, bodyType } = character;
  if (typeof raceId !== 'number' || !Number.isSafeInteger(raceId) || raceId < 1) {
    throw new Error('The Character race ID must be a positive integer.');
  }
  if (bodyType !== 0 && bodyType !== 1) {
    throw new Error('The Character body type must be 0 or 1.');
  }
  return { character: { raceId, bodyType } };
}

/** Loads the choices and builds their preview, surfacing missing game data before the Design is opened. */
export async function loadDesign(json: string, gameData: GameDataProvider): Promise<{
  design: Design;
  pieces: PrintPieces;
}> {
  const design = readDesign(json);
  const pieces = await buildPieces(design, gameData);
  return { design, pieces };
}

import { DEFAULT_BASE_SIZE_ID, findBaseSize, type BaseSizeId } from './baseSize';
import type { GameDataProvider } from '../gameData/provider';
import type { PrintPieces } from '../geometry/solid';
import { buildPieces } from './buildPieces';
import type { Design, Prop } from './design';
import { DEFAULT_PRINT_SCALE } from './printScale';

/**
 * Version 4 adds base.sizeId (a standard Base preset ID, or null for the
 * automatic suggestion). Version 3 adds printScale. Version 2 added base.props.
 * Version 1 had only version and character, so older files open with the
 * defaults for later choices (the legacy fixed 32 mm round Base).
 * When adding persisted Design choices, increment the version, explicitly list
 * the new fields in the serializer, and validate them in the reader. To keep
 * an older version readable, decode its original shape and supply documented
 * defaults for new choices before building its pieces. Otherwise, report the
 * unsupported version. Add a fixture for each older version the reader keeps.
 * Game data and generated pieces stay out of the file.
 */
const VERSION = 4;

export function serializeDesign({ character: { raceId, bodyType }, base, printScale }: Design): string {
  const choices = {
    version: VERSION,
    character: { raceId, bodyType },
    base: readBase(base),
    printScale: readPrintScale(printScale),
  };
  return `${JSON.stringify(choices, null, 2)}\n`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export function readPrintScale(value: unknown): number {
  if (!finite(value) || value <= 0) {
    throw new Error('The Print Scale must be a positive number.');
  }
  return value;
}

export function readBaseSizeId(value: unknown): BaseSizeId | null {
  if (value === null) return null;
  if (typeof value === 'string') {
    const size = findBaseSize(value);
    if (size) return size.id;
  }
  throw new Error('The Base size must be a standard round or oval size, or null for automatic.');
}

export function readBaseProps(value: unknown): Prop[] {
  if (!Array.isArray(value)) throw new Error('The Base needs a list of Props.');
  return value.map((entry, index): Prop => {
    if (!isRecord(entry)) throw new Error(`Invalid Prop at position ${index + 1}.`);
    const { id, xMm, yMm, rotationDeg, scale } = entry;
    if (!finite(id) || !Number.isSafeInteger(id) || id < 1) throw new Error('A Prop ID must be a positive integer.');
    if (!finite(xMm) || !finite(yMm) || !finite(rotationDeg) || !finite(scale) || scale <= 0) {
      throw new Error(`Prop ID ${id} needs a position, rotation and positive scale.`);
    }
    return { id, xMm, yMm, rotationDeg, scale };
  });
}

export function readBase(value: unknown): Design['base'] {
  if (!isRecord(value)) throw new Error('The Base needs a size and a list of Props.');
  return {
    sizeId: readBaseSizeId(value.sizeId),
    props: readBaseProps(value.props),
  };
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
  if (document.version < 1 || document.version > VERSION) {
    throw new Error(`Unsupported Design format version ${document.version}. This app supports versions 1 to ${VERSION}.`);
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
  let base: Design['base'];
  if (document.version === 1) {
    base = { sizeId: DEFAULT_BASE_SIZE_ID, props: [] };
  } else if (document.version < 4) {
    if (!isRecord(document.base)) throw new Error('The Base needs a list of Props.');
    base = { sizeId: DEFAULT_BASE_SIZE_ID, props: readBaseProps(document.base.props) };
  } else {
    base = readBase(document.base);
  }
  const printScale = document.version < 3 ? DEFAULT_PRINT_SCALE : readPrintScale(document.printScale);
  return { character: { raceId, bodyType }, base, printScale };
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

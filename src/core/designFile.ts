import { DEFAULT_BASE_SIZE_ID, findBaseSize, type BaseSizeId } from './baseSize';
import type { GameDataProvider } from '../gameData/provider';
import { buildPieces, type BuiltPieces } from './buildPieces';
import {
  CENTRED, DEFAULT_CLEARANCE_MM, DEFAULT_POSE, MAX_CLEARANCE_MM, PLAIN_RIM,
  type Character, type Design, type FigurePlacement, type NameOnPlate, type Placement, type Pose, type Prop,
} from './design';
import { DEFAULT_PRINT_SCALE } from './printScale';
import { DEFAULT_REMESH, readDetailMm, type RemeshSettings } from './remeshSettings';

/**
 * Version 10 adds Pose (animation ID and frame time). Older files open in frame 0 of Stand.
 * Version 9 adds Figure lift. Older files open with the Figure touching the Base.
 * Version 8 adds Character customization choice IDs. Older files open with default choices.
 * Version 7 adds the Name on the plate. Older files open with a plain rim.
 * Version 6 adds voxel detail and smoothing. Older files use 0.1 mm with smoothing off.
 * Version 5 adds Figure placement and clearance. Earlier versions open
 * centred, unrotated and with 0.15 mm clearance per side.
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
const VERSION = 10;

export function serializeDesign({ character, pose, base, printScale, placement, clearanceMm, remesh }: Design): string {
  const choices = {
    version: VERSION,
    character: readCharacter(character, VERSION),
    pose: readPose(pose),
    base: readBase(base, VERSION),
    printScale: readPrintScale(printScale),
    placement: readPlacement(placement),
    clearanceMm: readClearance(clearanceMm),
    remesh: readRemeshSettings(remesh),
  };
  return `${JSON.stringify(choices, null, 2)}\n`;
}

export function readPose(value: unknown): Pose {
  if (!isRecord(value)) throw new Error('The Design needs a Pose with an animation ID and frame time.');
  const { animationId, frameTimeMs } = value;
  if (typeof animationId !== 'number' || !Number.isSafeInteger(animationId) || animationId < 0) {
    throw new Error('The Pose animation ID must be a non-negative integer.');
  }
  if (!finite(frameTimeMs) || frameTimeMs < 0) {
    throw new Error('The Pose frame time must be zero or a positive number of milliseconds.');
  }
  return { animationId, frameTimeMs };
}

export function readCharacter(value: unknown, version = VERSION): Character {
  if (!isRecord(value)) throw new Error('The Design file needs a Character.');
  const { raceId, bodyType } = value;
  if (typeof raceId !== 'number' || !Number.isSafeInteger(raceId) || raceId < 1) {
    throw new Error('The Character race ID must be a positive integer.');
  }
  if (bodyType !== 0 && bodyType !== 1) {
    throw new Error('The Character body type must be 0 or 1.');
  }
  if (version < 8) return { raceId, bodyType, choices: [] };
  if (!Array.isArray(value.choices)) {
    throw new Error('The Character needs a list of customization choice IDs.');
  }
  const seen = new Set<number>();
  const choices: number[] = [];
  for (const choiceId of value.choices) {
    if (typeof choiceId !== 'number' || !Number.isSafeInteger(choiceId) || choiceId < 1) {
      throw new Error('Each Character customization choice ID must be a positive integer.');
    }
    if (seen.has(choiceId)) {
      throw new Error(`Duplicate Character customization choice ID ${choiceId}.`);
    }
    seen.add(choiceId);
    choices.push(choiceId);
  }
  return { raceId, bodyType, choices };
}

export function readRemeshSettings(value: unknown): RemeshSettings {
  if (!isRecord(value) || typeof value.smoothing !== 'boolean') {
    throw new Error('The Design needs detail and a smoothing choice.');
  }
  return { voxelMm: readDetailMm(value.voxelMm), smoothing: value.smoothing };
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

function placementOf(value: unknown, message: string): Placement {
  if (!isRecord(value) || !finite(value.xMm) || !finite(value.yMm) || !finite(value.rotationDeg)) {
    throw new Error(message);
  }
  return { xMm: value.xMm, yMm: value.yMm, rotationDeg: value.rotationDeg };
}

export function readPlacement(value: unknown, version = VERSION): FigurePlacement {
  const placement = placementOf(value, 'The Figure needs an X and Y position and a rotation.');
  const liftMm = version < 9 ? CENTRED.liftMm : (isRecord(value) ? value.liftMm : undefined);
  if (!finite(liftMm) || liftMm < 0) throw new Error('Figure lift must be zero or a positive number of millimetres.');
  return { ...placement, liftMm };
}

export function readClearance(value: unknown): number {
  if (!finite(value) || value < 0 || value > MAX_CLEARANCE_MM) {
    throw new Error(`Plug clearance must be between 0 and ${MAX_CLEARANCE_MM} mm per side.`);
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
    const { id, scale } = entry;
    if (!finite(id) || !Number.isSafeInteger(id) || id < 1) throw new Error('A Prop ID must be a positive integer.');
    const message = `Prop ID ${id} needs a position, rotation and positive scale.`;
    if (!finite(scale) || scale <= 0) throw new Error(message);
    return { id, ...placementOf(entry, message), scale };
  });
}

export function readNameOnPlate(value: unknown): NameOnPlate {
  if (!isRecord(value) || typeof value.text !== 'string' || (value.style !== 'cut-in' && value.style !== 'raised')) {
    throw new Error('The Name on the plate needs text and a cut-in or raised style.');
  }
  return { text: value.text, style: value.style };
}

function readBase(value: unknown, version: number): Design['base'] {
  if (version === 1) return { sizeId: DEFAULT_BASE_SIZE_ID, props: [], nameOnPlate: { ...PLAIN_RIM } };
  if (!isRecord(value)) throw new Error('The Base needs a size and a list of Props.');
  return {
    sizeId: version < 4 ? DEFAULT_BASE_SIZE_ID : readBaseSizeId(value.sizeId),
    props: readBaseProps(value.props),
    nameOnPlate: version < 7 ? { ...PLAIN_RIM } : readNameOnPlate(value.nameOnPlate),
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

  const character = readCharacter(document.character, document.version);
  const pose = document.version < 10 ? { ...DEFAULT_POSE } : readPose(document.pose);
  const base = readBase(document.base, document.version);
  const printScale = document.version < 3 ? DEFAULT_PRINT_SCALE : readPrintScale(document.printScale);
  const placement = document.version < 5 ? { ...CENTRED } : readPlacement(document.placement, document.version);
  const clearanceMm = document.version < 5 ? DEFAULT_CLEARANCE_MM : readClearance(document.clearanceMm);
  const remesh = document.version < 6 ? { ...DEFAULT_REMESH } : readRemeshSettings(document.remesh);
  return { character, pose, base, printScale, placement, clearanceMm, remesh };
}

/** Loads the choices and builds their preview, surfacing missing game data before the Design is opened. */
export async function loadDesign(json: string, gameData: GameDataProvider): Promise<{
  design: Design;
  pieces: BuiltPieces;
}> {
  const design = readDesign(json);
  const pieces = await buildPieces(design, gameData);
  return { design, pieces };
}

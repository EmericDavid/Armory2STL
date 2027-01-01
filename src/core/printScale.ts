/** In-game height of a human male, in yards: the reference for the Print Scale. */
export const HUMAN_MALE_HEIGHT_YARDS = 2.02;

/** Millimetres in one game yard (international yard). */
const MM_PER_YARD = 914.4;

/** Millimetres per game yard for a target human male height in millimetres. */
export function printScaleForHumanMaleHeight(heightMm: number): number {
  return heightMm / HUMAN_MALE_HEIGHT_YARDS;
}

/** Printed height in millimetres of a human male at the given Print Scale. */
export function humanMaleHeightMm(printScale: number): number {
  return printScale * HUMAN_MALE_HEIGHT_YARDS;
}

/** Approximate architectural scale label (for example `~1:34`) for a Print Scale. */
export function formatScaleRatio(printScale: number): string {
  return `~1:${Math.round(MM_PER_YARD / printScale)}`;
}

/**
 * The Print Scale, in millimetres per game yard: one ratio for every Figure,
 * so races keep their in-game proportions.
 *
 * The default prints a human male about 54 mm tall, roughly 1:34.
 */
export const DEFAULT_PRINT_SCALE = printScaleForHumanMaleHeight(54);

export interface PrintScalePreset {
  id: '32mm' | '54mm' | '75mm';
  label: string;
  ratioLabel: string;
  printScale: number;
  pros: string;
  cons: string;
}

const scale32 = printScaleForHumanMaleHeight(32);
const scale75 = printScaleForHumanMaleHeight(75);

/** Standard Print Scale presets, each anchored to the height of a human male. */
export const PRINT_SCALE_PRESETS: readonly PrintScalePreset[] = [
  {
    id: '32mm',
    label: '32 mm',
    ratioLabel: formatScaleRatio(scale32),
    printScale: scale32,
    pros: 'Fast print, low resin use, fits tabletop grids.',
    cons: 'Thin parts are fragile and fine details soften.',
  },
  {
    id: '54mm',
    label: '54 mm (default)',
    ratioLabel: formatScaleRatio(DEFAULT_PRINT_SCALE),
    printScale: DEFAULT_PRINT_SCALE,
    pros: 'Good detail with sturdy limbs and balanced resin use.',
    cons: 'Larger than standard 28 to 32 mm tabletop pieces.',
  },
  {
    id: '75mm',
    label: '75 mm',
    ratioLabel: formatScaleRatio(scale75),
    printScale: scale75,
    pros: 'Crisp detail and easier to paint as a display piece.',
    cons: 'Uses more resin, prints slower, needs more plate room.',
  },
];

/** Returns the preset matching the given Print Scale, if any. */
export function matchingPreset(printScale: number): PrintScalePreset | undefined {
  return PRINT_SCALE_PRESETS.find((preset) => Math.abs(preset.printScale - printScale) < 1e-6);
}

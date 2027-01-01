export const DETAIL_OPTIONS_MM = [0.1, 0.075, 0.05] as const;
export type DetailMm = (typeof DETAIL_OPTIONS_MM)[number];

export interface RemeshSettings {
  voxelMm: DetailMm;
  smoothing: boolean;
}

export const DEFAULT_REMESH: Readonly<RemeshSettings> = { voxelMm: DETAIL_OPTIONS_MM[0], smoothing: false };

export function readDetailMm(value: unknown): DetailMm {
  const detail = DETAIL_OPTIONS_MM.find((option) => option === value);
  if (detail === undefined) throw new Error('Choose a supported detail setting.');
  return detail;
}

export const COARSER_DETAIL = 'Try a coarser Detail setting, such as 0.1 mm, or reduce the Print Scale.';

import type { Solid } from '../geometry/solid';

export type BaseShape = 'round' | 'oval';

export type BaseSizeId =
  | 'round-25'
  | 'round-32'
  | 'round-40'
  | 'round-50'
  | 'round-60'
  | 'oval-60x35'
  | 'oval-75x42'
  | 'oval-90x52'
  | 'oval-105x70'
  | 'oval-120x92';

export interface BaseSize {
  id: BaseSizeId;
  shape: BaseShape;
  /** Full outer width along X in millimetres. */
  widthMm: number;
  /** Full outer depth along Y in millimetres. */
  depthMm: number;
  label: string;
}

/** Shared vertical profile of every standard Base, in millimetres. */
export const BASE_PROFILE = { height: 4, bevel: 1 } as const;
export const BASE_SEGMENTS = 96;

/** Sample the rim once per vertex for the mesh and footprint containment checks. */
export function baseRim(size: BaseSize) {
  const rx = size.widthMm / 2;
  const ry = size.depthMm / 2;
  return Array.from({ length: BASE_SEGMENTS }, (_, i) => {
    const theta = (2 * Math.PI * i) / BASE_SEGMENTS;
    const cos = Math.cos(theta);
    const sin = Math.sin(theta);
    const ox = rx * cos;
    const oy = ry * sin;
    // Inward offset along the ellipse normal keeps the bevel 45 degrees all around.
    const nx = ry * cos;
    const ny = rx * sin;
    const nLen = Math.hypot(nx, ny);
    const tx = Math.fround(ox - BASE_PROFILE.bevel * (nx / nLen));
    const ty = Math.fround(oy - BASE_PROFILE.bevel * (ny / nLen));
    return { ox, oy, tx, ty };
  });
}

/** The top is convex. Every corner of the outline must be strictly inside every rim edge. */
export function fitsBaseTop(rim: ReturnType<typeof baseRim>, outline: [number, number][]): boolean {
  return rim.every(({ tx, ty }, i) => {
    const next = rim[(i + 1) % rim.length]!;
    return outline.every(([x, y]) => (next.tx - tx) * (y - ty) > (next.ty - ty) * (x - tx));
  });
}

/** Fallback Base size for legacy Designs saved before Base size selection existed. */
export const DEFAULT_BASE_SIZE_ID: BaseSizeId = 'round-32';

/**
 * Standard tabletop Base sizes: round 25 to 60 mm and classic wargaming ovals
 * oriented with their long axis along Y to match Figures facing -Y.
 */
export const BASE_SIZES: readonly BaseSize[] = [
  { id: 'round-25', shape: 'round', widthMm: 25, depthMm: 25, label: '25 mm round' },
  { id: 'round-32', shape: 'round', widthMm: 32, depthMm: 32, label: '32 mm round' },
  { id: 'round-40', shape: 'round', widthMm: 40, depthMm: 40, label: '40 mm round' },
  { id: 'round-50', shape: 'round', widthMm: 50, depthMm: 50, label: '50 mm round' },
  { id: 'round-60', shape: 'round', widthMm: 60, depthMm: 60, label: '60 mm round' },
  { id: 'oval-60x35', shape: 'oval', widthMm: 35, depthMm: 60, label: '60 × 35 mm oval' },
  { id: 'oval-75x42', shape: 'oval', widthMm: 42, depthMm: 75, label: '75 × 42 mm oval' },
  { id: 'oval-90x52', shape: 'oval', widthMm: 52, depthMm: 90, label: '90 × 52 mm oval' },
  { id: 'oval-105x70', shape: 'oval', widthMm: 70, depthMm: 105, label: '105 × 70 mm oval' },
  { id: 'oval-120x92', shape: 'oval', widthMm: 92, depthMm: 120, label: '120 × 92 mm oval' },
];

const BASE_SIZES_BY_ID = new Map<string, BaseSize>(BASE_SIZES.map((size) => [size.id, size]));

/** Standard Base sizes ordered from smallest to largest footprint area. */
const BASE_SIZES_BY_AREA: readonly BaseSize[] = [...BASE_SIZES].sort(
  (a, b) => a.widthMm * a.depthMm - b.widthMm * b.depthMm,
);

export function findBaseSize(id: string): BaseSize | undefined {
  return BASE_SIZES_BY_ID.get(id);
}

/**
 * Shortest distance from a first-quadrant point (u, v) to the boundary of the
 * ellipse with semi-axes (rx, ry).
 */
function distanceToEllipse(u: number, v: number, rx: number, ry: number): number {
  let t = Math.atan2(rx * v, ry * u);
  const diff2 = rx * rx - ry * ry;
  for (let step = 0; step < 6; step++) {
    const cos = Math.cos(t);
    const sin = Math.sin(t);
    const f = diff2 * cos * sin - u * rx * sin + v * ry * cos;
    const df = diff2 * (cos * cos - sin * sin) - u * rx * cos - v * ry * sin;
    if (Math.abs(df) < 1e-12) break;
    t = Math.max(0, Math.min(Math.PI / 2, t - f / df));
  }
  return Math.hypot(rx * Math.cos(t) - u, ry * Math.sin(t) - v);
}

/**
 * Returns true when every vertex of the Figure fits inside the flat top of the
 * Base (at least one bevel width inside the outer ellipse) when centred on the origin.
 */
export function fitsBaseSize(figure: Pick<Solid, 'positions'>, size: BaseSize): boolean {
  const rx = size.widthMm / 2;
  const ry = size.depthMm / 2;
  const { bevel } = BASE_PROFILE;
  if (rx <= bevel || ry <= bevel) return false;
  const innerRx = rx - bevel;
  const innerRy = ry - bevel;
  const safeRx = Math.max(0, rx - 2 * bevel);
  const safeRy = Math.max(0, ry - 2 * bevel);
  const { positions } = figure;
  for (let i = 0; i < positions.length; i += 3) {
    const u = Math.abs(positions[i]!);
    const v = Math.abs(positions[i + 1]!);
    if (size.shape === 'round') {
      if (u * u + v * v > innerRx * innerRx) return false;
      continue;
    }
    if ((u * u) / (rx * rx) + (v * v) / (ry * ry) > 1) return false;
    if (safeRx > 0 && safeRy > 0 && (u * u) / (safeRx * safeRx) + (v * v) / (safeRy * safeRy) <= 1) {
      continue;
    }
    if (distanceToEllipse(u, v, rx, ry) < bevel - 1e-9) return false;
  }
  return true;
}

/**
 * Suggests the smallest standard Base (by area) whose flat top fits the
 * Figure's XY footprint. Falls back to the largest standard Base when none fits.
 */
export function suggestBaseSize(figure: Pick<Solid, 'positions'>, footprint: [number, number][] = []): BaseSize {
  for (const size of BASE_SIZES_BY_AREA) {
    if (fitsBaseSize(figure, size) && fitsBaseTop(baseRim(size), footprint)) return size;
  }
  return BASE_SIZES_BY_AREA[BASE_SIZES_BY_AREA.length - 1]!;
}

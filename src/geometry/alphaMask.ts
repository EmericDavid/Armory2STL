import type { Vector3 } from 'three';
import type { GameModelTexture } from '../gameData/provider';

/** Cut-out threshold matching M2 ALPHA_KEY (128/255) and the textured view's alphaTest 0.5. */
export const ALPHA_CUTOUT_THRESHOLD = 128;

const INF = 1e12;
const NO_FEATURE = -1;

const NEIGHBOR_DX = [-1, 1, 0, 0, -1, 1, -1, 1] as const;
const NEIGHBOR_DY = [0, 0, -1, 1, -1, -1, 1, 1] as const;

export interface MaskedAlphaMask {
  kind: 'masked';
  width: number;
  height: number;
  wrapS: boolean;
  wrapT: boolean;
  /** 1 where texel alpha >= ALPHA_CUTOUT_THRESHOLD, 0 where transparent. */
  opaque: Uint8Array;
  /** Bitmask of immediate 3x3 neighbors with the opposite alpha class. */
  edgeMask: Uint8Array;
  /** UV-nearest opposite-class texel coordinates (may lie outside [0, dim) when wrapping). */
  nearX: Int32Array;
  nearY: Int32Array;
  /** Nearest opposite-class texel in the same row, or -1 if none. */
  nearRowX: Int32Array;
  /** Nearest opposite-class texel in the same column, or -1 if none. */
  nearColY: Int32Array;
}

export type AlphaMask =
  | { kind: 'opaque' }
  | { kind: 'transparent' }
  | MaskedAlphaMask;

/**
 * Precomputes nearest-boundary feature tables for an alpha-tested texture so
 * voxel sampling can measure continuous 3D signed distance to the cut-out edge
 * across non-square textures, stretched UVs and 1-texel features.
 */
export function buildAlphaMask(texture: GameModelTexture): AlphaMask {
  const { width, height, rgba, wrapS, wrapT } = texture;
  const pixelCount = width * height;
  if (width <= 0 || height <= 0 || rgba.length < pixelCount * 4) return { kind: 'opaque' };

  const opaque = new Uint8Array(pixelCount);
  const transparent = new Uint8Array(pixelCount);
  let opaqueCount = 0;
  for (let i = 0; i < pixelCount; i++) {
    if (rgba[i * 4 + 3]! >= ALPHA_CUTOUT_THRESHOLD) {
      opaque[i] = 1;
      opaqueCount++;
    } else {
      transparent[i] = 1;
    }
  }
  if (opaqueCount === pixelCount) return { kind: 'opaque' };
  if (opaqueCount === 0) return { kind: 'transparent' };

  const edgeMask = computeEdgeMask(width, height, opaque, wrapS, wrapT);
  const toOpaque = nearestFeatures(width, height, opaque, wrapS, wrapT);
  const toTransparent = nearestFeatures(width, height, transparent, wrapS, wrapT);

  const nearX = new Int32Array(pixelCount);
  const nearY = new Int32Array(pixelCount);
  const nearRowX = new Int32Array(pixelCount);
  const nearColY = new Int32Array(pixelCount);
  for (let i = 0; i < pixelCount; i++) {
    const src = opaque[i] ? toTransparent : toOpaque;
    nearX[i] = src.nearX[i]!;
    nearY[i] = src.nearY[i]!;
    nearRowX[i] = src.nearRowX[i]!;
    nearColY[i] = src.nearColY[i]!;
  }
  return { kind: 'masked', width, height, wrapS, wrapT, opaque, edgeMask, nearX, nearY, nearRowX, nearColY };
}

function computeEdgeMask(
  width: number, height: number, opaque: Uint8Array, wrapS: boolean, wrapT: boolean,
): Uint8Array {
  const edgeMask = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const index = y * width + x;
      const cls = opaque[index]!;
      let bits = 0;
      for (let b = 0; b < 8; b++) {
        let sx = x + NEIGHBOR_DX[b]!;
        let sy = y + NEIGHBOR_DY[b]!;
        if (sx < 0 || sx >= width) {
          if (!wrapS) continue;
          sx = (sx + width) % width;
        }
        if (sy < 0 || sy >= height) {
          if (!wrapT) continue;
          sy = (sy + height) % height;
        }
        if (opaque[sy * width + sx]! !== cls) bits |= 1 << b;
      }
      edgeMask[index] = bits;
    }
  }
  return edgeMask;
}

function wrapCoord(value: number, wrap: boolean): number {
  if (!Number.isFinite(value)) return 0;
  if (!wrap) return Math.max(0, Math.min(1, value));
  const wrapped = ((value % 1) + 1) % 1;
  return wrapped === 1 ? 0 : wrapped;
}

/** Opaque/transparent lookup used when a triangle has degenerate UVs. */
export function isAlphaOpaque(mask: MaskedAlphaMask, rawU: number, rawV: number): boolean {
  const u = wrapCoord(rawU, mask.wrapS);
  const v = wrapCoord(rawV, mask.wrapT);
  const px = Math.min(mask.width - 1, Math.floor(u * mask.width));
  const py = Math.min(mask.height - 1, Math.floor(v * mask.height));
  return mask.opaque[py * mask.width + px] === 1;
}

function candidateDistSq(
  fx: number, fy: number, tx: number, ty: number, invW: number, invH: number, dPdu: Vector3, dPdv: Vector3,
): number {
  const cx = Math.max(tx, Math.min(tx + 1, fx));
  const cy = Math.max(ty, Math.min(ty + 1, fy));
  const du = (cx - fx) * invW;
  const dv = (cy - fy) * invH;
  const dx = du * dPdu.x + dv * dPdv.x;
  const dy = du * dPdu.y + dv * dPdv.y;
  const dz = du * dPdu.z + dv * dPdv.z;
  return dx * dx + dy * dy + dz * dz;
}

/**
 * Signed in-plane distance (in voxel units) from UV to the nearest cut-out boundary:
 * negative or zero inside opaque texels, positive inside transparent texels.
 */
export function alphaSignedDistance(
  mask: MaskedAlphaMask,
  rawU: number,
  rawV: number,
  dPdu: Vector3,
  dPdv: Vector3,
): number {
  const u = wrapCoord(rawU, mask.wrapS);
  const v = wrapCoord(rawV, mask.wrapT);
  const { width, height } = mask;
  const invW = 1 / width;
  const invH = 1 / height;
  const fx = u * width;
  const fy = v * height;
  const px = Math.min(width - 1, Math.floor(fx));
  const py = Math.min(height - 1, Math.floor(fy));
  const index = py * width + px;

  let bestSq = candidateDistSq(fx, fy, mask.nearX[index]!, mask.nearY[index]!, invW, invH, dPdu, dPdv);

  const rowX = mask.nearRowX[index]!;
  if (rowX !== NO_FEATURE) {
    const dSq = candidateDistSq(fx, fy, rowX, py, invW, invH, dPdu, dPdv);
    if (dSq < bestSq) bestSq = dSq;
  }

  const colY = mask.nearColY[index]!;
  if (colY !== NO_FEATURE) {
    const dSq = candidateDistSq(fx, fy, px, colY, invW, invH, dPdu, dPdv);
    if (dSq < bestSq) bestSq = dSq;
  }

  const edgeBits = mask.edgeMask[index]!;
  if (edgeBits !== 0) {
    for (let b = 0; b < 8; b++) {
      if ((edgeBits & (1 << b)) === 0) continue;
      const dSq = candidateDistSq(fx, fy, px + NEIGHBOR_DX[b]!, py + NEIGHBOR_DY[b]!, invW, invH, dPdu, dPdv);
      if (dSq < bestSq) bestSq = dSq;
    }
  }

  const dist = Math.sqrt(bestSq);
  return mask.opaque[index] === 1 ? -dist : dist;
}

interface EdtScratch {
  f: Float64Array;
  d: Float64Array;
  idx: Int32Array;
  v: Int32Array;
  z: Float64Array;
}

function createEdtScratch(size: number): EdtScratch {
  return {
    f: new Float64Array(size),
    d: new Float64Array(size),
    idx: new Int32Array(size),
    v: new Int32Array(size),
    z: new Float64Array(size + 1),
  };
}

/** Felzenszwalb-Huttenlocher 1D squared Euclidean distance transform with nearest source index. */
function edt1d(scratch: EdtScratch, n: number): void {
  const { f, d, idx, v, z } = scratch;
  let k = 0;
  v[0] = 0;
  z[0] = -Infinity;
  z[1] = Infinity;

  for (let q = 1; q < n; q++) {
    const fq = f[q]!;
    if (fq >= INF) continue;
    while (true) {
      const r = v[k]!;
      const reset = f[r]! >= INF;
      const s = reset ? 0 : ((fq + q * q) - (f[r]! + r * r)) / (2 * (q - r));
      if (!reset && s > z[k]!) {
        k++;
        v[k] = q;
        z[k] = s;
        z[k + 1] = Infinity;
        break;
      }
      if (reset || --k < 0) {
        k = 0;
        v[0] = q;
        z[0] = -Infinity;
        z[1] = Infinity;
        break;
      }
    }
  }

  if (f[v[0]!]! >= INF) {
    d.fill(INF, 0, n);
    idx.fill(NO_FEATURE, 0, n);
    return;
  }

  k = 0;
  for (let q = 0; q < n; q++) {
    while (z[k + 1]! < q) k++;
    const r = v[k]!;
    const dq = q - r;
    d[q] = dq * dq + f[r]!;
    idx[q] = r;
  }
}

/** Run 1D EDT along a single line, tiling 3x when the axis wraps. Returns the read offset in scratch. */
function runLineEdt(scratch: EdtScratch, length: number, wrap: boolean, readValue: (i: number) => number): number {
  const { f } = scratch;
  if (wrap) {
    for (let i = 0; i < length; i++) {
      const value = readValue(i);
      f[i] = value;
      f[i + length] = value;
      f[i + length * 2] = value;
    }
    edt1d(scratch, length * 3);
    return length;
  }
  for (let i = 0; i < length; i++) f[i] = readValue(i);
  edt1d(scratch, length);
  return 0;
}

/**
 * Separable 2D UV-space nearest-feature transform plus 1D row and column
 * nearest-feature tables for stretched triangles.
 */
function nearestFeatures(
  width: number,
  height: number,
  isFeature: Uint8Array,
  wrapS: boolean,
  wrapT: boolean,
): { nearX: Int32Array; nearY: Int32Array; nearRowX: Int32Array; nearColY: Int32Array } {
  const pixelCount = width * height;
  const nearX = new Int32Array(pixelCount);
  const nearY = new Int32Array(pixelCount);
  const nearRowX = new Int32Array(pixelCount);
  const nearColY = new Int32Array(pixelCount);
  const rowDistSq = new Float64Array(pixelCount);

  // Convert squared X texel distance into squared Y texel units so the 2D pass minimizes UV distance.
  const yPerX = height / width;
  const yPerXSq = yPerX * yPerX;

  const scratchX = createEdtScratch(wrapS ? width * 3 : width);
  for (let y = 0; y < height; y++) {
    const base = y * width;
    const offset = runLineEdt(scratchX, width, wrapS, (x) => (isFeature[base + x] ? 0 : INF));
    for (let x = 0; x < width; x++) {
      const rawDist = scratchX.d[x + offset]!;
      const rawIdx = scratchX.idx[x + offset]!;
      rowDistSq[base + x] = rawDist >= INF ? INF : rawDist * yPerXSq;
      nearRowX[base + x] = rawIdx === NO_FEATURE ? NO_FEATURE : rawIdx - offset;
    }
  }

  const scratchY = createEdtScratch(wrapT ? height * 3 : height);
  for (let x = 0; x < width; x++) {
    const offset2d = runLineEdt(scratchY, height, wrapT, (y) => rowDistSq[y * width + x]!);
    for (let y = 0; y < height; y++) {
      const rawIdx = scratchY.idx[y + offset2d]!;
      if (rawIdx === NO_FEATURE) {
        nearX[y * width + x] = NO_FEATURE;
        nearY[y * width + x] = NO_FEATURE;
      } else {
        const ny = rawIdx - offset2d;
        const srcY = ((ny % height) + height) % height;
        nearX[y * width + x] = nearRowX[srcY * width + x]!;
        nearY[y * width + x] = ny;
      }
    }

    const offset1d = runLineEdt(scratchY, height, wrapT, (y) => (isFeature[y * width + x] ? 0 : INF));
    for (let y = 0; y < height; y++) {
      const rawIdx = scratchY.idx[y + offset1d]!;
      nearColY[y * width + x] = rawIdx === NO_FEATURE ? NO_FEATURE : rawIdx - offset1d;
    }
  }

  return { nearX, nearY, nearRowX, nearColY };
}

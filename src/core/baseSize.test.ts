import { describe, expect, it } from 'vitest';
import { BASE_SIZES, fitsBaseSize, suggestBaseSize } from './baseSize';

function boxFootprint(halfX: number, halfY: number) {
  return {
    positions: new Float32Array([
      -halfX, -halfY, 0,
      halfX, -halfY, 0,
      halfX, halfY, 0,
      -halfX, halfY, 0,
    ]),
  };
}

describe('standard Base size catalog and suggestion', () => {
  it('includes round 25, 32, 40, 50 and 60 mm Bases plus standard ovals', () => {
    const rounds = BASE_SIZES.filter((size) => size.shape === 'round').map((size) => size.widthMm);
    const ovals = BASE_SIZES.filter((size) => size.shape === 'oval');

    expect(rounds).toEqual([25, 32, 40, 50, 60]);
    expect(ovals.length).toBeGreaterThanOrEqual(4);
    for (const oval of ovals) {
      expect(oval.depthMm).toBeGreaterThan(oval.widthMm);
    }
  });

  it('suggests the smallest round Base that fits a compact footprint inside the bevel', () => {
    expect(suggestBaseSize(boxFootprint(6, 6)).id).toBe('round-25');
    expect(suggestBaseSize(boxFootprint(10, 10)).id).toBe('round-32');
    expect(suggestBaseSize(boxFootprint(12, 12)).id).toBe('round-40');
  });

  it('suggests a smaller-area oval over a large round Base for an elongated footprint', () => {
    const longMount = {
      positions: new Float32Array([
        0, -24, 0,
        0, 24, 0,
        -12, 0, 0,
        12, 0, 0,
      ]),
    };
    const suggested = suggestBaseSize(longMount);
    expect(suggested.id).toBe('oval-60x35');
    expect(fitsBaseSize(longMount, suggested)).toBe(true);
  });

  it('matches the true constant-width bevel along an oval diagonal', () => {
    const oval = BASE_SIZES.find((size) => size.id === 'oval-60x35')!;
    const rx = oval.widthMm / 2;
    const ry = oval.depthMm / 2;
    const theta = Math.PI / 4;
    const ox = rx * Math.cos(theta);
    const oy = ry * Math.sin(theta);
    const nx = ry * Math.cos(theta);
    const ny = rx * Math.sin(theta);
    const nLen = Math.hypot(nx, ny);
    const ux = nx / nLen;
    const uy = ny / nLen;

    // 0.01 mm inside the true 1 mm inward offset fits; 0.01 mm outside does not.
    expect(fitsBaseSize({ positions: new Float32Array([ox - 1.01 * ux, oy - 1.01 * uy, 0]) }, oval)).toBe(true);
    expect(fitsBaseSize({ positions: new Float32Array([ox - 0.99 * ux, oy - 0.99 * uy, 0]) }, oval)).toBe(false);
  });

  it('falls back to the largest standard Base when a Figure exceeds every standard size', () => {
    const huge = boxFootprint(80, 80);
    const suggested = suggestBaseSize(huge);
    expect(suggested.id).toBe('oval-120x92');
    expect(fitsBaseSize(huge, suggested)).toBe(false);
  });
});

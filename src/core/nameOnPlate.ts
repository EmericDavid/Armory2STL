import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { Manifold, ManifoldToplevel, SimplePolygon } from 'manifold-3d';
import opentype, { type Font, type Glyph } from 'opentype.js';
import { ShapePath } from 'three';
import { baseRim, type BaseSize } from './baseSize';
import { BASE, type NameOnPlate } from './design';

const WALL_MM = BASE.height - BASE.bevel;
const RELIEF_MM = 0.35;
const fonts = new Map<string, Font>();

function glyphFor(character: string): Glyph {
  for (const subset of ['latin', 'latin-ext', 'cyrillic', 'cyrillic-ext', 'vietnamese']) {
    let font = fonts.get(subset);
    if (!font) {
      const path = createRequire(import.meta.url).resolve(`@fontsource/oswald/files/oswald-${subset}-600-normal.woff`);
      font = opentype.parse(Uint8Array.from(readFileSync(path)).buffer);
      fonts.set(subset, font);
    }
    const glyph = font.charToGlyph(character);
    if (glyph.index && glyph.path.commands.length) return glyph;
  }
  throw new Error(`The Name on the plate cannot print “${character}”. Try a Latin or Cyrillic character.`);
}

function outlines(glyph: Glyph): SimplePolygon[] {
  const path = new ShapePath();
  for (const c of glyph.path.commands) {
    switch (c.type) {
      case 'M': path.moveTo(c.x, c.y); break;
      case 'L': path.lineTo(c.x, c.y); break;
      case 'Q': path.quadraticCurveTo(c.x1, c.y1, c.x, c.y); break;
      case 'C': path.bezierCurveTo(c.x1, c.y1, c.x2, c.y2, c.x, c.y); break;
    }
  }
  // TrueType outer loops wind clockwise. Reverse all loops so counters stay holes.
  return path.subPaths.map(loop => loop.getPoints(4).reverse().map(p => [p.x, p.y]));
}

/** Walk the front half from left to right. Equal angles would crowd letters on an oval. */
function frontRim(size: BaseSize) {
  const rim = baseRim(size);
  const front = [...rim.slice(rim.length / 2), rim[0]!];
  let length = 0;
  const points = front.map(({ ox, oy }, i) => {
    const previous = front[i - 1];
    if (previous) length += Math.hypot(ox - previous.ox, oy - previous.oy);
    return { x: ox, y: oy, distance: length };
  });
  function at(offset: number) {
    const distance = length / 2 + offset;
    const i = points.findIndex(p => p.distance >= distance);
    const a = points[i - 1]!;
    const b = points[i]!;
    const t = (distance - a.distance) / (b.distance - a.distance);
    const x = a.x + t * (b.x - a.x);
    const y = a.y + t * (b.y - a.y);
    const angle = Math.atan2(x / size.widthMm ** 2, -y / size.depthMm ** 2);
    return { x, y, angle };
  }
  return { length, at };
}

/** Centre by ink bounds, including accents and descenders. Oswald uses 1000 units per em. */
function layout(text: string, lengthMm: number) {
  const gap = 95;
  let width = 0;
  let bottom = Infinity;
  let top = -Infinity;
  const letters = [];
  for (const character of text) {
    if (character === ' ') {
      width += 280;
      continue;
    }
    const glyph = glyphFor(character);
    const { x1, x2, y1, y2 } = glyph.getBoundingBox();
    bottom = Math.min(bottom, y1);
    top = Math.max(top, y2);
    letters.push({ glyph, centre: (x1 + x2) / 2, offset: width + (x2 - x1) / 2 });
    width += x2 - x1 + gap;
    // At 2 mm per em, capitals are still about 1.6 mm tall. Stop before
    // collecting outlines for an arbitrarily long pasted or saved string.
    if ((width - gap) * 0.002 > lengthMm) {
      throw new Error('Shorten the Name on the plate or choose a larger Base for readable text.');
    }
  }
  width -= gap;
  // Fit tall accents independently of the available arc, with 0.2 mm clear at each edge.
  const scale = Math.min(0.003, (WALL_MM - 0.4) / (top - bottom), lengthMm / width);
  return { letters, scale, width, baseline: (WALL_MM - (top + bottom) * scale) / 2 };
}

export function applyNameOnPlate(
  wasm: ManifoldToplevel, base: Manifold, size: BaseSize, name: NameOnPlate,
): Manifold {
  const rim = frontRim(size);
  const { letters, scale, width, baseline } = layout(name.text.trim().normalize(), rim.length);
  const parts: Manifold[] = [];
  try {
    for (const { glyph, offset, centre } of letters) {
      const { x, y, angle } = rim.at((offset - width / 2) * scale);
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      // Straddle the wall. Local X runs along the tangent, Y up, Z outward.
      const letter = wasm.Manifold.extrude(outlines(glyph), 2 * RELIEF_MM, 0, 0, [1, 1], true);
      parts.push(letter.transform([
        scale * cos, scale * sin, 0, 0,
        0, 0, scale, 0,
        sin, -cos, 0, 0,
        x - centre * scale * cos, y - centre * scale * sin, baseline, 1,
      ]));
      letter.delete();
    }
    return name.style === 'raised'
      ? wasm.Manifold.union([base, ...parts])
      : wasm.Manifold.difference([base, ...parts]);
  } finally {
    for (const part of parts) part.delete();
  }
}

import { describe, expect, it } from 'vitest';
import { decodeBLP } from './wowExport/blp.js';
import { compositeCharacterTexture } from './wowExport/charTexture.js';

function blpHeader(encoding: number, alphaDepth: number, alphaEncoding: number, width: number, height: number, dataOffset: number, dataSize: number): Buffer {
  const header = Buffer.alloc(148);
  header.write('BLP2', 0, 'ascii');
  header.writeUInt32LE(1, 4); // type
  header.writeUInt8(encoding, 8);
  header.writeUInt8(alphaDepth, 9);
  header.writeUInt8(alphaEncoding, 10);
  header.writeUInt8(0, 11); // mipmaps
  header.writeUInt32LE(width, 12);
  header.writeUInt32LE(height, 16);
  header.writeUInt32LE(dataOffset, 20);
  header.writeUInt32LE(dataSize, 84);
  return header;
}

function solidImage(width: number, height: number, rgba: [number, number, number, number]) {
  const out = new Uint8Array(width * height * 4);
  for (let i = 0; i < out.length; i += 4) {
    out[i] = rgba[0];
    out[i + 1] = rgba[1];
    out[i + 2] = rgba[2];
    out[i + 3] = rgba[3];
  }
  return { width, height, rgba: out };
}

describe('BLP2 decoder', () => {
  it('decodes uncompressed BGRA BLP2 images', () => {
    const pixels = Buffer.from([
      10, 20, 30, 255, // B, G, R, A -> (30, 20, 10, 255)
      200, 100, 50, 128,
    ]);
    const buf = Buffer.concat([blpHeader(3, 8, 0, 2, 1, 148, pixels.length), pixels]);
    const img = decodeBLP(buf);
    expect(img.width).toBe(2);
    expect(img.height).toBe(1);
    expect(Array.from(img.rgba)).toEqual([30, 20, 10, 255, 50, 100, 200, 128]);
  });

  it('decodes palettized BLP2 images with 4-bit alpha', () => {
    const palette = Buffer.alloc(256 * 4);
    palette.set([0, 0, 255, 255], 0); // index 0: red
    palette.set([255, 0, 0, 255], 4); // index 1: blue
    const indices = Buffer.from([0, 1]);
    const alpha = Buffer.from([0xF0]); // pixel 0: 0 -> 0, pixel 1: 15 -> 255
    const data = Buffer.concat([indices, alpha]);
    const buf = Buffer.concat([blpHeader(1, 4, 0, 2, 1, 148 + palette.length, data.length), palette, data]);
    const img = decodeBLP(buf);
    expect(Array.from(img.rgba)).toEqual([255, 0, 0, 0, 0, 0, 255, 255]);
  });

  it('decodes DXT1 with 1-bit transparency', () => {
    const block = Buffer.alloc(8);
    // color0 = 0x001F (blue), color1 = 0xF800 (red); color0 <= color1 enables 1-bit alpha at index 3.
    block.writeUInt16LE(0x001F, 0);
    block.writeUInt16LE(0xF800, 2);
    // row 0 indices: 0 (blue), 1 (red), 2 (midpoint), 3 (transparent)
    block.writeUInt8(0b11_10_01_00, 4);
    const buf = Buffer.concat([blpHeader(2, 1, 0, 4, 4, 148, block.length), block]);
    const img = decodeBLP(buf);
    expect(Array.from(img.rgba.slice(0, 16))).toEqual([
      0, 0, 255, 255,
      255, 0, 0, 255,
      127, 0, 127, 255,
      0, 0, 0, 0,
    ]);
  });

  it('decodes DXT3 explicit 4-bit alpha and DXT5 interpolated alpha', () => {
    // DXT3: alphaEncoding != 7, alphaDepth = 4
    const dxt3 = Buffer.alloc(16);
    dxt3.writeUInt8(0xF0, 0); // px0 = 0, px1 = 255
    dxt3.writeUInt16LE(0xF800, 8);
    dxt3.writeUInt16LE(0xF800, 10);
    const img3 = decodeBLP(Buffer.concat([blpHeader(2, 4, 1, 4, 4, 148, 16), dxt3]));
    expect(img3.rgba[3]).toBe(0);
    expect(img3.rgba[7]).toBe(255);
    expect(img3.rgba[0]).toBe(255);

    // DXT5: alphaEncoding = 7, alphaDepth = 8
    const dxt5 = Buffer.alloc(16);
    dxt5.writeUInt8(200, 0);
    dxt5.writeUInt8(100, 1);
    // px0 = index 0 (200), px1 = index 1 (100)
    dxt5.writeUInt8(0b00_001_000, 2);
    dxt5.writeUInt16LE(0x07E0, 8); // green
    dxt5.writeUInt16LE(0x07E0, 10);
    const img5 = decodeBLP(Buffer.concat([blpHeader(2, 8, 7, 4, 4, 148, 16), dxt5]));
    expect(img5.rgba[1]).toBe(255);
    expect(img5.rgba[3]).toBe(200);
    expect(img5.rgba[7]).toBe(100);
  });
});

describe('character texture layer compositor', () => {
  it('orders layers by Layer then targetId and applies blit, alpha straight, add, multiply, overlay and screen blend modes', () => {
    const out = compositeCharacterTexture(4, 2, [
      // Submitted out of order: Layer 1 (tattoo, targetId 20) before Layer 0 (skin, targetId 1).
      {
        targetId: 20,
        layer: 1,
        blendMode: 9, // AlphaStraight: 50% red over (100, 200, 100)
        section: { X: 0, Y: 0, Width: 2, Height: 2 },
        image: solidImage(2, 2, [255, 0, 0, 128]),
      },
      // Lower targetId (2) but higher Layer (2): must still draw after base skin (Layer 0).
      {
        targetId: 2,
        layer: 2,
        blendMode: 3, // Add: adds (50, 0, 0) on top of pixel (1, 1)
        section: { X: 1, Y: 1, Width: 1, Height: 1 },
        image: solidImage(1, 1, [50, 0, 0, 255]),
      },
      {
        targetId: 1,
        layer: 0,
        blendMode: 1, // Blit base skin across entire 4x2 texture
        section: { X: 0, Y: 0, Width: 4, Height: 2 },
        image: solidImage(4, 2, [100, 200, 100, 255]),
      },
      {
        targetId: 21,
        layer: 2,
        blendMode: 4, // Multiply: 50% grey halves base colour
        section: { X: 2, Y: 0, Width: 1, Height: 1 },
        image: solidImage(1, 1, [128, 128, 128, 255]),
      },
      {
        targetId: 22,
        layer: 2,
        blendMode: 7, // Screen with white brightens to white
        section: { X: 3, Y: 0, Width: 1, Height: 1 },
        image: solidImage(1, 1, [255, 255, 255, 255]),
      },
      {
        targetId: 23,
        layer: 2,
        blendMode: 6, // Overlay with neutral-ish bright colour brightens
        section: { X: 2, Y: 1, Width: 1, Height: 1 },
        image: solidImage(1, 1, [200, 200, 200, 255]),
      },
    ]);

    const px = (x: number, y: number) => Array.from(out.rgba.slice((y * 4 + x) * 4, (y * 4 + x) * 4 + 4));
    expect(px(0, 0)[0]).toBeGreaterThan(170);
    expect(px(0, 0)[1]).toBeLessThan(110);
    expect(px(0, 0)[3]).toBe(255);
    expect(px(1, 1)[0]).toBeGreaterThan(220);
    expect(px(2, 0)).toEqual([50, 100, 50, 255]);
    expect(px(3, 0)).toEqual([255, 255, 255, 255]);
    expect(px(2, 1)[0]).toBeGreaterThan(100);
    expect(px(3, 1)).toEqual([100, 200, 100, 255]);
  });

  it('scales mismatched source images smoothly into their target section rect', () => {
    const out = compositeCharacterTexture(4, 4, [
      {
        targetId: 1,
        layer: 0,
        blendMode: 1,
        section: { X: 0, Y: 0, Width: 4, Height: 4 },
        image: solidImage(2, 2, [40, 120, 200, 255]),
      },
    ]);
    expect(Array.from(out.rgba.slice(0, 4))).toEqual([40, 120, 200, 255]);
    expect(Array.from(out.rgba.slice((3 * 4 + 3) * 4, (3 * 4 + 3) * 4 + 4))).toEqual([40, 120, 200, 255]);
  });

  it('supports BlitAlphamask (2), Mod2x (5) and Hardlight (8)', () => {
    const out = compositeCharacterTexture(3, 1, [
      {
        targetId: 1,
        layer: 0,
        blendMode: 1,
        section: { X: 0, Y: 0, Width: 3, Height: 1 },
        image: solidImage(3, 1, [100, 100, 100, 200]),
      },
      {
        targetId: 2,
        layer: 1,
        blendMode: 2, // BlitAlphamask: skips zero-alpha pixel, keeps destination alpha
        section: { X: 0, Y: 0, Width: 1, Height: 1 },
        image: solidImage(1, 1, [250, 10, 10, 0]),
      },
      {
        targetId: 3,
        layer: 1,
        blendMode: 5, // Mod2x: 2 * (100/255) * (128/255) ~= 100
        section: { X: 1, Y: 0, Width: 1, Height: 1 },
        image: solidImage(1, 1, [128, 128, 128, 255]),
      },
      {
        targetId: 4,
        layer: 1,
        blendMode: 8, // Hardlight with bright source brightens
        section: { X: 2, Y: 0, Width: 1, Height: 1 },
        image: solidImage(1, 1, [220, 220, 220, 255]),
      },
    ]);
    const px = (x: number) => Array.from(out.rgba.slice(x * 4, x * 4 + 4));
    expect(px(0)).toEqual([100, 100, 100, 200]);
    expect(px(1)[0]).toBeGreaterThanOrEqual(99);
    expect(px(1)[0]).toBeLessThanOrEqual(101);
    expect(px(2)[0]).toBeGreaterThan(150);
  });

  it('preserves transparent cut-out regions when transparentBackground is enabled', () => {
    const baseRgba = new Uint8Array([
      200, 100, 50, 255, // pixel 0: opaque
      0, 0, 0, 0, // pixel 1: transparent cut-out
    ]);
    const out = compositeCharacterTexture(3, 1, [
      {
        targetId: 1,
        layer: 0,
        blendMode: 1, // Blit base into x in [0, 2); x = 2 stays uncovered.
        section: { X: 0, Y: 0, Width: 2, Height: 1 },
        image: { width: 2, height: 1, rgba: baseRgba },
      },
      {
        targetId: 2,
        layer: 1,
        blendMode: 4, // Multiply opaque tint across full width must not make cut-out pixels opaque.
        section: { X: 0, Y: 0, Width: 3, Height: 1 },
        image: solidImage(3, 1, [128, 128, 128, 255]),
      },
    ], { transparentBackground: true });

    const px = (x: number) => Array.from(out.rgba.slice(x * 4, x * 4 + 4));
    expect(px(0)).toEqual([100, 50, 25, 255]);
    expect(px(1)[3]).toBe(0);
    expect(px(2)[3]).toBe(0);
  });
});

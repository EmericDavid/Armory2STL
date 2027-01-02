/*!
 * Adapted from wow.export (https://github.com/Kruithne/wow.export)
 * src/js/3D/renderers/CharMaterialRenderer.js
 * src/js/ui/character-appearance.js
 * src/shaders/char.fragment.shader
 *
 * MIT License
 *
 * Copyright (c) Kruithne <kruithne@gmail.com>
 * Copyright (c) Marlamin <marlamin@marlamin.com>
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */

export const SKIN_TEXTURE_TYPE = 1;
export const SKIN_EXTRA_TEXTURE_TYPE = 8;

function clampByte(value) {
	return value <= 0 ? 0 : value >= 255 ? 255 : Math.round(value);
}

function sampleChannelBilinear(src, sw, sh, fx, fy, out) {
	const x0 = Math.max(0, Math.min(sw - 1, Math.floor(fx)));
	const y0 = Math.max(0, Math.min(sh - 1, Math.floor(fy)));
	const x1 = Math.min(sw - 1, x0 + 1);
	const y1 = Math.min(sh - 1, y0 + 1);
	const tx = fx - x0;
	const ty = fy - y0;

	const i00 = (y0 * sw + x0) * 4;
	const i10 = (y0 * sw + x1) * 4;
	const i01 = (y1 * sw + x0) * 4;
	const i11 = (y1 * sw + x1) * 4;

	const w00 = (1 - tx) * (1 - ty);
	const w10 = tx * (1 - ty);
	const w01 = (1 - tx) * ty;
	const w11 = tx * ty;

	for (let c = 0; c < 4; c++)
		out[c] = src[i00 + c] * w00 + src[i10 + c] * w10 + src[i01 + c] * w01 + src[i11 + c] * w11;
}

function overlayChannel(base, blend) {
	return blend < 0.5
		? 2 * base * blend
		: 1 - 2 * (1 - base) * (1 - blend);
}

function blendPixel(dst, dstOfs, sr, sg, sb, sa, blendMode, preserveCutoutAlpha) {
	// None (0) and Blit (1): straight copy preserving albedo RGB and alpha mask.
	if (blendMode === 0 || blendMode === 1) {
		dst[dstOfs] = clampByte(sr);
		dst[dstOfs + 1] = clampByte(sg);
		dst[dstOfs + 2] = clampByte(sb);
		dst[dstOfs + 3] = clampByte(sa);
		return;
	}

	// BlitAlphamask (2): copy RGB where source alpha is non-zero, keeping destination alpha.
	if (blendMode === 2) {
		if (sa > 0) {
			dst[dstOfs] = clampByte(sr);
			dst[dstOfs + 1] = clampByte(sg);
			dst[dstOfs + 2] = clampByte(sb);
		}
		return;
	}

	const a = sa / 255;
	const invA = 1 - a;
	const dr = dst[dstOfs] / 255;
	const dg = dst[dstOfs + 1] / 255;
	const db = dst[dstOfs + 2] / 255;
	const da = dst[dstOfs + 3] / 255;

	let rr = sr / 255;
	let rg = sg / 255;
	let rb = sb / 255;

	if (blendMode === 3) { // Add
		rr = Math.min(1, dr + rr * a);
		rg = Math.min(1, dg + rg * a);
		rb = Math.min(1, db + rb * a);
		dst[dstOfs] = clampByte(rr * 255);
		dst[dstOfs + 1] = clampByte(rg * 255);
		dst[dstOfs + 2] = clampByte(rb * 255);
		dst[dstOfs + 3] = clampByte((a + da * invA) * 255);
		return;
	}

	const isModulation = blendMode >= 4 && blendMode <= 8;
	if (preserveCutoutAlpha && isModulation && da === 0)
		return;

	if (blendMode === 4) { // Multiply
		rr = dr * rr;
		rg = dg * rg;
		rb = db * rb;
	} else if (blendMode === 5) { // Mod2x
		rr = Math.min(1, 2 * dr * rr);
		rg = Math.min(1, 2 * dg * rg);
		rb = Math.min(1, 2 * db * rb);
	} else if (blendMode === 6) { // Overlay
		rr = overlayChannel(dr, rr);
		rg = overlayChannel(dg, rg);
		rb = overlayChannel(db, rb);
	} else if (blendMode === 7) { // Screen
		rr = 1 - (1 - dr) * (1 - rr);
		rg = 1 - (1 - dg) * (1 - rg);
		rb = 1 - (1 - db) * (1 - rb);
	} else if (blendMode === 8) { // Hardlight
		rr = overlayChannel(rr, dr);
		rg = overlayChannel(rg, dg);
		rb = overlayChannel(rb, db);
	}

	dst[dstOfs] = clampByte((rr * a + dr * invA) * 255);
	dst[dstOfs + 1] = clampByte((rg * a + dg * invA) * 255);
	dst[dstOfs + 2] = clampByte((rb * a + db * invA) * 255);
	if (!preserveCutoutAlpha || !isModulation)
		dst[dstOfs + 3] = clampByte((a + da * invA) * 255);
}

/**
 * Composite character skin, face and customization texture layers into one
 * top-down RGBA buffer using upstream target-ID order and blend modes.
 *
 * @param {number} width
 * @param {number} height
 * @param {Array<{
 *   targetId: number,
 *   layer: number,
 *   blendMode: number,
 *   section: { X: number, Y: number, Width: number, Height: number },
 *   image: { width: number, height: number, rgba: Uint8Array },
 * }>} layers
 * @param {{ transparentBackground?: boolean }} [options]
 * @returns {{ width: number, height: number, rgba: Uint8Array }}
 */
export function compositeCharacterTexture(width, height, layers, { transparentBackground = false } = {}) {
	const rgba = new Uint8Array(width * height * 4);
	if (!transparentBackground) {
		// Match CharMaterialRenderer's neutral grey background for uncovered skin seam pixels.
		for (let i = 0; i < rgba.length; i += 4) {
			rgba[i] = 128;
			rgba[i + 1] = 128;
			rgba[i + 2] = 128;
			rgba[i + 3] = 255;
		}
	}

	const ordered = layers
		.map((entry, order) => ({ ...entry, order }))
		.sort((a, b) => (a.layer - b.layer) || (a.targetId - b.targetId) || (a.order - b.order));

	const sample = new Float64Array(4);

	for (const { blendMode, section, image } of ordered) {
		const secW = section.Width;
		const secH = section.Height;
		if (secW <= 0 || secH <= 0 || image.width <= 0 || image.height <= 0)
			continue;

		const startX = Math.max(0, section.X);
		const startY = Math.max(0, section.Y);
		const endX = Math.min(width, section.X + secW);
		const endY = Math.min(height, section.Y + secH);
		const exact = image.width === secW && image.height === secH;

		for (let y = startY; y < endY; y++) {
			const ly = y - section.Y;
			const fy = exact ? ly : ((ly + 0.5) * image.height / secH - 0.5);
			for (let x = startX; x < endX; x++) {
				const lx = x - section.X;
				const dstOfs = (y * width + x) * 4;
				if (exact) {
					const srcOfs = (ly * image.width + lx) * 4;
					blendPixel(
						rgba, dstOfs,
						image.rgba[srcOfs], image.rgba[srcOfs + 1], image.rgba[srcOfs + 2], image.rgba[srcOfs + 3],
						blendMode, transparentBackground,
					);
				} else {
					const fx = (lx + 0.5) * image.width / secW - 0.5;
					sampleChannelBilinear(image.rgba, image.width, image.height, fx, fy, sample);
					blendPixel(rgba, dstOfs, sample[0], sample[1], sample[2], sample[3], blendMode, transparentBackground);
				}
			}
		}
	}

	return { width, height, rgba };
}

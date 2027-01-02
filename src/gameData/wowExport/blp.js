/*!
 * Adapted from wow.export (https://github.com/Kruithne/wow.export)
 * src/js/casc/blp.js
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

const BLP_MAGIC = 0x32504c42; // 'BLP2'
const DXT1 = 0x1;
const DXT3 = 0x2;
const DXT5 = 0x4;

function unpackRGB565(raw, ofs, out, outOfs) {
	const value = raw[ofs] | (raw[ofs + 1] << 8);
	const r = (value >> 11) & 0x1F;
	const g = (value >> 5) & 0x3F;
	const b = value & 0x1F;

	out[outOfs] = (r << 3) | (r >> 2);
	out[outOfs + 1] = (g << 2) | (g >> 4);
	out[outOfs + 2] = (b << 3) | (b >> 2);
	out[outOfs + 3] = 255;
	return value;
}

function decodeAlpha(rawData, pixelCount, alphaDepth, index) {
	switch (alphaDepth) {
		case 1: {
			const byte = rawData[pixelCount + (index >> 3)];
			return (byte & (1 << (index & 7))) === 0 ? 0 : 255;
		}
		case 4: {
			const byte = rawData[pixelCount + (index >> 1)];
			const nibble = (index & 1) === 0 ? (byte & 0x0F) : (byte >> 4);
			return nibble | (nibble << 4);
		}
		case 8:
			return rawData[pixelCount + index];
		default:
			return 255;
	}
}

/**
 * Decode a BLP2 image buffer into top-down RGBA pixels.
 * Supports palettized (encoding 1), DXT1/DXT3/DXT5 (encoding 2), and
 * uncompressed BGRA (encoding 3).
 *
 * @param {Buffer | Uint8Array} input
 * @param {number} [mipmap]
 * @returns {{ width: number, height: number, rgba: Uint8Array }}
 */
export function decodeBLP(input, mipmap = 0) {
	const data = Buffer.isBuffer(input) ? input : Buffer.from(input.buffer, input.byteOffset, input.byteLength);
	if (data.length < 148)
		throw new Error('Truncated BLP header.');
	if (data.readUInt32LE(0) !== BLP_MAGIC)
		throw new Error('Provided data is not a BLP file (invalid header magic).');

	const type = data.readUInt32LE(4);
	if (type !== 1)
		throw new Error('Unsupported BLP type: ' + type);

	const encoding = data.readUInt8(8);
	const alphaDepth = data.readUInt8(9);
	const alphaEncoding = data.readUInt8(10);
	const width = data.readUInt32LE(12);
	const height = data.readUInt32LE(16);
	if (!width || !height)
		throw new Error('Invalid BLP dimensions.');

	const mapOffsets = new Uint32Array(16);
	const mapSizes = new Uint32Array(16);
	let mapCount = 0;
	for (let i = 0; i < 16; i++) {
		mapOffsets[i] = data.readUInt32LE(20 + i * 4);
		mapSizes[i] = data.readUInt32LE(84 + i * 4);
		if (mapOffsets[i] !== 0 && mapSizes[i] !== 0)
			mapCount++;
	}
	if (mapCount === 0)
		throw new Error('BLP file contains no mipmaps.');

	const level = Math.max(0, Math.min(mipmap, mapCount - 1));
	const scale = 1 << level;
	const scaledWidth = Math.max(1, Math.floor(width / scale));
	const scaledHeight = Math.max(1, Math.floor(height / scale));
	const pixelCount = scaledWidth * scaledHeight;

	const rawOffset = mapOffsets[level];
	const rawSize = mapSizes[level];
	if (rawOffset + rawSize > data.length)
		throw new Error('Truncated BLP mipmap data.');
	const rawData = data.subarray(rawOffset, rawOffset + rawSize);

	const rgba = new Uint8Array(pixelCount * 4);

	if (encoding === 1) {
		if (data.length < 148 + 256 * 4)
			throw new Error('Truncated BLP palette.');
		for (let i = 0; i < pixelCount; i++) {
			const palOfs = 148 + rawData[i] * 4;
			const out = i * 4;
			rgba[out] = data[palOfs + 2];
			rgba[out + 1] = data[palOfs + 1];
			rgba[out + 2] = data[palOfs];
			rgba[out + 3] = decodeAlpha(rawData, pixelCount, alphaDepth, i);
		}
	} else if (encoding === 2) {
		const flags = alphaDepth > 1 ? (alphaEncoding === 7 ? DXT5 : DXT3) : DXT1;
		const isDXT1 = (flags & DXT1) !== 0;
		const blockBytes = isDXT1 ? 8 : 16;
		const colours = new Uint8Array(16);
		const target = new Uint8Array(16 * 4);
		const alphaPalette = new Uint8Array(8);
		let pos = 0;

		for (let y = 0; y < scaledHeight; y += 4) {
			for (let x = 0; x < scaledWidth; x += 4) {
				if (pos + blockBytes > rawData.length)
					break;

				const colourIndex = isDXT1 ? pos : pos + 8;
				const a = unpackRGB565(rawData, colourIndex, colours, 0);
				const b = unpackRGB565(rawData, colourIndex + 2, colours, 4);

				if (isDXT1 && a <= b) {
					for (let i = 0; i < 3; i++) {
						colours[8 + i] = (colours[i] + colours[4 + i]) >> 1;
						colours[12 + i] = 0;
					}
					colours[11] = 255;
					colours[15] = 0;
				} else {
					for (let i = 0; i < 3; i++) {
						colours[8 + i] = ((2 * colours[i] + colours[4 + i]) / 3) | 0;
						colours[12 + i] = ((colours[i] + 2 * colours[4 + i]) / 3) | 0;
					}
					colours[11] = 255;
					colours[15] = 255;
				}

				for (let i = 0; i < 4; i++) {
					const packed = rawData[colourIndex + 4 + i];
					for (let j = 0; j < 4; j++) {
						const idx = ((packed >> (j * 2)) & 0x3) * 4;
						const out = (i * 4 + j) * 4;
						target[out] = colours[idx];
						target[out + 1] = colours[idx + 1];
						target[out + 2] = colours[idx + 2];
						target[out + 3] = colours[idx + 3];
					}
				}

				if ((flags & DXT3) !== 0) {
					for (let i = 0; i < 8; i++) {
						const quant = rawData[pos + i];
						const low = quant & 0x0F;
						const high = quant & 0xF0;
						target[8 * i + 3] = low | (low << 4);
						target[8 * i + 7] = high | (high >> 4);
					}
				} else if ((flags & DXT5) !== 0) {
					const a0 = rawData[pos];
					const a1 = rawData[pos + 1];
					alphaPalette[0] = a0;
					alphaPalette[1] = a1;
					if (a0 <= a1) {
						for (let i = 1; i < 5; i++)
							alphaPalette[i + 1] = (((5 - i) * a0 + i * a1) / 5) | 0;
						alphaPalette[6] = 0;
						alphaPalette[7] = 255;
					} else {
						for (let i = 1; i < 7; i++)
							alphaPalette[i + 1] = (((7 - i) * a0 + i * a1) / 7) | 0;
					}

					let blockPos = 2;
					let alphaIdx = 0;
					for (let i = 0; i < 2; i++) {
						const value = rawData[pos + blockPos]
							| (rawData[pos + blockPos + 1] << 8)
							| (rawData[pos + blockPos + 2] << 16);
						blockPos += 3;
						for (let j = 0; j < 8; j++)
							target[4 * alphaIdx++ + 3] = alphaPalette[(value >> (3 * j)) & 0x07];
					}
				}

				let blockOut = 0;
				for (let pY = 0; pY < 4; pY++) {
					const sY = y + pY;
					for (let pX = 0; pX < 4; pX++) {
						const sX = x + pX;
						if (sX < scaledWidth && sY < scaledHeight) {
							const dst = (sY * scaledWidth + sX) * 4;
							rgba[dst] = target[blockOut];
							rgba[dst + 1] = target[blockOut + 1];
							rgba[dst + 2] = target[blockOut + 2];
							rgba[dst + 3] = target[blockOut + 3];
						}
						blockOut += 4;
					}
				}
				pos += blockBytes;
			}
		}
	} else if (encoding === 3) {
		const count = Math.min(pixelCount, Math.floor(rawData.length / 4));
		for (let i = 0; i < count; i++) {
			const ofs = i * 4;
			rgba[ofs] = rawData[ofs + 2];
			rgba[ofs + 1] = rawData[ofs + 1];
			rgba[ofs + 2] = rawData[ofs];
			rgba[ofs + 3] = rawData[ofs + 3];
		}
	} else {
		throw new Error('Unsupported BLP encoding: ' + encoding);
	}

	return { width: scaledWidth, height: scaledHeight, rgba };
}

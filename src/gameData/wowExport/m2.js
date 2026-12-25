/*!
 * Adapted from wow.export (https://github.com/Kruithne/wow.export)
 * src/js/3D/{loaders/M2Loader,Skin}.js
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
const CHUNK_MD21 = 0x3132444d;
const CHUNK_SFID = 0x44494653;
const MAGIC_SKIN = 0x4E494B53;

// Only the highest-detail skin supplies triangles. Never generate geometry
// from particle emitters, ribbons, collision boxes or other model chunks.
export async function loadStaticModel(getFile, fileDataID) {
	const data = await getFile(fileDataID);
	let model, skinID;
	for (let pos = 0; pos < data.length;) {
		const chunkID = data.readUInt32LE(pos);
		const chunkSize = data.readUInt32LE(pos + 4);
		const nextChunkPos = pos + 8 + chunkSize;
		if (nextChunkPos > data.length)
			throw new Error('Truncated M2 chunk.');

		switch (chunkID) {
			case CHUNK_MD21: model = data.subarray(pos + 8, nextChunkPos); break;
			case CHUNK_SFID: if (chunkSize >= 4) skinID = data.readUInt32LE(pos + 8); break;
		}
		pos = nextChunkPos;
	}
	if (!model || model.toString('ascii', 0, 4) !== 'MD20' || !model.readUInt32LE(68) || !skinID)
		throw new Error('No static M2 skin.');

	const mesh = parseChunk_MD21_vertices(model);
	const indices = readSkin(await getFile(skinID), mesh.positions.length / 3);
	const skeleton = records(model, 44, 88, (pos, i) => ({
		name: 'Bone ' + i,
		parent: model.readInt16LE(pos + 8),
		pivot: vector(model, pos + 76)
	}));
	const animations = records(model, 28, 64, pos => {
		const id = model.readUInt16LE(pos);
		return { id, name: 'Animation ' + id, durationMs: model.readUInt32LE(pos + 4) };
	});
	const attachments = records(model, 240, 40, pos => ({
		id: model.readUInt32LE(pos),
		bone: model.readUInt16LE(pos + 4),
		position: vector(model, pos + 8)
	}));
	return { meshes: [{ ...mesh, indices }], skeleton, animations, attachments };
}

function records(data, header, stride, read) {
	const count = data.readUInt32LE(header);
	const start = data.readUInt32LE(header + 4);
	if (count && start + stride * count > data.length)
		throw new Error('Invalid M2 table.');
	return Array.from({ length: count }, (_, i) => read(start + i * stride, i));
}

/** @returns {[number, number, number]} */
function vector(data, pos) {
	return [data.readFloatLE(pos), data.readFloatLE(pos + 4), data.readFloatLE(pos + 8)];
}

function parseChunk_MD21_vertices(data) {
	const verticesCount = data.readUInt32LE(60);
	const verticesOfs = data.readUInt32LE(64);
	if (!verticesCount || verticesOfs + verticesCount * 48 > data.length)
		throw new Error('Invalid M2 vertices.');

	const positions = new Float32Array(verticesCount * 3);
	const boneWeights = new Uint8Array(verticesCount * 4);
	const boneIndices = new Uint8Array(verticesCount * 4);
	for (let i = 0; i < verticesCount; i++) {
		const pos = verticesOfs + i * 48;
		// Retain the game's Z-up coordinates.
		positions.set(vector(data, pos), i * 3);
		for (let x = 0; x < 4; x++)
			boneWeights[i * 4 + x] = data.readUInt8(pos + 12 + x);
		for (let x = 0; x < 4; x++)
			boneIndices[i * 4 + x] = data.readUInt8(pos + 16 + x);
	}
	return { positions, boneWeights, boneIndices };
}

function readSkin(data, verticesCount) {
	if (data.readUInt32LE() !== MAGIC_SKIN)
		throw new Error('Invalid skin magic.');

	const indicesCount = data.readUInt32LE(4);
	const indicesOfs = data.readUInt32LE(8);
	const trianglesCount = data.readUInt32LE(12);
	const trianglesOfs = data.readUInt32LE(16);
	if (!trianglesCount || trianglesCount % 3 || trianglesOfs + 2 * trianglesCount > data.length)
		throw new Error('Invalid skin triangles.');

	const indices = new Uint32Array(trianglesCount);
	for (let i = 0; i < trianglesCount; i++) {
		const index = data.readUInt16LE(trianglesOfs + i * 2);
		if (index >= indicesCount)
			throw new Error('Invalid skin lookup.');
		indices[i] = data.readUInt16LE(indicesOfs + index * 2);
		if (indices[i] >= verticesCount)
			throw new Error('Invalid skin vertex.');
	}
	return indices;
}

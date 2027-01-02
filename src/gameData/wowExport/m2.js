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
import { decodeBLP } from './blp.js';
import { readAFID, readAttachments, readBones, readSequences } from './skel.js';

const CHUNK_MD21 = 0x3132444d;
const CHUNK_SFID = 0x44494653;
const CHUNK_TXID = 0x44495854;
const CHUNK_SKID = 0x44494B53;
const CHUNK_AFID = 0x44494641;
const MAGIC_SKIN = 0x4E494B53;

function parseM2Chunks(data) {
	let model = null;
	let skinID = 0;
	let skeletonFileID = 0;
	let animFileIDs = [];
	let textureFileIDs = [];

	for (let pos = 0; pos < data.length;) {
		const chunkID = data.readUInt32LE(pos);
		const chunkSize = data.readUInt32LE(pos + 4);
		const body = pos + 8;
		const nextChunkPos = body + chunkSize;
		if (nextChunkPos > data.length)
			throw new Error('Truncated M2 chunk.');

		switch (chunkID) {
			case CHUNK_MD21: model = data.subarray(body, nextChunkPos); break;
			case CHUNK_SFID: if (chunkSize >= 4) skinID = data.readUInt32LE(body); break;
			case CHUNK_TXID: {
				const count = Math.floor(chunkSize / 4);
				textureFileIDs = new Array(count);
				for (let i = 0; i < count; i++)
					textureFileIDs[i] = data.readUInt32LE(body + i * 4);
				break;
			}
			case CHUNK_SKID: if (chunkSize >= 4) skeletonFileID = data.readUInt32LE(body); break;
			case CHUNK_AFID: animFileIDs = readAFID(data, body, chunkSize); break;
		}
		pos = nextChunkPos;
	}
	if (!model || model.toString('ascii', 0, 4) !== 'MD20' || !model.readUInt32LE(68) || !skinID)
		throw new Error('No static M2 skin.');
	return { model, skinID, textureFileIDs, skeletonFileID, animFileIDs };
}

function readTextureMaterials(model, textureFileIDs) {
	const texCount = model.readUInt32LE(80);
	const texOfs = model.readUInt32LE(84);
	if (texCount && texOfs + texCount * 16 > model.length)
		throw new Error('Invalid M2 texture table.');
	const textures = Array.from({ length: texCount }, (_, i) => ({
		type: model.readUInt32LE(texOfs + i * 16),
		flags: model.readUInt32LE(texOfs + i * 16 + 4),
		fileDataID: textureFileIDs[i] || 0,
	}));
	const matCount = model.readUInt32LE(112);
	const matOfs = model.readUInt32LE(116);
	if (matCount && matOfs + matCount * 4 > model.length)
		throw new Error('Invalid M2 material table.');
	const materials = Array.from({ length: matCount }, (_, i) => ({
		flags: model.readUInt16LE(matOfs + i * 4),
		blendingMode: model.readUInt16LE(matOfs + i * 4 + 2),
	}));
	const comboCount = model.readUInt32LE(128);
	const comboOfs = model.readUInt32LE(132);
	if (comboCount && comboOfs + comboCount * 2 > model.length)
		throw new Error('Invalid M2 texture combo table.');
	const textureCombos = new Uint16Array(comboCount);
	for (let i = 0; i < comboCount; i++)
		textureCombos[i] = model.readUInt16LE(comboOfs + i * 2);
	return { textures, materials, textureCombos };
}

// Only the highest-detail skin supplies triangles. Never generate geometry
// from particle emitters, ribbons, collision boxes or other model chunks.
/**
 * @param {(fdid: number) => Promise<Buffer>} getFile
 * @param {number} fileDataID
 * @returns {Promise<import('../provider').GameModel>}
 */
export async function loadStaticModel(getFile, fileDataID) {
	const { model, skinID, textureFileIDs } = parseM2Chunks(await getFile(fileDataID));
	const mesh = parseChunk_MD21_vertices(model);
	const { textures: m2Textures, materials, textureCombos } = readTextureMaterials(model, textureFileIDs);
	const { indices, subMeshes } = readSkinDetailed(await getFile(skinID), mesh.positions.length / 3, materials);
	const textures = [];
	const textureIndexByKey = new Map();
	const materialGroups = [];
	for (const sub of subMeshes) {
		if (!sub.alphaTest || !sub.triangleCount || sub.textureComboIndex < 0)
			continue;
		const texIndex = textureCombos[sub.textureComboIndex];
		const tex = texIndex !== undefined ? m2Textures[texIndex] : undefined;
		if (!tex || !tex.fileDataID)
			continue;
		const wrapS = (tex.flags & 1) !== 0;
		const wrapT = (tex.flags & 2) !== 0;
		const key = `${tex.fileDataID}:${wrapS ? 1 : 0}:${wrapT ? 1 : 0}`;
		let paletteIndex = textureIndexByKey.get(key);
		if (paletteIndex === undefined) {
			try {
				const img = decodeBLP(await getFile(tex.fileDataID));
				paletteIndex = textures.length;
				textures.push({
					width: img.width,
					height: img.height,
					rgba: img.rgba,
					wrapS,
					wrapT,
					textureType: tex.type,
					sourceFileDataIds: [tex.fileDataID],
				});
				textureIndexByKey.set(key, paletteIndex);
			} catch {
				textureIndexByKey.set(key, -1);
				paletteIndex = -1;
			}
		}
		if (paletteIndex >= 0) {
			materialGroups.push({
				start: sub.triangleStart,
				count: sub.triangleCount,
				textureIndex: paletteIndex,
				alphaTest: true,
				twoSided: Boolean(sub.twoSided),
			});
		}
	}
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
	const staticMesh = materialGroups.length > 0 ? { ...mesh, indices, materialGroups } : { ...mesh, indices };
	return textures.length > 0
		? { meshes: [staticMesh], skeleton, animations, attachments, textures }
		: { meshes: [staticMesh], skeleton, animations, attachments };
}

/**
 * Load an M2 and its primary skin with submeshes, materials, bones, sequences
 * and attachments for Character assembly. Particle and ribbon emitters are
 * never parsed or returned.
 */
export async function loadRiggedM2(getFile, fileDataID) {
	const { model, skinID, textureFileIDs, skeletonFileID, animFileIDs } = parseM2Chunks(await getFile(fileDataID));
	const flags = model.readUInt32LE(16);
	const globalLoopCount = model.readUInt32LE(20);
	const globalLoopOfs = model.readUInt32LE(24);
	if (globalLoopCount && globalLoopOfs + globalLoopCount * 4 > model.length)
		throw new Error('Invalid M2 global loop table.');
	const globalLoops = Array.from({ length: globalLoopCount }, (_, i) => model.readInt32LE(globalLoopOfs + i * 4));
	const vertices = parseChunk_MD21_vertices(model);
	const animCount = model.readUInt32LE(28);
	const animOfs = model.readUInt32LE(32);
	if (animCount && animOfs + animCount * 64 > model.length)
		throw new Error('Invalid M2 animation table.');
	const animations = animCount ? readSequences(model, 0, animCount, animOfs) : [];
	const boneCount = model.readUInt32LE(44);
	const boneOfs = model.readUInt32LE(48);
	if (boneCount && boneOfs + boneCount * 88 > model.length)
		throw new Error('Invalid M2 bone table.');
	const bones = boneCount ? readBones(model, 0, boneCount, boneOfs, animations) : [];
	const { textures, materials, textureCombos } = readTextureMaterials(model, textureFileIDs);
	const attCount = model.readUInt32LE(240);
	const attOfs = model.readUInt32LE(244);
	if (attCount && attOfs + attCount * 40 > model.length)
		throw new Error('Invalid M2 attachment table.');
	const attachments = attCount ? readAttachments(model, 0, attCount, attOfs) : [];
	const skin = readSkinDetailed(await getFile(skinID), vertices.positions.length / 3, materials);

	return {
		flags,
		globalLoops,
		...vertices,
		bones,
		animations,
		attachments,
		skeletonFileID,
		animFileIDs,
		textures,
		textureCombos,
		skin,
	};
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
	const uvs = new Float32Array(verticesCount * 2);
	for (let i = 0; i < verticesCount; i++) {
		const pos = verticesOfs + i * 48;
		// Retain the game's Z-up coordinates.
		positions.set(vector(data, pos), i * 3);
		for (let x = 0; x < 4; x++)
			boneWeights[i * 4 + x] = data.readUInt8(pos + 12 + x);
		for (let x = 0; x < 4; x++)
			boneIndices[i * 4 + x] = data.readUInt8(pos + 16 + x);
		uvs[i * 2] = data.readFloatLE(pos + 32);
		uvs[i * 2 + 1] = data.readFloatLE(pos + 36);
	}
	return { positions, boneWeights, boneIndices, uvs };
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

function readSkinDetailed(data, verticesCount, materials) {
	const indices = readSkin(data, verticesCount);
	const subMeshesCount = data.readUInt32LE(28);
	const subMeshesOfs = data.readUInt32LE(32);
	const textureUnitsCount = data.readUInt32LE(36);
	const textureUnitsOfs = data.readUInt32LE(40);
	if (subMeshesCount && subMeshesOfs + subMeshesCount * 48 > data.length)
		throw new Error('Invalid skin submesh table.');
	if (textureUnitsCount && textureUnitsOfs + textureUnitsCount * 24 > data.length)
		throw new Error('Invalid skin texture unit table.');

	const blendModesBySubmesh = Array.from({ length: subMeshesCount }, () => []);
	const primaryUnitBySubmesh = new Array(subMeshesCount).fill(null);
	for (let i = 0; i < textureUnitsCount; i++) {
		const pos = textureUnitsOfs + i * 24;
		const skinSectionIndex = data.readUInt16LE(pos + 4);
		const materialIndex = data.readUInt16LE(pos + 10);
		const textureComboIndex = data.readUInt16LE(pos + 16);
		if (skinSectionIndex < subMeshesCount && materialIndex < materials.length) {
			const mat = materials[materialIndex];
			const blendingMode = mat.blendingMode;
			const twoSided = (mat.flags & 0x04) !== 0;
			blendModesBySubmesh[skinSectionIndex].push(blendingMode);
			const isPrintablePass = blendingMode === 0 || blendingMode === 1;
			if (!primaryUnitBySubmesh[skinSectionIndex] || (!primaryUnitBySubmesh[skinSectionIndex].isPrintablePass && isPrintablePass)) {
				primaryUnitBySubmesh[skinSectionIndex] = { textureComboIndex, alphaTest: blendingMode === 1, twoSided, isPrintablePass };
			}
		}
	}

	const subMeshes = new Array(subMeshesCount);
	for (let i = 0; i < subMeshesCount; i++) {
		const pos = subMeshesOfs + i * 48;
		const submeshID = data.readUInt16LE(pos);
		const level = data.readUInt16LE(pos + 2);
		const triangleStart = data.readUInt16LE(pos + 8) + level * 65536;
		const triangleCount = data.readUInt16LE(pos + 10);
		if (triangleStart + triangleCount > indices.length)
			throw new Error('Invalid skin submesh range.');
		const blends = blendModesBySubmesh[i];
		// Printable geometry uses OPAQUE (0) or ALPHA_KEY (1); skip pure glow/additive effects.
		const printable = blends.length === 0 || blends.some(mode => mode === 0 || mode === 1);
		const unit = primaryUnitBySubmesh[i];
		subMeshes[i] = {
			submeshID,
			triangleStart,
			triangleCount,
			printable,
			textureComboIndex: unit ? unit.textureComboIndex : -1,
			alphaTest: unit ? unit.alphaTest : false,
			twoSided: unit ? unit.twoSided : false,
		};
	}

	return { indices, subMeshes };
}

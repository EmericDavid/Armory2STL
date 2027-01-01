/*!
 * Adapted from wow.export (https://github.com/Kruithne/wow.export)
 * src/js/3D/{loaders/M2Generics,loaders/SKELLoader,loaders/ANIMLoader,BoneMapper,renderers/M2RendererGL}.js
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
const CHUNK_SKB1 = 0x31424B53;
const CHUNK_SKPD = 0x44504B53;
const CHUNK_SKS1 = 0x31534B53;
const CHUNK_SKA1 = 0x31414B53;
const CHUNK_AFID = 0x44494641;
const CHUNK_AFM2 = 0x324D4641;
const CHUNK_AFSB = 0x42534641;

const KEY_BONE_NAMES = {
	0: 'ArmL', 1: 'ArmR', 2: 'ShoulderL', 3: 'ShoulderR', 4: 'SpineLow',
	5: 'Waist', 6: 'Head', 7: 'Jaw', 8: 'IndexFingerR', 9: 'MiddleFingerR',
	10: 'PinkyFingerR', 11: 'RingFingerR', 12: 'ThumbR', 13: 'IndexFingerL',
	14: 'MiddleFingerL', 15: 'PinkyFingerL', 16: 'RingFingerL', 17: 'ThumbL',
	26: 'Root', 48: 'Spine2', 49: 'Neck1', 50: 'Neck2', 51: 'Pelvis1',
	52: 'Buckle', 53: 'Chest', 54: 'Main', 59: 'FootL', 60: 'FootR',
	61: 'ElbowR', 62: 'ElbowL', 64: 'HandR', 65: 'HandL',
	66: 'WeaponR', 67: 'WeaponL', 80: 'ForearmR', 81: 'ForearmL',
};

const CRC_BONE_NAMES = {
	3142542542: 'ToeR', 1094736301: 'ToeL', 87406847: 'ChestR', 4282025372: 'ChestL',
	2149808493: 'Neck', 3947676041: 'LegL', 289668330: 'LegR', 133952906: 'WristL',
	1475065404: 'CalfL', 3775641732: 'KneeR', 2917436255: 'CalfR', 453281255: 'KneeL',
	310207871: 'SpineUp', 1236608114: 'Belly', 1756834604: 'HipL', 2461537871: 'HipR',
};

const IDENTITY_MAT4 = new Float32Array([
	1, 0, 0, 0,
	0, 1, 0, 0,
	0, 0, 1, 0,
	0, 0, 0, 1,
]);

export function boneName(boneID, index, crc) {
	if (boneID in KEY_BONE_NAMES)
		return KEY_BONE_NAMES[boneID];
	if (crc in CRC_BONE_NAMES)
		return CRC_BONE_NAMES[crc];
	return 'Bone ' + index;
}

/** @returns {[number, number, number]} */
function readVec3(data, pos) {
	return [data.readFloatLE(pos), data.readFloatLE(pos + 4), data.readFloatLE(pos + 8)];
}

function readCompQuat(data, pos) {
	const out = new Array(4);
	for (let i = 0; i < 4; i++) {
		const s = data.readInt16LE(pos + i * 2);
		out[i] = (s < 0 ? s + 32768 : s - 32767) / 32767;
	}
	const len = Math.hypot(out[0], out[1], out[2], out[3]);
	if (len > 1e-6) {
		out[0] /= len; out[1] /= len; out[2] /= len; out[3] /= len;
	} else {
		out[0] = 0; out[1] = 0; out[2] = 0; out[3] = 1;
	}
	return out;
}

function readTrackArray(data, baseOfs, headerPos, dataType, sequences) {
	const count = data.readUInt32LE(headerPos);
	const arrOfs = data.readUInt32LE(headerPos + 4);
	const values = new Array(count);
	const offsets = new Array(count);

	for (let i = 0; i < count; i++) {
		const entryPos = baseOfs + arrOfs + i * 8;
		const subCount = data.readUInt32LE(entryPos);
		const subOfs = data.readUInt32LE(entryPos + 4);
		offsets[i] = { count: subCount, offset: subOfs };

		// External .anim sequences do not store keyframes inside the M2/SKEL buffer.
		if (sequences && i < sequences.length && (sequences[i].flags & 0x20) === 0) {
			values[i] = [];
			continue;
		}
		values[i] = readTrackValues(data, baseOfs + subOfs, subCount, dataType);
	}
	return { values, offsets };
}

function readTrackValues(buf, start, count, dataType) {
	const elemSize = dataType === 'uint32' ? 4 : dataType === 'float3' ? 12 : dataType === 'compquat' ? 8 : 0;
	if (!count || start < 0 || start + count * elemSize > buf.length)
		return [];
	const arr = new Array(count);
	for (let j = 0; j < count; j++) {
		const p = start + j * elemSize;
		if (dataType === 'uint32')
			arr[j] = buf.readUInt32LE(p);
		else if (dataType === 'float3')
			arr[j] = readVec3(buf, p);
		else if (dataType === 'compquat')
			arr[j] = readCompQuat(buf, p);
	}
	return arr;
}

/**
 * Read an M2Track<T> header (20 bytes) at pos, preserving native Z-up coordinates.
 */
export function readM2Track(data, baseOfs, pos, dataType, sequences) {
	const interpolation = data.readUInt16LE(pos);
	const globalSeq = data.readInt16LE(pos + 2);
	// Global-sequence tracks always live inline in the M2/SKEL buffer, never in external .anim files.
	const trackSequences = globalSeq >= 0 ? null : sequences;
	const ts = readTrackArray(data, baseOfs, pos + 4, 'uint32', trackSequences);
	const val = readTrackArray(data, baseOfs, pos + 12, dataType, trackSequences);
	return {
		interpolation,
		globalSeq,
		timestamps: ts.values,
		values: val.values,
		timestampOffsets: ts.offsets,
		valueOffsets: val.offsets,
		dataType,
	};
}

/**
 * Read M2CompBone records (88 bytes each) preserving native Z-up coordinates.
 */
export function readBones(data, baseOfs, count, startOfs, sequences) {
	const bones = new Array(count);
	for (let i = 0; i < count; i++) {
		const pos = baseOfs + startOfs + i * 88;
		bones[i] = {
			boneID: data.readInt32LE(pos),
			flags: data.readUInt32LE(pos + 4),
			parentBone: data.readInt16LE(pos + 8),
			subMeshID: data.readUInt16LE(pos + 10),
			boneNameCRC: data.readUInt32LE(pos + 12),
			translation: readM2Track(data, baseOfs, pos + 16, 'float3', sequences),
			rotation: readM2Track(data, baseOfs, pos + 36, 'compquat', sequences),
			scale: readM2Track(data, baseOfs, pos + 56, 'float3', sequences),
			pivot: readVec3(data, pos + 76),
		};
	}
	return bones;
}

/**
 * Read M2Sequence records (64 bytes each).
 */
export function readSequences(data, baseOfs, count, startOfs) {
	const animations = new Array(count);
	for (let i = 0; i < count; i++) {
		const pos = baseOfs + startOfs + i * 64;
		animations[i] = {
			id: data.readUInt16LE(pos),
			variationIndex: data.readUInt16LE(pos + 2),
			duration: data.readUInt32LE(pos + 4),
			flags: data.readUInt32LE(pos + 12),
			aliasNext: data.readUInt16LE(pos + 62),
		};
	}
	return animations;
}

/**
 * Read M2Attachment records (40 bytes each) preserving native Z-up coordinates.
 */
export function readAttachments(data, baseOfs, count, startOfs) {
	const attachments = new Array(count);
	for (let i = 0; i < count; i++) {
		const pos = baseOfs + startOfs + i * 40;
		attachments[i] = {
			id: data.readUInt32LE(pos),
			bone: data.readUInt16LE(pos + 4),
			position: readVec3(data, pos + 8),
		};
	}
	return attachments;
}

/**
 * Parse AFID chunk entries (8 bytes each).
 */
export function readAFID(data, start, size) {
	const count = Math.floor(size / 8);
	const entries = new Array(count);
	for (let i = 0; i < count; i++) {
		const pos = start + i * 8;
		entries[i] = {
			animID: data.readUInt16LE(pos),
			subAnimID: data.readUInt16LE(pos + 2),
			fileDataID: data.readUInt32LE(pos + 4),
		};
	}
	return entries;
}

/**
 * Parse a .skel file (SKB1, SKS1, SKA1, SKPD, AFID) keeping native Z-up coordinates.
 */
export function parseSkel(data) {
	let skb1Ofs = -1;
	let ska1Ofs = -1;
	let parentSkelFileID = 0;
	let globalLoops = [];
	let animations = [];
	let animFileIDs = [];

	for (let pos = 0; pos < data.length;) {
		const chunkID = data.readUInt32LE(pos);
		const chunkSize = data.readUInt32LE(pos + 4);
		const body = pos + 8;
		const next = body + chunkSize;
		if (next > data.length)
			throw new Error('Truncated SKEL chunk.');

		switch (chunkID) {
			case CHUNK_SKB1: skb1Ofs = body; break;
			case CHUNK_SKA1: ska1Ofs = body; break;
			case CHUNK_SKPD:
				if (chunkSize >= 12)
					parentSkelFileID = data.readUInt32LE(body + 8);
				break;
			case CHUNK_SKS1: {
				const loopCount = data.readUInt32LE(body);
				const loopOfs = data.readUInt32LE(body + 4);
				globalLoops = Array.from({ length: loopCount }, (_, i) => data.readInt32LE(body + loopOfs + i * 4));
				const animCount = data.readUInt32LE(body + 8);
				const animOfs = data.readUInt32LE(body + 12);
				animations = readSequences(data, body, animCount, animOfs);
				break;
			}
			case CHUNK_AFID:
				animFileIDs = readAFID(data, body, chunkSize);
				break;
		}
		pos = next;
	}

	let bones = [];
	if (skb1Ofs >= 0) {
		const boneCount = data.readUInt32LE(skb1Ofs);
		const boneOfs = data.readUInt32LE(skb1Ofs + 4);
		bones = readBones(data, skb1Ofs, boneCount, boneOfs, animations);
	}

	let attachments = [];
	if (ska1Ofs >= 0) {
		const attCount = data.readUInt32LE(ska1Ofs);
		const attOfs = data.readUInt32LE(ska1Ofs + 4);
		attachments = readAttachments(data, ska1Ofs, attCount, attOfs);
	}

	return { bones, animations, attachments, globalLoops, parentSkelFileID, animFileIDs };
}

function parseAnimData(data, isChunked) {
	if (!isChunked)
		return data;
	let afm2 = null;
	let afsb = null;
	for (let pos = 0; pos < data.length;) {
		if (pos + 8 > data.length)
			break;
		const chunkID = data.readUInt32LE(pos);
		const chunkSize = data.readUInt32LE(pos + 4);
		const body = pos + 8;
		const next = body + chunkSize;
		if (next > data.length)
			break;
		if (chunkID === CHUNK_AFM2) afm2 = data.subarray(body, next);
		else if (chunkID === CHUNK_AFSB) afsb = data.subarray(body, next);
		pos = next;
	}
	return afsb ?? afm2 ?? data;
}

function patchTrack(track, animIndex, animBuf) {
	if (track.globalSeq >= 0)
		return;
	const tsInfo = track.timestampOffsets?.[animIndex];
	const valInfo = track.valueOffsets?.[animIndex];
	if (!tsInfo || !valInfo)
		return;
	track.timestamps[animIndex] = readTrackValues(animBuf, tsInfo.offset, tsInfo.count, 'uint32');
	track.values[animIndex] = readTrackValues(animBuf, valInfo.offset, valInfo.count, track.dataType);
}

/**
 * Resolve and load a model's skeleton (child + optional parent .skel, or inline M2 bones).
 */
export async function loadSkeleton(getFile, m2) {
	if (!m2.skeletonFileID) {
		return {
			bones: m2.bones,
			animations: m2.animations,
			attachments: m2.attachments,
			animSource: m2,
			childSkel: null,
			isChunkedAnim: (m2.flags & 0x200000) !== 0,
		};
	}

	const skel = parseSkel(await getFile(m2.skeletonFileID));
	if (skel.parentSkelFileID > 0) {
		const parent = parseSkel(await getFile(skel.parentSkelFileID));
		return {
			bones: skel.bones.length ? skel.bones : parent.bones,
			animations: parent.animations,
			attachments: parent.attachments.length ? parent.attachments : skel.attachments,
			animSource: parent,
			childSkel: skel,
			isChunkedAnim: true,
		};
	}
	return {
		bones: skel.bones,
		animations: skel.animations,
		attachments: skel.attachments.length ? skel.attachments : m2.attachments,
		animSource: skel,
		childSkel: null,
		isChunkedAnim: true,
	};
}

function resolveAlias(animations, index) {
	let current = index;
	const seen = new Set();
	while (current >= 0 && current < animations.length && (animations[current].flags & 0x40) !== 0) {
		if (seen.has(current))
			break;
		seen.add(current);
		current = animations[current].aliasNext;
	}
	return current;
}

/**
 * Evaluate world bone matrices for the first frame (t = 0) of the Stand animation (ID 0).
 * Loads an external .anim file if Stand is not stored inline.
 */
export async function evaluateStandFrame0(getFile, rig) {
	const { bones, animSource, childSkel, isChunkedAnim } = rig;
	const boneCount = bones.length;
	const matrices = new Float32Array(boneCount * 16);
	for (let i = 0; i < boneCount; i++)
		matrices.set(IDENTITY_MAT4, i * 16);
	if (boneCount === 0)
		return matrices;

	// Pick Stand (id 0, variation 0), checking child skeleton overrides that carry bones first.
	let source = animSource;
	let animIndex = -1;
	if (childSkel?.bones?.length && childSkel?.animations?.length) {
		animIndex = childSkel.animations.findIndex(a => a.id === 0 && a.variationIndex === 0);
		if (animIndex >= 0)
			source = childSkel;
	}
	if (animIndex < 0 && animSource.animations?.length) {
		animIndex = animSource.animations.findIndex(a => a.id === 0 && a.variationIndex === 0);
		if (animIndex < 0)
			animIndex = animSource.animations.findIndex(a => a.id === 0);
	}
	if (animIndex < 0)
		return matrices;

	const animBones = source.bones?.length ? source.bones : bones;
	const resolvedIndex = resolveAlias(source.animations, animIndex);
	const anim = source.animations[resolvedIndex];
	if (anim && (anim.flags & 0x20) === 0 && source.animFileIDs?.length) {
		const entry = source.animFileIDs.find(e => e.animID === anim.id && e.subAnimID === anim.variationIndex);
		if (entry && entry.fileDataID > 0) {
			try {
				const raw = await getFile(entry.fileDataID);
				const animBuf = parseAnimData(raw, isChunkedAnim);
				for (const bone of animBones) {
					patchTrack(bone.translation, resolvedIndex, animBuf);
					patchTrack(bone.rotation, resolvedIndex, animBuf);
					patchTrack(bone.scale, resolvedIndex, animBuf);
				}
			} catch {
				// Leave missing external .anim at bind pose rather than failing assembly.
			}
		}
	}

	const calculated = new Uint8Array(boneCount);
	const local = new Float32Array(16);
	const tmp = new Float32Array(16);
	const step = new Float32Array(16);

	function trackValueAt0(track, seqIdx) {
		if (!track?.values?.length)
			return null;
		const idx = track.globalSeq >= 0 ? 0 : seqIdx;
		const vals = track.values[idx];
		if (!vals?.length)
			return null;
		return vals[0];
	}

	function calcBone(idx) {
		if (calculated[idx])
			return;
		calculated[idx] = 1;
		const bone = bones[idx];
		const parentIdx = bone.parentBone;
		if (parentIdx >= 0 && parentIdx < boneCount && calculated[parentIdx] !== 1)
			calcBone(parentIdx);

		const animBone = animBones[idx];
		const t = trackValueAt0(animBone?.translation, resolvedIndex);
		const r = trackValueAt0(animBone?.rotation, resolvedIndex);
		const s = trackValueAt0(animBone?.scale, resolvedIndex);

		local.set(IDENTITY_MAT4);
		if (t || r || s) {
			const [px, py, pz] = bone.pivot;
			mat4FromTranslation(local, px, py, pz);
			if (t) {
				mat4FromTranslation(step, t[0], t[1], t[2]);
				mat4Multiply(tmp, local, step);
				local.set(tmp);
			}
			if (r) {
				mat4FromQuat(step, r[0], r[1], r[2], r[3]);
				mat4Multiply(tmp, local, step);
				local.set(tmp);
			}
			if (s) {
				mat4FromScale(step, s[0], s[1], s[2]);
				mat4Multiply(tmp, local, step);
				local.set(tmp);
			}
			mat4FromTranslation(step, -px, -py, -pz);
			mat4Multiply(tmp, local, step);
			local.set(tmp);
		}

		const ofs = idx * 16;
		if (parentIdx >= 0 && parentIdx < boneCount && calculated[parentIdx] === 2) {
			const parentOfs = parentIdx * 16;
			mat4Multiply(matrices.subarray(ofs, ofs + 16), matrices.subarray(parentOfs, parentOfs + 16), local);
		} else {
			matrices.set(local, ofs);
		}
		calculated[idx] = 2;
	}

	for (let i = 0; i < boneCount; i++)
		calcBone(i);

	return matrices;
}

/**
 * Match a skinned customization model's bones to the character skeleton by pivot
 * position and boneNameCRC, falling back to pivot only.
 */
export function buildBoneRemap(collectionBones, charBones) {
	const epsilon = 0.0001;
	const remap = new Int32Array(collectionBones.length);
	for (let i = 0; i < collectionBones.length; i++) {
		const cb = collectionBones[i];
		const [cx, cy, cz] = cb.pivot;
		let found = -1;
		for (let j = 0; j < charBones.length; j++) {
			const hb = charBones[j];
			const [hx, hy, hz] = hb.pivot;
			if (Math.abs(cx - hx) < epsilon && Math.abs(cy - hy) < epsilon && Math.abs(cz - hz) < epsilon
				&& cb.boneNameCRC === hb.boneNameCRC) {
				found = j;
				break;
			}
		}
		if (found < 0) {
			for (let j = 0; j < charBones.length; j++) {
				const [hx, hy, hz] = charBones[j].pivot;
				if (Math.abs(cx - hx) < epsilon && Math.abs(cy - hy) < epsilon && Math.abs(cz - hz) < epsilon) {
					found = j;
					break;
				}
			}
		}
		remap[i] = found >= 0 ? found : Math.min(i, Math.max(0, charBones.length - 1));
	}
	return remap;
}

/**
 * Bake world bone matrices into vertex positions, returning a new Float32Array.
 */
export function skinVertices(positions, boneIndices, boneWeights, boneMatrices, boneRemap = null) {
	const vertexCount = positions.length / 3;
	const out = new Float32Array(positions.length);
	const remappedIndices = boneRemap ? new Uint16Array(boneIndices.length) : boneIndices;

	for (let i = 0; i < vertexCount; i++) {
		const vi = i * 3;
		const bi = i * 4;
		const vx = positions[vi], vy = positions[vi + 1], vz = positions[vi + 2];
		let ox = 0, oy = 0, oz = 0, totalWeight = 0;

		for (let j = 0; j < 4; j++) {
			const rawIdx = boneIndices[bi + j];
			const boneIdx = boneRemap && rawIdx < boneRemap.length ? boneRemap[rawIdx] : rawIdx;
			if (boneRemap)
				remappedIndices[bi + j] = boneIdx;

			const w = boneWeights[bi + j] / 255;
			if (w === 0)
				continue;
			const mo = boneIdx * 16;
			if (mo + 16 > boneMatrices.length)
				continue;
			ox += (boneMatrices[mo] * vx + boneMatrices[mo + 4] * vy + boneMatrices[mo + 8] * vz + boneMatrices[mo + 12]) * w;
			oy += (boneMatrices[mo + 1] * vx + boneMatrices[mo + 5] * vy + boneMatrices[mo + 9] * vz + boneMatrices[mo + 13]) * w;
			oz += (boneMatrices[mo + 2] * vx + boneMatrices[mo + 6] * vy + boneMatrices[mo + 10] * vz + boneMatrices[mo + 14]) * w;
			totalWeight += w;
		}

		if (totalWeight > 0) {
			out[vi] = ox / totalWeight;
			out[vi + 1] = oy / totalWeight;
			out[vi + 2] = oz / totalWeight;
		} else {
			out[vi] = vx;
			out[vi + 1] = vy;
			out[vi + 2] = vz;
		}
	}
	return { positions: out, boneIndices: remappedIndices };
}

function mat4FromTranslation(out, x, y, z) {
	out.set(IDENTITY_MAT4);
	out[12] = x; out[13] = y; out[14] = z;
}

function mat4FromScale(out, x, y, z) {
	out.set(IDENTITY_MAT4);
	out[0] = x; out[5] = y; out[10] = z;
}

function mat4FromQuat(out, x, y, z, w) {
	const x2 = x + x, y2 = y + y, z2 = z + z;
	const xx = x * x2, xy = x * y2, xz = x * z2;
	const yy = y * y2, yz = y * z2, zz = z * z2;
	const wx = w * x2, wy = w * y2, wz = w * z2;

	out[0] = 1 - (yy + zz); out[1] = xy + wz; out[2] = xz - wy; out[3] = 0;
	out[4] = xy - wz; out[5] = 1 - (xx + zz); out[6] = yz + wx; out[7] = 0;
	out[8] = xz + wy; out[9] = yz - wx; out[10] = 1 - (xx + yy); out[11] = 0;
	out[12] = 0; out[13] = 0; out[14] = 0; out[15] = 1;
}

function mat4Multiply(out, a, b) {
	const a00 = a[0], a01 = a[1], a02 = a[2], a03 = a[3];
	const a10 = a[4], a11 = a[5], a12 = a[6], a13 = a[7];
	const a20 = a[8], a21 = a[9], a22 = a[10], a23 = a[11];
	const a30 = a[12], a31 = a[13], a32 = a[14], a33 = a[15];

	let b0 = b[0], b1 = b[1], b2 = b[2], b3 = b[3];
	out[0] = b0 * a00 + b1 * a10 + b2 * a20 + b3 * a30;
	out[1] = b0 * a01 + b1 * a11 + b2 * a21 + b3 * a31;
	out[2] = b0 * a02 + b1 * a12 + b2 * a22 + b3 * a32;
	out[3] = b0 * a03 + b1 * a13 + b2 * a23 + b3 * a33;

	b0 = b[4]; b1 = b[5]; b2 = b[6]; b3 = b[7];
	out[4] = b0 * a00 + b1 * a10 + b2 * a20 + b3 * a30;
	out[5] = b0 * a01 + b1 * a11 + b2 * a21 + b3 * a31;
	out[6] = b0 * a02 + b1 * a12 + b2 * a22 + b3 * a32;
	out[7] = b0 * a03 + b1 * a13 + b2 * a23 + b3 * a33;

	b0 = b[8]; b1 = b[9]; b2 = b[10]; b3 = b[11];
	out[8] = b0 * a00 + b1 * a10 + b2 * a20 + b3 * a30;
	out[9] = b0 * a01 + b1 * a11 + b2 * a21 + b3 * a31;
	out[10] = b0 * a02 + b1 * a12 + b2 * a22 + b3 * a32;
	out[11] = b0 * a03 + b1 * a13 + b2 * a23 + b3 * a33;

	b0 = b[12]; b1 = b[13]; b2 = b[14]; b3 = b[15];
	out[12] = b0 * a00 + b1 * a10 + b2 * a20 + b3 * a30;
	out[13] = b0 * a01 + b1 * a11 + b2 * a21 + b3 * a31;
	out[14] = b0 * a02 + b1 * a12 + b2 * a22 + b3 * a32;
	out[15] = b0 * a03 + b1 * a13 + b2 * a23 + b3 * a33;
}

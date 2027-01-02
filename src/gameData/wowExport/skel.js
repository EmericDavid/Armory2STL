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
import { animationName } from './animMapper.js';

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
 * Rotate native M2 Z-up (+X forward, +Y left, +Z up) by -90 deg around Z
 * into print/preview Z-up (-Y forward, +X left, +Z up).
 * @param {[number, number, number]} vec
 * @returns {[number, number, number]}
 */
export function faceFront([x, y, z]) {
	return [y, -x, z];
}

function faceFrontQuat([x, y, z, w]) {
	return [y, -x, z, w];
}

function faceFrontScale([x, y, z]) {
	return [y, x, z];
}

function collectPrimarySequences(rig) {
	const byId = new Map();

	const addFrom = (source, allowReplace) => {
		const list = source?.animations;
		if (!list?.length)
			return;
		const bestInSource = new Map();
		for (let i = 0; i < list.length; i++) {
			const anim = list[i];
			const prev = bestInSource.get(anim.id);
			if (!prev || anim.variationIndex < prev.anim.variationIndex)
				bestInSource.set(anim.id, { anim, source, index: i });
		}
		for (const [id, entry] of bestInSource) {
			const existing = byId.get(id);
			if (!existing || (allowReplace && entry.anim.variationIndex <= existing.anim.variationIndex))
				byId.set(id, entry);
		}
	};

	addFrom(rig.animSource, false);
	if (rig.childSkel?.bones?.length && rig.childSkel?.animations?.length)
		addFrom(rig.childSkel, true);

	return byId;
}

/**
 * List the unique animations available on a rig, naming them via AnimMapper and
 * marking those stored in external .anim files. Child skeleton overrides replace
 * parent entries with the same animation ID.
 * @returns {import('../provider').AnimationClip[]}
 */
export function listRigAnimations(rig) {
	const byId = collectPrimarySequences(rig);
	const clips = [];
	for (const { anim, source, index } of byId.values()) {
		const resolvedIdx = resolveAlias(source.animations, index);
		const resolved = source.animations[resolvedIdx] ?? anim;
		clips.push({
			id: anim.id,
			name: animationName(anim.id),
			durationMs: resolved.duration || anim.duration,
			external: (resolved.flags & 0x20) === 0,
		});
	}
	clips.sort((a, b) => {
		if (a.id === 0 && b.id !== 0) return -1;
		if (b.id === 0 && a.id !== 0) return 1;
		return a.name.localeCompare(b.name, 'en') || (a.id - b.id);
	});
	return clips;
}

async function ensureSequenceLoaded(getFile, source, animIndex, isChunkedAnim) {
	const anim = source.animations?.[animIndex];
	if (!anim || (anim.flags & 0x20) !== 0)
		return;
	source._patchedAnims ??= new Set();
	if (source._patchedAnims.has(animIndex))
		return;
	source._animLoads ??= new Map();
	const pending = source._animLoads.get(animIndex);
	if (pending) {
		await pending;
		return;
	}

	const load = (async () => {
		const entry = source.animFileIDs?.find(e => e.animID === anim.id && e.subAnimID === anim.variationIndex);
		if (entry && entry.fileDataID > 0) {
			const raw = await getFile(entry.fileDataID);
			const animBuf = parseAnimData(raw, isChunkedAnim);
			const animBones = source.bones || [];
			for (const bone of animBones) {
				patchTrack(bone.translation, animIndex, animBuf);
				patchTrack(bone.rotation, animIndex, animBuf);
				patchTrack(bone.scale, animIndex, animBuf);
			}
		}
		source._patchedAnims.add(animIndex);
	})();

	source._animLoads.set(animIndex, load);
	try {
		await load;
	} finally {
		source._animLoads.delete(animIndex);
	}
}

function extractTrack(track, seqIdx, globalLoops, convert) {
	if (!track?.timestamps?.length || !track?.values?.length)
		return undefined;
	const isGlobal = track.globalSeq >= 0;
	const idx = isGlobal ? 0 : seqIdx;
	const timestamps = track.timestamps[idx];
	const values = track.values[idx];
	if (!timestamps?.length || !values?.length)
		return undefined;
	const out = {
		interpolation: track.interpolation === 0 ? 'step' : 'linear',
		timestamps,
		values: values.map(convert),
	};
	if (isGlobal) {
		const loop = globalLoops?.[track.globalSeq];
		if (loop > 0)
			out.loopDurationMs = loop;
	}
	return out;
}

/**
 * Lazily load and convert per-bone animation tracks for an animation ID into
 * Game Model space (yards, Z up, -Y forward), reading external .anim files on
 * demand and caching both the raw .anim patch and the converted tracks.
 * @returns {Promise<Array<import('../provider').BoneAnimationTrack | undefined>>}
 */
export async function loadRigAnimationTracks(getFile, rig, animationId) {
	rig._trackCache ??= new Map();
	const cached = rig._trackCache.get(animationId);
	if (cached)
		return cached;

	const primarySequences = collectPrimarySequences(rig);
	const entry = primarySequences.get(animationId);
	if (!entry)
		throw new Error(`Animation ID ${animationId} is missing from this Character.`);

	const { source, index } = entry;
	const resolvedIndex = resolveAlias(source.animations, index);
	await ensureSequenceLoaded(getFile, source, resolvedIndex, rig.isChunkedAnim);

	const standEntry = primarySequences.get(0);
	const standSource = standEntry?.source ?? null;
	const standResolved = standEntry ? resolveAlias(standSource.animations, standEntry.index) : -1;
	const sameAsStand = standSource === source && standResolved === resolvedIndex;
	if (standSource && standResolved >= 0 && !sameAsStand) {
		try {
			await ensureSequenceLoaded(getFile, standSource, standResolved, rig.isChunkedAnim);
		} catch {
			// Ignore missing external Stand when only checking optional scale fallback.
		}
	}

	const animBones = source.bones?.length ? source.bones : rig.bones;
	const standBones = standSource ? (standSource.bones?.length ? standSource.bones : rig.bones) : null;
	const globalLoops = source.globalLoops || [];
	const tracks = new Array(rig.bones.length);

	for (let i = 0; i < rig.bones.length; i++) {
		const animBone = animBones[i];
		if (!animBone)
			continue;
		const translation = extractTrack(animBone.translation, resolvedIndex, globalLoops, faceFront);
		const rotation = extractTrack(animBone.rotation, resolvedIndex, globalLoops, faceFrontQuat);
		const scale = extractTrack(animBone.scale, resolvedIndex, globalLoops, faceFrontScale);
		let fallbackScale;
		if (!scale && standBones && standResolved >= 0 && !sameAsStand) {
			const standBone = standBones[i];
			if (standBone?.scale?.globalSeq < 0) {
				const standVals = standBone.scale.values?.[standResolved];
				if (standVals?.length)
					fallbackScale = faceFrontScale(standVals[0]);
			}
		}
		if (translation || rotation || scale || fallbackScale) {
			const boneTrack = {};
			if (translation) boneTrack.translation = translation;
			if (rotation) boneTrack.rotation = rotation;
			if (scale) boneTrack.scale = scale;
			if (fallbackScale) boneTrack.fallbackScale = fallbackScale;
			tracks[i] = boneTrack;
		}
	}

	rig._trackCache.set(animationId, tracks);
	return tracks;
}

/**
 * Remap a skinned collection model's bone indices onto the Character's skeleton.
 */
export function remapBoneIndices(boneIndices, boneRemap) {
	const out = new Uint16Array(boneIndices.length);
	for (let i = 0; i < boneIndices.length; i++) {
		const rawIdx = boneIndices[i];
		out[i] = rawIdx < boneRemap.length ? boneRemap[rawIdx] : rawIdx;
	}
	return out;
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

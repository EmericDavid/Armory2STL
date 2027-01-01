/*!
 * Adapted from wow.export (https://github.com/Kruithne/wow.export)
 * src/js/db/caches/{DBCharacterCustomization,DBCreatures}.js
 * src/js/ui/character-appearance.js
 * src/js/modules/tab_characters.js
 * src/js/3D/exporters/CharacterExporter.js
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
import { loadRiggedM2 } from './m2.js';
import { boneName, buildBoneRemap, evaluateStandFrame0, loadSkeleton, skinVertices } from './skel.js';
import { readWDC, readWDCHeader } from './wdc.js';

const BODY_TYPE_NAMES = { 0: 'Body 1', 1: 'Body 2' };
const ANIM_NAMES = {
	0: 'Stand', 1: 'Death', 2: 'Spell', 3: 'Stop', 4: 'Walk', 5: 'Run',
	91: 'Mount', 94: 'MountSpecial',
};

/**
 * Rotate native M2 Z-up (+X forward, +Y left, +Z up) by -90 deg around Z
 * into print/preview Z-up (-Y forward, +X left, +Z up).
 * @param {[number, number, number]} vec
 * @returns {[number, number, number]}
 */
function faceFront([x, y, z]) {
	return [y, -x, z];
}

/**
 * Compact visible printable submeshes into a single indexed GameModelMesh,
 * omitting unused vertices so downstream remeshing only touches active geometry.
 */
function extractVisibleMesh(m2, posedPositions, boneIndices, isVisible) {
	const { indices: skinIndices, subMeshes } = m2.skin;
	const chosenSubmeshes = [];
	let triIndexCount = 0;

	for (let i = 0; i < subMeshes.length; i++) {
		const sub = subMeshes[i];
		if (!sub.printable || !sub.triangleCount || !isVisible(sub, i))
			continue;
		chosenSubmeshes.push(sub);
		triIndexCount += sub.triangleCount;
	}
	if (triIndexCount === 0)
		return null;

	const vertexCount = posedPositions.length / 3;
	const remap = new Int32Array(vertexCount).fill(-1);
	const outIndices = new Uint32Array(triIndexCount);
	const usedVertices = [];
	let cursor = 0;

	for (const sub of chosenSubmeshes) {
		const end = sub.triangleStart + sub.triangleCount;
		for (let t = sub.triangleStart; t < end; t++) {
			const v = skinIndices[t];
			let mapped = remap[v];
			if (mapped < 0) {
				mapped = usedVertices.length;
				remap[v] = mapped;
				usedVertices.push(v);
			}
			outIndices[cursor++] = mapped;
		}
	}

	const count = usedVertices.length;
	const positions = new Float32Array(count * 3);
	const outBoneIndices = boneIndices instanceof Uint16Array ? new Uint16Array(count * 4) : new Uint8Array(count * 4);
	const outBoneWeights = new Uint8Array(count * 4);

	for (let i = 0; i < count; i++) {
		const src = usedVertices[i];
		const sp = src * 3;
		const dp = i * 3;
		positions[dp] = posedPositions[sp + 1];
		positions[dp + 1] = -posedPositions[sp];
		positions[dp + 2] = posedPositions[sp + 2];

		const sb = src * 4;
		const db = i * 4;
		for (let j = 0; j < 4; j++) {
			outBoneIndices[db + j] = boneIndices[sb + j];
			outBoneWeights[db + j] = m2.boneWeights[sb + j];
		}
	}

	return { positions, indices: outIndices, boneIndices: outBoneIndices, boneWeights: outBoneWeights };
}

/**
 * Load character race, model and customization tables from CASC using runtime
 * WoWDBDefs table layouts.
 *
 * @param {((fdid: number, options?: { partialDecrypt?: boolean, allowRemoteFallback?: boolean }) => Promise<Buffer>) & { version?: string }} getFile
 * @param {{ fileDataId(table: string): Promise<number>, schema(table: string, build: string, hash: string): Promise<import('./dbd.js').DbdField[]> }} dbDefs
 * @returns {Promise<{
 *   listRaces(): import('../provider').PlayableRace[],
 *   listCustomizations(raceId: number, bodyType: import('../../core/design').BodyType): import('../provider').CustomizationOption[],
 *   assembleCharacter(character: import('../../core/design').Character): Promise<import('../provider').GameModel>,
 * }>}
 */
export async function loadCharacterTables(getFile, dbDefs) {
	const buildVersion = getFile.version || '';

	async function readTable(tableName) {
		const fdid = await dbDefs.fileDataId(tableName);
		const data = await getFile(fdid, { partialDecrypt: true, allowRemoteFallback: true });
		const { layoutHash } = readWDCHeader(data);
		const schema = await dbDefs.schema(tableName, buildVersion, layoutHash);
		return readWDC(data, schema);
	}

	const [
		chrRaces,
		chrRaceXModel,
		chrModel,
		creatureDisplayInfo,
		creatureModelData,
		custOptions,
		custChoices,
		custElements,
		custGeosets,
		custSkinnedModels,
		custCondModels,
	] = await Promise.all([
		readTable('ChrRaces'),
		readTable('ChrRaceXChrModel'),
		readTable('ChrModel'),
		readTable('CreatureDisplayInfo'),
		readTable('CreatureModelData'),
		readTable('ChrCustomizationOption'),
		readTable('ChrCustomizationChoice'),
		readTable('ChrCustomizationElement'),
		readTable('ChrCustomizationGeoset'),
		readTable('ChrCustomizationSkinnedModel'),
		readTable('ChrCustomizationCondModel'),
	]);

	// CreatureModelData -> FileDataID, CreatureDisplayInfo -> FileDataID
	const modelDataToFdid = new Map();
	for (const [id, row] of creatureModelData) {
		if (row.FileDataID > 0)
			modelDataToFdid.set(id, row.FileDataID);
	}
	const displayToFdid = new Map();
	for (const [id, row] of creatureDisplayInfo) {
		const fdid = modelDataToFdid.get(row.ModelID);
		if (fdid !== undefined)
			displayToFdid.set(id, fdid);
	}

	// ChrModel -> FileDataID
	const modelToFdid = new Map();
	for (const [id, row] of chrModel) {
		const fdid = displayToFdid.get(row.DisplayID);
		if (fdid !== undefined)
			modelToFdid.set(id, fdid);
	}

	// ChrRaceXChrModel: raceId -> Map<sex, chrModelId>
	const raceModels = new Map();
	for (const row of chrRaceXModel.values()) {
		if (row.Sex !== 0 && row.Sex !== 1)
			continue;
		if (!modelToFdid.has(row.ChrModelID))
			continue;
		if (!raceModels.has(row.ChrRacesID))
			raceModels.set(row.ChrRacesID, new Map());
		raceModels.get(row.ChrRacesID).set(row.Sex, row.ChrModelID);
	}

	// Choices grouped by option, sorted by UI order
	const choicesByOption = new Map();
	for (const [id, row] of custChoices) {
		let list = choicesByOption.get(row.ChrCustomizationOptionID);
		if (!list) {
			list = [];
			choicesByOption.set(row.ChrCustomizationOptionID, list);
		}
		list.push(row);
	}
	for (const list of choicesByOption.values()) {
		list.sort((a, b) => (a.UiOrderIndex - b.UiOrderIndex) || (a.OrderIndex - b.OrderIndex) || (a.ID - b.ID));
	}

	// Options grouped by ChrModelID, sorted by OrderIndex
	const optionsByModel = new Map();
	for (const row of custOptions.values()) {
		const rawChoices = choicesByOption.get(row.ID);
		if (!rawChoices?.length)
			continue;
		let list = optionsByModel.get(row.ChrModelID);
		if (!list) {
			list = [];
			optionsByModel.set(row.ChrModelID, list);
		}
		list.push({ row, rawChoices });
	}
	for (const [modelId, list] of optionsByModel) {
		list.sort((a, b) => (a.row.OrderIndex - b.row.OrderIndex) || (a.row.ID - b.row.ID));
		optionsByModel.set(modelId, list.map(({ row, rawChoices }) => {
			const choices = rawChoices.map((choice, index) => ({
				id: choice.ID,
				name: (choice.Name_lang && choice.Name_lang.trim()) ? choice.Name_lang.trim() : `Choice ${index + 1}`,
			}));
			return {
				id: row.ID,
				name: (row.Name_lang && row.Name_lang.trim()) ? row.Name_lang.trim() : `Option ${row.OrderIndex + 1}`,
				defaultChoiceId: (row.Flags & 0x20) === 0 ? choices[0].id : null,
				choices,
			};
		}));
	}

	// Customization elements per choice
	const choiceGeosets = new Map();
	const choiceSkinnedModels = new Map();
	const choiceCondModels = new Map();

	for (const row of custElements.values()) {
		const choiceId = row.ChrCustomizationChoiceID;
		const related = row.RelatedChrCustomizationChoiceID || 0;

		if (row.ChrCustomizationGeosetID) {
			const geo = custGeosets.get(row.ChrCustomizationGeosetID);
			if (geo) {
				let list = choiceGeosets.get(choiceId);
				if (!list) { list = []; choiceGeosets.set(choiceId, list); }
				list.push({ geosetType: geo.GeosetType, geosetId: geo.GeosetID, related });
			}
		}

		if (row.ChrCustomizationSkinnedModelID) {
			const sm = custSkinnedModels.get(row.ChrCustomizationSkinnedModelID);
			if (sm && sm.CollectionsFileDataID > 0) {
				let list = choiceSkinnedModels.get(choiceId);
				if (!list) { list = []; choiceSkinnedModels.set(choiceId, list); }
				list.push({
					fileDataId: sm.CollectionsFileDataID,
					geosetType: sm.GeosetType,
					geosetId: sm.GeosetID,
					related,
				});
			}
		}

		if (row.ChrCustomizationCondModelID) {
			const cm = custCondModels.get(row.ChrCustomizationCondModelID);
			const fdid = cm ? modelDataToFdid.get(cm.CreatureModelDataID) : undefined;
			if (fdid !== undefined) {
				let list = choiceCondModels.get(choiceId);
				if (!list) { list = []; choiceCondModels.set(choiceId, list); }
				list.push({ fileDataId: fdid, related });
			}
		}
	}

	// Build deduplicated playable race list (English names), including altered forms
	// such as Dracthyr Visage referenced by UnalteredVisualRaceID.
	const playableRaces = buildPlayableRaces(chrRaces, raceModels);

	function resolveModel(raceId, bodyType) {
		const models = raceModels.get(raceId);
		if (!models)
			throw new Error(`Character race ID ${raceId} is missing from the game data.`);
		const modelId = models.get(bodyType);
		if (modelId === undefined)
			throw new Error(`Character body type ${bodyType} for race ID ${raceId} is missing from the game data.`);
		const fileDataId = modelToFdid.get(modelId);
		if (fileDataId === undefined)
			throw new Error(`Character Game Model ${modelId} for race ID ${raceId} is unavailable.`);
		return { modelId, fileDataId };
	}

	function listRaces() {
		return playableRaces;
	}

	function listCustomizations(raceId, bodyType) {
		const { modelId } = resolveModel(raceId, bodyType);
		return optionsByModel.get(modelId) || [];
	}

	async function assembleCharacter({ raceId, bodyType, choices = [] }) {
		const { modelId, fileDataId: defaultFileDataId } = resolveModel(raceId, bodyType);
		const options = optionsByModel.get(modelId) || [];

		const optionByChoice = new Map();
		for (const opt of options) {
			for (const ch of opt.choices)
				optionByChoice.set(ch.id, opt.id);
		}

		// Validate caller-supplied choice IDs; never silently drop unknown or conflicting IDs.
		const userByOption = new Map();
		for (const choiceId of choices) {
			const optionId = optionByChoice.get(choiceId);
			if (optionId === undefined)
				throw new Error(`Character customization choice ID ${choiceId} is missing for race ID ${raceId} body type ${bodyType}.`);
			const previous = userByOption.get(optionId);
			if (previous !== undefined && previous !== choiceId)
				throw new Error(`Character customization choice IDs ${previous} and ${choiceId} apply to the same option.`);
			userByOption.set(optionId, choiceId);
		}

		// Start with model defaults, then overlay explicit choices.
		const activeByOption = new Map();
		for (const opt of options) {
			if (userByOption.has(opt.id))
				activeByOption.set(opt.id, userByOption.get(opt.id));
			else if (opt.defaultChoiceId !== null)
				activeByOption.set(opt.id, opt.defaultChoiceId);
		}
		const activeChoiceIds = new Set(activeByOption.values());

		// Conditional model swap (e.g. Upright Orc).
		let targetFileDataId = defaultFileDataId;
		for (const choiceId of activeChoiceIds) {
			const conds = choiceCondModels.get(choiceId);
			if (!conds) continue;
			const hit = conds.find(c => c.related === 0 || activeChoiceIds.has(c.related));
			if (hit) {
				targetFileDataId = hit.fileDataId;
				break;
			}
		}

		// Collect active skinned customization models (e.g. DH horns/blindfolds, Mechagnome limbs, Dracthyr jewelry).
		const neededSkinned = new Map();
		const skinnedGroups = new Set();
		for (const choiceId of activeChoiceIds) {
			const entries = choiceSkinnedModels.get(choiceId);
			if (!entries) continue;
			for (const entry of entries) {
				if (entry.related !== 0 && !activeChoiceIds.has(entry.related))
					continue;
				if (entry.geosetId <= 0)
					continue;
				let set = neededSkinned.get(entry.fileDataId);
				if (!set) { set = new Set(); neededSkinned.set(entry.fileDataId, set); }
				set.add(entry.geosetType * 100 + entry.geosetId);
				skinnedGroups.add(entry.geosetType);
			}
		}

		// Determine base-model geoset visibility.
		const clearedGeosets = new Set();
		const clearedGroups = new Set();
		const enabledGeosets = new Set();

		for (const opt of options) {
			for (const ch of opt.choices) {
				const geos = choiceGeosets.get(ch.id);
				if (!geos) continue;
				for (const g of geos) {
					if (g.geosetId > 0)
						clearedGeosets.add(g.geosetType * 100 + g.geosetId);
				}
			}
			if (!activeByOption.has(opt.id))
				continue;
			const chosenId = activeByOption.get(opt.id);
			const activeGeos = choiceGeosets.get(chosenId);
			if (!activeGeos) continue;
			for (const g of activeGeos) {
				if (g.related !== 0 && !activeChoiceIds.has(g.related))
					continue;
				clearedGroups.add(g.geosetType);
				if (g.geosetId > 0)
					enabledGeosets.add(g.geosetType * 100 + g.geosetId);
			}
		}

		function isBaseSubmeshVisible(sub) {
			const id = sub.submeshID;
			if (id === 0)
				return true;
			const group = Math.floor(id / 100);
			if (skinnedGroups.has(group))
				return false;
			if (enabledGeosets.has(id))
				return true;
			if (clearedGroups.has(group) || clearedGeosets.has(id))
				return false;
			if (group === 17 || group === 35 || group === 51)
				return false;
			return (id % 100) === 1 || id === 3201 || id === 3202;
		}

		// Load primary Character M2, skeleton and Stand frame-0 pose.
		const baseM2 = await loadRiggedM2(getFile, targetFileDataId);
		const rig = await loadSkeleton(getFile, baseM2);
		const boneMatrices = await evaluateStandFrame0(getFile, rig);

		const skinnedBase = skinVertices(baseM2.positions, baseM2.boneIndices, baseM2.boneWeights, boneMatrices);
		const meshes = [];
		const baseMesh = extractVisibleMesh(baseM2, skinnedBase.positions, skinnedBase.boneIndices, isBaseSubmeshVisible);
		if (baseMesh)
			meshes.push(baseMesh);

		// Load, remap and pose each active skinned customization model.
		for (const [collFdid, geosets] of neededSkinned) {
			if (geosets.size === 0)
				continue;
			const collM2 = await loadRiggedM2(getFile, collFdid);
			const collBones = (await loadSkeleton(getFile, collM2)).bones;
			const remap = buildBoneRemap(collBones, rig.bones);
			const skinnedColl = skinVertices(collM2.positions, collM2.boneIndices, collM2.boneWeights, boneMatrices, remap);
			const collMesh = extractVisibleMesh(
				collM2,
				skinnedColl.positions,
				skinnedColl.boneIndices,
				sub => sub.submeshID === 0 || geosets.has(sub.submeshID),
			);
			if (collMesh)
				meshes.push(collMesh);
		}

		if (meshes.length === 0)
			throw new Error(`Character race ID ${raceId} body type ${bodyType} produced no visible geometry.`);

		const skeleton = rig.bones.map((bone, index) => ({
			name: boneName(bone.boneID, index, bone.boneNameCRC),
			parent: bone.parentBone,
			pivot: faceFront(bone.pivot),
		}));

		const animations = (rig.animations || []).map(anim => ({
			id: anim.id,
			name: ANIM_NAMES[anim.id] || `Animation ${anim.id}`,
			durationMs: anim.duration,
		}));

		const attachments = (rig.attachments || []).map(att => ({
			id: att.id,
			bone: att.bone,
			position: faceFront(att.position),
		}));

		return { meshes, skeleton, animations, attachments };
	}

	return { listRaces, listCustomizations, assembleCharacter };
}

function buildPlayableRaces(chrRaces, raceModels) {
	const sortedIds = [...chrRaces.keys()].sort((a, b) => a - b);
	const seenModelSignatures = new Set();
	const races = [];
	const alteredForms = [];

	function addRace(id, name) {
		const models = raceModels.get(id);
		if (!models || models.size === 0)
			return;
		const sexes = [...models.keys()].sort((a, b) => a - b);
		const signature = sexes.map(sex => models.get(sex)).join(',');
		if (seenModelSignatures.has(signature))
			return;
		seenModelSignatures.add(signature);
		races.push({
			id,
			name,
			bodyTypes: sexes.map(sex => ({ id: sex, name: BODY_TYPE_NAMES[sex] })),
		});
	}

	for (const id of sortedIds) {
		const row = chrRaces.get(id);
		if ((row.Flags & 1) !== 0)
			continue;
		const name = row.Name_lang?.trim();
		if (!name)
			continue;
		addRace(id, name);
		if (row.UnalteredVisualRaceID > 0)
			alteredForms.push({ id: row.UnalteredVisualRaceID, parentName: name });
	}

	for (const { id, parentName } of alteredForms) {
		const row = chrRaces.get(id);
		if (!row) continue;
		const name = row.Name_lang?.trim();
		if (!name) continue;
		addRace(id, name === parentName ? name : `${parentName} (${name})`);
	}

	races.sort((a, b) => a.name.localeCompare(b.name, 'en'));
	return races;
}

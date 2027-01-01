/*!
 * Adapted from wow.export (https://github.com/Kruithne/wow.export)
 * src/js/db/{WDCReader,FieldType,CompressionType}.js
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
const TABLE_FORMATS = {
	0x32434457: 2, // WDC2
	0x434C5331: 2, // CLS1
	0x33434457: 3, // WDC3
	0x34434457: 4, // WDC4
	0x35434457: 5, // WDC5
};

const Compression = {
	None: 0,
	Bitpacked: 1,
	CommonData: 2,
	BitpackedIndexed: 3,
	BitpackedIndexedArray: 4,
	BitpackedSigned: 5,
};

/**
 * Read the WDC header version and layout hash to look up the table's DBD definition.
 * @param {Buffer} data
 * @returns {{ wdcVersion: number, layoutHash: string }}
 */
export function readWDCHeader(data) {
	if (data.length < 4)
		throw new Error('Truncated DB2 header.');
	const wdcVersion = TABLE_FORMATS[data.readUInt32LE(0)];
	if (!wdcVersion)
		throw new Error('Unsupported DB2 format.');

	const headerStart = wdcVersion === 5 ? 4 + 4 + 128 : 4;
	const hashOfs = headerStart + 20;
	if (data.length < hashOfs + 4)
		throw new Error('Truncated DB2 header.');
	const layoutHash = [
		data[hashOfs + 3], data[hashOfs + 2], data[hashOfs + 1], data[hashOfs],
	].map(byte => byte.toString(16).padStart(2, '0')).join('').toUpperCase();
	return { wdcVersion, layoutHash };
}

/**
 * Parse all unencrypted rows of a WDC2–WDC5 DB2 table using a DBD field list.
 * @param {Buffer} data
 * @param {import('./dbd.js').DbdField[]} schema
 * @returns {Map<number, Record<string, any>>}
 */
export function readWDC(data, schema) {
	const { wdcVersion } = readWDCHeader(data);
	let pos = wdcVersion === 5 ? 4 + 4 + 128 : 4;

	const recordCount = data.readUInt32LE(pos); pos += 4;
	pos += 4; // fieldCount
	const recordSize = data.readUInt32LE(pos); pos += 4;
	pos += 8; // stringTableSize, tableHash
	pos += 4; // layoutHash
	const minID = data.readUInt32LE(pos); pos += 4;
	const maxID = data.readUInt32LE(pos); pos += 4;
	pos += 4; // locale
	const flags = data.readUInt16LE(pos); pos += 2;
	const idFieldIndex = data.readUInt16LE(pos); pos += 2;
	const totalFieldCount = data.readUInt32LE(pos); pos += 4;
	pos += 8; // bitpackedDataOffset, lookupColumnCount
	const fieldStorageInfoSize = data.readUInt32LE(pos); pos += 4;
	const commonDataSize = data.readUInt32LE(pos); pos += 4;
	const palletDataSize = data.readUInt32LE(pos); pos += 4;
	const sectionCount = data.readUInt32LE(pos); pos += 4;

	const sectionHeaders = new Array(sectionCount);
	for (let i = 0; i < sectionCount; i++) {
		if (wdcVersion === 2) {
			sectionHeaders[i] = {
				tactKeyHash: data.readBigUInt64LE(pos),
				fileOffset: data.readUInt32LE(pos + 8),
				recordCount: data.readUInt32LE(pos + 12),
				stringTableSize: data.readUInt32LE(pos + 16),
				copyTableSize: data.readUInt32LE(pos + 20),
				offsetMapOffset: data.readUInt32LE(pos + 24),
				idListSize: data.readUInt32LE(pos + 28),
				relationshipDataSize: data.readUInt32LE(pos + 32),
				offsetMapIDCount: 0,
				copyTableCount: 0,
			};
			pos += 36;
		} else {
			sectionHeaders[i] = {
				tactKeyHash: data.readBigUInt64LE(pos),
				fileOffset: data.readUInt32LE(pos + 8),
				recordCount: data.readUInt32LE(pos + 12),
				stringTableSize: data.readUInt32LE(pos + 16),
				offsetRecordsEnd: data.readUInt32LE(pos + 20),
				idListSize: data.readUInt32LE(pos + 24),
				relationshipDataSize: data.readUInt32LE(pos + 28),
				offsetMapIDCount: data.readUInt32LE(pos + 32),
				copyTableCount: data.readUInt32LE(pos + 36),
			};
			pos += 40;
		}
	}

	pos += totalFieldCount * 4; // field sizes and positions

	const fieldInfoCount = fieldStorageInfoSize / 24;
	const fieldInfo = new Array(fieldInfoCount);
	for (let i = 0; i < fieldInfoCount; i++) {
		fieldInfo[i] = {
			fieldOffsetBits: data.readUInt16LE(pos),
			fieldSizeBits: data.readUInt16LE(pos + 2),
			additionalDataSize: data.readUInt32LE(pos + 4),
			fieldCompression: data.readUInt32LE(pos + 8),
			packing: [data.readUInt32LE(pos + 12), data.readUInt32LE(pos + 16), data.readUInt32LE(pos + 20)],
		};
		pos += 24;
	}

	const palletStart = pos;
	const palletData = new Array(fieldInfoCount);
	for (let i = 0; i < fieldInfoCount; i++) {
		const info = fieldInfo[i];
		if (info.fieldCompression === Compression.BitpackedIndexed || info.fieldCompression === Compression.BitpackedIndexedArray) {
			const count = info.additionalDataSize / 4;
			const entries = new Array(count);
			for (let j = 0; j < count; j++) {
				entries[j] = data.readUInt32LE(pos);
				pos += 4;
			}
			palletData[i] = entries;
		}
	}
	if (pos !== palletStart + palletDataSize)
		throw new Error('Read incorrect amount of WDC pallet data.');

	const commonStart = pos;
	const commonData = new Array(fieldInfoCount);
	for (let i = 0; i < fieldInfoCount; i++) {
		const info = fieldInfo[i];
		if (info.fieldCompression === Compression.CommonData) {
			const map = new Map();
			for (let j = 0; j < info.additionalDataSize / 8; j++) {
				map.set(data.readUInt32LE(pos), data.readUInt32LE(pos + 4));
				pos += 8;
			}
			commonData[i] = map;
		}
	}
	if (pos !== commonStart + commonDataSize)
		throw new Error('Read incorrect amount of WDC common data.');

	if (wdcVersion > 3) {
		for (let s = 0; s < sectionCount - 1; s++) {
			const entryCount = data.readUInt32LE(pos);
			pos += 4 + entryCount * 4;
		}
	}

	const copyTable = new Map();
	const sections = new Array(sectionCount);
	let previousStringTableSize = 0;
	for (let s = 0; s < sectionCount; s++) {
		const header = sectionHeaders[s];
		const isNormal = !(flags & 1);
		const recordDataOfs = pos;
		const recordsOfs = wdcVersion === 2 ? header.offsetMapOffset : header.offsetRecordsEnd;
		const recordDataSize = isNormal ? recordSize * header.recordCount : recordsOfs - header.fileOffset;
		const stringBlockOfs = recordDataOfs + recordDataSize;

		let offsetMap;
		if (wdcVersion === 2 && !isNormal) {
			pos = header.offsetMapOffset;
			const count = maxID - minID + 1;
			offsetMap = new Array(count);
			for (let i = 0; i < count; i++) {
				offsetMap[minID + i] = { offset: data.readUInt32LE(pos), size: data.readUInt16LE(pos + 4) };
				pos += 6;
			}
		}

		const stringTableOffsetBase = previousStringTableSize;
		if (wdcVersion > 2)
			previousStringTableSize += header.stringTableSize;

		pos = stringBlockOfs + header.stringTableSize;
		const idCount = header.idListSize / 4;
		const idList = new Array(idCount);
		for (let i = 0; i < idCount; i++) {
			idList[i] = data.readUInt32LE(pos);
			pos += 4;
		}

		const copyTableCount = wdcVersion === 2 ? header.copyTableSize / 8 : header.copyTableCount;
		for (let i = 0; i < copyTableCount; i++) {
			const dst = data.readInt32LE(pos);
			const src = data.readInt32LE(pos + 4);
			pos += 8;
			if (dst !== src)
				copyTable.set(dst, src);
		}

		if (wdcVersion > 2) {
			offsetMap = new Array(header.offsetMapIDCount);
			for (let i = 0; i < header.offsetMapIDCount; i++) {
				offsetMap[i] = { offset: data.readUInt32LE(pos), size: data.readUInt16LE(pos + 4) };
				pos += 6;
			}
		}

		const relStart = pos;
		let relationshipMap = null;
		if (header.relationshipDataSize > 0) {
			const relCount = data.readUInt32LE(pos);
			pos += 12; // count, minID, maxID
			relationshipMap = new Map();
			for (let i = 0; i < relCount; i++) {
				const foreignID = data.readUInt32LE(pos);
				const recordIndex = data.readUInt32LE(pos + 4);
				pos += 8;
				relationshipMap.set(recordIndex, foreignID);
			}
			pos = relStart + header.relationshipDataSize;
		}

		if (wdcVersion > 2 && header.offsetMapIDCount > 0) {
			if (idList.length === 0) {
				for (let i = 0; i < header.offsetMapIDCount; i++) {
					idList.push(data.readUInt32LE(pos));
					pos += 4;
				}
			} else {
				pos += header.offsetMapIDCount * 4;
			}
		}

		let isEncrypted = false;
		if (header.tactKeyHash !== 0n) {
			let isZeroed = true;
			for (let i = 0; i < recordDataSize; i++) {
				if (data[recordDataOfs + i] !== 0) {
					isZeroed = false;
					break;
				}
			}
			if (isZeroed && wdcVersion > 2 && isNormal && (header.idListSize > 0 || header.copyTableCount > 0))
				isZeroed = data.readUInt32LE(stringBlockOfs + header.stringTableSize) === 0;
			if (isZeroed && wdcVersion > 2 && header.offsetMapIDCount > 0)
				isZeroed = offsetMap[0].size === 0;
			isEncrypted = isZeroed;
		}

		sections[s] = {
			header, isNormal, recordDataOfs, recordDataSize,
			stringBlockOfs, stringTableOffsetBase, idList, offsetMap, relationshipMap, isEncrypted,
		};
	}

	function readString(stringTableIndex) {
		for (const section of sections) {
			const local = stringTableIndex - section.stringTableOffsetBase;
			if (local >= 0 && local < section.header.stringTableSize) {
				const start = section.stringBlockOfs + local;
				const end = data.indexOf(0, start);
				return data.toString('utf8', start, end >= 0 ? end : start);
			}
		}
		throw new Error('WDC string table index out of range.');
	}

	const cast = Buffer.alloc(8);
	function reinterpret(value, field) {
		cast.fill(0);
		const big = typeof value === 'bigint' ? value : BigInt(value);
		if (big < 0n)
			cast.writeBigInt64LE(big);
		else
			cast.writeBigUInt64LE(big);

		if (field.type === 'float')
			return cast.readFloatLE(0);
		if (field.type === 'string' || field.type === 'locstring')
			throw new Error('Compressed WDC string fields are unsupported.');
		switch (field.size) {
			case 8: return field.isSigned ? cast.readInt8(0) : cast.readUInt8(0);
			case 16: return field.isSigned ? cast.readInt16LE(0) : cast.readUInt16LE(0);
			case 32: return field.isSigned ? cast.readInt32LE(0) : cast.readUInt32LE(0);
			case 64: return field.isSigned ? cast.readBigInt64LE(0) : cast.readBigUInt64LE(0);
			default: throw new Error('Unsupported DBD integer size ' + field.size);
		}
	}

	const rows = new Map();
	let outsideDataSize = 0;
	for (let s = 0; s < sectionCount; s++) {
		const section = sections[s];
		if (!section.isEncrypted) {
			const hasIDMap = section.idList.length > 0;
			const emptyIDMap = hasIDMap && section.idList.every(id => id === 0);

			for (let r = 0; r < section.header.recordCount; r++) {
				let recordID = hasIDMap ? (emptyIDMap ? r : section.idList[r]) : undefined;
				const recordOfs = section.isNormal
					? r * recordSize
					: section.offsetMap[wdcVersion === 2 ? recordID : r].offset;
				const absoluteRecordOfs = recordOfs - recordCount * recordSize;
				let cur = section.isNormal ? section.recordDataOfs + recordOfs : recordOfs;

				const out = {};
				let fieldIndex = 0;
				let idFieldName = null;
				for (const field of schema) {
					if (!field.isInline && field.isRelation) {
						out[field.name] = section.relationshipMap?.get(r) ?? 0;
						continue;
					}
					if (!field.isInline && field.isID) {
						if (hasIDMap)
							out[field.name] = recordID;
						continue;
					}

					const info = fieldInfo[fieldIndex];
					const count = field.arrayLength > 0 ? field.arrayLength : 0;

					if (info.fieldCompression === Compression.None) {
						if (field.type === 'string' || field.type === 'locstring') {
							const readOne = (arrIdx) => {
								if (section.isNormal && wdcVersion > 2) {
									const dataPos = (info.fieldOffsetBits + arrIdx * (info.fieldSizeBits / (count || 1))) >> 3;
									const ofs = data.readUInt32LE(cur);
									cur += 4;
									if (ofs === 0)
										return '';
									const stringTableIndex = outsideDataSize + absoluteRecordOfs + dataPos + ofs;
									return stringTableIndex === 0 ? '' : readString(stringTableIndex);
								}
								const end = data.indexOf(0, cur);
								const sliceEnd = end >= 0 ? end : data.length;
								const text = data.toString('utf8', cur, sliceEnd);
								cur = end >= 0 ? end + 1 : data.length;
								return text;
							};
							out[field.name] = count ? Array.from({ length: count }, (_, idx) => readOne(idx)) : readOne(0);
						} else {
							const readNum = () => {
								if (field.type === 'float') {
									const value = data.readFloatLE(cur);
									cur += 4;
									return value;
								}
								switch (field.size) {
									case 8: { const v = field.isSigned ? data.readInt8(cur) : data.readUInt8(cur); cur += 1; return v; }
									case 16: { const v = field.isSigned ? data.readInt16LE(cur) : data.readUInt16LE(cur); cur += 2; return v; }
									case 32: { const v = field.isSigned ? data.readInt32LE(cur) : data.readUInt32LE(cur); cur += 4; return v; }
									case 64: { const v = field.isSigned ? data.readBigInt64LE(cur) : data.readBigUInt64LE(cur); cur += 8; return v; }
									default: throw new Error('Unsupported DBD integer size ' + field.size);
								}
							};
							out[field.name] = count ? Array.from({ length: count }, readNum) : readNum();
						}
					} else if (info.fieldCompression === Compression.CommonData) {
						const raw = commonData[fieldIndex].has(recordID) ? commonData[fieldIndex].get(recordID) : info.packing[0];
						out[field.name] = reinterpret(raw, field);
					} else {
						const recordBase = section.isNormal ? section.recordDataOfs + recordOfs : recordOfs;
						const byteOfs = recordBase + Math.floor(info.fieldOffsetBits / 8);
						let raw;
						if (byteOfs + 8 <= data.length) {
							raw = data.readBigUInt64LE(byteOfs);
						} else {
							cast.fill(0);
							data.copy(cast, 0, byteOfs);
							raw = cast.readBigUInt64LE(0);
						}
						const bitOffset = BigInt(info.fieldOffsetBits & 7);
						const mask = (1n << BigInt(info.fieldSizeBits)) - 1n;
						let bitpacked = (raw >> bitOffset) & mask;

						if (info.fieldCompression === Compression.BitpackedIndexedArray) {
							const len = info.packing[2];
							const base = Number(bitpacked) * len;
							out[field.name] = Array.from({ length: len }, (_, idx) => reinterpret(palletData[fieldIndex][base + idx], field));
						} else if (info.fieldCompression === Compression.BitpackedIndexed) {
							const idx = Number(bitpacked);
							if (!(idx in palletData[fieldIndex]))
								throw new Error('Missing WDC pallet data entry ' + idx + ' for field ' + fieldIndex);
							out[field.name] = reinterpret(palletData[fieldIndex][idx], field);
						} else {
							if (info.fieldCompression === Compression.BitpackedSigned)
								bitpacked = BigInt.asIntN(info.fieldSizeBits, bitpacked);
							out[field.name] = reinterpret(bitpacked, field);
						}
					}

					if (!hasIDMap && fieldIndex === idFieldIndex) {
						recordID = out[field.name];
						idFieldName = field.name;
					}
					fieldIndex++;
				}

				rows.set(recordID !== undefined ? recordID : out[idFieldName], out);
			}
		}
		outsideDataSize += section.recordDataSize;
	}

	for (const [dstID, srcID] of copyTable) {
		const src = rows.get(srcID);
		if (src !== undefined)
			rows.set(dstID, { ...src, ID: dstID });
	}
	return rows;
}

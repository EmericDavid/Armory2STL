/*!
 * Adapted from wow.export (https://github.com/Kruithne/wow.export)
 * src/js/casc/{casc-source-local,casc-source-remote,casc-source,blte-reader,content-flags}.js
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
import { mkdir, open, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { inflateSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { CDNConfig, VersionConfig } from './config.js';

const ROOT_MAGIC = 0x4D465354;
const ENC_MAGIC = 0x4E45;
const BLTE_MAGIC = 0x45544c42;
const EMPTY_HASH = Buffer.alloc(16);
const ContentFlag = { LowViolence: 0x80, NoNameHash: 0x10000000 };

/**
 * Read active retail build metadata from .build.info.
 * @param {string} dir
 */
export async function retailBuildInfo(dir) {
	const entries = VersionConfig(await readFile(join(dir, '.build.info'), 'utf8'));
	const build = entries.find(entry => entry.Product === 'wow' && entry.Active === '1');
	if (!build || !/^[a-f0-9]{32}$/i.test(build.BuildKey))
		throw new Error('No active retail build in this World of Warcraft folder.');

	return {
		buildKey: build.BuildKey,
		version: build.Version || '',
		cdnKey: build.CDNKey || '',
		cdnPath: build.CDNPath || '',
		cdnServers: build.CDNServers || '',
		cdnHosts: build.CDNHosts || '',
	};
}

export async function retailBuild(dir) {
	return (await retailBuildInfo(dir)).buildKey;
}

// Keep the sorted indexes and encoding pages in Buffers. Expanding every entry
// into a JS object and hex strings would take gigabytes for a retail install.
/**
 * Open a local retail CASC installation. Falls back to Blizzard's CDN (with
 * on-disk cache) when a locale-specific file such as an enUS DB2 is absent
 * from a non-English local install.
 * @param {string} dir
 * @param {string} [cacheDir]
 */
export async function openCASC(dir, cacheDir) {
	const info = await retailBuildInfo(dir);
	const key = info.buildKey;
	const configPath = join(dir, 'Data', 'config', key.substring(0, 2), key.substring(2, 4), key);
	const buildConfig = CDNConfig(await readFile(configPath, 'utf8'));
	const storageDir = join(dir, 'Data', 'data');
	const journals = new Map();
	for (const name of (await readdir(storageDir)).sort()) {
		// Each bucket may also have older generations left over from patching.
		if (/^[a-f0-9]{10}\.idx$/i.test(name))
			journals.set(name.substring(0, 2), name);
	}
	const indexes = [];
	for (const name of journals.values())
		indexes.push(parseIndex(await readFile(join(storageDir, name))));

	const remoteCacheDir = cacheDir ? join(cacheDir, 'casc', key) : null;
	const remoteInFlight = new Map();
	let cdnArchivesPromise = null;

	function cdnBaseUrls() {
		const urls = [];
		if (info.cdnServers) {
			for (const token of info.cdnServers.split(/\s+/)) {
				if (!token) continue;
				const origin = token.split('?')[0].replace(/\/$/, '');
				if (origin) urls.push(origin);
			}
		}
		if (!urls.length && info.cdnHosts) {
			for (const host of info.cdnHosts.split(/\s+/)) {
				if (host) urls.push('https://' + host);
			}
		}
		// Prefer HTTPS servers first.
		urls.sort((a, b) => Number(b.startsWith('https://')) - Number(a.startsWith('https://')));
		return urls;
	}

	async function loadLocalArchiveIndex() {
		if (!info.cdnKey || !info.cdnPath)
			return null;
		const cdnConfigPath = join(dir, 'Data', 'config', info.cdnKey.substring(0, 2), info.cdnKey.substring(2, 4), info.cdnKey);
		const cdnConfig = CDNConfig(await readFile(cdnConfigPath, 'utf8'));
		const archiveKeys = (cdnConfig.archives || '').split(' ').filter(Boolean);
		const indicesDir = join(dir, 'Data', 'indices');
		const entries = new Map();
		for (const archiveKey of archiveKeys) {
			let buf;
			try {
				buf = await readFile(join(indicesDir, archiveKey + '.index'));
				if (buf.length < 12)
					continue;
				const count = buf.readInt32LE(buf.length - 12);
				if (count < 0 || count * 24 > buf.length)
					continue;
				let pos = 0;
				for (let i = 0; i < count; i++) {
					if (pos + 16 <= buf.length && buf.subarray(pos, pos + 16).equals(EMPTY_HASH))
						pos += 16;
					if (pos + 24 > buf.length)
						break;
					const hash = buf.subarray(pos, pos + 16).toString('hex');
					entries.set(hash, {
						archive: archiveKey,
						size: buf.readUInt32BE(pos + 16),
						offset: buf.readUInt32BE(pos + 20),
					});
					pos += 24;
				}
			} catch {
				continue;
			}
		}
		return entries;
	}

	async function writeRemoteCache(cachedPath, data) {
		try {
			await mkdir(remoteCacheDir, { recursive: true });
			const temp = `${cachedPath}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
			await writeFile(temp, data);
			try {
				await rename(temp, cachedPath);
			} catch {
				try {
					await writeFile(cachedPath, data);
				} finally {
					await rm(temp, { force: true }).catch(() => undefined);
				}
			}
		} catch {
			// Cache write failures are non-fatal once verified BLTE data is in memory.
		}
	}

	async function fetchRemoteBLTE(encodingKey) {
		const hex = encodingKey.toString('hex');
		const pending = remoteInFlight.get(hex);
		if (pending)
			return pending;

		const run = (async () => {
			const cachedPath = remoteCacheDir ? join(remoteCacheDir, hex) : null;
			if (cachedPath) {
				try {
					const cached = await readFile(cachedPath);
					verifyBLTEHeader(cached, encodingKey);
					return cached;
				} catch {
					// Not cached yet or corrupt on disk; discard any corrupt entry and re-fetch.
					await rm(cachedPath, { force: true }).catch(() => undefined);
				}
			}
			const servers = cdnBaseUrls();
			if (!servers.length || !info.cdnPath)
				throw new Error('File is missing from local CASC storage.');

			cdnArchivesPromise ??= loadLocalArchiveIndex().catch(() => null);
			const archives = await cdnArchivesPromise;
			const archive = archives?.get(hex);
			const relPath = archive
				? `${info.cdnPath}/data/${archive.archive.substring(0, 2)}/${archive.archive.substring(2, 4)}/${archive.archive}`
				: `${info.cdnPath}/data/${hex.substring(0, 2)}/${hex.substring(2, 4)}/${hex}`;
			const headers = archive ? { Range: `bytes=${archive.offset}-${archive.offset + archive.size - 1}` } : undefined;

			let verifiedData = null;
			let lastError;
			for (const origin of servers) {
				try {
					const res = await fetch(`${origin}/${relPath}`, { headers, signal: AbortSignal.timeout(30_000) });
					if (archive ? res.status !== 206 : !res.ok)
						throw new Error(`HTTP ${res.status}`);
					const data = Buffer.from(await res.arrayBuffer());
					verifyBLTEHeader(data, encodingKey);
					verifiedData = data;
					break;
				} catch (err) {
					lastError = err;
				}
			}
			if (!verifiedData)
				throw new Error('File is missing from local CASC storage and could not be fetched from Blizzard CDN.', { cause: lastError });
			if (cachedPath)
				await writeRemoteCache(cachedPath, verifiedData);
			return verifiedData;
		})();

		remoteInFlight.set(hex, run);
		try {
			return await run;
		} finally {
			remoteInFlight.delete(hex);
		}
	}

	async function getDataFile(encodingKey, partialDecrypt = false, allowRemoteFallback = false) {
		const entry = findEntry(indexes, encodingKey);
		if (!entry) {
			if (!allowRemoteFallback)
				throw new Error('File is missing from local CASC storage.');
			const remote = await fetchRemoteBLTE(encodingKey);
			return readBLTE(remote, encodingKey, partialDecrypt);
		}

		const file = await open(join(storageDir, 'data.' + entry.index.toString().padStart(3, '0')), 'r');
		try {
			const data = Buffer.alloc(entry.size);
			const { bytesRead } = await file.read(data, 0, data.length, entry.offset);
			if (bytesRead !== data.length)
				throw new Error('Incomplete CASC file.');
			// Some journals point at BLTE directly, others include the archive record header.
			return readBLTE(data.readUInt32LE() === BLTE_MAGIC ? data : data.subarray(0x1e), encodingKey, partialDecrypt);
		} finally {
			await file.close();
		}
	}

	const encKey = Buffer.from(buildConfig.encoding.split(' ')[1], 'hex');
	const encodingKeyFor = parseEncodingFile(await getDataFile(encKey));
	const rootKey = encodingKeyFor(Buffer.from(buildConfig.root, 'hex'));
	const contentKeyFor = parseRootFile(await getDataFile(rootKey));

	/**
	 * @param {number} fileDataID
	 * @param {{ partialDecrypt?: boolean, allowRemoteFallback?: boolean }} [options]
	 */
	const getFile = async (fileDataID, options) =>
		getDataFile(
			encodingKeyFor(contentKeyFor(fileDataID)),
			options?.partialDecrypt === true,
			options?.allowRemoteFallback === true,
		);
	getFile.version = info.version;
	return getFile;
}

function parseIndex(index) {
	const headerHashSize = index.readInt32LE();
	const offset = (8 + headerHashSize + 0x0F) & 0xFFFFFFF0;
	const dataLength = index.readInt32LE(offset);
	if (dataLength % 18 !== 0 || dataLength + offset + 8 > index.length)
		throw new Error('Invalid CASC journal index.');
	return index.subarray(offset + 8, offset + 8 + dataLength);
}

// Last record whose leading key is <= target, or -1 before the first.
function lookup(table, stride, target) {
	let low = 0, high = table.length / stride;
	while (low < high) {
		const mid = (low + high) >>> 1;
		const offset = mid * stride;
		if (table.compare(target, 0, target.length, offset, offset + target.length) <= 0)
			low = mid + 1;
		else
			high = mid;
	}
	return (low - 1) * stride;
}

function findEntry(indexes, encodingKey) {
	const key = encodingKey.subarray(0, 9);
	for (const index of indexes) {
		const pos = lookup(index, 18, key);
		if (pos < 0 || !index.subarray(pos, pos + 9).equals(key))
			continue;

		const idxHigh = index.readUInt8(pos + 9);
		const idxLow = index.readInt32BE(pos + 10);
		return {
			index: (idxHigh << 2 | ((idxLow & 0xC0000000) >>> 30)),
			offset: idxLow & 0x3FFFFFFF,
			size: index.readInt32LE(pos + 14)
		};
	}
}

function parseEncodingFile(encoding) {
	if (encoding.readUInt16LE() !== ENC_MAGIC)
		throw new Error('Invalid encoding magic.');

	const hashSizeCKey = encoding.readUInt8(3);
	const hashSizeEKey = encoding.readUInt8(4);
	const cKeyPageSize = encoding.readUInt16BE(5) * 1024;
	const cKeyPageCount = encoding.readUInt32BE(9);
	const specBlockSize = encoding.readUInt32BE(18);
	const pagesStart = 22 + specBlockSize + cKeyPageCount * (hashSizeCKey + 16);
	const table = encoding.subarray(22 + specBlockSize, pagesStart);

	return contentKey => {
		const page = lookup(table, hashSizeCKey + 16, contentKey) / (hashSizeCKey + 16);
		const pageStart = pagesStart + cKeyPageSize * page;
		let pos = pageStart;
		while (page >= 0 && pos < pageStart + cKeyPageSize) {
			const keysCount = encoding.readUInt8(pos);
			if (keysCount === 0)
				break;
			pos += 6; // count and five-byte decoded size
			const cKey = encoding.subarray(pos, pos + hashSizeCKey);
			pos += hashSizeCKey;
			if (cKey.equals(contentKey))
				return encoding.subarray(pos, pos + hashSizeEKey);
			pos += hashSizeEKey * keysCount;
		}
		throw new Error('No encoding entry found for local file.');
	};
}

function parseRootFile(root) {
	const headerSize = root.readUInt32LE(4);
	const version = root.readUInt32LE(8);
	if (root.readUInt32LE() !== ROOT_MAGIC || headerSize !== 0x18 || (version !== 1 && version !== 2))
		throw new Error('Unsupported retail CASC root.');

	const allowNamelessFiles = root.readUInt32LE(12) !== root.readUInt32LE(16);
	const offsets = new Map();
	let pos = headerSize;
	while (pos < root.length) {
		const numRecords = root.readUInt32LE(pos);
		let contentFlags, localeFlags;
		if (version === 1) {
			contentFlags = root.readUInt32LE(pos + 4);
			localeFlags = root.readUInt32LE(pos + 8);
			pos += 12;
		} else {
			localeFlags = root.readUInt32LE(pos + 4);
			const cflags1 = root.readUInt32LE(pos + 8);
			const cflags2 = root.readUInt32LE(pos + 12);
			const cflags3 = root.readUInt8(pos + 16);
			contentFlags = cflags1 | cflags2 | (cflags3 << 17);
			pos += 17;
		}

		const keys = pos + 4 * numRecords;
		if ((localeFlags & 0x2) && !(contentFlags & ContentFlag.LowViolence)) {
			let fileDataID = 0;
			for (let i = 0; i < numRecords; i++) {
				const nextID = fileDataID + root.readInt32LE(pos + 4 * i);
				if (!offsets.has(nextID))
					offsets.set(nextID, keys + 16 * i);
				fileDataID = nextID + 1;
			}
		}

		pos = keys + 16 * numRecords;
		if (!(allowNamelessFiles && contentFlags & ContentFlag.NoNameHash))
			pos += 8 * numRecords;
	}

	return fileDataID => {
		const offset = offsets.get(fileDataID);
		if (offset === undefined)
			throw new Error('FileDataID does not exist in retail root: ' + fileDataID);
		return root.subarray(offset, offset + 16);
	};
}

function verify(data, expected) {
	if (!createHash('md5').update(data).digest().equals(expected))
		throw new Error('Invalid BLTE checksum.');
}

function verifyBLTEHeader(data, encodingKey) {
	if (data.length < 8 || data.readUInt32LE() !== BLTE_MAGIC)
		throw new Error('Invalid BLTE magic.');
	const headerSize = data.readUInt32BE(4);
	if (headerSize > data.length)
		throw new Error('Invalid BLTE header.');
	verify(headerSize ? data.subarray(0, headerSize) : data, encodingKey);
	return headerSize;
}

function readBLTE(data, encodingKey, partialDecrypt = false) {
	const headerSize = verifyBLTEHeader(data, encodingKey);
	if (headerSize === 0)
		return decodeBlock(data.subarray(8), 0, partialDecrypt);

	const numBlocks = data.readUIntBE(9, 3);
	if (data[8] !== 0x0f || !numBlocks || headerSize !== 24 * numBlocks + 12)
		throw new Error('Invalid BLTE header.');

	const blocks = [];
	let offset = headerSize;
	for (let i = 0; i < numBlocks; i++) {
		const pos = 12 + i * 24;
		const size = data.readUInt32BE(pos);
		const decompSize = data.readUInt32BE(pos + 4);
		const block = data.subarray(offset, offset + size);
		const hash = data.subarray(pos + 8, pos + 24);
		if (hash.some(byte => byte !== 0))
			verify(block, hash);
		blocks.push(decodeBlock(block, decompSize, partialDecrypt));
		offset += size;
	}
	return Buffer.concat(blocks);
}

function decodeBlock(block, decompSize, partialDecrypt) {
	switch (block[0]) {
		case 0x4E: return block.subarray(1);
		case 0x5A: return inflateSync(block.subarray(1));
		case 0x45:
			if (partialDecrypt && decompSize > 0)
				return Buffer.alloc(decompSize);
			throw new Error('Encrypted or unsupported BLTE block.');
		default: throw new Error('Encrypted or unsupported BLTE block.');
	}
}

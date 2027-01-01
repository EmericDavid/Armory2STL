/*!
 * Adapted from wow.export (https://github.com/Kruithne/wow.export)
 * src/js/db/DBDParser.js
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
const PATTERN_COLUMN = /^(int|float|locstring|string)(<[^:]+::[^>]+>)?\s([^\s]+)/;
const PATTERN_BUILD = /^BUILD\s(.*)/;
const PATTERN_BUILD_RANGE = /([^-]+)-(.*)/;
const PATTERN_COMMENT = /^COMMENT\s/;
const PATTERN_LAYOUT = /^LAYOUT\s(.*)/;
const PATTERN_FIELD = /^(\$([^$]+)\$)?([^<[]+)(<(u|)(\d+)>)?(\[(\d+)\])?$/;
const PATTERN_BUILD_ID = /(\d+)\.(\d+)\.(\d+)\.(\d+)/;

function parseBuildID(buildID) {
	const parts = buildID.match(PATTERN_BUILD_ID);
	if (!parts)
		return [0, 0, 0, 0];
	return [parseInt(parts[1]), parseInt(parts[2]), parseInt(parts[3]), parseInt(parts[4])];
}

function compareBuild(a, b) {
	for (let i = 0; i < 4; i++) {
		if (a[i] !== b[i])
			return a[i] - b[i];
	}
	return 0;
}

function isBuildInRange(build, min, max) {
	const b = parseBuildID(build);
	return compareBuild(b, parseBuildID(min)) >= 0 && compareBuild(b, parseBuildID(max)) <= 0;
}

/**
 * @typedef {{
 *   name: string,
 *   type: string,
 *   isSigned: boolean,
 *   isID: boolean,
 *   isInline: boolean,
 *   isRelation: boolean,
 *   arrayLength: number,
 *   size: number,
 * }} DbdField
 */

/**
 * Parse a WoWDBDefs .dbd document and resolve structures by layout hash or build ID.
 * @param {string} text
 * @returns {{ getStructure(buildID: string, layoutHash: string): DbdField[] | null }}
 */
export function parseDBD(text) {
	const columns = new Map();
	const entries = [];

	const lines = text.split(/\r?\n/);
	let chunk = [];
	const flush = () => {
		if (chunk.length === 0)
			return;
		if (chunk[0] === 'COLUMNS') {
			for (let i = 1; i < chunk.length; i++) {
				const match = chunk[i].match(PATTERN_COLUMN);
				if (match)
					columns.set(match[3].replace('?', ''), match[1]);
			}
		} else {
			const builds = new Set();
			const buildRanges = [];
			const layoutHashes = new Set();
			const fields = [];
			for (const line of chunk) {
				const buildMatch = line.match(PATTERN_BUILD);
				if (buildMatch) {
					for (const part of buildMatch[1].split(',')) {
						const range = part.match(PATTERN_BUILD_RANGE);
						if (range)
							buildRanges.push({ min: range[1].trim(), max: range[2].trim() });
						else
							builds.add(part.trim());
					}
					continue;
				}
				if (PATTERN_COMMENT.test(line))
					continue;
				const layoutMatch = line.match(PATTERN_LAYOUT);
				if (layoutMatch) {
					for (const hash of layoutMatch[1].split(','))
						layoutHashes.add(hash.trim().toUpperCase());
					continue;
				}
				const cleanLine = line.replace(/\/\/.*$/, '').trim();
				if (!cleanLine)
					continue;
				const fieldMatch = cleanLine.match(PATTERN_FIELD);
				if (fieldMatch) {
					const name = fieldMatch[3];
					const type = columns.get(name);
					if (type === undefined)
						throw new Error('Invalid DBD: No field type defined for ' + name);
					const annotations = fieldMatch[2] ? fieldMatch[2].split(',') : [];
					const size = fieldMatch[6] !== undefined ? parseInt(fieldMatch[6]) : -1;
					const arrayLength = fieldMatch[8] !== undefined ? parseInt(fieldMatch[8]) : -1;
					fields.push({
						name,
						type,
						isSigned: !(fieldMatch[5] && fieldMatch[5].length > 0),
						isID: annotations.includes('id'),
						isInline: !annotations.includes('noninline'),
						isRelation: annotations.includes('relation'),
						size: Number.isNaN(size) ? -1 : size,
						arrayLength: Number.isNaN(arrayLength) ? -1 : arrayLength,
					});
				}
			}
			entries.push({ builds, buildRanges, layoutHashes, fields });
		}
		chunk = [];
	};

	for (const line of lines) {
		if (line.trim().length > 0)
			chunk.push(line);
		else
			flush();
	}
	flush();

	if (columns.size === 0)
		throw new Error('Invalid DBD: No columns defined.');

	return {
		getStructure(buildID, layoutHash) {
			const hash = layoutHash.toUpperCase();
			if (hash) {
				for (const entry of entries) {
					if (entry.layoutHashes.has(hash))
						return entry.fields;
				}
			}
			// Only fall back to build matching on definitions that do not pin a different layout hash.
			for (const entry of entries) {
				if (hash && entry.layoutHashes.size > 0)
					continue;
				if (entry.builds.has(buildID))
					return entry.fields;
				for (const range of entry.buildRanges) {
					if (isBuildInRange(buildID, range.min, range.max))
						return entry.fields;
				}
			}
			return null;
		},
	};
}

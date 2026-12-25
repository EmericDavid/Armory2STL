/*!
 * Adapted from wow.export (https://github.com/Kruithne/wow.export)
 * src/js/casc/{version-config,cdn-config}.js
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
export const VersionConfig = data => {
	const entries = [];
	const lines = data.split(/\r?\n/);

	// First line contains field definitions.
	// Example: Name!STRING:0|Path!STRING:0|Hosts!STRING:0|Servers!STRING:0|ConfigPath!STRING:0
	const headers = lines.shift().split('|');
	const fields = new Array(headers.length);

	// Whitespace is replaced so that a field like 'Install Key' becomes 'InstallKey'.
	// This just improves coding readability when accessing the fields later on.
	for (let i = 0, n = headers.length; i < n; i++)
		fields[i] = headers[i].split('!')[0].replace(' ', '');

	for (const entry of lines) {
		// Skip empty lines/comments.
		if (entry.trim().length === 0 || entry.startsWith('#'))
			continue;

		const node = {};
		const entryFields = entry.split('|');
		for (let i = 0, n = entryFields.length; i < n; i++)
			node[fields[i]] = entryFields[i];

		entries.push(node);
	}
	return entries;
};

const KEY_VAR_PATTERN = /([^\s]+)\s?=\s?(.*)/;

/**
 * Convert a config key such as 'encoding-sizes' to 'encodingSizes'.
 * This helps keep things consistent when accessing key properties.
 * @param {string} key
 */
const normalizeKey = (key) => {
	const keyParts = key.split('-');

	// Nothing to split, just use the normal key.
	if (keyParts.length === 1)
		return key;

	for (let i = 1, n = keyParts.length; i < n; i++) {
		const part = keyParts[i];
		keyParts[i] = part.charAt(0).toUpperCase() + part.slice(1);
	}

	return keyParts.join('');
};

export const CDNConfig = data => {
	const entries = {};
	let lines = data.split(/\r?\n/);

	// Valid config files start with "# " (e.g., "# Build Configuration", "# CDN Configuration")
	const hasValidHeader = lines.length > 0 && lines[0].trim().startsWith('# ');

	if (!hasValidHeader)
		throw new Error('Invalid CDN config: unexpected start of config');

	for (const line of lines) {
		// Skip empty lines/comments.
		if (line.trim().length === 0 || line.startsWith('#'))
			continue;

		const match = line.match(KEY_VAR_PATTERN);
		if (match === null)
			throw new Error('Invalid token encountered parsing CDN config');

		entries[normalizeKey(match[1])] = match[2];
	}

	return entries;
};

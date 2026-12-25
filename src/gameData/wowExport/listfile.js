/*!
 * Adapted from wow.export (https://github.com/Kruithne/wow.export)
 * src/js/casc/listfile.js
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
// Read CSV lines and retain only the requested files rather than building
// wow.export's full bidirectional filename database.
export function* listfileEntries(text) {
	for (const line of text.split(/\r?\n/)) {
		if (line.length === 0)
			continue;

		const tokens = line.split(';');
		if (tokens.length !== 2)
			continue;

		const fileDataID = Number(tokens[0]);
		if (!Number.isSafeInteger(fileDataID) || fileDataID <= 0)
			continue;

		const fileName = tokens[1].toLowerCase();
		yield { fileDataID, fileName };
	}
}

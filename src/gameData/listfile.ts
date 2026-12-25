import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { listfileEntries } from './wowExport/listfile.js';

const LISTFILE = 'https://github.com/wowdev/wow-listfile/releases/latest/download/community-listfile.csv';
const REFRESH_MS = 3 * 24 * 60 * 60 * 1000;
const WORLD_MODEL = /^\d+;world\/.*\.m2\r?$/i;

/** Cache just the names and IDs of world M2s. Never write game files. */
async function download(): Promise<string> {
  const response = await fetch(LISTFILE, { signal: AbortSignal.timeout(90_000) });
  if (!response.ok || !response.body) throw new Error('Could not download the community listfile.');
  const rows: string[] = [];
  let remainder = '';
  for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
    const lines = (remainder + chunk).split('\n');
    remainder = lines.pop()!;
    for (const line of lines) {
      if (WORLD_MODEL.test(line)) rows.push(line);
    }
  }
  if (WORLD_MODEL.test(remainder)) rows.push(remainder);
  if (!rows.length) throw new Error('The community listfile has no world M2 files.');
  return rows.join('\n');
}

async function cachedNames(cacheDir: string): Promise<string> {
  const file = join(cacheDir, 'world-m2.csv');
  const cached = await stat(file).catch(() => undefined);
  if (cached?.size && Date.now() - cached.mtimeMs < REFRESH_MS) return readFile(file, 'utf8');
  try {
    const text = await download();
    await mkdir(cacheDir, { recursive: true });
    const temp = file + '.' + process.pid + '.tmp';
    await writeFile(temp, text);
    await rename(temp, file);
    return text;
  } catch (error) {
    if (cached?.size) return readFile(file, 'utf8');
    throw new Error('Connect to the internet to get the community list of Prop names.', { cause: error });
  }
}

// Some complete buildings are authored as small M2s alongside Props.
// Match structure names before their numeric variants, not words like "shackles".
const STRUCTURE = /(?:hut|shack|cottage|cabin|stable|outpost|windmill|chapel|cathedral|bunker|tent|pavilion|pagoda|palace|townhall|(?:^|_)shed|barn|(?:^|_)inn)s?(?=[\d._])/;

export async function propNames(cacheDir: string): Promise<Map<number, string>> {
  const names = new Map<number, string>();
  for (const { fileDataID, fileName } of listfileEntries(await cachedNames(cacheDir))) {
    if (!fileName.startsWith('world/') || !/\/(?:passive)?doodads?\/.*\.m2$/.test(fileName)) continue;
    const name = fileName.slice(fileName.lastIndexOf('/') + 1);
    if (/building|house|tower|bridge|terrain|maptile|castle|fortress|temple|barracks|_lod\d/.test(name)
      || STRUCTURE.test(name)) continue;
    names.set(fileDataID, name);
  }
  return names;
}

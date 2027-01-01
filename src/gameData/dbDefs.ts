import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseDBD, type DbdField } from './wowExport/dbd.js';

const MANIFEST_URL = 'https://raw.githubusercontent.com/wowdev/WoWDBDefs/master/manifest.json';
const DEFINITION_URL = 'https://raw.githubusercontent.com/wowdev/WoWDBDefs/master/definitions/';
const TIMEOUT_MS = 30_000;

interface ManifestEntry {
  tableName?: string;
  db2FileDataID?: number;
}

export interface DbDefsStore {
  fileDataId(tableName: string): Promise<number>;
  schema(tableName: string, buildVersion: string, layoutHash: string): Promise<DbdField[]>;
}

/** Downloads and caches WoWDBDefs manifests and .dbd table layouts under cacheDir/dbd. */
export function createDbDefsStore(cacheDir: string, fetchImpl: typeof fetch = fetch): DbDefsStore {
  const dbdDir = join(cacheDir, 'dbd');
  let tableIds: Map<string, number> | undefined;
  let manifestInFlight: Promise<Map<string, number>> | undefined;
  let manifestRefreshInFlight: Promise<Map<string, number>> | undefined;
  const parsedCache = new Map<string, ReturnType<typeof parseDBD>>();
  const schemaInFlight = new Map<string, Promise<DbdField[]>>();

  async function writeAtomically(file: string, content: string): Promise<void> {
    await mkdir(dbdDir, { recursive: true });
    const temp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
    await writeFile(temp, content, 'utf8');
    try {
      await rename(temp, file);
    } catch {
      // On Windows, antivirus or a concurrent writer can momentarily lock the target.
      try {
        await writeFile(file, content, 'utf8');
      } finally {
        await rm(temp, { force: true }).catch(() => undefined);
      }
    }
  }

  async function downloadText(url: string, label: string): Promise<string> {
    try {
      const response = await fetchImpl(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return await response.text();
    } catch (cause) {
      throw new Error(`Connect to the internet to download table definitions (${label}).`, { cause });
    }
  }

  function parseManifest(text: string): Map<string, number> {
    const entries = JSON.parse(text) as ManifestEntry[];
    if (!Array.isArray(entries)) throw new Error('Invalid WoWDBDefs manifest.');
    const ids = new Map<string, number>();
    for (const entry of entries) {
      if (typeof entry.tableName === 'string' && typeof entry.db2FileDataID === 'number') {
        ids.set(entry.tableName, entry.db2FileDataID);
      }
    }
    return ids;
  }

  async function loadManifest(forceRefresh: boolean): Promise<Map<string, number>> {
    if (!forceRefresh && tableIds) return tableIds;
    if (forceRefresh && manifestRefreshInFlight) return manifestRefreshInFlight;
    if (!forceRefresh && manifestInFlight) return manifestInFlight;

    const load = (async () => {
      const file = join(dbdDir, 'manifest.json');
      if (!forceRefresh) {
        try {
          tableIds = parseManifest(await readFile(file, 'utf8'));
          return tableIds;
        } catch {
          // Not cached yet or unreadable; download below.
        }
      }
      const text = await downloadText(MANIFEST_URL, 'manifest.json');
      const ids = parseManifest(text);
      await writeAtomically(file, text);
      tableIds = ids;
      return ids;
    })();

    if (forceRefresh) manifestRefreshInFlight = load;
    else manifestInFlight = load;
    try {
      return await load;
    } finally {
      if (forceRefresh && manifestRefreshInFlight === load) manifestRefreshInFlight = undefined;
      if (!forceRefresh && manifestInFlight === load) manifestInFlight = undefined;
    }
  }

  async function fileDataId(tableName: string): Promise<number> {
    const cached = (await loadManifest(false)).get(tableName);
    if (cached !== undefined) return cached;
    const refreshed = (await loadManifest(true)).get(tableName);
    if (refreshed !== undefined) return refreshed;
    throw new Error(`Table ${tableName} is missing from the WoWDBDefs manifest.`);
  }

  async function schema(tableName: string, buildVersion: string, layoutHash: string): Promise<DbdField[]> {
    const existing = parsedCache.get(tableName)?.getStructure(buildVersion, layoutHash);
    if (existing) return existing;

    const key = `${tableName}:${buildVersion}:${layoutHash}`;
    const pending = schemaInFlight.get(key);
    if (pending) return pending;

    const load = (async () => {
      const file = join(dbdDir, `${tableName}.dbd`);
      try {
        const parsed = parseDBD(await readFile(file, 'utf8'));
        const matched = parsed.getStructure(buildVersion, layoutHash);
        if (matched) {
          parsedCache.set(tableName, parsed);
          return matched;
        }
      } catch {
        // Not cached yet or stale; download below.
      }

      const text = await downloadText(`${DEFINITION_URL}${encodeURIComponent(tableName)}.dbd`, `${tableName}.dbd`);
      const parsed = parseDBD(text);
      await writeAtomically(file, text);
      parsedCache.set(tableName, parsed);

      const matched = parsed.getStructure(buildVersion, layoutHash);
      if (!matched) {
        throw new Error(`No table definition matches ${tableName} (${buildVersion}, layout ${layoutHash}).`);
      }
      return matched;
    })();

    schemaInFlight.set(key, load);
    try {
      return await load;
    } finally {
      schemaInFlight.delete(key);
    }
  }

  return { fileDataId, schema };
}

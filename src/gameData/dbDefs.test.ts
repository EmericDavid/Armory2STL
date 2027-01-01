import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDbDefsStore } from './dbDefs';
import { readWDC, readWDCHeader } from './wowExport/wdc.js';

const MANIFEST = JSON.stringify([
  { tableName: 'ExampleTable', db2FileDataID: 424242 },
]);

const DBD_V1 = `COLUMNS
int ID
locstring Name_lang

LAYOUT A1B2C3D4
BUILD 12.0.0.1000-12.1.7.71586
$noninline,id$ID<32> // primary key
Name_lang // localized English label
`;

const DBD_V2 = `${DBD_V1}
LAYOUT DEADBEEF
BUILD 12.1.7.71586, 12.2.0.80000
$noninline,id$ID<32>
Name_lang
`;

/** Builds a minimal synthetic WDC5 file with one string column and a non-inline ID list. */
function buildSyntheticWdc5(layoutHashHex: string, rows: Array<{ id: number; name: string }>): Buffer {
  const stringChunks: Buffer[] = [Buffer.from([0])];
  const stringOffsets: number[] = [];
  let strCursor = 1;
  for (const row of rows) {
    stringOffsets.push(strCursor);
    const bytes = Buffer.from(row.name + '\0', 'utf8');
    stringChunks.push(bytes);
    strCursor += bytes.length;
  }
  const stringBlock = Buffer.concat(stringChunks);
  const recordSize = 4;
  const recordDataSize = recordSize * rows.length;
  const idListSize = rows.length * 4;

  // WDC5 header: 4 (magic) + 4 (schemaVersion) + 128 (buildString) + 72 (common header) = 208 bytes
  // Section header (WDC3+): 40 bytes, fields[1]: 4 bytes, fieldStorageInfo[1]: 24 bytes -> total 276 bytes
  const headerSize = 208 + 40 + 4 + 24;
  const totalSize = headerSize + recordDataSize + stringBlock.length + idListSize;
  const buf = Buffer.alloc(totalSize);

  let pos = 0;
  buf.write('WDC5', pos, 'ascii'); pos += 4;
  buf.writeUInt32LE(1, pos); pos += 4;
  pos += 128; // schema build string

  buf.writeUInt32LE(rows.length, pos); pos += 4; // recordCount
  buf.writeUInt32LE(1, pos); pos += 4; // fieldCount
  buf.writeUInt32LE(recordSize, pos); pos += 4; // recordSize
  buf.writeUInt32LE(stringBlock.length, pos); pos += 4; // stringTableSize
  buf.writeUInt32LE(0, pos); pos += 4; // tableHash
  const hashBytes = Buffer.from(layoutHashHex, 'hex').reverse();
  hashBytes.copy(buf, pos); pos += 4; // layoutHash
  buf.writeUInt32LE(rows[0]!.id, pos); pos += 4; // minID
  buf.writeUInt32LE(rows.at(-1)!.id, pos); pos += 4; // maxID
  buf.writeUInt32LE(0, pos); pos += 4; // locale
  buf.writeUInt16LE(0x04, pos); pos += 2; // flags (has id list, normal records)
  buf.writeUInt16LE(0, pos); pos += 2; // idIndex
  buf.writeUInt32LE(1, pos); pos += 4; // totalFieldCount
  buf.writeUInt32LE(recordSize, pos); pos += 4; // bitpackedDataOffset
  buf.writeUInt32LE(0, pos); pos += 4; // lookupColumnCount
  buf.writeUInt32LE(24, pos); pos += 4; // fieldStorageInfoSize
  buf.writeUInt32LE(0, pos); pos += 4; // commonDataSize
  buf.writeUInt32LE(0, pos); pos += 4; // palletDataSize
  buf.writeUInt32LE(1, pos); pos += 4; // sectionCount

  // Section 0 header
  buf.writeBigUInt64LE(0n, pos); pos += 8; // tactKeyHash
  buf.writeUInt32LE(headerSize, pos); pos += 4; // fileOffset
  buf.writeUInt32LE(rows.length, pos); pos += 4; // recordCount
  buf.writeUInt32LE(stringBlock.length, pos); pos += 4; // stringTableSize
  buf.writeUInt32LE(0, pos); pos += 4; // offsetRecordsEnd
  buf.writeUInt32LE(idListSize, pos); pos += 4; // idListSize
  buf.writeUInt32LE(0, pos); pos += 4; // relationshipDataSize
  buf.writeUInt32LE(0, pos); pos += 4; // offsetMapIDCount
  buf.writeUInt32LE(0, pos); pos += 4; // copyTableCount

  // fields[1]
  buf.writeInt16LE(0, pos); pos += 2;
  buf.writeUInt16LE(0, pos); pos += 2;

  // fieldStorageInfo[1]: offsetBits=0, sizeBits=32, additional=0, compression=None(0)
  buf.writeUInt16LE(0, pos); pos += 2;
  buf.writeUInt16LE(32, pos); pos += 2;
  buf.writeUInt32LE(0, pos); pos += 4;
  buf.writeUInt32LE(0, pos); pos += 4;
  pos += 12;

  // Record data: relative string offsets for WDC3+
  for (let i = 0; i < rows.length; i++) {
    const absRecOfs = i * recordSize - rows.length * recordSize;
    const relOfs = stringOffsets[i]! - absRecOfs;
    buf.writeUInt32LE(relOfs, pos);
    pos += 4;
  }
  stringBlock.copy(buf, pos); pos += stringBlock.length;
  for (const row of rows) {
    buf.writeUInt32LE(row.id, pos);
    pos += 4;
  }
  return buf;
}

describe('runtime table definition cache and WDC reader', () => {
  const tempDirs: string[] = [];
  afterEach(async () => {
    for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true });
  });

  async function makeCacheDir(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), 'armory2stl-dbd-'));
    tempDirs.push(dir);
    return dir;
  }

  it('downloads table definitions on first launch and reuses the disk cache on the next launch', async () => {
    const cacheDir = await makeCacheDir();
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/manifest.json')) return new Response(MANIFEST, { status: 200 });
      if (url.endsWith('/ExampleTable.dbd')) return new Response(DBD_V1, { status: 200 });
      return new Response('Not Found', { status: 404 });
    });

    const firstLaunch = createDbDefsStore(cacheDir, fetchMock);
    expect(await firstLaunch.fileDataId('ExampleTable')).toBe(424242);
    const db2 = buildSyntheticWdc5('A1B2C3D4', [{ id: 1, name: 'Human' }, { id: 2, name: 'Orc' }]);
    const { layoutHash } = readWDCHeader(db2);
    const fields = await firstLaunch.schema('ExampleTable', '12.1.7.71586', layoutHash);
    const rows = readWDC(db2, fields);
    expect(rows.get(1)).toEqual({ ID: 1, Name_lang: 'Human' });
    expect(rows.get(2)).toEqual({ ID: 2, Name_lang: 'Orc' });
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // Next launch: fresh store against the same cache directory must not hit the network.
    const offlineFetch = vi.fn(async () => { throw new Error('Should not download when cached.'); });
    const nextLaunch = createDbDefsStore(cacheDir, offlineFetch);
    expect(await nextLaunch.fileDataId('ExampleTable')).toBe(424242);
    const cachedFields = await nextLaunch.schema('ExampleTable', '12.1.7.71586', layoutHash);
    expect(readWDC(db2, cachedFields).get(2)).toEqual({ ID: 2, Name_lang: 'Orc' });
    expect(offlineFetch).not.toHaveBeenCalled();
  });

  it('refreshes a cached definition when a patch changes the table layout hash', async () => {
    const cacheDir = await makeCacheDir();
    let dbdBody = DBD_V1;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/manifest.json')) return new Response(MANIFEST, { status: 200 });
      if (url.endsWith('/ExampleTable.dbd')) return new Response(dbdBody, { status: 200 });
      return new Response('Not Found', { status: 404 });
    });

    const first = createDbDefsStore(cacheDir, fetchMock);
    await first.schema('ExampleTable', '12.1.7.71586', 'A1B2C3D4');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Simulate a patch introducing layout DEADBEEF even within the same build number.
    dbdBody = DBD_V2;
    const patched = createDbDefsStore(cacheDir, fetchMock);
    const patchedDb2 = buildSyntheticWdc5('DEADBEEF', [{ id: 86, name: 'Haranir' }]);
    const fields = await patched.schema('ExampleTable', '12.1.7.71586', readWDCHeader(patchedDb2).layoutHash);
    expect(readWDC(patchedDb2, fields).get(86)).toEqual({ ID: 86, Name_lang: 'Haranir' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('recovers and downloads the manifest after a transient network failure', async () => {
    const cacheDir = await makeCacheDir();
    let offline = true;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (offline) throw new Error('Network unreachable');
      const url = String(input);
      if (url.endsWith('/manifest.json')) return new Response(MANIFEST, { status: 200 });
      return new Response('Not Found', { status: 404 });
    });

    const store = createDbDefsStore(cacheDir, fetchMock);
    await expect(store.fileDataId('ExampleTable')).rejects.toThrow(/Connect to the internet/);
    offline = false;
    expect(await store.fileDataId('ExampleTable')).toBe(424242);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

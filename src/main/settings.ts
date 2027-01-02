import { readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { app } from 'electron';
import { DEFAULT_CLEARANCE_MM } from '../core/design';
import { readClearance, readPrintScale } from '../core/designFile';
import { DEFAULT_PRINT_SCALE } from '../core/printScale';
import { DEFAULT_REMESH, readDetailMm, type DetailMm } from '../core/remeshSettings';

/** A missing or damaged preference should never prevent the editor from opening. */
async function loadPreference<T>(name: string, read: (value: unknown) => T, fallback: T): Promise<T> {
  try {
    return read(JSON.parse(await readFile(join(app.getPath('userData'), `${name}.json`), 'utf8')));
  } catch {
    return fallback;
  }
}

async function savePreference(name: string, value: number): Promise<void> {
  const path = join(app.getPath('userData'), `${name}.json`);
  await writeFile(`${path}.tmp`, JSON.stringify(value), 'utf8');
  await rename(`${path}.tmp`, path);
}

export const loadClearance = () => loadPreference('clearance', readClearance, DEFAULT_CLEARANCE_MM);
export const saveClearance = (value: number) => savePreference('clearance', value);
export const loadDetail = () => loadPreference('detail', readDetailMm, DEFAULT_REMESH.voxelMm);
export const saveDetail = (value: DetailMm) => savePreference('detail', value);
export const loadPrintScale = () => loadPreference('print-scale', readPrintScale, DEFAULT_PRINT_SCALE);
export const savePrintScale = (value: number) => savePreference('print-scale', value);

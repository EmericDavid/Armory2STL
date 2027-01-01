import { readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { app } from 'electron';
import { DEFAULT_CLEARANCE_MM } from '../core/design';
import { readClearance } from '../core/designFile';

function clearancePath(): string {
  return join(app.getPath('userData'), 'clearance.json');
}

/** A missing or damaged preference should never prevent the editor from opening. */
export async function loadClearance(): Promise<number> {
  try {
    return readClearance(JSON.parse(await readFile(clearancePath(), 'utf8')));
  } catch {
    return DEFAULT_CLEARANCE_MM;
  }
}

export async function saveClearance(clearanceMm: number): Promise<void> {
  const path = clearancePath();
  await writeFile(`${path}.tmp`, JSON.stringify(clearanceMm), 'utf8');
  await rename(`${path}.tmp`, path);
}

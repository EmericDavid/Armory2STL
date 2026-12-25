import { constants, type Stats } from 'node:fs';
import { copyFile, lstat, mkdtemp, rename, rm, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { exportPrintFiles } from '../core/exportPrintFiles';
import type { ExportPaths } from '../shared/api';

/** Stages both files on the destination volume and rolls back an incomplete publish. */
export async function savePrintFiles(
  paths: ExportPaths,
  files: Awaited<ReturnType<typeof exportPrintFiles>>,
  existingThreeMfStats: Stats | undefined,
): Promise<void> {
  const staging = await mkdtemp(join(dirname(paths.stlZip), '.armory2stl-'));
  const stagedThreeMf = join(staging, 'export.3mf');
  const stagedZip = join(staging, 'export.zip');
  const previousThreeMf = join(staging, 'previous.3mf');
  let keepBackup = false;
  try {
    await writeFile(stagedThreeMf, files.threeMf);
    await writeFile(stagedZip, files.stlZip);

    if (existingThreeMfStats) {
      await copyFile(paths.threeMf, previousThreeMf, constants.COPYFILE_EXCL);
      const current = await lstat(paths.threeMf);
      if (!current.isFile() || current.ino !== existingThreeMfStats.ino
        || current.dev !== existingThreeMfStats.dev || current.mtimeMs !== existingThreeMfStats.mtimeMs) {
        throw new Error(`The 3MF changed after confirmation. Try exporting again. ${paths.threeMf}`);
      }
      await rename(stagedThreeMf, paths.threeMf);
    } else {
      // An exclusive publish also protects a file created after the save dialog.
      await copyFile(stagedThreeMf, paths.threeMf, constants.COPYFILE_EXCL);
    }

    try {
      await rename(stagedZip, paths.stlZip);
    } catch (error) {
      try {
        if (existingThreeMfStats) await rename(previousThreeMf, paths.threeMf);
        else await unlink(paths.threeMf);
      } catch (rollbackError) {
        keepBackup = Boolean(existingThreeMfStats);
        const detail = keepBackup ? ` Previous 3MF saved at ${previousThreeMf}.` : '';
        throw new AggregateError([error, rollbackError], `Could not save the STL zip or restore the 3MF.${detail}`);
      }
      throw error;
    }
  } finally {
    if (!keepBackup) await rm(staging, { recursive: true, force: true });
  }
}

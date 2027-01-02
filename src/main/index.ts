import { lstat, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { app, BrowserWindow, dialog, ipcMain, type OpenDialogOptions, type SaveDialogOptions } from 'electron';
import { DEFAULT_BASE_SIZE_ID, type BaseSizeId } from '../core/baseSize';
import type { BuiltPieces } from '../core/buildPieces';
import { CENTRED, DEFAULT_CLEARANCE_MM, DEFAULT_POSE, PLAIN_RIM, type Character, type Design, type Pose } from '../core/design';
import {
  readBaseProps, readBaseSizeId, readCharacter, readClearance, readNameOnPlate, readPlacement,
  readPose, readPrintScale, readRemeshSettings, serializeDesign,
} from '../core/designFile';
import { isMissingAnimationError } from '../core/pose';
import { DEFAULT_PRINT_SCALE } from '../core/printScale';
import { DEFAULT_REMESH } from '../core/remeshSettings';
import { findRetailInstall } from '../gameData/localProvider';
import type { AnimationClipSummary, CustomizationOption } from '../gameData/provider';
import { IPC, type Armory2StlApi, type ExportStage } from '../shared/api';
import { offerAppUpdate } from './appUpdate';
import { runGeometry, useInstall } from './runGeometry';
import { savePrintFiles } from './savePrintFiles';
import { loadClearance, loadDetail, loadPrintScale, saveClearance, saveDetail, savePrintScale } from './settings';

let design: Design = {
  character: { raceId: 1, bodyType: 0, choices: [] },
  pose: DEFAULT_POSE,
  base: { nameOnPlate: PLAIN_RIM, sizeId: null, props: [] },
  printScale: DEFAULT_PRINT_SCALE,
  placement: CENTRED,
  clearanceMm: DEFAULT_CLEARANCE_MM,
  remesh: { ...DEFAULT_REMESH },
};
let suggestedBaseSizeId: BaseSizeId = DEFAULT_BASE_SIZE_ID;
let sockets: BuiltPieces['sockets'];
let install: string | undefined;
const designFilters = [{ name: 'Design JSON', extensions: ['json'] }];

function effectiveBaseSizeId(sizeId: BaseSizeId | null = design.base.sizeId): BaseSizeId {
  return sizeId ?? suggestedBaseSizeId;
}

function runBuildBase(base: Design['base']) {
  return runGeometry('buildBase', {
    ...base,
    sockets,
    sizeId: effectiveBaseSizeId(base.sizeId),
    printScale: design.printScale,
    remesh: design.remesh,
  });
}

function acceptPieces(next: Design, pieces: BuiltPieces) {
  suggestedBaseSizeId = pieces.suggested.id;
  sockets = pieces.sockets;
  design = next;
  const { base, figure, suggested, figureSeatMm } = pieces;
  return { base, figure, suggested, figureSeatMm };
}

async function updateBase(base: Design['base']) {
  const preview = await runBuildBase(base);
  design = { ...design, base };
  return preview;
}

function createWindow(): BrowserWindow {
  const window = new BrowserWindow({
    width: 1100,
    height: 800,
    minWidth: 840,
    minHeight: 540,
    title: 'Armory2STL',
    backgroundColor: '#2b2b2e',
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.cjs'),
      sandbox: true,
      contextIsolation: true,
    },
  });
  if (process.env['ELECTRON_RENDERER_URL']) {
    void window.loadURL(process.env['ELECTRON_RENDERER_URL']);
  } else {
    void window.loadFile(join(import.meta.dirname, '../renderer/index.html'));
  }
  return window;
}

function preview(next: Design, built: BuiltPieces, customizations: CustomizationOption[]) {
  return {
    pieces: acceptPieces(next, built),
    texturedCharacter: built.texturedCharacter,
    character: next.character,
    customizations,
    pose: next.pose,
    animations: built.animations,
    baseSizeId: next.base.sizeId,
    nameOnPlate: next.base.nameOnPlate,
    props: next.base.props,
    printScale: next.printScale,
    placement: next.placement,
    clearanceMm: next.clearanceMm,
    remesh: next.remesh,
  };
}

function customizationsFor(character: Character) {
  return runGeometry('listCustomizations', { raceId: character.raceId, bodyType: character.bodyType });
}

async function buildPreviewWithRaces(next: Design) {
  const [built, races, customizations] = await Promise.all([
    runGeometry('buildPieces', next),
    runGeometry('listRaces', null),
    customizationsFor(next.character),
  ]);
  return { ...preview(next, built, customizations), races };
}

ipcMain.handle(IPC.buildPieces, async (): ReturnType<Armory2StlApi['buildPieces']> => {
  try {
    return { ...(await buildPreviewWithRaces(design)), install };
  } catch (error) {
    if (design.remesh.voxelMm === DEFAULT_REMESH.voxelMm) throw error;
    const next = { ...design, remesh: { ...design.remesh, voxelMm: DEFAULT_REMESH.voxelMm } };
    const recovered = await buildPreviewWithRaces(next).catch(() => { throw error; });
    const reason = error instanceof Error ? error.message : String(error);
    return { ...recovered, install, warning: `Using ${next.remesh.voxelMm} mm detail. ${reason}` };
  }
});

ipcMain.handle(IPC.chooseInstall, async (event): ReturnType<Armory2StlApi['chooseInstall']> => {
  const owner = BrowserWindow.fromWebContents(event.sender);
  const options: OpenDialogOptions = { title: 'Choose World of Warcraft or _retail_', properties: ['openDirectory'] };
  const result = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options);
  if (result.canceled || !result.filePaths[0]) return null;
  const folder = await findRetailInstall(result.filePaths[0]);
  if (!folder) throw new Error('Choose a World of Warcraft folder with an active retail install.');
  const previousInstall = install;
  useInstall(folder);
  try {
    // Switching from synthetic fallback clears synthetic customization IDs and resets Pose.
    const next = previousInstall === undefined
      ? {
          ...design,
          character: { raceId: design.character.raceId, bodyType: design.character.bodyType, choices: [] },
          pose: { ...DEFAULT_POSE },
        }
      : design;
    const built = await buildPreviewWithRaces(next);
    install = folder;
    return { folder, ...built };
  } catch (error) {
    useInstall(previousInstall);
    throw error;
  }
});

function clampPoseToAnimations(pose: Pose, animations: AnimationClipSummary[]): Pose {
  const clip = animations.find((anim) => anim.id === pose.animationId);
  if (!clip || pose.frameTimeMs <= clip.durationMs) return pose;
  return { ...pose, frameTimeMs: clip.durationMs };
}

ipcMain.handle(IPC.setCharacter, async (_event, value: unknown): ReturnType<Armory2StlApi['setCharacter']> => {
  const character = readCharacter(value);
  let next = { ...design, character };
  let built: BuiltPieces;
  try {
    built = await runGeometry('buildPieces', next);
  } catch (error) {
    if (next.pose.animationId === DEFAULT_POSE.animationId || !isMissingAnimationError(error, next.pose.animationId)) {
      throw error;
    }
    next = { ...next, pose: { ...DEFAULT_POSE } };
    built = await runGeometry('buildPieces', next);
  }
  const customizations = await customizationsFor(character);
  const clampedPose = clampPoseToAnimations(next.pose, built.animations);
  next = { ...next, pose: clampedPose };
  return {
    pieces: acceptPieces(next, built),
    texturedCharacter: built.texturedCharacter,
    character,
    customizations,
    pose: clampedPose,
    animations: built.animations,
  };
});

ipcMain.handle(IPC.previewPose, async (_event, value: unknown): ReturnType<Armory2StlApi['previewPose']> => {
  const pose = readPose(value);
  return runGeometry('previewPose', { character: design.character, pose });
});

ipcMain.handle(IPC.setPose, async (_event, value: unknown): ReturnType<Armory2StlApi['setPose']> => {
  const pose = readPose(value);
  const next = { ...design, pose };
  const built = await runGeometry('buildPieces', next);
  const clamped = clampPoseToAnimations(pose, built.animations);
  const finalDesign = { ...next, pose: clamped };
  return {
    pieces: acceptPieces(finalDesign, built),
    texturedCharacter: built.texturedCharacter,
    pose: clamped,
  };
});

ipcMain.handle(IPC.searchProps, (_event, query: string, start: number): ReturnType<Armory2StlApi['searchProps']> =>
  runGeometry('searchProps', { query, start }),
);

ipcMain.handle(IPC.setProps, async (_event, rawProps: unknown): ReturnType<Armory2StlApi['setProps']> => {
  const next = { ...design, base: { ...design.base, props: readBaseProps(rawProps) } };
  return acceptPieces(next, await runGeometry('buildPieces', next));
});

ipcMain.handle(IPC.setBaseSize, (_event, value: unknown): ReturnType<Armory2StlApi['setBaseSize']> =>
  updateBase({ ...design.base, sizeId: readBaseSizeId(value) }),
);

ipcMain.handle(IPC.setNameOnPlate, (_event, value: unknown): ReturnType<Armory2StlApi['setNameOnPlate']> =>
  updateBase({ ...design.base, nameOnPlate: readNameOnPlate(value) }),
);

let pendingPrintScale: Promise<unknown> = Promise.resolve();

ipcMain.handle(IPC.setPrintScale, async (_event, value: unknown): ReturnType<Armory2StlApi['setPrintScale']> => {
  const printScale = readPrintScale(value);
  const update = pendingPrintScale.then(async () => {
    const next = { ...design, printScale };
    const built = await runGeometry('buildPieces', next);
    await savePrintScale(printScale);
    return acceptPieces(next, built);
  });
  pendingPrintScale = update.catch(() => undefined);
  return update;
});

ipcMain.handle(IPC.setFigure, async (_event, position: unknown, clearance: unknown): ReturnType<Armory2StlApi['setFigure']> => {
  const next = { ...design, placement: readPlacement(position), clearanceMm: readClearance(clearance) };
  const built = await runGeometry('buildPieces', next);
  if (next.clearanceMm !== design.clearanceMm) await saveClearance(next.clearanceMm);
  return acceptPieces(next, built);
});

ipcMain.handle(IPC.setRemeshSettings, async (_event, value: unknown): ReturnType<Armory2StlApi['setRemeshSettings']> => {
  const next = { ...design, remesh: readRemeshSettings(value) };
  const built = await runGeometry('buildPieces', next);
  if (next.remesh.voxelMm !== design.remesh.voxelMm) await saveDetail(next.remesh.voxelMm);
  return acceptPieces(next, built);
});

async function savePath(owner: BrowserWindow | null, options: SaveDialogOptions): Promise<string | null> {
  const choice = owner ? await dialog.showSaveDialog(owner, options) : await dialog.showSaveDialog(options);
  return choice.canceled || !choice.filePath ? null : choice.filePath;
}

ipcMain.handle(IPC.saveDesign, async (event): ReturnType<Armory2StlApi['saveDesign']> => {
  const owner = BrowserWindow.fromWebContents(event.sender);
  const path = await savePath(owner, { title: 'Save Design', defaultPath: 'figurine.json', filters: designFilters });
  if (path) await writeFile(path, serializeDesign(design), 'utf8');
  return path;
});

ipcMain.handle(IPC.openDesign, async (event): ReturnType<Armory2StlApi['openDesign']> => {
  const owner = BrowserWindow.fromWebContents(event.sender);
  const options = { title: 'Open Design', filters: designFilters };
  const choice = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options);
  const path = choice.filePaths[0];
  if (choice.canceled || !path) return null;

  const loaded = await runGeometry('loadDesign', await readFile(path, 'utf8'));
  const customizations = await customizationsFor(loaded.design.character);
  return { path, ...preview(loaded.design, loaded.pieces, customizations) };
});

ipcMain.handle(IPC.exportFitTest, async (event): ReturnType<Armory2StlApi['exportFitTest']> => {
  const owner = BrowserWindow.fromWebContents(event.sender);
  const options = {
    title: 'Export Fit Test',
    defaultPath: `fit-test-${design.clearanceMm}mm.zip`,
    filters: [{ name: 'Zip of STLs', extensions: ['zip'] }],
  };
  const path = await savePath(owner, options);
  if (path) await writeFile(path, await runGeometry('exportFitTest', design.clearanceMm));
  return path;
});

ipcMain.handle(IPC.exportPrintFiles, async (event): ReturnType<Armory2StlApi['exportPrintFiles']> => {
  const owner = BrowserWindow.fromWebContents(event.sender);
  const options = {
    title: 'Export print files (.zip and .3mf)',
    defaultPath: 'figurine.zip',
    filters: [{ name: 'Zip of STLs', extensions: ['zip'] }],
  };
  const stlZip = await savePath(owner, options);
  if (!stlZip) return null;
  const threeMf = `${stlZip.replace(/\.zip$/i, '')}.3mf`;
  const existingThreeMfStats = await lstat(threeMf).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
    return undefined;
  });
  if (existingThreeMfStats) {
    if (!existingThreeMfStats.isFile()) throw new Error(`The 3MF destination is not a regular file: ${threeMf}`);
    const confirmation = {
      type: 'warning' as const,
      message: 'Replace the existing 3MF?',
      detail: threeMf,
      buttons: ['Cancel', 'Replace'],
      defaultId: 0,
      cancelId: 0,
    };
    const answer = owner
      ? await dialog.showMessageBox(owner, confirmation)
      : await dialog.showMessageBox(confirmation);
    if (answer.response !== 1) return null;
  }

  const paths = { stlZip, threeMf };
  const reportStage = (stage: ExportStage) => {
    if (!event.sender.isDestroyed()) event.sender.send(IPC.exportStage, stage);
  };
  const files = await runGeometry('exportPrintFiles', design, reportStage);
  reportStage('saving');
  await savePrintFiles(paths, files, existingThreeMfStats);
  return paths;
});

void app.whenReady().then(async () => {
  const [clearanceMm, voxelMm, printScale] = await Promise.all([loadClearance(), loadDetail(), loadPrintScale()]);
  design = { ...design, clearanceMm, printScale, remesh: { ...DEFAULT_REMESH, voxelMm } };
  install = await findRetailInstall();
  useInstall(install);
  const window = createWindow();
  void offerAppUpdate(window);
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => app.quit());

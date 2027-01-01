import { lstat, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { app, BrowserWindow, dialog, ipcMain, type OpenDialogOptions } from 'electron';
import { DEFAULT_BASE_SIZE_ID, suggestBaseSize, type BaseSizeId } from '../core/baseSize';
import type { Design } from '../core/design';
import { readBaseProps, readBaseSizeId, readPrintScale, serializeDesign } from '../core/designFile';
import { DEFAULT_PRINT_SCALE } from '../core/printScale';
import { findRetailInstall } from '../gameData/localProvider';
import { IPC, type Armory2StlApi } from '../shared/api';
import { offerAppUpdate } from './appUpdate';
import { runGeometry, useInstall } from './runGeometry';
import { savePrintFiles } from './savePrintFiles';

let design: Design = {
  character: { raceId: 1, bodyType: 0 },
  base: { sizeId: null, props: [] },
  printScale: DEFAULT_PRINT_SCALE,
};
let suggestedBaseSizeId: BaseSizeId = DEFAULT_BASE_SIZE_ID;
let install: string | undefined;
const designFilters = [{ name: 'Design JSON', extensions: ['json'] }];

function effectiveBaseSizeId(sizeId: BaseSizeId | null = design.base.sizeId): BaseSizeId {
  return sizeId ?? suggestedBaseSizeId;
}

function runBuildBase(base: Design['base']) {
  return runGeometry('buildBase', {
    sizeId: effectiveBaseSizeId(base.sizeId),
    props: base.props,
    printScale: design.printScale,
  });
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

ipcMain.handle(IPC.buildPieces, async (): ReturnType<Armory2StlApi['buildPieces']> => {
  const pieces = await runGeometry('buildPieces', design);
  suggestedBaseSizeId = suggestBaseSize(pieces.figure).id;
  return {
    pieces,
    baseSizeId: design.base.sizeId,
    props: design.base.props,
    printScale: design.printScale,
    install,
  };
});

ipcMain.handle(IPC.chooseInstall, async (event): ReturnType<Armory2StlApi['chooseInstall']> => {
  const owner = BrowserWindow.fromWebContents(event.sender);
  const options: OpenDialogOptions = { title: 'Choose World of Warcraft or _retail_', properties: ['openDirectory'] };
  const result = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options);
  if (result.canceled || !result.filePaths[0]) return null;
  const folder = await findRetailInstall(result.filePaths[0]);
  if (!folder) throw new Error('Choose a World of Warcraft folder with an active retail install.');
  useInstall(folder);
  try {
    const base = design.base.props.length ? await runBuildBase(design.base) : undefined;
    install = folder;
    return { folder, base };
  } catch (error) {
    useInstall(install);
    throw error;
  }
});

ipcMain.handle(IPC.searchProps, (_event, query: string, start: number): ReturnType<Armory2StlApi['searchProps']> =>
  runGeometry('searchProps', { query, start }),
);

ipcMain.handle(IPC.setProps, (_event, rawProps: unknown): ReturnType<Armory2StlApi['setProps']> =>
  updateBase({ ...design.base, props: readBaseProps(rawProps) }),
);

ipcMain.handle(IPC.setBaseSize, (_event, value: unknown): ReturnType<Armory2StlApi['setBaseSize']> =>
  updateBase({ ...design.base, sizeId: readBaseSizeId(value) }),
);

ipcMain.handle(IPC.setPrintScale, async (_event, value: unknown): ReturnType<Armory2StlApi['setPrintScale']> => {
  const printScale = readPrintScale(value);
  const next = { ...design, printScale };
  const pieces = await runGeometry('buildPieces', next);
  suggestedBaseSizeId = suggestBaseSize(pieces.figure).id;
  design = next;
  return pieces;
});

ipcMain.handle(IPC.saveDesign, async (event): ReturnType<Armory2StlApi['saveDesign']> => {
  const owner = BrowserWindow.fromWebContents(event.sender);
  const options = { title: 'Save Design', defaultPath: 'figurine.json', filters: designFilters };
  const choice = owner ? await dialog.showSaveDialog(owner, options) : await dialog.showSaveDialog(options);
  if (choice.canceled || !choice.filePath) return null;

  await writeFile(choice.filePath, serializeDesign(design), 'utf8');
  return choice.filePath;
});

ipcMain.handle(IPC.openDesign, async (event): ReturnType<Armory2StlApi['openDesign']> => {
  const owner = BrowserWindow.fromWebContents(event.sender);
  const options = { title: 'Open Design', filters: designFilters };
  const choice = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options);
  const path = choice.filePaths[0];
  if (choice.canceled || !path) return null;

  const loaded = await runGeometry('loadDesign', await readFile(path, 'utf8'));
  design = loaded.design;
  suggestedBaseSizeId = suggestBaseSize(loaded.pieces.figure).id;
  return {
    path,
    pieces: loaded.pieces,
    baseSizeId: design.base.sizeId,
    props: design.base.props,
    printScale: design.printScale,
  };
});

ipcMain.handle(IPC.exportPrintFiles, async (event): ReturnType<Armory2StlApi['exportPrintFiles']> => {
  const owner = BrowserWindow.fromWebContents(event.sender);
  const options = {
    title: 'Export print files (.zip and .3mf)',
    defaultPath: 'figurine.zip',
    filters: [{ name: 'Zip of STLs', extensions: ['zip'] }],
  };
  const choice = owner ? await dialog.showSaveDialog(owner, options) : await dialog.showSaveDialog(options);
  if (choice.canceled || !choice.filePath) return null;
  const stlZip = choice.filePath;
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
  await savePrintFiles(paths, await runGeometry('exportPrintFiles', design), existingThreeMfStats);
  return paths;
});

void app.whenReady().then(async () => {
  install = await findRetailInstall();
  useInstall(install);
  const window = createWindow();
  void offerAppUpdate(window);
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => app.quit());

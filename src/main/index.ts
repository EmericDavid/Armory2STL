import { lstat, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { app, BrowserWindow, dialog, ipcMain } from 'electron';
import { buildPieces } from '../core/buildPieces';
import type { Design } from '../core/design';
import { loadDesign, serializeDesign } from '../core/designFile';
import { exportPrintFiles } from '../core/exportPrintFiles';
import { createFakeGameDataProvider } from '../gameData/fakeProvider';
import { IPC, type Armory2StlApi } from '../shared/api';
import { savePrintFiles } from './savePrintFiles';

// Until the real provider lands (ticket 12), the app shows the synthetic Figure.
const gameData = createFakeGameDataProvider();
let design: Design = { character: { raceId: 1, bodyType: 0 } };
const designFilters = [{ name: 'Design JSON', extensions: ['json'] }];

function createWindow(): BrowserWindow {
  const window = new BrowserWindow({
    width: 1100,
    height: 800,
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

ipcMain.handle(IPC.buildPieces, () => buildPieces(design, gameData));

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

  const loaded = await loadDesign(await readFile(path, 'utf8'), gameData);
  design = loaded.design;
  return { path, pieces: loaded.pieces };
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
  await savePrintFiles(paths, await exportPrintFiles(design, gameData), existingThreeMfStats);
  return paths;
});

void app.whenReady().then(() => {
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => app.quit());

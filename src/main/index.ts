import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { app, BrowserWindow, dialog, ipcMain } from 'electron';
import { buildPieces } from '../core/buildPieces';
import type { Design } from '../core/design';
import { exportStlZip } from '../core/exportStlZip';
import { createFakeGameDataProvider } from '../gameData/fakeProvider';
import { IPC } from '../shared/api';

// Until the real provider lands (ticket 12), the app shows the synthetic Figure.
const gameData = createFakeGameDataProvider();
const design: Design = { character: { raceId: 1, bodyType: 0 } };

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

ipcMain.handle(IPC.exportStlZip, async (event) => {
  const owner = BrowserWindow.fromWebContents(event.sender);
  const options = {
    title: 'Export STLs',
    defaultPath: 'figurine.zip',
    filters: [{ name: 'Zip of STLs', extensions: ['zip'] }],
  };
  const choice = owner ? await dialog.showSaveDialog(owner, options) : await dialog.showSaveDialog(options);
  if (choice.canceled || !choice.filePath) return null;
  await writeFile(choice.filePath, await exportStlZip(design, gameData));
  return choice.filePath;
});

void app.whenReady().then(() => {
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => app.quit());

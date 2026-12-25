import { app, dialog, type BrowserWindow } from 'electron';
import electronUpdater from 'electron-updater';

export async function offerAppUpdate(window: BrowserWindow): Promise<void> {
  if (!app.isPackaged || process.platform !== 'win32') return;

  const { autoUpdater } = electronUpdater;
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = false;

  try {
    const update = await autoUpdater.checkForUpdates();
    if (!update?.isUpdateAvailable || window.isDestroyed()) return;

    const updateAndRestartButtonId = 1;
    const { response } = await dialog.showMessageBox(window, {
      type: 'info',
      title: 'Armory2STL update',
      message: `Armory2STL ${update.updateInfo.version} is available.`,
      detail: 'Armory2STL will restart after downloading the update.',
      buttons: ['Later', 'Update and restart'],
      defaultId: updateAndRestartButtonId,
      cancelId: 0,
    });
    if (response !== updateAndRestartButtonId) return;

    try {
      await autoUpdater.downloadUpdate();
    } catch {
      if (!window.isDestroyed()) {
        await dialog.showMessageBox(window, {
          type: 'error',
          title: 'Armory2STL update',
          message: 'Armory2STL could not download the update.',
          detail: 'Restart Armory2STL to try again.',
        });
      }
      return;
    }
    autoUpdater.quitAndInstall(/* isSilent */ true, /* isForceRunAfter */ true);
  } catch (error) {
    console.warn('Armory2STL update check failed.', error);
  }
}

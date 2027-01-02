import { contextBridge, ipcRenderer } from 'electron';
import { IPC, type Armory2StlApi, type ExportStage } from '../shared/api';

const api: Armory2StlApi = {
  buildPieces: () => ipcRenderer.invoke(IPC.buildPieces),
  chooseInstall: () => ipcRenderer.invoke(IPC.chooseInstall),
  setCharacter: (character) => ipcRenderer.invoke(IPC.setCharacter, character),
  previewPose: (pose) => ipcRenderer.invoke(IPC.previewPose, pose),
  setPose: (pose) => ipcRenderer.invoke(IPC.setPose, pose),
  searchProps: (query, start) => ipcRenderer.invoke(IPC.searchProps, query, start),
  setProps: (props) => ipcRenderer.invoke(IPC.setProps, props),
  setBaseSize: (sizeId) => ipcRenderer.invoke(IPC.setBaseSize, sizeId),
  setNameOnPlate: (name) => ipcRenderer.invoke(IPC.setNameOnPlate, name),
  setPrintScale: (printScale) => ipcRenderer.invoke(IPC.setPrintScale, printScale),
  setFigure: (placement, clearanceMm) => ipcRenderer.invoke(IPC.setFigure, placement, clearanceMm),
  setRemeshSettings: (settings) => ipcRenderer.invoke(IPC.setRemeshSettings, settings),
  exportFitTest: () => ipcRenderer.invoke(IPC.exportFitTest),
  saveDesign: () => ipcRenderer.invoke(IPC.saveDesign),
  openDesign: () => ipcRenderer.invoke(IPC.openDesign),
  exportPrintFiles: () => ipcRenderer.invoke(IPC.exportPrintFiles),
  onExportStage: (listener) => {
    const handle = (_event: Electron.IpcRendererEvent, stage: ExportStage) => listener(stage);
    ipcRenderer.on(IPC.exportStage, handle);
    return () => { ipcRenderer.off(IPC.exportStage, handle); };
  },
};

contextBridge.exposeInMainWorld('armory2stl', api);

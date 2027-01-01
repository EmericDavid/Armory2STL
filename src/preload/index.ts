import { contextBridge, ipcRenderer } from 'electron';
import { IPC, type Armory2StlApi } from '../shared/api';

const api: Armory2StlApi = {
  buildPieces: () => ipcRenderer.invoke(IPC.buildPieces),
  chooseInstall: () => ipcRenderer.invoke(IPC.chooseInstall),
  searchProps: (query, start) => ipcRenderer.invoke(IPC.searchProps, query, start),
  setProps: (props) => ipcRenderer.invoke(IPC.setProps, props),
  setBaseSize: (sizeId) => ipcRenderer.invoke(IPC.setBaseSize, sizeId),
  setPrintScale: (printScale) => ipcRenderer.invoke(IPC.setPrintScale, printScale),
  setFigure: (placement, clearanceMm) => ipcRenderer.invoke(IPC.setFigure, placement, clearanceMm),
  exportFitTest: () => ipcRenderer.invoke(IPC.exportFitTest),
  saveDesign: () => ipcRenderer.invoke(IPC.saveDesign),
  openDesign: () => ipcRenderer.invoke(IPC.openDesign),
  exportPrintFiles: () => ipcRenderer.invoke(IPC.exportPrintFiles),
};

contextBridge.exposeInMainWorld('armory2stl', api);

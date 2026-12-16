import { contextBridge, ipcRenderer } from 'electron';
import { IPC, type Armory2StlApi } from '../shared/api';

const api: Armory2StlApi = {
  buildPieces: () => ipcRenderer.invoke(IPC.buildPieces),
  exportStlZip: () => ipcRenderer.invoke(IPC.exportStlZip),
};

contextBridge.exposeInMainWorld('armory2stl', api);

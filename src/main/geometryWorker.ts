import { parentPort, workerData } from 'node:worker_threads';
import { buildPieces } from '../core/buildPieces';
import { loadDesign } from '../core/designFile';
import { exportPrintFiles } from '../core/exportPrintFiles';
import { createFakeGameDataProvider } from '../gameData/fakeProvider';

const operations = { buildPieces, loadDesign, exportPrintFiles };
export type GeometryOperations = typeof operations;

// Until the real provider lands (ticket 12), the app shows the synthetic Figure.
const operation: keyof GeometryOperations = workerData.operation;
const result = await operations[operation](workerData.input, createFakeGameDataProvider());
parentPort!.postMessage(result);

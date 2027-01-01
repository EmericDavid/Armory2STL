import { parentPort, workerData, type MessagePort } from 'node:worker_threads';
import type { BaseSizeId } from '../core/baseSize';
import { buildBase, buildPieces, type BuiltPieces } from '../core/buildPieces';
import type { Prop } from '../core/design';
import { loadDesign } from '../core/designFile';
import { exportFitTest, exportPrintFiles } from '../core/exportPrintFiles';
import { createLocalGameDataProvider } from '../gameData/localProvider';
import type { GameDataProvider } from '../gameData/provider';

const operations = {
  buildPieces, loadDesign, exportPrintFiles, exportFitTest,
  buildBase: (
    { sizeId, props, printScale, socket }: { sizeId: BaseSizeId; props: Prop[]; printScale: number; socket: BuiltPieces['socket'] },
    data: GameDataProvider,
  ) => buildBase(sizeId, props, data, printScale, socket),
  searchProps: ({ query, start }: { query: string; start: number }, data: GameDataProvider) =>
    data.searchProps(query, start),
};
export type GeometryOperations = typeof operations;

const { install, cacheDir }: { install?: string; cacheDir: string } = workerData;
const provider = createLocalGameDataProvider(install, cacheDir);

type Job = keyof GeometryOperations;
export interface Request<K extends Job> {
  operation: K;
  input: Parameters<GeometryOperations[K]>[0];
  port: MessagePort;
}

const handlers: { [K in Job]: (input: Request<K>['input'], data: GameDataProvider) => Promise<unknown> } = operations;
parentPort!.on('message', async <K extends Job>({ operation, input, port }: Request<K>) => {
  try {
    port.postMessage({ result: await handlers[operation](input, provider) });
  } catch (error) {
    port.postMessage({ error });
  } finally {
    port.close();
  }
});

import { buildBase, buildPieces, buildTexturedPose } from '../core/buildPieces';
import type { BodyType, Design } from '../core/design';
import { loadDesign } from '../core/designFile';
import { exportFitTest, exportPrintFiles, type ExportBuildStage } from '../core/exportPrintFiles';
import { createLocalGameDataProvider } from '../gameData/localProvider';
import type { GameDataProvider } from '../gameData/provider';

const operations = {
  buildPieces: (design: Design, data: GameDataProvider) => buildPieces(design, data),
  previewPose: (input: Pick<Design, 'character' | 'pose'>, data: GameDataProvider) => buildTexturedPose(input, data),
  buildBase, loadDesign, exportPrintFiles, exportFitTest,
  listRaces: (_input: null, data: GameDataProvider) => data.listRaces(),
  listCustomizations: ({ raceId, bodyType }: { raceId: number; bodyType: BodyType }, data: GameDataProvider) =>
    data.listCustomizations(raceId, bodyType),
  searchProps: ({ query, start }: { query: string; start: number }, data: GameDataProvider) =>
    data.searchProps(query, start),
};
export type GeometryOperations = typeof operations;

const [, , cacheDir, install] = process.argv;
const provider = createLocalGameDataProvider(install, cacheDir!);

type Job = keyof GeometryOperations;
export interface Request<K extends Job> {
  operation: K;
  input: Parameters<GeometryOperations[K]>[0];
}

export type GeometryResult<K extends Job> = Awaited<ReturnType<GeometryOperations[K]>>;

export type GeometryReply<K extends Job> =
  | { stage: ExportBuildStage }
  | { result: GeometryResult<K> }
  | { error: string };

const handlers: {
  [K in Job]: (
    input: Request<K>['input'], data: GameDataProvider, onStage: (stage: ExportBuildStage) => void,
  ) => Promise<GeometryResult<K>>;
} = operations;

process.parentPort.on('message', async <K extends Job>({ data, ports }: Electron.MessageEvent) => {
  const { operation, input } = data as Request<K>;
  const port = ports[0]!;
  const send = (reply: GeometryReply<K>) => port.postMessage(reply);
  try {
    send({ result: await handlers[operation](input, provider, (stage) => send({ stage })) });
  } catch (error) {
    send({ error: error instanceof Error ? error.message : String(error) });
  } finally {
    port.close();
  }
});

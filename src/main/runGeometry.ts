/// <reference types="electron-vite/node" />
import { app, MessageChannelMain, utilityProcess, type UtilityProcess } from 'electron';
import type { ExportBuildStage } from '../core/exportPrintFiles';
import { COARSER_DETAIL } from '../core/remeshSettings';
import type { GeometryOperations, GeometryReply, GeometryResult, Request } from './geometryWorker';
import workerPath from './geometryWorker?modulePath';

let worker: UtilityProcess | undefined;
let install: string | undefined;

export function useInstall(folder: string | undefined): void {
  worker?.kill();
  worker = undefined;
  install = folder;
}

/** Reuse the retail indexes across searches and edits. Each job has its own reply port. */
export function runGeometry<K extends keyof GeometryOperations>(
  operation: K,
  input: Request<K>['input'],
  onStage?: (stage: ExportBuildStage) => void,
): Promise<GeometryResult<K>> {
  return new Promise((resolve, reject) => {
    if (!worker) {
      const args = [app.getPath('userData')];
      if (install !== undefined) args.push(install);
      // Isolate fatal V8 or native allocation failures from Electron's main process.
      const current = utilityProcess.fork(workerPath, args, { serviceName: 'Armory2STL Geometry' });
      current.on('error', (type) => console.error(`Geometry process reported ${type}.`));
      current.once('exit', () => { if (worker === current) worker = undefined; });
      worker = current;
    }
    const active = worker;
    const { port1, port2 } = new MessageChannelMain();
    const cleanup = () => {
      active.off('exit', onLost);
      port1.off('close', onLost);
      port1.close();
    };
    const onLost = () => {
      cleanup();
      if (worker === active) {
        worker = undefined;
        active.kill();
      }
      const message = 'The geometry process ended before completing the request.';
      const remeshing = operation !== 'searchProps' && operation !== 'exportFitTest'
        && operation !== 'listRaces' && operation !== 'listCustomizations' && operation !== 'previewPose';
      reject(new Error(remeshing ? `${message} It may have run out of memory. ${COARSER_DETAIL}` : message));
    };
    active.once('exit', onLost);
    port1.once('close', onLost);
    port1.on('message', ({ data }) => {
      const reply = data as GeometryReply<K>;
      if ('stage' in reply) {
        onStage?.(reply.stage);
        return;
      }
      cleanup();
      if ('error' in reply) reject(new Error(reply.error));
      else resolve(reply.result);
    });
    port1.start();
    try {
      active.postMessage({ operation, input } satisfies Request<K>, [port2]);
    } catch (error) {
      cleanup();
      port2.close();
      reject(error);
    }
  });
}

/// <reference types="electron-vite/node" />
import { MessageChannel, type Worker } from 'node:worker_threads';
import { app } from 'electron';
import type { GeometryOperations, Request } from './geometryWorker';
import createWorker from './geometryWorker?nodeWorker';

let worker: Worker | undefined;
let install: string | undefined;

export function useInstall(folder: string | undefined): void {
  if (worker) void worker.terminate();
  worker = undefined;
  install = folder;
}

/** Reuse the retail indexes across searches and edits. Each job has its own reply port. */
export function runGeometry<K extends keyof GeometryOperations>(
  operation: K,
  input: Request<K>['input'],
): Promise<Awaited<ReturnType<GeometryOperations[K]>>> {
  return new Promise((resolve, reject) => {
    if (!worker) {
      const current = createWorker({ workerData: { install, cacheDir: app.getPath('userData') } });
      current.once('exit', () => { if (worker === current) worker = undefined; });
      worker = current;
    }
    const active = worker;
    const { port1, port2 } = new MessageChannel();
    const onExit = (code: number) => reject(new Error(`Geometry worker exited without a result (code ${code}).`));
    active.once('exit', onExit);
    active.once('error', reject);
    port1.once('close', () => {
      active.off('exit', onExit);
      active.off('error', reject);
      reject(new Error('Geometry worker closed without a result.'));
    });
    port1.once('messageerror', reject);
    port1.once('message', ({ result, error }) => {
      if (error) reject(error);
      else resolve(result);
    });
    active.postMessage({ operation, input, port: port2 } satisfies Request<K>, [port2]);
  });
}

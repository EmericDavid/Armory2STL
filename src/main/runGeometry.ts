/// <reference types="electron-vite/node" />
import type { GeometryOperations } from './geometryWorker';
import createWorker from './geometryWorker?nodeWorker';

/** One job per worker so its voxel grid and WASM heap are released on exit. */
export function runGeometry<K extends keyof GeometryOperations>(
  operation: K,
  input: Parameters<GeometryOperations[K]>[0],
): Promise<Awaited<ReturnType<GeometryOperations[K]>>> {
  return new Promise((resolve, reject) => {
    const worker = createWorker({ workerData: { operation, input } });
    const onExit = (code: number) => reject(new Error(`Geometry worker exited without a result (code ${code}).`));
    worker.once('exit', onExit);
    worker.once('error', reject);
    worker.once('messageerror', reject);
    worker.once('message', (result) => {
      worker.off('exit', onExit);
      resolve(result);
    });
  });
}

import type { PreviewPieces } from '../core/buildPieces';
import { DEFAULT_REMESH, DETAIL_OPTIONS_MM, readDetailMm, type RemeshSettings } from '../core/remeshSettings';
import type { RunAction } from './propPicker';

export function remeshEditor(
  runAction: RunAction,
  showPieces: (pieces: PreviewPieces) => void,
) {
  const form = document.getElementById('remesh-settings') as HTMLFormElement;
  const detail = document.getElementById('voxel-detail') as HTMLSelectElement;
  const smoothing = document.getElementById('smooth-surface') as HTMLInputElement;
  for (const mm of DETAIL_OPTIONS_MM) {
    const label = mm === DEFAULT_REMESH.voxelMm ? `${mm} mm (default)` : `${mm} mm`;
    detail.add(new Option(label, String(mm)));
  }

  function show(settings: RemeshSettings): void {
    detail.value = String(settings.voxelMm);
    smoothing.checked = settings.smoothing;
  }

  let applied: RemeshSettings = DEFAULT_REMESH;
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    void runAction('Rebuilding with the selected surface settings…', 'Could not apply the surface settings.', async () => {
      const next = { voxelMm: readDetailMm(Number(detail.value)), smoothing: smoothing.checked };
      try {
        showPieces(await window.armory2stl.setRemeshSettings(next));
        applied = next;
        return '';
      } finally {
        show(applied);
      }
    });
  });
  return {
    show(settings: RemeshSettings) {
      applied = settings;
      show(settings);
    },
  };
}

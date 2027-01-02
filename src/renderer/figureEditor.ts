import { MAX_CLEARANCE_MM, type Placement } from '../core/design';
import type { PreviewPieces } from '../core/buildPieces';
import type { RunAction } from './propPicker';

export function figureEditor(
  run: RunAction,
  showPieces: (pieces: PreviewPieces) => void,
  onPlacementChange: (placement: Placement) => void,
) {
  const form = document.querySelector<HTMLFormElement>('#figure-placement')!;
  const x = document.querySelector<HTMLInputElement>('#figure-x')!;
  const y = document.querySelector<HTMLInputElement>('#figure-y')!;
  const rotation = document.querySelector<HTMLInputElement>('#figure-rotation')!;
  const clearance = document.querySelector<HTMLInputElement>('#clearance')!;
  clearance.max = String(MAX_CLEARANCE_MM);
  let current: Placement;
  let currentClearance: number;

  function show(placement: Placement, clearanceMm: number): void {
    current = placement;
    currentClearance = clearanceMm;
    x.valueAsNumber = placement.xMm;
    y.valueAsNumber = placement.yMm;
    rotation.valueAsNumber = placement.rotationDeg;
    clearance.valueAsNumber = clearanceMm;
  }

  form.onsubmit = (event) => {
    event.preventDefault();
    const fitTest = event.submitter?.id === 'fit-test';
    const placement = { xMm: x.valueAsNumber, yMm: y.valueAsNumber, rotationDeg: rotation.valueAsNumber };
    const clearanceMm = clearance.valueAsNumber;
    const changed = placement.xMm !== current.xMm || placement.yMm !== current.yMm
      || placement.rotationDeg !== current.rotationDeg || clearanceMm !== currentClearance;
    const progress = fitTest ? 'Exporting Fit Test…' : 'Placing the Figure…';
    void run(progress, fitTest ? 'Could not export the Fit Test.' : 'Could not place the Figure.', async () => {
      if (changed) {
        try {
          showPieces(await window.armory2stl.setFigure(placement, clearanceMm));
          show(placement, clearanceMm);
          onPlacementChange(placement);
        } catch (error) {
          show(current, currentClearance);
          throw error;
        }
      }
      if (!fitTest) return '';
      const path = await window.armory2stl.exportFitTest();
      return path ? `Saved ${path}` : '';
    });
  };
  return { show };
}

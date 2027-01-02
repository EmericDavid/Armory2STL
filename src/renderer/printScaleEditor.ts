import { BASE } from '../core/design';
import type { PreviewPieces } from '../core/buildPieces';
import {
  formatScaleRatio,
  humanMaleHeightMm,
  matchingPreset,
  PRINT_SCALE_PRESETS,
} from '../core/printScale';
import { solidSizeMm, type PrintPieces } from '../geometry/solid';
import type { RunAction } from './propPicker';

function formatMm(value: number): string {
  return `${value.toFixed(1)} mm`;
}

export function printScaleEditor(
  run: RunAction,
  showPieces: (pieces: PreviewPieces) => void,
  onScaleChange: (printScale: number) => void,
) {
  const figureReadout = document.getElementById('figure-height')!;
  const baseReadout = document.getElementById('base-size')!;
  const presetsContainer = document.getElementById('scale-presets')!;
  const customForm = document.querySelector<HTMLFormElement>('#custom-scale')!;
  const customInput = document.querySelector<HTMLInputElement>('#scale-value')!;
  const customHint = document.getElementById('scale-hint')!;

  const presetButtons = new Map<string, HTMLButtonElement>();
  let currentScale = 0;

  for (const preset of PRINT_SCALE_PRESETS) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'preset';
    button.setAttribute('aria-pressed', 'false');

    const title = document.createElement('strong');
    title.textContent = `${preset.label} (${preset.ratioLabel})`;
    const pros = document.createElement('span');
    pros.className = 'pros';
    pros.textContent = `Pros: ${preset.pros}`;
    const cons = document.createElement('span');
    cons.className = 'cons';
    cons.textContent = `Cons: ${preset.cons}`;

    button.append(title, pros, cons);
    button.onclick = () => applyScale(preset.printScale);
    presetsContainer.append(button);
    presetButtons.set(preset.id, button);
  }

  function updateCustomHint(value: number): void {
    if (Number.isFinite(value) && value > 0) {
      customHint.textContent = `Human male: ${formatMm(humanMaleHeightMm(value))} (${formatScaleRatio(value)})`;
    } else {
      customHint.textContent = 'Enter a positive ratio in mm per game yard.';
    }
  }

  function showPrintScale(printScale: number): void {
    currentScale = printScale;
    customInput.valueAsNumber = printScale;
    updateCustomHint(printScale);
    const active = matchingPreset(printScale);
    for (const preset of PRINT_SCALE_PRESETS) {
      presetButtons.get(preset.id)?.setAttribute('aria-pressed', String(preset.id === active?.id));
    }
  }

  function showReadouts({ base, figure }: PrintPieces): void {
    const figureSize = solidSizeMm(figure, BASE.height);
    const baseSize = solidSizeMm(base);
    figureReadout.textContent = formatMm(figureSize.height);
    baseReadout.textContent = `${baseSize.width.toFixed(1)} × ${baseSize.depth.toFixed(1)} mm`;
  }

  function applyScale(printScale: number): void {
    void run('Rebuilding at Print Scale…', 'Could not apply Print Scale.', async () => {
      try {
        const pieces = await window.armory2stl.setPrintScale(printScale);
        showPieces(pieces);
        showPrintScale(printScale);
        onScaleChange(printScale);
        return '';
      } catch (error) {
        if (currentScale > 0) showPrintScale(currentScale);
        throw error;
      }
    });
  }

  customInput.oninput = () => updateCustomHint(customInput.valueAsNumber);
  customForm.onsubmit = (event) => {
    event.preventDefault();
    applyScale(customInput.valueAsNumber);
  };

  return { showPrintScale, showReadouts };
}

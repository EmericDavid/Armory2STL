import {
  BASE_SIZES,
  findBaseSize,
  fitsBaseSize,
  suggestBaseSize,
  type BaseSize,
  type BaseSizeId,
} from '../core/baseSize';
import type { Solid } from '../geometry/solid';
import type { RunAction } from './propPicker';

export function baseSizeEditor(run: RunAction, showBase: (base: Solid) => void) {
  const select = document.querySelector<HTMLSelectElement>('#base-size-select')!;
  const hint = document.getElementById('base-size-hint')!;
  const useSuggestedButton = document.querySelector<HTMLButtonElement>('#use-suggested-base')!;

  const autoOption = new Option('Auto (suggested)', '');
  const roundGroup = document.createElement('optgroup');
  roundGroup.label = 'Round';
  const ovalGroup = document.createElement('optgroup');
  ovalGroup.label = 'Oval';
  for (const size of BASE_SIZES) {
    const option = new Option(size.label, size.id);
    (size.shape === 'round' ? roundGroup : ovalGroup).append(option);
  }
  select.replaceChildren(autoOption, roundGroup, ovalGroup);

  let currentSizeId: BaseSizeId | null = null;
  let currentFigure: Solid | undefined;

  function renderHint(): void {
    const suggested: BaseSize | undefined = currentFigure ? suggestBaseSize(currentFigure) : undefined;
    autoOption.textContent = suggested ? `Auto (${suggested.label})` : 'Auto (suggested)';
    select.value = currentSizeId ?? '';
    useSuggestedButton.hidden = currentSizeId === null;

    if (!suggested || !currentFigure) {
      hint.textContent = '';
      return;
    }

    const activeSize = currentSizeId ? (findBaseSize(currentSizeId) ?? suggested) : suggested;
    const fits = fitsBaseSize(currentFigure, activeSize);

    if (currentSizeId === null) {
      hint.textContent = fits
        ? `Suggested: ${suggested.label} (smallest fit).`
        : `Figure exceeds ${suggested.label}; using largest standard Base.`;
      return;
    }

    const overrideText = `Override active. Suggested: ${suggested.label}.`;
    hint.textContent = fits ? overrideText : `${overrideText} Figure overhangs this Base.`;
  }

  function showBaseSize(sizeId: BaseSizeId | null): void {
    currentSizeId = sizeId;
    renderHint();
  }

  function showFigure(figure: Solid): void {
    currentFigure = figure;
    renderHint();
  }

  function applyBaseSize(sizeId: BaseSizeId | null): void {
    void run('Rebuilding the Base…', 'Could not change the Base size.', async () => {
      try {
        showBase(await window.armory2stl.setBaseSize(sizeId));
        currentSizeId = sizeId;
        renderHint();
        return '';
      } catch (error) {
        select.value = currentSizeId ?? '';
        throw error;
      }
    });
  }

  select.onchange = () => {
    applyBaseSize(select.value === '' ? null : (select.value as BaseSizeId));
  };
  useSuggestedButton.onclick = () => applyBaseSize(null);

  return { showBaseSize, showFigure };
}

import { PLAIN_RIM, type NameOnPlate } from '../core/design';
import type { Solid } from '../geometry/solid';
import type { RunAction } from './propPicker';

export function nameOnPlateEditor(run: RunAction, showBase: (base: Solid) => void) {
  const form = document.querySelector<HTMLFormElement>('#name-on-plate')!;
  const text = document.querySelector<HTMLInputElement>('#plate-text')!;
  const style = document.querySelector<HTMLSelectElement>('#plate-style')!;
  let applied = PLAIN_RIM;

  function show(name: NameOnPlate) {
    applied = name;
    text.value = name.text;
    style.value = name.style;
  }

  form.onsubmit = (event) => {
    event.preventDefault();
    const next: NameOnPlate = { text: text.value, style: style.value as NameOnPlate['style'] };
    void run('Rebuilding the Base…', 'Could not change the Name on the plate.', async () => {
      try {
        showBase(await window.armory2stl.setNameOnPlate(next));
        applied = next;
        return '';
      } finally {
        show(applied);
      }
    });
  };
  return { show };
}

import { MathUtils, Object3D, type Scene } from 'three';
import type { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { BASE, type Prop } from '../core/design';
import type { Solid } from '../geometry/solid';
import { propPicker, type RunAction } from './propPicker';

export function propEditor(scene: Scene, orbit: OrbitControls, run: RunAction, showBase: (base: Solid) => void) {
  const editor = document.querySelector<HTMLFieldSetElement>('#editor')!;
  const placement = document.querySelector<HTMLFormElement>('#placement')!;
  const selected = document.querySelector<HTMLSelectElement>('#placed')!;
  const x = document.querySelector<HTMLInputElement>('#x')!;
  const y = document.querySelector<HTMLInputElement>('#y')!;
  const rotation = document.querySelector<HTMLInputElement>('#rotation')!;
  const scale = document.querySelector<HTMLInputElement>('#scale')!;
  const tools = document.querySelectorAll<HTMLButtonElement>('#tools button');
  const names = new Map<number, string>();
  let props: Prop[] = [];

  // The actual preview is one fused Base. Attach handles to the selected placement.
  const target = new Object3D();
  const gizmo = new TransformControls(orbit.object, orbit.domElement!);
  gizmo.setSize(0.55);
  scene.add(target, gizmo.getHelper());

  function select(): void {
    const prop = props[selected.selectedIndex];
    if (!prop) {
      gizmo.detach();
      for (const tool of tools) tool.setAttribute('aria-pressed', 'false');
      return;
    }
    x.valueAsNumber = prop.xMm;
    y.valueAsNumber = prop.yMm;
    rotation.valueAsNumber = prop.rotationDeg;
    scale.valueAsNumber = prop.scale * 100;
    target.position.set(prop.xMm, prop.yMm, BASE.height);
    target.rotation.z = MathUtils.degToRad(prop.rotationDeg);
    target.scale.setScalar(prop.scale);
  }

  function showProps(updated: Prop[], index = 0): void {
    props = updated;
    placement.hidden = !props.length;
    document.getElementById('empty')!.hidden = !!props.length;
    selected.replaceChildren(...props.map(({ id }, i) => new Option(`${i + 1}. ${names.get(id) ?? 'Prop ID ' + id}`)));
    selected.selectedIndex = Math.min(index, props.length - 1);
    select();
  }
  selected.onchange = select;

  function apply(updated: Prop[], index: number): void {
    void run('Rebuilding the Base…', 'Could not change the Base.', async () => {
      try {
        showBase(await window.armory2stl.setProps(updated));
        showProps(updated, index);
        return '';
      } catch (error) {
        select();
        throw error;
      }
    });
  }

  const showInstall = propPicker(run, ({ id, fileName }, scale) => {
    names.set(id, fileName);
    const angle = props.length * Math.PI / 3;
    const xMm = Math.round(10 * Math.cos(angle));
    const yMm = Math.round(10 * Math.sin(angle));
    apply([...props, { id, xMm, yMm, scale, rotationDeg: 0 }], props.length);
  });

  document.getElementById('choose')!.onclick = () => {
    void run('Choosing an install…', 'Could not use that folder.', async () => {
      const chosen = await window.armory2stl.chooseInstall();
      if (chosen) {
        showInstall(chosen.folder);
        if (chosen.base) showBase(chosen.base);
      }
      return '';
    });
  };
  document.getElementById('remove')!.onclick = () => {
    const index = selected.selectedIndex;
    apply(props.filter((_, i) => i !== index), index);
  };
  placement.onsubmit = (event) => {
    event.preventDefault();
    const index = selected.selectedIndex;
    apply(props.with(index, {
      id: props[index]!.id, xMm: x.valueAsNumber, yMm: y.valueAsNumber,
      rotationDeg: rotation.valueAsNumber, scale: scale.valueAsNumber / 100,
    }), index);
  };

  for (const tool of tools) {
    tool.onclick = () => {
      const active = tool.getAttribute('aria-pressed') !== 'true';
      for (const button of tools) button.setAttribute('aria-pressed', String(active && tool === button));
      if (!active) return void gizmo.detach();
      const mode = tool.value as 'translate' | 'rotate' | 'scale';
      gizmo.setMode(mode);
      gizmo.showX = gizmo.showY = mode !== 'rotate';
      gizmo.showZ = mode !== 'translate';
      gizmo.attach(target);
    };
  }
  gizmo.addEventListener('dragging-changed', ({ value }) => { orbit.enabled = !value; });
  gizmo.addEventListener('objectChange', () => {
    x.value = target.position.x.toFixed(2);
    y.value = target.position.y.toFixed(2);
    rotation.value = MathUtils.radToDeg(target.rotation.z).toFixed(1);
    const axis = gizmo.axis?.toLowerCase()[0];
    const factor = axis === 'y' ? target.scale.y : axis === 'z' ? target.scale.z : target.scale.x;
    scale.value = Math.max(0.01, Math.abs(factor) * 100).toFixed(2);
  });
  gizmo.addEventListener('mouseUp', () => placement.requestSubmit());

  return {
    showProps, showInstall,
    setBusy(busy: boolean) {
      editor.disabled = busy;
      gizmo.enabled = !busy;
    },
  };
}

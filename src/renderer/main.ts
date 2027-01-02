import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { PrintPieces, Solid } from '../geometry/solid';
import type { PreviewPieces } from '../core/buildPieces';
import type { Armory2StlApi, ExportStage, Preview } from '../shared/api';
import { baseSizeEditor } from './baseSizeEditor';
import { characterEditor } from './characterEditor';
import { figureEditor } from './figureEditor';
import { nameOnPlateEditor } from './nameOnPlateEditor';
import { poseEditor } from './poseEditor';
import { printScaleEditor } from './printScaleEditor';
import { propEditor } from './propEditor';
import { remeshEditor } from './remeshEditor';
import { createTexturedPreview, resizeViewport, toFacetedMesh } from './texturedPreview';

declare global {
  interface Window {
    armory2stl: Armory2StlApi;
  }
}

const texturedView = document.getElementById('textured-view')!;
const printView = document.getElementById('print-view')!;
const openButton = document.getElementById('open-design') as HTMLButtonElement;
const saveButton = document.getElementById('save-design') as HTMLButtonElement;
const exportButton = document.getElementById('export') as HTMLButtonElement;
const chooseInstallButton = document.getElementById('choose') as HTMLButtonElement;
const status = document.getElementById('status')!;

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(window.devicePixelRatio);
printView.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x2b2b2e);
scene.add(new THREE.HemisphereLight(0xffffff, 0x404048, 1.6));
const key = new THREE.DirectionalLight(0xffffff, 2.2);
key.position.set(-60, -80, 120);
scene.add(key);

// Print space: millimetres, Z up, as in the exported files.
const camera = new THREE.PerspectiveCamera(35, 1, 1, 2000);
camera.up.set(0, 0, 1);
camera.position.set(70, -110, 70);
const controls = new OrbitControls(camera, renderer.domElement);
controls.target.set(0, 0, 25);
controls.update();

const textured = createTexturedPreview(texturedView, camera, controls);

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const grey = new THREE.MeshStandardMaterial({ color: 0x9c9c9c, roughness: 0.75, metalness: 0 });

const preview: Partial<Record<keyof PrintPieces, THREE.Mesh>> = {};

function showPiece(name: keyof PrintPieces, solid: Solid): void {
  const previous = preview[name];
  if (previous) {
    scene.remove(previous);
    previous.geometry.dispose();
  }
  const mesh = toFacetedMesh(solid, grey);
  preview[name] = mesh;
  scene.add(mesh);
}

let lastPieces: PreviewPieces | undefined;

function updateBase(base: Solid): void {
  showPiece('base', base);
  textured.showBase(base);
  if (lastPieces) {
    lastPieces = { ...lastPieces, base };
    scaleEditor.showReadouts(lastPieces);
  }
}

const pose = poseEditor(
  runAction,
  (pieces) => showPieces(pieces),
  (texturedCharacter) => textured.showCharacter(texturedCharacter),
);
const character = characterEditor(
  runAction,
  (pieces) => showPieces(pieces),
  (texturedCharacter) => textured.showCharacter(texturedCharacter),
  (nextPose, animations, texturedCharacter) => pose.show(nextPose, animations, texturedCharacter),
);
const scaleEditor = printScaleEditor(runAction, (pieces) => showPieces(pieces), (scale) => {
  textured.setPrintScale(scale);
});
const baseEditor = baseSizeEditor(runAction, updateBase);
const plate = nameOnPlateEditor(runAction, updateBase);
const figure = figureEditor(runAction, showPieces, (placement) => {
  textured.setPlacement(placement);
});
const surface = remeshEditor(runAction, showPieces);
const editor = propEditor(scene, controls, runAction, showPieces);

function showPieces(pieces: PreviewPieces): void {
  lastPieces = pieces;
  showPiece('base', pieces.base);
  showPiece('figure', pieces.figure);
  textured.showBase(pieces.base);
  scaleEditor.showReadouts(pieces);
  baseEditor.showFigure(pieces.figure, pieces.suggested);
}

function showDesignPreview(state: Preview): void {
  showPieces(state.pieces);
  textured.showCharacter(state.texturedCharacter);
  textured.setPrintScale(state.printScale);
  textured.setPlacement(state.placement);
  character.show(state.character, state.customizations);
  pose.show(state.pose, state.animations, state.texturedCharacter);
  scaleEditor.showPrintScale(state.printScale);
  baseEditor.showBaseSize(state.baseSizeId);
  plate.show(state.nameOnPlate);
  figure.show(state.placement, state.clearanceMm);
  surface.show(state.remesh);
  editor.showProps(state.props);
}

function resize(): void {
  resizeViewport(printView, renderer, camera);
  textured.resize();
}
window.addEventListener('resize', resize);
resize();
renderer.setAnimationLoop(() => {
  textured.render();
  renderer.render(scene, camera);
});

function setBusy(busy: boolean): void {
  editor.setBusy(busy);
  openButton.disabled = busy;
  saveButton.disabled = busy;
  exportButton.disabled = busy || !preview.figure;
}

async function runAction(progress: string, failure: string, action: () => Promise<string>): Promise<void> {
  setBusy(true);
  status.textContent = progress;
  try {
    status.textContent = await action();
  } catch (error) {
    status.textContent = `${failure} ${messageOf(error)}`;
  } finally {
    setBusy(false);
  }
}

function savedStatus(path: string | null): string {
  return path ? `Saved ${path}` : '';
}

chooseInstallButton.addEventListener('click', () => {
  void runAction('Choosing an install…', 'Could not use that folder.', async () => {
    const chosen = await window.armory2stl.chooseInstall();
    if (!chosen) return '';
    character.showRaces(chosen.races);
    editor.showInstall(chosen.folder);
    showDesignPreview(chosen);
    return '';
  });
});

openButton.addEventListener('click', () => {
  void runAction('Opening Design…', 'Could not open the Design.', async () => {
    const opened = await window.armory2stl.openDesign();
    if (!opened) return '';
    showDesignPreview(opened);
    return `Opened ${opened.path}`;
  });
});

saveButton.addEventListener('click', () => {
  void runAction('Saving Design…', 'Could not save the Design.', async () => {
    return savedStatus(await window.armory2stl.saveDesign());
  });
});

const stages = {
  figure: 'Solidifying the Figure',
  base: 'Building the Base',
  stl: 'Preparing the STL zip',
  '3mf': 'Preparing the 3MF',
  saving: 'Writing the print files',
} satisfies Record<ExportStage, string>;
const exportSteps = Object.keys(stages);
const exportDialog = document.querySelector<HTMLDialogElement>('#export-dialog')!;
const exportProgress = document.querySelector<HTMLProgressElement>('#export-progress')!;
const exportStatus = document.getElementById('export-status')!;
const closeExport = document.querySelector<HTMLButtonElement>('#close-export')!;
exportDialog.addEventListener('cancel', (event) => {
  if (closeExport.disabled) event.preventDefault();
});
exportButton.addEventListener('click', () => {
  void runAction('Choose where to save the print files…', 'Export failed.', async () => {
    const unsubscribe = window.armory2stl.onExportStage((stage) => {
      exportProgress.max = exportSteps.length;
      exportProgress.value = exportSteps.indexOf(stage);
      exportProgress.hidden = false;
      closeExport.disabled = true;
      exportStatus.textContent = `${stages[stage]} (${exportProgress.value + 1} of ${exportProgress.max})…`;
      if (!exportDialog.open) exportDialog.showModal();
    });
    try {
      const files = await window.armory2stl.exportPrintFiles();
      if (exportDialog.open) exportDialog.close();
      return files ? `Saved ${files.stlZip} and ${files.threeMf}` : '';
    } catch (error) {
      exportStatus.textContent = `Export failed. ${messageOf(error)}`;
      exportProgress.hidden = true;
      closeExport.disabled = false;
      if (!exportDialog.open) exportDialog.showModal();
      closeExport.focus();
      return '';
    } finally {
      unsubscribe();
    }
  });
});

await runAction('Building the Figure…', 'Could not build the Figure.', async () => {
  const current = await window.armory2stl.buildPieces();
  character.showRaces(current.races);
  editor.showInstall(current.install);
  showDesignPreview(current);
  return current.warning ?? '';
});

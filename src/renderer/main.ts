import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { PrintPieces, Solid } from '../geometry/solid';
import type { PreviewPieces } from '../core/buildPieces';
import type { Armory2StlApi } from '../shared/api';
import { baseSizeEditor } from './baseSizeEditor';
import { figureEditor } from './figureEditor';
import { printScaleEditor } from './printScaleEditor';
import { propEditor } from './propEditor';

declare global {
  interface Window {
    armory2stl: Armory2StlApi;
  }
}

const view = document.getElementById('view')!;
const openButton = document.getElementById('open-design') as HTMLButtonElement;
const saveButton = document.getElementById('save-design') as HTMLButtonElement;
const exportButton = document.getElementById('export') as HTMLButtonElement;
const status = document.getElementById('status')!;

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(window.devicePixelRatio);
view.appendChild(renderer.domElement);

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

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const grey = new THREE.MeshStandardMaterial({ color: 0x9c9c9c, roughness: 0.75, metalness: 0 });

function toMesh(solid: Solid): THREE.Mesh {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(solid.positions, 3));
  geometry.setIndex(new THREE.BufferAttribute(solid.indices, 1));
  // Faceted shading: the grey view shows the surface that will print.
  const faceted = geometry.toNonIndexed();
  faceted.computeVertexNormals();
  geometry.dispose();
  return new THREE.Mesh(faceted, grey);
}

const preview: Partial<Record<keyof PrintPieces, THREE.Mesh>> = {};

function showPiece(name: keyof PrintPieces, solid: Solid): void {
  const previous = preview[name];
  if (previous) {
    scene.remove(previous);
    previous.geometry.dispose();
  }
  const mesh = toMesh(solid);
  preview[name] = mesh;
  scene.add(mesh);
}

let lastPieces: PrintPieces | undefined;
function updateBase(base: Solid): void {
  showPiece('base', base);
  if (lastPieces) {
    lastPieces = { base, figure: lastPieces.figure };
    scaleEditor.showReadouts(lastPieces);
  }
}

const scaleEditor = printScaleEditor(runAction, (pieces) => showPieces(pieces));
const baseEditor = baseSizeEditor(runAction, updateBase);
const figure = figureEditor(runAction, showPieces);
const editor = propEditor(scene, controls, runAction, updateBase);

function showPieces(pieces: PreviewPieces): void {
  lastPieces = pieces;
  showPiece('base', pieces.base);
  showPiece('figure', pieces.figure);
  scaleEditor.showReadouts(pieces);
  baseEditor.showFigure(pieces.figure, pieces.suggested);
}

function resize(): void {
  const { clientWidth: width, clientHeight: height } = view;
  renderer.setSize(width, height);
  camera.aspect = width / height;
  camera.updateProjectionMatrix();
}
window.addEventListener('resize', resize);
resize();
renderer.setAnimationLoop(() => renderer.render(scene, camera));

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

openButton.addEventListener('click', () => {
  void runAction('Opening Design…', 'Could not open the Design.', async () => {
    const opened = await window.armory2stl.openDesign();
    if (!opened) return '';

    showPieces(opened.pieces);
    scaleEditor.showPrintScale(opened.printScale);
    baseEditor.showBaseSize(opened.baseSizeId);
    figure.show(opened.placement, opened.clearanceMm);
    editor.showProps(opened.props);
    return `Opened ${opened.path}`;
  });
});

saveButton.addEventListener('click', () => {
  void runAction('Saving Design…', 'Could not save the Design.', async () => {
    return savedStatus(await window.armory2stl.saveDesign());
  });
});

exportButton.addEventListener('click', () => {
  void runAction('Exporting…', 'Export failed.', async () => {
    const files = await window.armory2stl.exportPrintFiles();
    return files ? `Saved ${files.stlZip} and ${files.threeMf}` : '';
  });
});

await runAction('Building the Figure…', 'Could not build the Figure.', async () => {
  const current = await window.armory2stl.buildPieces();
  showPieces(current.pieces);
  scaleEditor.showPrintScale(current.printScale);
  baseEditor.showBaseSize(current.baseSizeId);
  figure.show(current.placement, current.clearanceMm);
  editor.showInstall(current.install);
  editor.showProps(current.props);
  return '';
});

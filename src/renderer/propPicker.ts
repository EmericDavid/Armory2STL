import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { DEFAULT_PRINT_SCALE } from '../core/printScale';
import type { PropMatch } from '../gameData/provider';

export type RunAction = (progress: string, failure: string, action: () => Promise<string>) => Promise<void>;

/** Draw the thumbnails on demand with one shared WebGL context, even across many pages. */
let renderer: THREE.WebGLRenderer | undefined;
const material = new THREE.MeshStandardMaterial({ color: 0xc3c7d0, flatShading: true, side: THREE.DoubleSide });

function thumbnail(canvas: HTMLCanvasElement, { positions, indices }: PropMatch['preview']) {
  const gl = renderer ??= new THREE.WebGLRenderer({ antialias: true, alpha: true });
  canvas.width = 300;
  canvas.height = 180;
  gl.setSize(canvas.width, canvas.height);
  const scene = new THREE.Scene();
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setIndex(new THREE.BufferAttribute(indices, 1));
  geometry.center();
  geometry.computeBoundingSphere();
  const radius = geometry.boundingSphere!.radius;
  const key = new THREE.DirectionalLight(0xfffaf0, 2.5);
  key.position.set(1, -3, 4);
  scene.add(new THREE.Mesh(geometry, material), new THREE.HemisphereLight(0xffffff, 0x7d8699, 1.6), key);

  const camera = new THREE.PerspectiveCamera(36, canvas.width / canvas.height, radius / 100, radius * 100);
  camera.up.set(0, 0, 1);
  camera.position.set(2, -3, 2).setLength(radius * 3.5);
  const orbit = new OrbitControls(camera, canvas);
  orbit.enablePan = orbit.enableZoom = false;
  const context = canvas.getContext('2d')!;
  function draw(): void {
    gl.render(scene, camera);
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.drawImage(gl.domElement, 0, 0);
  }
  orbit.addEventListener('change', draw);
  draw();
  return {
    // Fit a new Prop into about 8 mm at the edge of the current Base.
    scale: Math.max(0.01, Math.round(100 * 8 / (2 * radius * DEFAULT_PRINT_SCALE)) / 100),
    dispose() { orbit.dispose(); geometry.dispose(); },
  };
}

export function propPicker(run: RunAction, place: (match: PropMatch, scale: number) => void) {
  const form = document.querySelector<HTMLFormElement>('#search')!;
  const query = document.querySelector<HTMLInputElement>('#query')!;
  const results = document.getElementById('results')!;
  const hint = document.getElementById('hint')!;
  const previous = document.getElementById('previous')!;
  const next = document.getElementById('next')!;
  const dispose: Array<() => void> = [];

  function clear(): void {
    for (const release of dispose) release();
    dispose.length = 0;
    results.replaceChildren();
    previous.hidden = next.hidden = true;
  }

  function search(term: string, start: number, history: number[]): void {
    void run('Looking for local Props…', 'Search failed.', async () => {
      const page = await window.armory2stl.searchProps(term, start);
      clear();
      for (const match of page.results) {
        const card = document.createElement('article');
        const canvas = document.createElement('canvas');
        canvas.setAttribute('aria-label', '3D preview of ' + match.fileName);
        const add = document.createElement('button');
        add.textContent = '+ ' + match.fileName.replace(/\.m2$/, '');
        add.title = `Place ${match.fileName} (ID ${match.id})`;
        card.append(canvas, add);
        results.append(card);
        const preview = thumbnail(canvas, match.preview);
        dispose.push(preview.dispose);
        add.onclick = () => place(match, preview.scale);
      }
      hint.textContent = page.results.length
        ? 'Drag to rotate a preview. Select its name to place it.'
        : 'No matching Props in this install.';
      previous.hidden = history.length === 0;
      previous.onclick = () => search(term, history.at(-1)!, history.slice(0, -1));
      next.hidden = page.next === null;
      next.onclick = () => search(term, page.next!, [...history, start]);
      return '';
    });
  }

  form.onsubmit = (event) => {
    event.preventDefault();
    if (query.value.trim()) search(query.value.trim(), 0, []);
  };
  return (folder?: string) => {
    clear();
    document.getElementById('install')!.textContent = folder ?? 'Choose your retail World of Warcraft folder to use game Characters and Props.';
    query.disabled = form.querySelector('button')!.disabled = !folder;
    hint.textContent = 'The first search downloads a community list of file names.';
  };
}

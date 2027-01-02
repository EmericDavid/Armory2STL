import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { TexturedCharacter } from '../core/buildPieces';
import { CENTRED, figureSeatHeight, type FigurePlacement } from '../core/design';
import type { GameModelTexture } from '../gameData/provider';
import type { Solid } from '../geometry/solid';

export function toFacetedMesh(solid: Solid, material: THREE.Material): THREE.Mesh {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(solid.positions, 3));
  geometry.setIndex(new THREE.BufferAttribute(solid.indices, 1));
  // Faceted shading: shows the exact triangulated surface of the solid.
  const faceted = geometry.toNonIndexed();
  faceted.computeVertexNormals();
  geometry.dispose();
  return new THREE.Mesh(faceted, material);
}

export function resizeViewport(
  container: HTMLElement,
  renderer: THREE.WebGLRenderer,
  camera: THREE.PerspectiveCamera,
): void {
  const { clientWidth: width, clientHeight: height } = container;
  if (width <= 0 || height <= 0) return;
  renderer.setSize(width, height);
  camera.aspect = width / height;
  camera.updateProjectionMatrix();
}

export function createTexturedPreview(
  container: HTMLElement,
  peerCamera: THREE.PerspectiveCamera,
  peerControls: OrbitControls,
) {
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(window.devicePixelRatio);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  container.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x25262b);
  scene.add(new THREE.HemisphereLight(0xffffff, 0x52525c, 1.8));
  const key = new THREE.DirectionalLight(0xfffaf0, 1.8);
  key.position.set(-60, -80, 120);
  scene.add(key);
  const rim = new THREE.DirectionalLight(0xdce6ff, 0.7);
  rim.position.set(70, 90, 60);
  scene.add(rim);

  const camera = new THREE.PerspectiveCamera(35, 1, 1, 2000);
  camera.up.set(0, 0, 1);
  camera.position.copy(peerCamera.position);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.copy(peerControls.target);
  controls.update();

  // Mirror orbiting and zoom between the textured view and the grey print preview.
  let syncing = false;
  function mirror(
    srcCam: THREE.PerspectiveCamera,
    srcControls: OrbitControls,
    dstCam: THREE.PerspectiveCamera,
    dstControls: OrbitControls,
  ): void {
    if (syncing) return;
    syncing = true;
    dstCam.position.copy(srcCam.position);
    dstCam.quaternion.copy(srcCam.quaternion);
    dstControls.target.copy(srcControls.target);
    dstControls.update();
    syncing = false;
  }
  controls.addEventListener('change', () => {
    if (!peerControls.enabled) return;
    mirror(camera, controls, peerCamera, peerControls);
  });
  peerControls.addEventListener('change', () => mirror(peerCamera, peerControls, camera, controls));

  const fallbackMaterial = new THREE.MeshStandardMaterial({
    color: 0xb7b2aa,
    roughness: 0.75,
    metalness: 0,
    side: THREE.DoubleSide,
  });
  const baseMaterial = new THREE.MeshStandardMaterial({
    color: 0x3b3d46,
    roughness: 0.85,
    metalness: 0,
  });

  const characterRoot = new THREE.Group();
  scene.add(characterRoot);

  let baseMesh: THREE.Mesh | undefined;
  let activeTextures: THREE.DataTexture[] = [];
  let activeMaterials: THREE.MeshStandardMaterial[] = [];
  let activeGeometries: THREE.BufferGeometry[] = [];
  let minZ = 0;
  let currentScale = 1;
  let currentPlacement = CENTRED;

  function applyTransform(): void {
    characterRoot.scale.setScalar(currentScale);
    characterRoot.rotation.set(0, 0, THREE.MathUtils.degToRad(currentPlacement.rotationDeg));
    characterRoot.position.set(
      currentPlacement.xMm, currentPlacement.yMm, figureSeatHeight(currentPlacement) - minZ * currentScale,
    );
  }

  function clearCharacter(): void {
    characterRoot.clear();
    for (const geometry of activeGeometries) geometry.dispose();
    for (const material of activeMaterials) material.dispose();
    for (const texture of activeTextures) texture.dispose();
    activeGeometries = [];
    activeMaterials = [];
    activeTextures = [];
  }

  function toDataTexture(tex: GameModelTexture): THREE.DataTexture {
    const texture = new THREE.DataTexture(tex.rgba, tex.width, tex.height, THREE.RGBAFormat);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.flipY = false; // M2 UVs originate at top-left, matching decoded top-down BLP rows.
    texture.wrapS = tex.wrapS ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
    texture.wrapT = tex.wrapT ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
    texture.magFilter = THREE.LinearFilter;
    texture.minFilter = THREE.LinearMipmapLinearFilter;
    texture.generateMipmaps = true;
    texture.needsUpdate = true;
    activeTextures.push(texture);
    return texture;
  }

  function showCharacter(character: TexturedCharacter): void {
    clearCharacter();

    const dataTextures = character.textures.map(toDataTexture);
    const materialCache = new Map<string, number>();
    const materials: THREE.MeshStandardMaterial[] = [fallbackMaterial];

    function materialIndexFor(textureIndex: number, alphaTest: boolean, twoSided: boolean): number {
      if (textureIndex < 0 || textureIndex >= dataTextures.length) return 0;
      const doubleSide = alphaTest || twoSided;
      const key = `${textureIndex}:${alphaTest ? 1 : 0}:${doubleSide ? 1 : 0}`;
      const existing = materialCache.get(key);
      if (existing !== undefined) return existing;
      const material = new THREE.MeshStandardMaterial({
        map: dataTextures[textureIndex]!,
        alphaTest: alphaTest ? 0.5 : 0,
        side: doubleSide ? THREE.DoubleSide : THREE.FrontSide,
        roughness: 0.72,
        metalness: 0,
      });
      activeMaterials.push(material);
      const index = materials.length;
      materials.push(material);
      materialCache.set(key, index);
      return index;
    }

    let lowestZ = Infinity;
    for (const part of character.meshes) {
      for (let i = 2; i < part.positions.length; i += 3) {
        if (part.positions[i]! < lowestZ) lowestZ = part.positions[i]!;
      }

      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(part.positions, 3));
      geometry.setIndex(new THREE.BufferAttribute(part.indices, 1));
      if (part.uvs) geometry.setAttribute('uv', new THREE.BufferAttribute(part.uvs, 2));
      geometry.computeVertexNormals();
      activeGeometries.push(geometry);

      if (part.uvs && part.materialGroups && part.materialGroups.length > 0) {
        // Three.js omits triangles outside geometry.groups when using a material array,
        // so fill any untextured gaps with the fallback material.
        const sorted = [...part.materialGroups].sort((a, b) => a.start - b.start);
        let cursor = 0;
        for (const group of sorted) {
          if (group.start > cursor) {
            geometry.addGroup(cursor, group.start - cursor, 0);
          }
          const matIndex = materialIndexFor(group.textureIndex, group.alphaTest, Boolean(group.twoSided));
          geometry.addGroup(group.start, group.count, matIndex);
          cursor = Math.max(cursor, group.start + group.count);
        }
        if (cursor < part.indices.length) {
          geometry.addGroup(cursor, part.indices.length - cursor, 0);
        }
        characterRoot.add(new THREE.Mesh(geometry, materials));
      } else {
        characterRoot.add(new THREE.Mesh(geometry, fallbackMaterial));
      }
    }

    minZ = Number.isFinite(lowestZ) ? lowestZ : 0;
    applyTransform();
  }

  function showBase(base: Solid): void {
    if (baseMesh) {
      scene.remove(baseMesh);
      baseMesh.geometry.dispose();
    }
    baseMesh = toFacetedMesh(base, baseMaterial);
    scene.add(baseMesh);
  }

  function setPrintScale(printScale: number): void {
    currentScale = printScale;
    applyTransform();
  }

  function setPlacement(placement: FigurePlacement): void {
    currentPlacement = placement;
    applyTransform();
  }

  function resize(): void {
    resizeViewport(container, renderer, camera);
  }

  function render(): void {
    renderer.render(scene, camera);
  }

  return { showCharacter, showBase, setPrintScale, setPlacement, resize, render };
}

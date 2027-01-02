import { DOMParser } from '@xmldom/xmldom';
import { expect, it, vi } from 'vitest';
import { DEFAULT_POSE, PLAIN_RIM, type Design } from './design';
import { exportPrintFiles } from './exportPrintFiles';
import { DEFAULT_PRINT_SCALE } from './printScale';
import { DEFAULT_REMESH } from './remeshSettings';
import { createFakeGameDataProvider, rigidPart } from '../gameData/fakeProvider';
import { bounds, isWatertight, readBinaryStl, readZip, shellCount, volume } from '../testSupport/printFiles';

const design: Design = {
  character: { raceId: 1, bodyType: 0, choices: [] },
  pose: DEFAULT_POSE,
  base: { nameOnPlate: PLAIN_RIM, sizeId: null, props: [] },
  printScale: DEFAULT_PRINT_SCALE,
  placement: { xMm: 0, yMm: 0, rotationDeg: 0, liftMm: 0 },
  clearanceMm: 0.15,
  remesh: DEFAULT_REMESH,
};

it('rounds the exported Figure only while smoothing is enabled', { timeout: 30_000 }, async () => {
  // An octahedron is a coarse approximation of a sphere with eight flat faces.
  const mesh = rigidPart(
    [0.28, 0, 0.28, 0, 0.28, 0.28, -0.28, 0, 0.28, 0, -0.28, 0.28, 0, 0, 0.56, 0, 0, 0],
    [4, 0, 1, 4, 1, 2, 4, 2, 3, 4, 3, 0, 5, 1, 0, 5, 2, 1, 5, 3, 2, 5, 0, 3],
  );
  const gameData = {
    ...createFakeGameDataProvider(),
    assembleCharacter: async () => ({ meshes: [mesh], skeleton: [], animations: [], attachments: [] }),
  };
  const exportFigure = async (choice: Design) =>
    readZip((await exportPrintFiles(choice, gameData)).stlZip).get('Figure.stl')!;

  const original = await exportFigure(design);
  const smoothed = await exportFigure({ ...design, remesh: { ...design.remesh, smoothing: true } });
  const restored = await exportFigure({ ...design, remesh: { ...design.remesh, smoothing: false } });

  expect(isWatertight(readBinaryStl(smoothed))).toBe(true);
  expect(volume(readBinaryStl(smoothed))).toBeGreaterThan(volume(readBinaryStl(original)) + 1);
  expect(Buffer.compare(restored, original)).toBe(0);
});

it('explains when a voxel grid exceeds the memory limit and can export again at coarser detail', { timeout: 15_000 }, async () => {
  const gameData = createFakeGameDataProvider();
  const memory = vi.spyOn(process, 'availableMemory').mockReturnValue(900_000_000);
  try {
    const fine: Design = { ...design, remesh: { ...design.remesh, voxelMm: 0.075 } };
    await expect(exportPrintFiles(fine, gameData)).rejects.toThrow(/memory limit.*coarser Detail/);
    const recovered = await exportPrintFiles(design, gameData);
    expect(isWatertight(readBinaryStl(readZip(recovered.stlZip).get('Figure.stl')!))).toBe(true);
  } finally {
    memory.mockRestore();
  }
});

it('explains a failed solidify and suggests coarser detail', async () => {
  const gameData = createFakeGameDataProvider();
  const empty = { meshes: [], skeleton: [], animations: [], attachments: [] };
  const exportFiles = exportPrintFiles(design, { ...gameData, assembleCharacter: async () => empty });
  await expect(exportFiles).rejects.toThrow(/Could not solidify.*no triangles.*coarser Detail/);
});

it('exports the same Base and Figure in a geometry-only 3MF and a zip of STLs', { timeout: 15_000 }, async () => {
  const { stlZip, threeMf } = await exportPrintFiles({
    ...design, base: { ...design.base, nameOnPlate: { text: 'Brígida 08', style: 'cut-in' } },
  }, createFakeGameDataProvider());
  const stls = readZip(stlZip);
  expect([...stls.keys()].sort()).toEqual(['Base.stl', 'Figure.stl']);

  const packageFiles = readZip(threeMf);
  const readXml = (path: string) => new DOMParser().parseFromString(
    new TextDecoder().decode(packageFiles.get(path)), 'application/xml',
  );
  const relationship = readXml('_rels/.rels').getElementsByTagName('Relationship')[0]!;
  expect(relationship.getAttribute('Type')).toBe('http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel');
  const modelPath = relationship.getAttribute('Target')!.slice(1);
  expect([...packageFiles.keys()].sort()).toEqual([modelPath, '[Content_Types].xml', '_rels/.rels'].sort());
  const model = readXml(modelPath).documentElement!;
  expect(model.namespaceURI).toBe('http://schemas.microsoft.com/3dmanufacturing/core/2015/02');
  expect(model.getAttribute('unit')).toBe('millimeter');

  const resources = model.getElementsByTagName('resources')[0]!;
  const objects = Array.from(resources.childNodes).filter((node) => node.nodeType === 1);
  expect(objects.map((node) => node.nodeName)).toEqual(['object', 'object']);
  const modelObjects = Array.from(resources.getElementsByTagName('object'));
  expect(modelObjects.map((object) => object.getAttribute('name')).sort()).toEqual(['Base', 'Figure']);
  const builtIds = Array.from(model.getElementsByTagName('item'), (item) => item.getAttribute('objectid'));
  expect(builtIds.sort()).toEqual(modelObjects.map((object) => object.getAttribute('id')).sort());

  for (const object of modelObjects) {
    expect(object.hasAttribute('pid')).toBe(false);
    const vertices = Array.from(object.getElementsByTagName('vertex')).flatMap((vertex) =>
      ['x', 'y', 'z'].map((axis) => Number(vertex.getAttribute(axis))),
    );
    const triangles = Array.from(object.getElementsByTagName('triangle')).flatMap((triangle) => {
      expect(Array.from(triangle.attributes, (attr) => attr.name).sort()).toEqual(['v1', 'v2', 'v3']);
      return ['v1', 'v2', 'v3'].map((corner) => Number(triangle.getAttribute(corner)));
    });
    const piece = { vertices, triangles };
    const stl = readBinaryStl(stls.get(`${object.getAttribute('name')}.stl`)!);
    expect(isWatertight(piece)).toBe(true);
    expect(shellCount(piece)).toBe(1);
    const pieceBounds = bounds(piece);
    const stlBounds = bounds(stl);
    for (const axis of [0, 1, 2] as const) {
      expect(pieceBounds.min[axis]).toBeCloseTo(stlBounds.min[axis], 4);
      expect(pieceBounds.max[axis]).toBeCloseTo(stlBounds.max[axis], 4);
    }
    expect(volume(piece)).toBeCloseTo(volume(stl), 2);
  }
});

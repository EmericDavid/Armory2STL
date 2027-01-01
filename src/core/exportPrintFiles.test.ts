import { DOMParser } from '@xmldom/xmldom';
import { expect, it } from 'vitest';
import type { Design } from './design';
import { exportPrintFiles } from './exportPrintFiles';
import { DEFAULT_PRINT_SCALE } from './printScale';
import { createFakeGameDataProvider } from '../gameData/fakeProvider';
import { bounds, isWatertight, readBinaryStl, readZip, shellCount, volume } from '../testSupport/printFiles';

it('exports the same Base and Figure in a geometry-only 3MF and a zip of STLs', { timeout: 15_000 }, async () => {
  const design: Design = {
    character: { raceId: 1, bodyType: 0 },
    base: { sizeId: null, props: [] },
    printScale: DEFAULT_PRINT_SCALE,
    placement: { xMm: 0, yMm: 0, rotationDeg: 0 },
    clearanceMm: 0.15,
  };
  const { stlZip, threeMf } = await exportPrintFiles(design, createFakeGameDataProvider());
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

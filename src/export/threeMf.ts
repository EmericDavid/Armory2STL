import { FileForRelThumbnail, fileForContentTypes, to3dmodel } from '@jscadui/3mf-export';
import { strToU8, zipSync } from 'fflate';
import type { PrintPieces } from '../geometry/solid';

const MODEL_PATH = '3D/3dmodel.model';

/** Packages both solids as independent, geometry-only 3MF build items. */
export function writeThreeMf({ base, figure }: PrintPieces): Uint8Array {
  const meshes = [
    { id: '1', name: 'Base', vertices: base.positions, indices: base.indices },
    { id: '2', name: 'Figure', vertices: figure.positions, indices: figure.indices },
  ];
  const model = to3dmodel({
    meshes,
    items: meshes.map(({ id }) => ({ objectID: id })),
    precision: 9, // Sufficient to round-trip Float32 coordinates.
    header: { unit: 'millimeter', title: 'Figurine', application: 'Armory2STL' },
  });
  const relationships = new FileForRelThumbnail();
  relationships.add3dModel(`/${MODEL_PATH}`);
  return zipSync({
    [fileForContentTypes.name]: strToU8(fileForContentTypes.content),
    [relationships.name]: strToU8(relationships.content),
    [MODEL_PATH]: strToU8(model),
  });
}

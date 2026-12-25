declare module '@jscadui/3mf-export' {
  export function to3dmodel(options: {
    meshes: { id: string; name: string; vertices: Float32Array; indices: Uint32Array }[];
    items: { objectID: string }[];
    precision: number;
    header: { unit: 'millimeter'; title: string; application: string };
  }): string;

  export const fileForContentTypes: { name: string; content: string };

  export class FileForRelThumbnail {
    readonly name: string;
    readonly content: string;
    add3dModel(path: string): void;
  }
}

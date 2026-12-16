/**
 * A closed triangle mesh ready to print: millimetres, Z up, triangles
 * counter-clockwise seen from outside.
 */
export interface Solid {
  /** x, y, z per vertex, in millimetres. */
  positions: Float32Array;
  /** Three vertex indices per triangle. */
  indices: Uint32Array;
}

/** The two printable pieces of a figurine. */
export interface PrintPieces {
  base: Solid;
  figure: Solid;
}

import type { CrossSection, Manifold, ManifoldToplevel, SimplePolygon } from 'manifold-3d';
import { BASE, type Placement } from './design';

// One clipped corner keys the 7 × 3.5 mm Plug even against a half turn.
export const PLUG_PROFILE: SimplePolygon = [
  [-3.5, -1.75], [3.5, -1.75], [3.5, -0.25], [1.5, 1.75], [-3.5, 1.75],
];
const DEPTH_MM = 2;
const FLOOR_GAP_MM = 0.2;
const OVERLAP_MM = 0.2;

function underContact(key: CrossSection, contact: CrossSection): CrossSection {
  const centreOn = (section: CrossSection) => {
    const { min, max } = section.bounds();
    return key.translate((min[0] + max[0]) / 2, (min[1] + max[1]) / 2);
  };
  const across = centreOn(contact);
  const overlap = contact.intersect(across);
  const area = overlap.area();
  overlap.delete();
  if (area >= 1) return across;

  // Widely spaced feet or hooves can leave the middle unsupported.
  across.delete();
  const soles = contact.decompose();
  if (!soles.length) throw new Error('The Figure has no printable contact with the Base.');
  try {
    const largest = soles.reduce((a, b) => a.area() >= b.area() ? a : b);
    return centreOn(largest);
  } finally {
    for (const sole of soles) sole.delete();
  }
}

/** Centre the Plug across the soles, independent of the Figure's upper body and origin. */
export function contactProfile(wasm: ManifoldToplevel, figure: Manifold, placement: Placement, voxelMm: number): SimplePolygon {
  const contact = figure.slice(figure.boundingBox().min[2] + voxelMm);
  const key = new wasm.CrossSection(PLUG_PROFILE);
  let local: CrossSection;
  try {
    local = underContact(key, contact);
  } finally {
    key.delete();
    contact.delete();
  }
  const rotated = local.rotate(placement.rotationDeg);
  local.delete();
  const placed = rotated.translate(placement.xMm, placement.yMm);
  rotated.delete();
  const [profile] = placed.toPolygons();
  placed.delete();
  if (!profile) throw new Error('Move the Figure onto the Base.');
  return profile;
}

export function offsetPlugProfile(wasm: ManifoldToplevel, plug: SimplePolygon, offsetMm: number): SimplePolygon {
  const section = new wasm.CrossSection(plug);
  const offset = section.offset(offsetMm, 'Miter');
  section.delete();
  const [outline] = offset.toPolygons();
  offset.delete();
  if (!outline) throw new Error('Could not offset the Plug outline. Check the Figure placement and clearance.');
  return outline;
}

function prism(wasm: ManifoldToplevel, outline: SimplePolygon, depth: number, topMm: number): Manifold {
  // Extend into the soles for a solid union, or through the Base top for a clean opening.
  const shape = wasm.Manifold.extrude(outline, depth + OVERLAP_MM);
  const placed = shape.translate(0, 0, topMm - depth);
  shape.delete();
  return placed;
}

export function attachPlug(
  wasm: ManifoldToplevel, figure: Manifold, profile: SimplePolygon, topMm: number = BASE.height,
): Manifold {
  const plug = prism(wasm, profile, DEPTH_MM, topMm);
  const joined = figure.add(plug);
  plug.delete();
  return joined;
}

export function cutSocket(
  wasm: ManifoldToplevel, base: Manifold, profile: SimplePolygon, topMm: number = BASE.height,
): Manifold {
  // A Prop above the opening can seal the recess or obstruct insertion.
  const above = base.boundingBox().max[2] - topMm;
  if (above > 0) {
    const column = wasm.Manifold.extrude(profile, above);
    const path = column.translate(0, 0, topMm);
    column.delete();
    const obstruction = base.intersect(path);
    path.delete();
    const blocked = obstruction.volume() > 0;
    obstruction.delete();
    if (blocked) throw new Error('A Prop blocks the Socket. Move the Prop or the Figure.');
  }
  const cutter = prism(wasm, profile, DEPTH_MM + FLOOR_GAP_MM, topMm);
  const cut = base.subtract(cutter);
  cutter.delete();
  return cut;
}

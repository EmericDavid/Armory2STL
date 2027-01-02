import type { CrossSection, Manifold, ManifoldToplevel, SimplePolygon } from 'manifold-3d';
import { BASE, figureSeatHeight, type Design } from './design';

// One clipped corner keys the 7 × 3.5 mm Plug even against a half turn.
export const PLUG_PROFILE: SimplePolygon = [
  [-3.5, -1.75], [3.5, -1.75], [3.5, -0.25], [1.5, 1.75], [-3.5, 1.75],
];
const DEPTH_MM = 2;
const FLOOR_GAP_MM = 0.2;
const OVERLAP_MM = 0.2;
const PILLAR_WALL_MM = 1.5;
const SOCKET_WALL_MM = 0.6;

export interface SocketSeat {
  profile: SimplePolygon;
  topMm: number;
  pillarOutline?: SimplePolygon;
  /** Extra sink for Props that protrude into a sole by at most one voxel. */
  propSinkMm: Record<number, number>;
}

interface Plug {
  profile: SimplePolygon;
  socket: SocketSeat;
}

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

/** Centre the Plug in Figure axes, even for an off-centre or rotated Figure. */
function contactProfile(wasm: ManifoldToplevel, contact: CrossSection, rotationDeg: number): SimplePolygon {
  const soles = contact.rotate(-rotationDeg);
  const key = new wasm.CrossSection(PLUG_PROFILE);
  let local: CrossSection;
  try {
    local = underContact(key, soles);
  } finally {
    key.delete();
    soles.delete();
  }
  const placed = local.rotate(rotationDeg);
  local.delete();
  const [profile] = placed.toPolygons();
  placed.delete();
  if (!profile) throw new Error('Move the Figure onto the Base.');
  return profile;
}

/** A one-voxel downward probe finds the patches under the soles, including
 * raised feet. A deep intersection is an obstruction, not a resting surface. */
function propContacts(standing: Manifold, props: Manifold[], voxelMm: number) {
  const contacts: { topMm: number; outlines: SimplePolygon[]; propSinkMm: Record<number, number> }[] = [];
  if (!props.length) return contacts;
  const lowered = standing.translate(0, 0, -voxelMm);
  try {
    for (const [index, prop] of props.entries()) {
      const overlap = lowered.intersect(prop);
      const patches = overlap.decompose();
      overlap.delete();
      for (const patch of patches) {
        const { min, max } = patch.boundingBox();
        if (max[2] - min[2] <= 2 * voxelMm) {
          const topMm = min[2] + voxelMm;
          const surface = patch.project();
          let level = contacts.find(c => Math.abs(c.topMm - topMm) < voxelMm);
          if (!level) {
            level = { topMm, outlines: [], propSinkMm: {} };
            contacts.push(level);
          }
          level.outlines.push(...surface.toPolygons());
          level.propSinkMm[index] = Math.max(level.propSinkMm[index] ?? 0, max[2] - topMm);
          surface.delete();
        }
        patch.delete();
      }
    }
    return contacts;
  } finally {
    lowered.delete();
  }
}

/** A raised Socket must clear the other leg and leave the lower Plug's path open. */
function fitsSplitContact(wasm: ManifoldToplevel, plugs: Plug[], props: Manifold[], standing: Manifold): boolean {
  for (const { socket: upper } of plugs) {
    if (upper.topMm <= BASE.height) continue;
    const backing = socketBacking(wasm, upper);
    try {
      const overlap = standing.intersect(backing);
      const collision = overlap.volume() > 0.00001;
      overlap.delete();
      if (collision) return false;
      for (const { socket: lower } of plugs) {
        if (lower.topMm >= upper.topMm) continue;
        if (blocksOpening(wasm, backing, lower.profile, lower.topMm)) return false;
        if (props.some(prop => blocksOpening(wasm, prop, lower.profile, lower.topMm))) return false;
      }
    } finally {
      backing.delete();
    }
  }
  return true;
}

/** Leave room for the wall by shifting the two keys apart within their soles. */
function spreadPlugs(plugs: Plug[]): void {
  const centres = plugs.map(({ profile }) => {
    const xs = profile.map(([x]) => x);
    const ys = profile.map(([, y]) => y);
    return { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 };
  });
  const dx = centres[1]!.x - centres[0]!.x;
  const dy = centres[1]!.y - centres[0]!.y;
  const distance = Math.hypot(dx, dy);
  if (!distance) return;
  for (const [i, plug] of plugs.entries()) {
    const shift = (i === 0 ? -1 : 1) * SOCKET_WALL_MM / distance;
    for (const point of [...plug.profile, ...plug.socket.profile]) {
      point[0] += dx * shift;
      point[1] += dy * shift;
    }
  }
}

export function figurePlugs(
  wasm: ManifoldToplevel, standing: Manifold, props: Manifold[],
  { placement, clearanceMm, remesh: { voxelMm } }: Design,
): Plug[] {
  const lowest = figureSeatHeight(placement);
  const contacts = propContacts(standing, props, voxelMm);
  const airborne = lowest > BASE.height && !contacts.length;
  if (lowest === BASE.height || !contacts.length) {
    const soles = standing.slice(lowest + voxelMm);
    contacts.push({ topMm: lowest, outlines: soles.toPolygons(), propSinkMm: {} });
    soles.delete();
  }
  function orient(rotationDeg: number): Plug[] {
    return contacts.map(({ topMm, outlines, propSinkMm }) => {
      const contact = new wasm.CrossSection(outlines);
      let profile: SimplePolygon;
      try {
        profile = contactProfile(wasm, contact, rotationDeg);
      } finally {
        contact.delete();
      }
      const socket: SocketSeat = { topMm, propSinkMm, profile: offsetPlugProfile(wasm, profile, clearanceMm) };
      if (airborne) socket.pillarOutline = offsetPlugProfile(wasm, profile, clearanceMm + PILLAR_WALL_MM);
      return { profile, socket };
    });
  }
  const plugs = orient(placement.rotationDeg);
  if (plugs.length === 1 || fitsSplitContact(wasm, plugs, props, standing)) return plugs;
  const turned = orient(placement.rotationDeg + 90);
  if (fitsSplitContact(wasm, turned, props, standing)) return turned;
  if (plugs.length === 2) {
    for (const pair of [turned, plugs]) {
      spreadPlugs(pair);
      if (fitsSplitContact(wasm, pair, props, standing)) return pair;
    }
  }
  throw new Error('The Prop blocks the Socket. Move or resize the Prop to give both feet room.');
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

function prism(wasm: ManifoldToplevel, outline: SimplePolygon, depth: number, topMm: number, overlap = OVERLAP_MM): Manifold {
  // Extend into the soles for a solid union, or through the Base top for a clean opening.
  const shape = wasm.Manifold.extrude(outline, depth + overlap);
  const placed = shape.translate(0, 0, topMm - depth);
  shape.delete();
  return placed;
}

/** Back the recess locally so a hollow Prop still has five walls and a floor. */
export function socketBacking(wasm: ManifoldToplevel, { profile, topMm }: SocketSeat): Manifold {
  const outline = offsetPlugProfile(wasm, profile, SOCKET_WALL_MM);
  return prism(wasm, outline, DEPTH_MM + FLOOR_GAP_MM + SOCKET_WALL_MM, topMm, 0);
}

export function attachPlug(
  wasm: ManifoldToplevel, figure: Manifold, profile: SimplePolygon, topMm: number = BASE.height,
): Manifold {
  const plug = prism(wasm, profile, DEPTH_MM, topMm);
  const joined = figure.add(plug);
  plug.delete();
  return joined;
}

function blocksOpening(wasm: ManifoldToplevel, base: Manifold, profile: SimplePolygon, topMm: number): boolean {
  // A Prop above the opening can seal the recess or obstruct insertion.
  // The remeshed Prop uses Float32 coordinates, while lift is entered in decimal mm.
  const opening = topMm + 0.00001;
  const above = base.boundingBox().max[2] - opening;
  if (above <= 0) return false;
  const column = wasm.Manifold.extrude(profile, above);
  const path = column.translate(0, 0, opening);
  column.delete();
  const obstruction = base.intersect(path);
  path.delete();
  const blocked = obstruction.volume() > 0;
  obstruction.delete();
  return blocked;
}

export function cutSocket(
  wasm: ManifoldToplevel, base: Manifold, profile: SimplePolygon, topMm: number = BASE.height,
): Manifold {
  if (blocksOpening(wasm, base, profile, topMm)) throw new Error('A Prop blocks the Socket. Move the Prop or the Figure.');
  const cutter = prism(wasm, profile, DEPTH_MM + FLOOR_GAP_MM, topMm);
  const cut = base.subtract(cutter);
  cutter.delete();
  return cut;
}

import type { Pose } from './design';
import type {
  AnimationClip, AnimationClipSummary, Bone, BoneAnimationTrack, GameModel, GameModelMesh,
  KeyframeTrack, Quat, Vec3,
} from '../gameData/provider';

const IDENTITY_MAT4 = new Float32Array([
  1, 0, 0, 0,
  0, 1, 0, 0,
  0, 0, 1, 0,
  0, 0, 0, 1,
]);

/** Strip heavy track arrays so animation metadata can cross IPC cleanly. */
export function summarizeAnimations(animations: AnimationClip[]): AnimationClipSummary[] {
  return animations.map(({ id, name, durationMs, external }) => ({
    id,
    name,
    durationMs,
    ...(external ? { external } : {}),
  }));
}

export function missingAnimationMessage(animationId: number): string {
  return `Animation ID ${animationId} is missing from this Character.`;
}

export function isMissingAnimationError(error: unknown, animationId: number): boolean {
  return error instanceof Error && error.message === missingAnimationMessage(animationId);
}

/**
 * Evaluate a Game Model at the requested Pose (animation ID and frame time),
 * returning a new Game Model with posed vertex positions.
 */
export async function poseGameModel(gameModel: GameModel, pose: Pose): Promise<GameModel> {
  const clip = gameModel.animations.find((anim) => anim.id === pose.animationId);
  if (!clip) {
    if (gameModel.animations.length === 0 && pose.animationId === 0 && pose.frameTimeMs === 0) {
      return gameModel;
    }
    throw new Error(missingAnimationMessage(pose.animationId));
  }
  if (gameModel.skeleton.length === 0) return gameModel;

  const tracks = clip.tracks ?? (gameModel.loadAnimationTracks ? await gameModel.loadAnimationTracks(clip.id) : []);
  const sampleTimeMs = clip.durationMs > 0 ? Math.min(Math.max(0, pose.frameTimeMs), clip.durationMs) : 0;
  const matrices = evaluateBoneMatrices(gameModel.skeleton, tracks, sampleTimeMs);
  const meshes = gameModel.meshes.map((mesh) => skinMesh(mesh, matrices));
  return { ...gameModel, meshes };
}

/** Evaluate column-major world bone matrices for every bone at a frame time. */
export function evaluateBoneMatrices(
  skeleton: Bone[],
  tracks: Array<BoneAnimationTrack | undefined>,
  sampleTimeMs: number,
): Float32Array {
  const boneCount = skeleton.length;
  const matrices = new Float32Array(boneCount * 16);
  for (let i = 0; i < boneCount; i++) matrices.set(IDENTITY_MAT4, i * 16);
  if (boneCount === 0) return matrices;

  const state = new Uint8Array(boneCount); // 0 = unvisited, 1 = visiting, 2 = done
  const local = new Float32Array(16);
  const step = new Float32Array(16);
  const tmp = new Float32Array(16);

  function calcBone(index: number): void {
    if (state[index] !== 0) return;
    state[index] = 1;

    const bone = skeleton[index]!;
    const parent = bone.parent;
    if (parent >= 0 && parent < boneCount && state[parent] === 0) {
      calcBone(parent);
    }

    const track = tracks[index];
    const translation = sampleTrack(track?.translation, sampleTimeMs, lerpVec3);
    const rotation = sampleTrack(track?.rotation, sampleTimeMs, slerpQuat);
    const scale = sampleTrack(track?.scale, sampleTimeMs, lerpVec3) ?? track?.fallbackScale;

    local.set(IDENTITY_MAT4);
    if (translation || rotation || scale) {
      const [px, py, pz] = bone.pivot;
      mat4FromTranslation(local, px, py, pz);
      if (translation) {
        mat4FromTranslation(step, translation[0], translation[1], translation[2]);
        mat4Multiply(tmp, local, step);
        local.set(tmp);
      }
      if (rotation) {
        mat4FromQuat(step, rotation[0], rotation[1], rotation[2], rotation[3]);
        mat4Multiply(tmp, local, step);
        local.set(tmp);
      }
      if (scale) {
        mat4FromScale(step, scale[0], scale[1], scale[2]);
        mat4Multiply(tmp, local, step);
        local.set(tmp);
      }
      mat4FromTranslation(step, -px, -py, -pz);
      mat4Multiply(tmp, local, step);
      local.set(tmp);
    }

    const offset = index * 16;
    if (parent >= 0 && parent < boneCount && state[parent] === 2) {
      const parentOffset = parent * 16;
      mat4Multiply(
        matrices.subarray(offset, offset + 16),
        matrices.subarray(parentOffset, parentOffset + 16),
        local,
      );
    } else {
      matrices.set(local, offset);
    }
    state[index] = 2;
  }

  for (let i = 0; i < boneCount; i++) calcBone(i);
  return matrices;
}

function skinMesh(mesh: GameModelMesh, matrices: Float32Array): GameModelMesh {
  const { positions, boneIndices, boneWeights } = mesh;
  const vertexCount = positions.length / 3;
  const posed = new Float32Array(positions.length);

  for (let i = 0; i < vertexCount; i++) {
    const vi = i * 3;
    const bi = i * 4;
    const vx = positions[vi]!;
    const vy = positions[vi + 1]!;
    const vz = positions[vi + 2]!;
    let ox = 0;
    let oy = 0;
    let oz = 0;
    let totalWeight = 0;

    for (let j = 0; j < 4; j++) {
      const weight = boneWeights[bi + j]! / 255;
      if (weight === 0) continue;
      const mo = boneIndices[bi + j]! * 16;
      if (mo + 16 > matrices.length) continue;
      ox += (matrices[mo]! * vx + matrices[mo + 4]! * vy + matrices[mo + 8]! * vz + matrices[mo + 12]!) * weight;
      oy += (matrices[mo + 1]! * vx + matrices[mo + 5]! * vy + matrices[mo + 9]! * vz + matrices[mo + 13]!) * weight;
      oz += (matrices[mo + 2]! * vx + matrices[mo + 6]! * vy + matrices[mo + 10]! * vz + matrices[mo + 14]!) * weight;
      totalWeight += weight;
    }

    if (totalWeight > 0) {
      posed[vi] = ox / totalWeight;
      posed[vi + 1] = oy / totalWeight;
      posed[vi + 2] = oz / totalWeight;
    } else {
      posed[vi] = vx;
      posed[vi + 1] = vy;
      posed[vi + 2] = vz;
    }
  }

  return { ...mesh, positions: posed };
}

function sampleTrack<T>(
  track: KeyframeTrack<T> | undefined,
  sampleTimeMs: number,
  interpolate: (a: T, b: T, t: number) => T,
): T | undefined {
  if (!track) return undefined;
  const count = Math.min(track.timestamps.length, track.values.length);
  if (count === 0) return undefined;

  const at = track.loopDurationMs && track.loopDurationMs > 0
    ? ((sampleTimeMs % track.loopDurationMs) + track.loopDurationMs) % track.loopDurationMs
    : sampleTimeMs;

  if (count === 1 || at <= track.timestamps[0]!) return track.values[0]!;
  if (at >= track.timestamps[count - 1]!) return track.values[count - 1]!;

  const index = findKeyframe(track.timestamps, at, count);
  if (index >= count - 1 || track.interpolation === 'step') return track.values[index]!;

  const t0 = track.timestamps[index]!;
  const t1 = track.timestamps[index + 1]!;
  const dt = t1 - t0;
  if (dt <= 0) return track.values[index]!;

  const alpha = Math.min(1, Math.max(0, (at - t0) / dt));
  return interpolate(track.values[index]!, track.values[index + 1]!, alpha);
}

/** Binary search for the largest index < count with timestamps[index] <= time. */
function findKeyframe(timestamps: number[], time: number, count: number): number {
  let lo = 0;
  let hi = count - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (timestamps[mid]! <= time) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

function lerpVec3(a: Vec3, b: Vec3, t: number): Vec3 {
  return [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t,
  ];
}

function slerpQuat(a: Quat, b: Quat, t: number): Quat {
  let bx = b[0];
  let by = b[1];
  let bz = b[2];
  let bw = b[3];
  let cosom = a[0] * bx + a[1] * by + a[2] * bz + a[3] * bw;
  if (cosom < 0) {
    cosom = -cosom;
    bx = -bx;
    by = -by;
    bz = -bz;
    bw = -bw;
  }

  let scale0: number;
  let scale1: number;
  if (1 - cosom > 1e-6) {
    const omega = Math.acos(Math.min(1, cosom));
    const sinom = Math.sin(omega);
    scale0 = Math.sin((1 - t) * omega) / sinom;
    scale1 = Math.sin(t * omega) / sinom;
  } else {
    scale0 = 1 - t;
    scale1 = t;
  }

  const x = scale0 * a[0] + scale1 * bx;
  const y = scale0 * a[1] + scale1 * by;
  const z = scale0 * a[2] + scale1 * bz;
  const w = scale0 * a[3] + scale1 * bw;
  const len = Math.hypot(x, y, z, w);
  return len > 1e-6 ? [x / len, y / len, z / len, w / len] : [0, 0, 0, 1];
}

function mat4FromTranslation(out: Float32Array, x: number, y: number, z: number): void {
  out.set(IDENTITY_MAT4);
  out[12] = x;
  out[13] = y;
  out[14] = z;
}

function mat4FromScale(out: Float32Array, x: number, y: number, z: number): void {
  out.set(IDENTITY_MAT4);
  out[0] = x;
  out[5] = y;
  out[10] = z;
}

function mat4FromQuat(out: Float32Array, x: number, y: number, z: number, w: number): void {
  const x2 = x + x;
  const y2 = y + y;
  const z2 = z + z;
  const xx = x * x2;
  const xy = x * y2;
  const xz = x * z2;
  const yy = y * y2;
  const yz = y * z2;
  const zz = z * z2;
  const wx = w * x2;
  const wy = w * y2;
  const wz = w * z2;

  out[0] = 1 - (yy + zz); out[1] = xy + wz; out[2] = xz - wy; out[3] = 0;
  out[4] = xy - wz; out[5] = 1 - (xx + zz); out[6] = yz + wx; out[7] = 0;
  out[8] = xz + wy; out[9] = yz - wx; out[10] = 1 - (xx + yy); out[11] = 0;
  out[12] = 0; out[13] = 0; out[14] = 0; out[15] = 1;
}

function mat4Multiply(out: Float32Array, a: Float32Array, b: Float32Array): void {
  const a00 = a[0]!, a01 = a[1]!, a02 = a[2]!, a03 = a[3]!;
  const a10 = a[4]!, a11 = a[5]!, a12 = a[6]!, a13 = a[7]!;
  const a20 = a[8]!, a21 = a[9]!, a22 = a[10]!, a23 = a[11]!;
  const a30 = a[12]!, a31 = a[13]!, a32 = a[14]!, a33 = a[15]!;

  for (let col = 0; col < 4; col++) {
    const o = col * 4;
    const b0 = b[o]!;
    const b1 = b[o + 1]!;
    const b2 = b[o + 2]!;
    const b3 = b[o + 3]!;
    out[o] = b0 * a00 + b1 * a10 + b2 * a20 + b3 * a30;
    out[o + 1] = b0 * a01 + b1 * a11 + b2 * a21 + b3 * a31;
    out[o + 2] = b0 * a02 + b1 * a12 + b2 * a22 + b3 * a32;
    out[o + 3] = b0 * a03 + b1 * a13 + b2 * a23 + b3 * a33;
  }
}

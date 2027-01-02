import { DEFAULT_POSE, type Pose } from '../core/design';
import type { PreviewPieces, TexturedCharacter } from '../core/buildPieces';
import type { AnimationClipSummary } from '../gameData/provider';
import type { RunAction } from './propPicker';

const FRAME_STEP_MS = Math.round(1000 / 60);

export function poseEditor(
  run: RunAction,
  showPieces: (pieces: PreviewPieces) => void,
  showTexturedCharacter: (character: TexturedCharacter) => void,
) {
  const filterInput = document.querySelector<HTMLInputElement>('#pose-filter')!;
  const animationSelect = document.querySelector<HTMLSelectElement>('#pose-animation')!;
  const scrubber = document.querySelector<HTMLInputElement>('#pose-scrubber')!;
  const readout = document.getElementById('pose-readout')!;
  const timeInput = document.querySelector<HTMLInputElement>('#pose-time')!;
  const prevButton = document.querySelector<HTMLButtonElement>('#pose-prev')!;
  const nextButton = document.querySelector<HTMLButtonElement>('#pose-next')!;
  const resetButton = document.querySelector<HTMLButtonElement>('#pose-reset')!;

  let animations: AnimationClipSummary[] = [];
  let applied: Pose = { ...DEFAULT_POSE };
  let lastCommittedTextured: TexturedCharacter | undefined;
  let previewGeneration = 0;
  let previewInFlight = false;
  let pendingPreview: Pose | undefined;

  function findClip(animationId: number): AnimationClipSummary | undefined {
    return animations.find((clip) => clip.id === animationId);
  }

  function clampTime(animationId: number, frameTimeMs: number): number {
    const duration = findClip(animationId)?.durationMs ?? 0;
    if (duration <= 0) return 0;
    return Math.min(duration, Math.max(0, Math.round(frameTimeMs)));
  }

  function formatReadout(frameTimeMs: number, durationMs: number): string {
    const frame = Math.round((frameTimeMs / 1000) * 60);
    const totalFrames = Math.max(0, Math.round((durationMs / 1000) * 60));
    return `${Math.round(frameTimeMs)} / ${Math.round(durationMs)} ms (frame ${frame} / ${totalFrames})`;
  }

  function renderAnimationOptions(selectedId: number): void {
    const query = filterInput.value.trim().toLowerCase();
    const matches = query
      ? animations.filter((clip) =>
          clip.name.toLowerCase().includes(query) || String(clip.id).includes(query),
        )
      : animations;

    const options: HTMLOptionElement[] = [];
    const hasSelected = matches.some((clip) => clip.id === selectedId);
    if (!hasSelected) {
      const current = findClip(selectedId);
      options.push(new Option(current ? current.name : `Animation ${selectedId}`, String(selectedId)));
    }
    for (const clip of matches) {
      options.push(new Option(clip.name, String(clip.id)));
    }
    animationSelect.replaceChildren(...options);
    animationSelect.value = String(selectedId);
  }

  function renderFrameControls(animationId: number, frameTimeMs: number): void {
    const duration = findClip(animationId)?.durationMs ?? 0;
    const clamped = clampTime(animationId, frameTimeMs);
    scrubber.max = String(duration);
    scrubber.value = String(clamped);
    scrubber.disabled = duration <= 0;
    timeInput.max = String(duration);
    timeInput.value = String(clamped);
    timeInput.disabled = duration <= 0;
    prevButton.disabled = duration <= 0 || clamped <= 0;
    nextButton.disabled = duration <= 0 || clamped >= duration;
    resetButton.disabled = animationId === DEFAULT_POSE.animationId && clamped === DEFAULT_POSE.frameTimeMs;
    readout.textContent = formatReadout(clamped, duration);
  }

  function syncControls(): void {
    renderAnimationOptions(applied.animationId);
    renderFrameControls(applied.animationId, applied.frameTimeMs);
  }

  function pumpPreview(): void {
    if (previewInFlight || !pendingPreview) return;
    const next = pendingPreview;
    pendingPreview = undefined;
    const generation = previewGeneration;
    previewInFlight = true;
    void window.armory2stl.previewPose(next)
      .then((textured) => {
        if (generation === previewGeneration) {
          showTexturedCharacter(textured);
        }
      })
      .catch(() => undefined)
      .finally(() => {
        previewInFlight = false;
        pumpPreview();
      });
  }

  function requestLivePreview(next: Pose): void {
    pendingPreview = next;
    pumpPreview();
  }

  function applyPose(next: Pose): void {
    const normalized: Pose = {
      animationId: next.animationId,
      frameTimeMs: clampTime(next.animationId, next.frameTimeMs),
    };
    previewGeneration++;
    pendingPreview = undefined;
    void run('Updating the Pose…', 'Could not update the Pose.', async () => {
      try {
        const updated = await window.armory2stl.setPose(normalized);
        applied = updated.pose;
        lastCommittedTextured = updated.texturedCharacter;
        showPieces(updated.pieces);
        showTexturedCharacter(updated.texturedCharacter);
        syncControls();
        return '';
      } catch (error) {
        if (lastCommittedTextured) showTexturedCharacter(lastCommittedTextured);
        syncControls();
        throw error;
      }
    });
  }

  filterInput.oninput = () => {
    renderAnimationOptions(Number(animationSelect.value));
  };

  animationSelect.onchange = () => {
    const animationId = Number(animationSelect.value);
    if (!Number.isInteger(animationId) || animationId < 0) return;
    applyPose({ animationId, frameTimeMs: 0 });
  };

  scrubber.oninput = () => {
    const animationId = Number(animationSelect.value);
    const frameTimeMs = clampTime(animationId, Number(scrubber.value));
    renderFrameControls(animationId, frameTimeMs);
    requestLivePreview({ animationId, frameTimeMs });
  };

  scrubber.onchange = () => {
    const animationId = Number(animationSelect.value);
    const frameTimeMs = clampTime(animationId, Number(scrubber.value));
    applyPose({ animationId, frameTimeMs });
  };

  timeInput.onchange = () => {
    const animationId = Number(animationSelect.value);
    const raw = timeInput.value.trim();
    const parsed = raw === '' ? Number.NaN : Number(raw);
    if (!Number.isFinite(parsed)) {
      syncControls();
      return;
    }
    applyPose({ animationId, frameTimeMs: clampTime(animationId, parsed) });
  };

  prevButton.onclick = () => {
    applyPose({ animationId: applied.animationId, frameTimeMs: clampTime(applied.animationId, applied.frameTimeMs - FRAME_STEP_MS) });
  };

  nextButton.onclick = () => {
    applyPose({ animationId: applied.animationId, frameTimeMs: clampTime(applied.animationId, applied.frameTimeMs + FRAME_STEP_MS) });
  };

  resetButton.onclick = () => {
    filterInput.value = '';
    applyPose(DEFAULT_POSE);
  };

  function show(pose: Pose, list: AnimationClipSummary[], textured?: TexturedCharacter): void {
    previewGeneration++;
    pendingPreview = undefined;
    applied = pose;
    animations = list;
    if (textured) lastCommittedTextured = textured;
    syncControls();
  }

  return { show };
}

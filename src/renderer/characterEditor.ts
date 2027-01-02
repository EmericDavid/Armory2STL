import type { BodyType, Character, Pose } from '../core/design';
import type { PreviewPieces, TexturedCharacter } from '../core/buildPieces';
import type { AnimationClipSummary, CustomizationOption, PlayableRace } from '../gameData/provider';
import type { RunAction } from './propPicker';

export function characterEditor(
  run: RunAction,
  showPieces: (pieces: PreviewPieces) => void,
  showTexturedCharacter: (character: TexturedCharacter) => void,
  showPose: (pose: Pose, animations: AnimationClipSummary[], textured: TexturedCharacter) => void,
) {
  const raceSelect = document.querySelector<HTMLSelectElement>('#race-select')!;
  const bodySelect = document.querySelector<HTMLSelectElement>('#body-type-select')!;
  const container = document.getElementById('customizations')!;

  let races: PlayableRace[] = [];
  let options: CustomizationOption[] = [];
  let applied: Character = { raceId: 1, bodyType: 0, choices: [] };
  const optionSelects = new Map<number, HTMLSelectElement>();

  function findRace(raceId: number): PlayableRace | undefined {
    return races.find((race) => race.id === raceId);
  }

  function renderRaces(raceId: number): void {
    const entries = races.map((race) => new Option(race.name, String(race.id)));
    if (!findRace(raceId)) {
      entries.push(new Option(`Race ${raceId}`, String(raceId)));
    }
    raceSelect.replaceChildren(...entries);
    raceSelect.value = String(raceId);
  }

  function renderBodyTypes(raceId: number, bodyType: BodyType): void {
    const race = findRace(raceId);
    const bodyTypes = race?.bodyTypes ?? [
      { id: 0 as const, name: 'Body 1' },
      { id: 1 as const, name: 'Body 2' },
    ];
    bodySelect.replaceChildren(...bodyTypes.map((body) => new Option(body.name, String(body.id))));
    const match = bodyTypes.some((body) => body.id === bodyType) ? bodyType : bodyTypes[0]!.id;
    bodySelect.value = String(match);
  }

  function selectedChoiceFor(option: CustomizationOption, choiceSet: Set<number>): string {
    for (const choice of option.choices) {
      if (choiceSet.has(choice.id)) return String(choice.id);
    }
    return option.defaultChoiceId !== null ? String(option.defaultChoiceId) : '';
  }

  function renderCustomizations(list: CustomizationOption[], character: Character): void {
    options = list;
    optionSelects.clear();
    const chosen = new Set(character.choices);
    const nodes: HTMLElement[] = [];

    for (const option of list) {
      const label = document.createElement('label');
      label.textContent = option.name;
      const select = document.createElement('select');
      if (option.defaultChoiceId === null) {
        select.add(new Option('Default', ''));
      }
      for (const choice of option.choices) {
        select.add(new Option(choice.name, String(choice.id)));
      }
      select.value = selectedChoiceFor(option, chosen);
      select.onchange = () => {
        applyCharacter({ raceId: applied.raceId, bodyType: applied.bodyType, choices: collectChoices() });
      };
      label.append(select);
      nodes.push(label);
      optionSelects.set(option.id, select);
    }

    container.replaceChildren(...nodes);
  }

  /** Collect every currently active customization choice, omitting unset optional options. */
  function collectChoices(): number[] {
    const next: number[] = [];
    for (const option of options) {
      const select = optionSelects.get(option.id);
      if (!select || select.value === '') continue;
      next.push(Number(select.value));
    }
    return next;
  }

  function syncControls(): void {
    renderRaces(applied.raceId);
    renderBodyTypes(applied.raceId, applied.bodyType);
    renderCustomizations(options, applied);
  }

  function applyCharacter(next: Character): void {
    void run('Building the Character…', 'Could not update the Character.', async () => {
      try {
        const updated = await window.armory2stl.setCharacter(next);
        applied = updated.character;
        options = updated.customizations;
        showPieces(updated.pieces);
        showTexturedCharacter(updated.texturedCharacter);
        showPose(updated.pose, updated.animations, updated.texturedCharacter);
        syncControls();
        return '';
      } catch (error) {
        syncControls();
        throw error;
      }
    });
  }

  raceSelect.onchange = () => {
    const raceId = Number(raceSelect.value);
    const race = findRace(raceId);
    const bodyType = race?.bodyTypes.some((body) => body.id === applied.bodyType)
      ? applied.bodyType
      : (race?.bodyTypes[0]?.id ?? 0);
    applyCharacter({ raceId, bodyType, choices: [] });
  };

  bodySelect.onchange = () => {
    const bodyType = Number(bodySelect.value) as BodyType;
    applyCharacter({ raceId: applied.raceId, bodyType, choices: [] });
  };

  function showRaces(list: PlayableRace[]): void {
    races = list;
    renderRaces(applied.raceId);
  }

  function show(character: Character, list: CustomizationOption[]): void {
    applied = character;
    options = list;
    syncControls();
  }

  return { showRaces, show };
}

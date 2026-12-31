/**
 * Non-authorizing, process-local receipt for a single checked empty Workspace observation.
 * Consumers must supply current committed host facts at each measurement/interaction.
 * This does not measure paint, permit missing dictation controls, or hide a local launcher.
 */
export interface CheckedEmptyAmbientObservation {
  readonly parentVisit: object;
  readonly ambientVisit: object;
  readonly bridge: object;
  readonly checkedBridge: object;
  readonly checkedAmbientVisit: object;
  readonly checkedRead: number;
  readonly currentRead: number;
  readonly bookId: string;
  readonly checkedBookId: string;
  readonly parentSavedEmpty: boolean;
  readonly parentBusy: boolean;
  readonly chapterId: string | null;
  readonly checkedChapterId: string | null;
  readonly checkedChapters: number;
  readonly checkedWords: number;
  readonly checkedLastOrder: number;
  readonly checkedWorking: boolean;
  readonly localIdle: boolean;
}

function positive(observation: CheckedEmptyAmbientObservation): boolean {
  return observation.parentSavedEmpty === true && observation.parentBusy === false &&
    observation.chapterId === null && observation.checkedChapterId === null &&
    observation.checkedChapters === 0 && observation.checkedWords === 0 && observation.checkedLastOrder === 0 &&
    observation.checkedWorking === false && observation.localIdle === true &&
    observation.bookId.length > 0 && observation.bookId === observation.checkedBookId &&
    Number.isSafeInteger(observation.checkedRead) && observation.checkedRead > 0 &&
    observation.currentRead === observation.checkedRead &&
    observation.checkedBridge === observation.bridge && observation.checkedAmbientVisit === observation.ambientVisit;
}

export type EmptyAmbientObservationState = "current-checked-empty" | "retired";

export interface CheckedEmptyAmbientReceipt {
  readonly read: (observation: CheckedEmptyAmbientObservation) => EmptyAmbientObservationState;
  readonly retire: () => void;
  readonly permitsMissingMicrophone: false;
  readonly suppressesLauncher: false;
}

/**
 * Facts are trusted typed local projections, not externally supplied records.
 * Copy identity values, not the observation object. Any observed loss of the
 * exact read or owner retires this receipt permanently, even if A later returns.
 */
export function captureCheckedEmptyAmbientReceipt(
  initial: CheckedEmptyAmbientObservation,
): CheckedEmptyAmbientReceipt | null {
  if (!positive(initial)) return null;
  const { parentVisit, ambientVisit, bridge, checkedRead, bookId } = initial;
  let retired = false;
  return Object.freeze({
    read(observation: CheckedEmptyAmbientObservation): EmptyAmbientObservationState {
      if (retired || !positive(observation) || observation.parentVisit !== parentVisit ||
          observation.ambientVisit !== ambientVisit || observation.bridge !== bridge ||
          observation.checkedRead !== checkedRead || observation.bookId !== bookId) {
        retired = true;
        return "retired";
      }
      return "current-checked-empty";
    },
    retire() {
      retired = true;
    },
    permitsMissingMicrophone: false,
    suppressesLauncher: false,
  });
}

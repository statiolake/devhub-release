/**
 * Which settings DevHub runs on, as the document has it: main's
 * (`AppSnapshotWire.settingsRevision`), read from the snapshot like every
 * other fact of main's. What a view asked main and follows from the settings
 * (an Agent's profiles, a CLI's defaults) is asked again when this moves, so
 * an open page follows a change of the file at once, whoever made it.
 */

import { useModel } from "./documentModel";

export function useSettingsRevision(): string | undefined {
  return useModel(["snapshot"], (model) => model.snapshot?.settingsRevision);
}

import { useModel } from "./documentModel";

export function useSettingsRevision(): string | undefined {
  return useModel(["snapshot"], (model) => model.snapshot?.settingsRevision);
}

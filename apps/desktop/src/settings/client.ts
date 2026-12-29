/** The Settings window's bridge (`preload/settings.ts`), as its page reaches it. */

import { preloaded } from "../shell/bridge";
import type { SettingsApi } from "../ipc/settings";

declare global {
  interface Window {
    readonly devhubSettings?: SettingsApi;
  }
}

export function settingsApi(): SettingsApi {
  return preloaded(
    window.devhubSettings,
    "the Settings page",
    "devhubSettings",
  );
}

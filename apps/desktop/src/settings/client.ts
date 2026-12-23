import type { SocketPreflight } from "../model/socketPreflight";
import type {
  SettingsApi,
  SettingsAnswer,
  SettingsRead,
} from "../ipc/settings";
import type { SettingsChange } from "../model/settingsChange";
import type { ThemesClient } from "./ThemePreviewRow";
import type { VoiceSetupApi } from "../ipc/voice";
import type { WebSignInApi } from "../ipc/web";
import type { ExtensionsSettingsApi } from "../ipc/extensions";
import type { SecretsSettingsApi } from "../ipc/secrets";
import type { TrustSettingsApi } from "../ipc/trust";

export interface SettingsClient {
  /** What DevHub is on, now and as it changes. */
  onSnapshot(listener: (read: SettingsRead) => void): () => void;
  /** Make one change to them, after those asked for before it. */
  change(change: SettingsChange): Promise<SettingsAnswer>;
  reload(): Promise<SettingsAnswer>;
  /** Apply the change to the file that waits, as `revision`'s diff showed it. */
  acceptPending(revision: string): Promise<SettingsAnswer>;
  recheck(): Promise<SettingsAnswer>;
  openLogFolder(): Promise<void>;
  copyDiagnostics(): Promise<void>;
  socketPreflight(socketName: string): Promise<SocketPreflight>;
  socketApply(socketName: string): Promise<SettingsAnswer>;
  /** The keyboard screen begins or ends recording keys. */
  recordKeys(recording: boolean): Promise<void>;
  close(): Promise<void>;
  /** The window was asked to close and stays: a change made in it is not saved. */
  stays(): Promise<void>;
  /** Main asks for a place (`settingsPlace`: Settings ▸ Extensions); absent where there is no main to ask. */
  subscribeSection?(listener: (place: string) => void): () => void;
  /** Appearance's colour themes; absent where there is no main to ask. */
  readonly themes?: ThemesClient;
  /** Voice input's setup; absent where there is no main to ask. */
  readonly voice?: VoiceSetupApi;
  /** Phone sign-in; absent where there is no main to ask. */
  readonly web?: WebSignInApi;
  /** Workspace trust's decisions; absent where there is no main to ask. */
  readonly trust?: TrustSettingsApi;
  /** What DevHub remembers; absent where there is no main to ask. */
  readonly secrets?: SecretsSettingsApi;
  /** The extensions' state and installing; absent where there is no main to ask. */
  readonly extensions?: ExtensionsSettingsApi;
}

declare global {
  interface Window {
    readonly devhubSettings?: SettingsApi;
  }
}

function settingsApi(): SettingsApi {
  const api = window.devhubSettings;
  if (!api) {
    throw new Error(
      "the Settings page was loaded without its preload: window.devhubSettings is missing",
    );
  }
  return api;
}

export function createSettingsClient(
  api: SettingsApi = settingsApi(),
): SettingsClient {
  return {
    onSnapshot: (listener) => api.onSnapshot(listener),
    change: (change) => api.change(change),
    reload: () => api.reload(),
    acceptPending: (revision) => api.acceptPending(revision),
    recheck: () => api.recheck(),
    openLogFolder: () => api.openLogFolder(),
    copyDiagnostics: () => api.copyDiagnostics(),
    socketPreflight: (socketName) => api.socketPreflight(socketName),
    socketApply: (socketName) => api.socketApply(socketName),
    recordKeys: (recording) => api.recordKeys(recording),
    close: () => api.close(),
    stays: () => api.stays(),
    subscribeSection: (listener) => api.onShowSection(listener),
    themes: {
      themes: () => api.themes(),
    },
    voice: api.voice,
    web: api.web,
    trust: api.trust,
    secrets: api.secrets,
    extensions: api.extensions,
  };
}

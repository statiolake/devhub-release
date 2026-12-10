import type { TokenManagerApi } from "../ipc/tokenManager";

declare global {
  interface Window {
    readonly devhubTokenManager?: TokenManagerApi;
  }
}

/** Everything the window is for, as the preload built it. */
export function createTokenManagerClient(): TokenManagerApi {
  const api = window.devhubTokenManager;
  if (!api) {
    throw new Error(
      "the Token Manager page was loaded without its preload: window.devhubTokenManager is missing",
    );
  }
  return api;
}

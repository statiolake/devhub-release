import { preloaded } from "../shell/bridge";
import type { TokenManagerApi } from "../ipc/tokenManager";

declare global {
  interface Window {
    readonly devhubTokenManager?: TokenManagerApi;
  }
}

/** Everything the window is for, as the preload built it. */
export function createTokenManagerClient(): TokenManagerApi {
  return preloaded(
    window.devhubTokenManager,
    "the Token Manager page",
    "devhubTokenManager",
  );
}

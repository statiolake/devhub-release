import type { TokenManagerPageBridge } from "../ipc/contract";
import type { TokenManagerApi } from "../ipc/tokenManager";
import { pageBridge } from "../shell/bridge";

declare global {
  interface Window {
    readonly devhubTokenManager?: TokenManagerApi;
  }
}

/** The failure contract every DevHub page has; see `TokenManagerPageBridge`. */
export function devhub(): TokenManagerPageBridge {
  return pageBridge<TokenManagerPageBridge>("Token Manager");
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

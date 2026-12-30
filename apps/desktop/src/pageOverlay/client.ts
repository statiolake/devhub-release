import { preloaded } from "../shell/bridge";
import type { PageOverlayApi } from "../ipc/pageOverlay";

declare global {
  interface Window {
    readonly devhubPageOverlay?: PageOverlayApi;
  }
}

export function createPageOverlayClient(): PageOverlayApi {
  return preloaded(
    window.devhubPageOverlay,
    "a page's overlay",
    "devhubPageOverlay",
  );
}

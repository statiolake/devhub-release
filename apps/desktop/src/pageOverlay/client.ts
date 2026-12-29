import { preloaded } from "../shell/bridge";
import type { PageOverlayApi } from "../ipc/pageOverlay";

declare global {
  interface Window {
    readonly devhubPageOverlay?: PageOverlayApi;
  }
}

/** Everything the overlay is for, as its preload built it. */
export function createPageOverlayClient(): PageOverlayApi {
  return preloaded(
    window.devhubPageOverlay,
    "a page's overlay",
    "devhubPageOverlay",
  );
}

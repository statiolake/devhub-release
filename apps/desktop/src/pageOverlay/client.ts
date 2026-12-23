import type { PageOverlayApi } from "../ipc/pageOverlay";

declare global {
  interface Window {
    readonly devhubPageOverlay?: PageOverlayApi;
  }
}

/** Everything the overlay is for, as its preload built it. */
export function createPageOverlayClient(): PageOverlayApi {
  const api = window.devhubPageOverlay;
  if (!api) {
    throw new Error(
      "a page's overlay was loaded without its preload: window.devhubPageOverlay is missing",
    );
  }
  return api;
}

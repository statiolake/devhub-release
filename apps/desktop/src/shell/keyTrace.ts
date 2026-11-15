/**
 * This page's ring of the last keys (`model/keyTrace.ts`): each keydown a
 * terminal or a Neovim on it took or let go, and the composition and focus
 * events around them. Main reads it (`window.__devhubKeyTrace`) for
 * `devhub --tell debug keys`.
 */

import { KeyTrace } from "../model/keyTrace";

export const pageKeyTrace = new KeyTrace(200);

declare global {
  interface Window {
    __devhubKeyTrace?: () => ReturnType<KeyTrace["entries"]>;
  }
}

if (typeof window !== "undefined")
  window.__devhubKeyTrace = () => pageKeyTrace.entries();

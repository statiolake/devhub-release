/**
 * This page's ring of the last keys (`model/keyTrace.ts`), which main reads
 * (`window.__devhubKeyTrace`).
 */

import { KeyTrace } from "../model/keyTrace";

export const pageKeyTrace = new KeyTrace();

declare global {
  interface Window {
    __devhubKeyTrace?: () => ReturnType<KeyTrace["entries"]>;
  }
}

if (typeof window !== "undefined")
  window.__devhubKeyTrace = () => pageKeyTrace.entries();

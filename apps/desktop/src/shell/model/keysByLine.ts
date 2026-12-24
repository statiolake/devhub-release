/**
 * The bindings in effect, as the document has them: main's table of the
 * keys each line runs with (`AppSnapshotWire.keysByLine`), read from the
 * snapshot like every other fact of main's. Every key hint of DevHub's
 * reads it (`nameWithKeys`), so a key the person rebinds is the key each
 * one names, at once.
 */

import {
  createContext,
  createElement,
  useContext,
  type ReactNode,
} from "react";
import type { KeysByLine } from "../../model/keybindings";
import { useModel } from "./documentModel";

export function useKeysByLine(): KeysByLine | undefined {
  return useModel(["snapshot"], (model) => model.snapshot?.keysByLine);
}

/**
 * The same, for what the phone's page draws too: the window gives the bindings
 * in effect (`WindowKeys`), and a page they are not heard on, the phone's,
 * none.
 */
export const KeysHere = createContext<KeysByLine | undefined>(undefined);

export const useKeysHere = (): KeysByLine | undefined => useContext(KeysHere);

export function WindowKeys({ children }: { readonly children: ReactNode }) {
  return createElement(KeysHere.Provider, { value: useKeysByLine() }, children);
}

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
 * For what the phone's page draws too: the window gives the bindings in effect
 * (`WindowKeys`), the phone's page, where they are not heard, none.
 */
export const KeysHere = createContext<KeysByLine | undefined>(undefined);

export const useKeysHere = (): KeysByLine | undefined => useContext(KeysHere);

export function WindowKeys({ children }: { readonly children: ReactNode }) {
  return createElement(KeysHere.Provider, { value: useKeysByLine() }, children);
}

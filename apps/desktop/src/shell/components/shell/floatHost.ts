/**
 * Where a float that asks something is drawn (the picker's panel, a dialog). In
 * the window's document it is the modal layer, the region main places the
 * keyboard on while a question is open (`window/keyboard.ts`), so the float's
 * field keeps the keys. Anywhere else (opened from the Sidebar, a page of its
 * own) it is the float layer (`window/floats.ts`).
 */
import { createContext, useContext } from "react";
import { floatLayer } from "../../window/floats";

export const FloatHost = createContext<HTMLElement | null>(null);

export function useFloatHost(): HTMLElement {
  return useContext(FloatHost) ?? floatLayer(document);
}

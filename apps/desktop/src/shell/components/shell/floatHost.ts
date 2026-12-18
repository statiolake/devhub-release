/**
 * Where a float that asks something is drawn (the picker's panel, a
 * dialog). In the window's document, inside its modal layer: the region main
 * places the keyboard on while a question is open (`window/keyboard.ts`), so
 * the float's field is in that region and keeps the keys. Anywhere else
 * (opened from the Sidebar, a page of its own): the float layer
 * (`window/floats.ts`), which the modal layer is in too.
 */
import { createContext, useContext } from "react";
import { floatLayer } from "../../window/floats";

export const FloatHost = createContext<HTMLElement | null>(null);

/** The element a picker or a dialog is portalled into. */
export function useFloatHost(): HTMLElement {
  return useContext(FloatHost) ?? floatLayer(document);
}

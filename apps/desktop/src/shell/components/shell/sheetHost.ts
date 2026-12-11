/**
 * Where a sheet is drawn. In the window's document, inside its modal layer:
 * the region main places the keyboard on while a question is open
 * (`window/keyboard.ts`), so the sheet's field is in that region and keeps
 * the keys. A page of its own (Settings) has no layer: there, its body.
 */
import { createContext, useContext } from "react";

export const SheetHost = createContext<HTMLElement | null>(null);

/** The element a sheet is portalled into. */
export function useSheetHost(): HTMLElement {
  return useContext(SheetHost) ?? document.body;
}

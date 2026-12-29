/**
 * Resume (`docs/design-language.md`, "Picker and command line": "the
 * resume key reopens the last picker as it was closed"): the last picker
 * closed, of any source, and how to open it again with the query and the
 * row it was closed on. One place for the window's document: the Editor's
 * pickers (`editor/page/picker/pickers.ts`) and the window's own
 * (`PickerApp.tsx`) both say when one closes.
 *
 * A question asked by a command (a quick pick) is not a picker to resume:
 * closed, it was answered "nothing" to whoever asked.
 */

import { createContext } from "react";

/** How a picker stood when it closed. */
export interface PickerStood {
  readonly query: string;
  /** The row the person was on, by its id. */
  readonly active: string | undefined;
}

let last: (() => void) | undefined;

/** A picker closed: `reopen` opens it again as it was. */
export function pickerClosed(reopen: () => void): void {
  last = reopen;
}

/** Reopen the last picker; false when none was closed in this window. */
export function resumePicker(): boolean {
  if (last === undefined) return false;
  last();
  return true;
}

/** For tests: no picker was closed. */
export function resetResume(): void {
  last = undefined;
  awaited = undefined;
}

// What the picker about to open (of `kind`) starts with: set by a
// reopening, taken by the picker's first draw.
let awaited: ({ readonly kind: string } & PickerStood) | undefined;

export function awaitResumed(kind: string, stood: PickerStood): void {
  awaited = { kind, ...stood };
}

export function takeResumed(kind: string): PickerStood | undefined {
  if (awaited?.kind !== kind) return undefined;
  const stood = awaited;
  awaited = undefined;
  return stood;
}

/**
 * What a picker mounted in a resumable place starts with, and where it
 * says how it stands (`Picker.tsx` reads it; a picker outside one has
 * neither).
 */
export const PickerResume = createContext<
  | {
      readonly initial: PickerStood | undefined;
      readonly report: (stood: PickerStood) => void;
    }
  | undefined
>(undefined);

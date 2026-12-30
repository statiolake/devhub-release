/**
 * What a page knows of the input method (a Japanese IME, a dead key):
 * which keydowns are its own, and that a commit is one text. Pure, so "no
 * double input" is a test (`ime.test.ts`) rather than a hope.
 *
 * Text is typed into a focused textarea (the terminal's hidden one,
 * Monaco's for the Editor). Chromium sends an `input` *and* a
 * `compositionend` for one commit, and only the second is acted on; an
 * `input` that inserts text with no composition (a key that arrived as
 * `IME_KEY_CODE` without one) is a commit of its own.
 */

import type { KeyInput } from "./vimKeys.js";

/** The `keyCode` of a keydown the input method took. */
export const IME_KEY_CODE = 229;

/**
 * Whether a keydown is the input method's, not a key of the page's: Enter
 * and Escape end a composition, and do nothing else. The browser reports
 * `isComposing` inconsistently around a composition's last key, so its
 * keyCode is asked too, and `compositionActive` where the page follows
 * the composition itself.
 */
export function isImeComposing(
  event: Pick<KeyInput, "isComposing" | "keyCode">,
  compositionActive = false,
): boolean {
  return (
    event.isComposing === true ||
    event.keyCode === IME_KEY_CODE ||
    compositionActive
  );
}

export interface ImeState {
  readonly composing: boolean;
  /** The preedit on screen, `""` when there is none. */
  readonly preedit: string;
}

export type ImeEvent =
  | { readonly kind: "compositionstart" }
  | { readonly kind: "compositionupdate"; readonly data: string }
  | { readonly kind: "compositionend"; readonly data: string }
  | {
      readonly kind: "input";
      readonly inputType: string;
      readonly data: string | null;
      readonly isComposing: boolean;
    }
  /** The page lost focus or was hidden: a composition in flight is dropped. */
  | { readonly kind: "reset" };

export interface ImeStep {
  readonly state: ImeState;
  /** Text to give the reader of the keys, once. */
  readonly commit?: string;
  readonly clear: boolean;
}

export const IME_IDLE: ImeState = { composing: false, preedit: "" };

/** The `input` types that put text in by themselves, outside a composition. */
const TEXT_INPUTS = ["insertText", "insertReplacementText"];

/** `pastes`: a paste into the textarea is text of its own (the terminal's; Monaco makes the Editor's). */
export function imeStep(
  state: ImeState,
  event: ImeEvent,
  { pastes = false }: { readonly pastes?: boolean } = {},
): ImeStep {
  switch (event.kind) {
    case "compositionstart":
      return { state: { composing: true, preedit: "" }, clear: false };
    case "compositionupdate":
      return { state: { composing: true, preedit: event.data }, clear: false };
    case "compositionend":
      return event.data.length > 0
        ? { state: IME_IDLE, commit: event.data, clear: true }
        : { state: IME_IDLE, clear: true };
    case "input": {
      // The composition's own input events: its compositionend commits.
      if (
        state.composing ||
        event.isComposing ||
        event.inputType === "insertCompositionText" ||
        event.inputType === "insertFromComposition"
      ) {
        return { state, clear: false };
      }
      if (
        (TEXT_INPUTS.includes(event.inputType) ||
          (pastes && event.inputType === "insertFromPaste")) &&
        event.data !== null &&
        event.data.length > 0
      ) {
        return { state: IME_IDLE, commit: event.data, clear: true };
      }
      // Deletions and the rest of the textarea's own editing mean
      // nothing here: the keydown already was `<BS>`.
      return { state: IME_IDLE, clear: true };
    }
    case "reset":
      return { state: IME_IDLE, clear: true };
  }
}

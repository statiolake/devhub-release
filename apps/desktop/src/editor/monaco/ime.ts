/**
 * The commit-once rule for the Editor's IME input (`docs/editor.md` "IME
 * and Japanese input"), kept as a pure machine so "no double input" is a
 * test (`ime.test.ts`), as on the Neovim page (`shell/neovim/ime.ts`).
 *
 * A composition belongs to Monaco's textarea: in insert and replace mode
 * Monaco types it into the model itself (the textarea is writable only
 * then). The engine is told of each commit once, after Monaco has applied
 * it (`Engine.handleCommit`: in insert mode it logs it for `.` and takes the
 * cursors; outside insert mode it is only ever a character argument).
 * Chromium sends an `input` *and* a `compositionend` for one commit, and only
 * the second is acted on. An `input` that inserts text with no composition
 * (a key that arrived as keyCode 229 without one) is a
 * commit of its own, since Monaco types that too. (A drop is not: the
 * input wiring takes drops itself, `input.ts`.)
 */

export interface ImeState {
  readonly composing: boolean;
}

export type ImeEvent =
  | { readonly type: "compositionstart" }
  | { readonly type: "compositionend"; readonly data: string }
  | {
      readonly type: "input";
      readonly inputType: string;
      readonly data: string | null;
      readonly isComposing: boolean;
    }
  /** The page lost focus: a composition in flight is dropped. */
  | { readonly type: "reset" };

export interface ImeStep {
  readonly state: ImeState;
  /** Text to give the engine (`handleCommit`), once. */
  readonly commit?: string;
}

export const IME_IDLE: ImeState = { composing: false };

/** The `input` types that put text in by themselves, outside a composition. */
const TEXT_INPUTS = new Set(["insertText", "insertReplacementText"]);

export function imeStep(state: ImeState, event: ImeEvent): ImeStep {
  switch (event.type) {
    case "compositionstart":
      return { state: { composing: true } };
    case "compositionend":
      return event.data.length > 0
        ? { state: IME_IDLE, commit: event.data }
        : { state: IME_IDLE };
    case "input":
      // The composition's own input events: its compositionend commits.
      if (
        state.composing ||
        event.isComposing ||
        event.inputType === "insertCompositionText" ||
        event.inputType === "insertFromComposition"
      ) {
        return { state };
      }
      if (
        TEXT_INPUTS.has(event.inputType) &&
        event.data !== null &&
        event.data.length > 0
      ) {
        return { state: IME_IDLE, commit: event.data };
      }
      return { state: IME_IDLE };
    case "reset":
      return { state: IME_IDLE };
  }
}

/**
 * The questions drawn in the panes now, and the one the keys go to
 * (`focus_question`): the one in the region the keyboard is placed on
 * (`keyboardPage`), a browser pane's while its page has the keys too. A
 * surface makes its question known while one waits for an answer in it, and
 * the keys never go to it by themselves. Main is told whether there is one
 * where the keyboard is (`WINDOW_CALLS.questionHere`), so that a key with
 * none to go to says so as any other does.
 */

import { keyboardPage, onKeyboardPage } from "./keyboard";

/** What waits for an answer in one surface. */
export interface QuestionHere {
  /** Something of the surface, for the region it is in. */
  readonly element: () => HTMLElement | null;
  /** Put the keyboard on it. */
  readonly go: () => void;
}

const questions = new Set<QuestionHere>();
let told = false;
let tell: (there: boolean) => void = () => undefined;

function here(): QuestionHere | undefined {
  const region = keyboardPage();
  if (region === undefined) return undefined;
  return [...questions].reverse().find((one) => region.contains(one.element()));
}

function moved(): void {
  const there = here() !== undefined;
  if (there === told) return;
  told = there;
  tell(there);
}

/** Make a surface's question known while it waits; answers its unregistering. */
export function registerQuestion(question: QuestionHere): () => void {
  questions.add(question);
  moved();
  return () => {
    questions.delete(question);
    // The same surface's next registration comes in the same commit.
    queueMicrotask(moved);
  };
}

/** Hear main's `focus_question`, and tell it what is here. Once, for the document. */
export function installQuestions(bridge: {
  onFocusQuestion(listener: () => void): () => void;
  questionHere(there: boolean): void;
}): () => void {
  tell = (there) => {
    bridge.questionHere(there);
  };
  // A document started over says it anew.
  tell(told);
  const offPage = onKeyboardPage(moved);
  const off = bridge.onFocusQuestion(() => here()?.go());
  return () => {
    off();
    offPage();
    tell = () => undefined;
    told = false;
  };
}

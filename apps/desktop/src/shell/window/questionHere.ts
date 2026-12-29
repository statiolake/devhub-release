/**
 * The questions drawn in the panes now, and the one the keys go to
 * (`focus_question`). A surface makes its question known while one waits for
 * an answer in it, and the keys never go to it by themselves. Main is told
 * whether there is one where the keyboard is (`WINDOW_CALLS.questionHere`),
 * so that a key with none to go to says so as any other does.
 */

import type { ShellBridge } from "../../ipc/contract";
import { KeyedParts } from "./keyedPart";

/** What waits for an answer in one surface. */
export interface QuestionHere {
  /** Something of the surface, for the region it is in. */
  readonly element: () => HTMLElement | null;
  /** Put the keyboard on it. */
  readonly go: () => void;
}

const questions = new KeyedParts<QuestionHere, boolean>(
  (here) => here !== undefined,
);

/** Make a surface's question known while it waits; answers its unregistering. */
export function registerQuestion(question: QuestionHere): () => void {
  return questions.register(question);
}

/** Hear main's `focus_question`, and tell it what is here. Once, for the document. */
export function installQuestions(
  bridge: Pick<ShellBridge, "onFocusQuestion" | "questionHere">,
): () => void {
  const offHere = questions.install((there) => {
    bridge.questionHere(there);
  });
  const off = bridge.onFocusQuestion(() => questions.here()?.go());
  return () => {
    off();
    offHere();
  };
}

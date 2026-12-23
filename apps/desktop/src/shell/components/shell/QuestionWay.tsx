/**
 * The key that goes to the question that waits here (`focus_question`), in a
 * question's own words: 「⌘Q ↩ で答える」. The page that draws the question
 * says which it is (`QuestionKey`): the window the one in effect, none bound
 * being none, and the phone, which draws the same cards and has no such key,
 * nothing. When it is seen is the question's: while the keyboard is elsewhere
 * in its pane.
 */

import { createContext, useContext, type ReactNode } from "react";
import { displayKeys } from "../../../model/keyNotation";
import { useKeysByLine } from "../../model/keysByLine";

/** The keys that go to a question on this page; undefined: there are none. */
export const QuestionKey = createContext<string | undefined>(undefined);

/** `QuestionKey` for the window's page: the bindings in effect. */
export function WindowQuestionKey({
  children,
}: {
  readonly children: ReactNode;
}) {
  const [keys] = useKeysByLine()?.["focus_question"] ?? [];
  return <QuestionKey.Provider value={keys}>{children}</QuestionKey.Provider>;
}

export function QuestionWay({ className }: { readonly className: string }) {
  const keys = useContext(QuestionKey);
  return keys === undefined ? null : (
    <span className={className}>{displayKeys(keys)} で答える</span>
  );
}

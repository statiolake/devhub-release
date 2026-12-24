/**
 * The key that goes to the question that waits here (`focus_question`), in a
 * question's own words: 「⌘Q ↩ で答える」, where the page has one
 * (`KeysHere`). When it is seen is the question's: while the keyboard is elsewhere
 * in its pane.
 */

import { displayKeys } from "../../../model/keyNotation";
import { useKeysHere } from "../../model/keysByLine";

export function QuestionWay({ className }: { readonly className: string }) {
  const [keys] = useKeysHere()?.["focus_question"] ?? [];
  return keys === undefined ? null : (
    <span className={className}>{displayKeys(keys)} で答える</span>
  );
}

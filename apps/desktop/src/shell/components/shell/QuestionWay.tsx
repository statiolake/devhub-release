/**
 * The key that goes to the question that waits here, where the page has one.
 * When it is seen is the question's: while the keyboard is elsewhere in its
 * pane.
 */

import { displayKeys } from "../../../model/keyNotation";
import { useKeysHere } from "../../model/keysByLine";

export function QuestionWay({ className }: { readonly className: string }) {
  const [keys] = useKeysHere()?.["focus_question"] ?? [];
  return keys === undefined ? null : (
    <span className={className}>{displayKeys(keys)} で答える</span>
  );
}

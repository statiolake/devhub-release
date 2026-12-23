/**
 * Back to what is under a page of the board: an arrow and the name of where
 * it goes. The one way back a task's page, an ended Agent's conversation
 * and a popover that a link moved all draw.
 */

import { displayKeys, withKeys } from "../../model/keyNotation";
import { ArrowLeftIcon } from "../conversation/icons";

/** The plan's diagram, as what is over it calls the way back to it. */
export const GRAPH = "グラフ";

/** A task's page, the same. */
export const TASK = "タスク";

export function BackButton({
  to,
  keys,
  autoFocus = false,
  onBack,
}: {
  /** Where it goes; undefined where that has no name any more. */
  readonly to: string | undefined;
  /** The key that does the same (`model/keyNotation.ts`), where one does. */
  readonly keys: string | undefined;
  /** It has the keyboard as its page opens. */
  readonly autoFocus?: boolean;
  readonly onBack: () => void;
}) {
  const name = to === undefined ? "戻る" : `${to} に戻る`;
  return (
    <button
      type="button"
      className="mac-button orchestrator-back"
      data-kind="quiet"
      data-size="small"
      onClick={onBack}
      aria-label={name}
      title={withKeys(name, keys && displayKeys(keys))}
      autoFocus={autoFocus}
    >
      <ArrowLeftIcon />
      <span className="orchestrator-back-to">{to ?? "戻る"}</span>
    </button>
  );
}
